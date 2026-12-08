import type { FakeArea, FakeRequest } from "../../../test/fakeServer";
import type {
  NetworkOverview,
  NetworkProfileView,
  NetworkRoute,
  NetworkTestResult,
} from "../networkApi";

/**
 * Outbound connections for tests (docs/api/network.md): the server's profiles and routes, the
 * test that gates a save, and the profiles an organization may pick. The fake keeps what the
 * tests arrange; the server checks the rest itself.
 */
export interface FakeNetworkState {
  overview: NetworkOverview;
  /** The answer of the next test. */
  testResult: NetworkTestResult;
  /** Every body of the test, save, route and release routes, in order. */
  tests: unknown[];
  saves: unknown[];
  routeChanges: { route: string; profile: string | null }[];
  releases: unknown[];
  /** Kinds that may go through a profile (`sourceKinds`). */
  sourceKinds: string[];
}

export const PASSED: NetworkTestResult = {
  ok: true,
  proxyOk: true,
  steps: [
    { step: "connect", ok: true, ms: 8, detail: "10.1.4.20:3128" },
    { step: "sign-in", ok: true, ms: 30, detail: null },
  ],
  reason: null,
  message: null,
  proxyCertSha256: null,
};

export function profileView(
  patch: Partial<NetworkProfileView> & { id: string },
): NetworkProfileView {
  return {
    name: patch.id,
    description: "",
    mode: "manual",
    proxyUrl: "",
    resolveByProxy: false,
    noProxy: [],
    username: "",
    hasPassword: false,
    passwordStale: false,
    caPem: "",
    proxyPinSha256: "",
    connectTimeoutSecs: 10,
    shared: "server",
    orgs: [],
    origin: "stored",
    locked: false,
    lockedBy: null,
    error: null,
    usage: { routes: [], datasources: 0, contactPoints: 0 },
    host: "",
    ...patch,
  };
}

const SERVICES = ["catalog", "updates", "acme", "ai", "alerting", "map", "backups", "oidc"];

function initial(): NetworkOverview {
  return {
    profiles: [
      profileView({
        id: "direct",
        name: "Direkt",
        mode: "direct",
        origin: "builtin",
        shared: "all",
      }),
      profileView({
        id: "standard",
        name: "Standard",
        origin: "builtin",
        proxyUrl: "https://proxy.shop.example:3128",
        host: "proxy.shop.example:3128",
        usage: { routes: SERVICES.filter((s) => s !== "oidc"), datasources: 0, contactPoints: 0 },
      }),
    ],
    routes: SERVICES.map(
      (route): NetworkRoute => ({
        route,
        profile: route === "oidc" ? "direct" : "standard",
        origin: "default",
        locked: false,
        lockedBy: null,
      }),
    ),
    services: SERVICES.map((key) => ({
      key,
      defaultProfile: key === "oidc" ? "direct" : "standard",
    })),
    system: null,
    sourceKinds: ["prometheus", "loki", "redis"],
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export function networkFake(): FakeArea<FakeNetworkState> {
  const state: FakeNetworkState = {
    overview: initial(),
    testResult: PASSED,
    tests: [],
    saves: [],
    routeChanges: [],
    releases: [],
    sourceKinds: ["prometheus", "loki", "redis"],
  };
  return {
    state,
    handle: (request: FakeRequest) => {
      if (
        request.method === "GET" &&
        /^\/api\/orgs\/[^/]+\/network\/profiles$/.test(request.route)
      ) {
        const orgId = decodeURIComponent(request.route.split("/")[3] ?? "");
        const profiles = state.overview.profiles
          .filter((p) => p.id === "direct" || p.shared === "all" || p.orgs.includes(orgId))
          .map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            mode: p.mode,
            host: p.host,
          }));
        return json(200, { profiles, alertingDefault: "standard", sourceKinds: state.sourceKinds });
      }
      return undefined;
    },
  };
}

export function handleNetworkRoute(
  state: FakeNetworkState,
  path: string,
  method: string,
  input: Record<string, unknown>,
): Response | undefined {
  const [route = ""] = path.split("?");
  if (!route.startsWith("/api/admin/network")) {
    return undefined;
  }
  if (route === "/api/admin/network" && method === "GET") {
    return json(200, state.overview);
  }
  if (route === "/api/admin/network/test" && method === "POST") {
    state.tests.push(input);
    return json(200, state.testResult);
  }
  if (route === "/api/admin/network/profiles" && method === "POST") {
    state.saves.push(input);
    const id = String(input.name ?? "neu")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-");
    const created = profileView({
      id,
      name: String(input.name ?? ""),
      proxyUrl: String(input.proxyUrl ?? ""),
      host: String(input.proxyUrl ?? "").replace(/^\w+:\/\//, ""),
    });
    state.overview.profiles.push(created);
    return json(201, created);
  }
  const profileMatch = /^\/api\/admin\/network\/profiles\/([^/]+)(\/release)?$/.exec(route);
  if (profileMatch !== null) {
    const id = decodeURIComponent(profileMatch[1] ?? "");
    const found = state.overview.profiles.find((p) => p.id === id);
    if (found === undefined) return json(404, { error: { code: "not_found", message: "" } });
    if (profileMatch[2] === "/release" && method === "PUT") {
      state.releases.push(input);
      found.shared = input.shared as NetworkProfileView["shared"];
      found.orgs = Array.isArray(input.orgs) ? (input.orgs as string[]) : [];
      return json(200, found);
    }
    if (method === "PUT") {
      state.saves.push(input);
      Object.assign(found, { name: input.name, proxyUrl: input.proxyUrl ?? found.proxyUrl });
      return json(200, found);
    }
    if (method === "DELETE") {
      state.overview.profiles = state.overview.profiles.filter((p) => p.id !== id);
      return new Response(null, { status: 204 });
    }
  }
  const routeMatch = /^\/api\/admin\/network\/routes\/([^/]+)$/.exec(route);
  if (routeMatch !== null) {
    const key = decodeURIComponent(routeMatch[1] ?? "");
    const current = state.overview.routes.find((r) => r.route === key);
    const service = state.overview.services.find((s) => s.key === key);
    const before = current?.profile ?? service?.defaultProfile ?? "standard";
    const stored = current?.origin === "stored";
    const profile = method === "DELETE" ? null : String(input.profile ?? "");
    state.routeChanges.push({ route: key, profile });
    const next: NetworkRoute = {
      route: key,
      profile: profile ?? service?.defaultProfile ?? "standard",
      origin: profile === null ? "default" : "stored",
      locked: false,
      lockedBy: null,
    };
    state.overview.routes = [...state.overview.routes.filter((r) => r.route !== key), next];
    return json(200, { route: next, previousProfile: before, previousStored: stored });
  }
  return undefined;
}
