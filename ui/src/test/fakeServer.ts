import { vi } from "vitest";
import type { Me } from "../api/auth";
import type { Permission, QueryResponse } from "../api/generated/shapes";
import { handleSsoRoute, ssoFake } from "../features/admin/sso/test/fakeSso";
import { handleAdminRoute } from "../features/admin/test/fakeAdmin";
import { serviceAccountsFake } from "../features/admin/test/fakeServiceAccounts";
import { aiChatFake } from "../features/ai/chat/test/fakeAiChat";
import { aiAdminFake, handleAiAdminRoute } from "../features/ai/test/fakeAiAdmin";
import { alertingFake } from "../features/alerting/test/fakeAlerting";
import { analysesFake } from "../features/analyses/test/fakeAnalyses";
import { dashboardFeaturesFake } from "../features/dashboards/test/fakeDashboardFeatures";
import { dashboardsFake } from "../features/dashboards/test/fakeDashboards";
import { datasourcesFake } from "../features/datasources/test/fakeDatasources";
import { streamLines } from "../features/datasources/test/streamLines";
import { exploreHistoryFake } from "../features/explore/test/fakeExploreHistory";
import { catalogFake, handleCatalogRoute } from "../features/plugins/test/fakeCatalog";
import { handlePluginAdminRoute, pluginsFake } from "../features/plugins/test/fakePlugins";
import { provisioningFake } from "../features/provisioning/test/fakeProvisioning";
import { reportsFake } from "../features/reports/test/fakeReports";
import {
  type FakeSecurity,
  fakeSecurityState,
  handleResetRoute,
  handleSecurityRoute,
} from "../features/security/test/fakeSecurity";
import { fake075, handle075Route } from "../features/settings/test/fake075";
import { acmeFake, handleAcmeRoute } from "../features/settings/test/fakeAcme";
import { handleMapRoute, mapFake } from "../features/settings/test/fakeMap";
import { handleNetworkRoute, networkFake } from "../features/settings/test/fakeNetwork";
import { handleSharingPublicRoute, sharingFake } from "../features/sharing/test/fakeSharing";
import { handleUsageAdminRoute, usageFake } from "../features/usage/test/fakeUsage";
import { shellFake } from "../shell/test/fakeShell";
import { handleMailRoute, mailFake } from "./fakeMail";

/**
 * An in-memory stand-in for the Kalzit server's auth routes, installed as the global fetch.
 * It follows the server contract (status codes, error envelope, cookie session) closely enough
 * for the UI's guards and forms; the real server is covered by its own tests and the e2e suite.
 */
export interface FakeServerOptions {
  setupNeeded?: boolean;
  signedIn?: boolean;
  user?: Me;
  password?: string;
  setupToken?: string;
  /** The code of the previous start, answered as expired. */
  previousSetupToken?: string;
  /** Where the setup page says the code is (`GET /api/setup`, while setup is needed). */
  codeHint?: "file" | "docker" | "fixed";
  /** The server's system family in `GET /api/setup`; left out, as by servers before 0.5.1. */
  setupOs?: "windows" | "linux";
  /** Permissions per role name; defaults follow the built-in roles in docs/ARCHITECTURE.md. */
  rolePermissions?: Record<string, string[]>;
  /** Whether tips show; off by default, so other tests never meet one. */
  tips?: boolean;
}

// A representative excerpt of the built-in roles, enough for what the UI decides on.
// Editors hold users:read so they can pick people to share with; that must not open the
// administration.
const ADMIN_PERMISSIONS: Permission[] = [
  "users:read",
  "users:write",
  "roles:read",
  "roles:write",
  "audit:read",
  "settings:read",
  "settings:write",
];
const READ_PERMISSIONS: Permission[] = [
  "dashboards:read",
  "folders:read",
  "analyses:read",
  "alerts:read",
];
const EDIT_PERMISSIONS: Permission[] = [
  "dashboards:write",
  "dashboards:delete",
  // Org-internal sharing is an editor right on the server (authz.rs).
  "dashboards:share",
  "folders:write",
  "analyses:write",
  "datasources:query",
  "datasources:read",
  "data:export",
  "alerts:write",
  "reports:read",
  "reports:write",
];
const DATA_ADMIN_PERMISSIONS: Permission[] = [
  "dashboards:public",
  "alerts:contacts",
  "datasources:write",
  "datasources:permissions",
  "folders:permissions",
];
export const BUILT_IN_ROLE_PERMISSIONS: Record<string, Permission[]> = {
  owner: [
    ...ADMIN_PERMISSIONS,
    ...READ_PERMISSIONS,
    ...EDIT_PERMISSIONS,
    ...DATA_ADMIN_PERMISSIONS,
    "org:delete",
  ],
  admin: [
    ...ADMIN_PERMISSIONS,
    ...READ_PERMISSIONS,
    ...EDIT_PERMISSIONS,
    ...DATA_ADMIN_PERMISSIONS,
  ],
  editor: [...READ_PERMISSIONS, ...EDIT_PERMISSIONS, "users:read"],
  viewer: READ_PERMISSIONS,
};

/**
 * What an area's fake routes see of a request. `permissions` are the caller's effective ones in
 * the organization of the path, empty when signed out or not a member.
 */
export interface FakeRequest {
  method: string;
  /** The path without the query string, which is in `search`. */
  route: string;
  search: URLSearchParams;
  body: Record<string, unknown>;
  permissions: ReadonlySet<string>;
}

/** An area's routes: answers a request it owns, or undefined to let the next area try. */
export interface FakeArea<State> {
  state: State;
  handle: (request: FakeRequest) => Response | undefined | Promise<Response | undefined>;
}

/**
 * The fake routes of the feature areas, one line per area (`features/<area>/test/fake*.ts`).
 * Each gets the states of all areas, so the panel query route can run data source queries.
 */
const AREA_FAKES = {
  // Before dashboards: they answer a dashboard's public links, snapshots and imports.
  sharing: sharingFake,
  provisioning: provisioningFake,
  aiChat: aiChatFake,
  // Before datasources: it answers a data source's /ai-access.
  aiAdmin: aiAdminFake,
  // Before datasources: it answers a data source's /alerting.
  alerting: alertingFake,
  reports: reportsFake,
  datasources: datasourcesFake,
  exploreHistory: exploreHistoryFake,
  analyses: analysesFake,
  // Before dashboards: it answers /dashboards/validate and the annotation routes.
  dashboardFeatures: dashboardFeaturesFake,
  dashboards: dashboardsFake,
  plugins: pluginsFake,
  pluginCatalog: catalogFake,
  shell: shellFake,
  acme: acmeFake,
  // Invitations and password links of an organization; the rest in handleMailRoute.
  mail: mailFake,
  usage: usageFake,
  // CORS, registration, backups and app plugins (0.7.5).
  server075: fake075,
  // Map images: Verwaltung > Karte and what a map asks (server routes only).
  map: mapFake,
  // Outbound connections: the admin routes below, the organization's profiles here.
  network: networkFake,
  sso: ssoFake,
  serviceAccounts: serviceAccountsFake,
};

export type FakeAreaStates = {
  [Name in keyof typeof AREA_FAKES]: ReturnType<(typeof AREA_FAKES)[Name]>["state"];
};

/** Stored preferences; `null` follows the defaults, as on the server (docs/api/shell.md). */
export interface FakePreferences {
  language: string | null;
  theme: string | null;
  /** The light and dark variant of the theme; absent or `null` follows the defaults. */
  themeLight?: string | null;
  themeDark?: string | null;
  timeZone: string | null;
  weekStart: string | null;
  /** `iso`, `de`, `en-GB` or `en-US`; absent or `null` follows the organization's default. */
  regionalFormat?: string | null;
  startDashboard: { orgId: string; dashboardId: string } | null;
  /** `false` once tips are turned off; `null` or `true` shows them. */
  showTips?: boolean | null;
  /** The tips already shown, oldest first. */
  seenTips?: string[];
  /** The server defaults (`appearance.*`); English here, so tests read English. */
  defaults: { language: string; theme: string; themeLight?: string; themeDark?: string };
}

export const TEST_USER: Me = {
  id: "u1",
  email: "ada@example.com",
  name: "Ada Lovelace",
  isServerAdmin: true,
  orgs: [{ id: "o1", name: "Analytical Engines", role: "owner" }],
};

export const TEST_PASSWORD = "correct horse battery";
export const TEST_SETUP_TOKEN = "setup-token-for-tests";

export interface FakeServer {
  /** `offline` makes every request fail the way fetch does when nothing answers. */
  state: {
    setupNeeded: boolean;
    signedIn: boolean;
    user: Me;
    offline: boolean;
    /** The stored preferences (`/api/me/preferences`), as the server keeps them. */
    preferences: FakePreferences;
    /** `GET /api/branding`, before and after sign-in (docs/api/settings-dashboards.md). */
    branding: Record<string, unknown>;
    /** `GET /api/orgs/{orgId}/appearance` for every organization. */
    appearance: Record<string, unknown>;
    /**
     * Organizations whose sign-in rules refuse the session, by id: every route of such an
     * organization answers `403` with the code (docs/api/access.md, "Organization sign-in rules").
     */
    gates: Record<string, string>;
  };
  calls: { method: string; path: string; body: unknown }[];
  /** Makes the next request to `path` (with `method`, if given) answer with this error. */
  failNext: (path: string, status: number, code: string, method?: string, field?: string) => void;
  /** Makes the next request to `path` a rate-limited answer that names the wait. */
  /** `reason`: the refusal's reason, such as `sign_in.address_locked`. */
  rateLimitNext: (path: string, seconds: number, reason?: string) => void;
  /** Holds the next request to `path` until the returned function is called. */
  holdNext: (path: string) => () => void;
  /** The state of every area's fake routes, for arranging data and checking what was stored. */
  areas: FakeAreaStates;
  /** The second factor of the signed-in account (features/security/test/fakeSecurity.ts). */
  security: FakeSecurity;
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function error(status: number, code: string, field?: string): Response {
  const message = `server message for ${code}`;
  return json(status, {
    error: field === undefined ? { code, message } : { code, message, field },
  });
}

export function installFakeServer(options: FakeServerOptions = {}): FakeServer {
  const password = options.password ?? TEST_PASSWORD;
  const setupToken = options.setupToken ?? TEST_SETUP_TOKEN;
  const failures = new Map<
    string,
    { status: number; code: string; method?: string | undefined; field?: string | undefined }
  >();
  const waits = new Map<string, { seconds: number; reason: string | undefined }>();
  const holds = new Map<string, Promise<void>>();
  const areaStates = {} as FakeAreaStates;
  const areas = Object.entries(AREA_FAKES).map(([name, create]) => {
    const area: FakeArea<unknown> = create(areaStates);
    (areaStates as Record<string, unknown>)[name] = area.state;
    return area;
  });
  const server: FakeServer = {
    areas: areaStates,
    security: fakeSecurityState(),
    state: {
      setupNeeded: options.setupNeeded ?? false,
      signedIn: options.signedIn ?? false,
      user: options.user ?? TEST_USER,
      offline: false,
      preferences: {
        // A user who already chose English, so signing in adopts nothing unless a test says so.
        language: "en",
        theme: null,
        timeZone: null,
        weekStart: null,
        startDashboard: null,
        // Tips seen already, so screens show no tip unless a test asks for one.
        showTips: options.tips === true ? null : false,
        seenTips: [],
        defaults: { language: "en", theme: "system", themeLight: "light", themeDark: "dark" },
      },
      branding: {
        productName: "Kalzit",
        logo: null,
        signIn: {
          welcome: "",
          notice: "",
          organization: "",
          serverName: "",
          productLine: true,
          backdrop: true,
          maxFailures: 10,
          lockMinutes: 15,
        },
        defaultTheme: "system",
        defaultThemeLight: "light",
        defaultThemeDark: "dark",
        accent: "copper",
        density: "balanced",
        fontSize: 14,
        handbook: true,
      },
      appearance: {
        accent: "copper",
        density: "balanced",
        fontSize: 14,
        startPage: "home",
        timeZone: "browser",
        weekStart: "monday",
        regionalFormat: "browser",
      },
      gates: {},
    },
    calls: [],
    failNext: (path, status, code, method, field) =>
      failures.set(path, { status, code, method, field }),
    rateLimitNext: (path, seconds, reason) => waits.set(path, { seconds, reason }),
    holdNext: (path) => {
      let release = () => {};
      holds.set(
        path,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => release();
    },
  };

  /** Dashes, spaces and case do not matter, as on the server. */
  const normalize = (code: unknown) =>
    String(code ?? "")
      .replace(/[^0-9a-z]/gi, "")
      .toLowerCase();
  function checkCode(token: unknown): Response | null {
    if (normalize(token) === normalize(setupToken)) {
      return null;
    }
    if (
      options.previousSetupToken !== undefined &&
      normalize(token) === normalize(options.previousSetupToken)
    ) {
      return error(403, "setup_token_expired");
    }
    return error(403, "invalid_setup_token");
  }

  function permissionsOf(role: string): string[] {
    const roles = options.rolePermissions ?? BUILT_IN_ROLE_PERMISSIONS;
    return roles[role] ?? [];
  }

  /** The preferences route: patch semantics and the documented checks. */
  function preferences(method: string, input: Record<string, unknown>): Response {
    const stored = server.state.preferences;
    if (method === "PATCH") {
      const allowed: Record<string, readonly string[] | null> = {
        language: ["de", "en"],
        theme: ["system", "light", "dark", "contrast"],
        themeLight: ["light", "paper", "calcite"],
        themeDark: ["dark", "graphite", "night"],
        weekStart: ["monday", "sunday", "saturday"],
        regionalFormat: ["iso", "de", "en-GB", "en-US"],
        timeZone: null,
        startDashboard: null,
        showTips: null,
        seenTips: null,
      };
      for (const [key, value] of Object.entries(input)) {
        if (!(key in allowed)) {
          return error(422, "validation", key);
        }
        const options = allowed[key];
        if (value !== null && options != null && !options.includes(String(value))) {
          return error(422, "validation", key);
        }
        if (
          key === "timeZone" &&
          value !== null &&
          !/^[A-Za-z][\w+-]*(\/[\w+-]+){0,2}$/.test(String(value))
        ) {
          return error(422, "validation", key);
        }
      }
      const start = input.startDashboard as
        | { orgId?: string; dashboardId?: string }
        | null
        | undefined;
      if (start != null) {
        const found = areaStates.dashboards.dashboards.find(
          (d) => d.id === start.dashboardId && d.deletedAt === null,
        );
        if (found === undefined || !server.state.user.orgs.some((o) => o.id === start.orgId)) {
          return error(422, "validation", "startDashboard");
        }
      }
      if (
        input.showTips !== undefined &&
        input.showTips !== null &&
        typeof input.showTips !== "boolean"
      ) {
        return error(422, "validation", "showTips");
      }
      const seen = input.seenTips;
      if (
        seen !== undefined &&
        seen !== null &&
        (!Array.isArray(seen) || seen.some((id) => !/^[a-z][a-z0-9._-]{0,63}$/.test(String(id))))
      ) {
        return error(422, "validation", "seenTips");
      }
      const { seenTips, ...rest } = input;
      Object.assign(stored, rest);
      if (seenTips === null) {
        stored.seenTips = [];
      } else if (Array.isArray(seenTips)) {
        const seen = stored.seenTips ?? [];
        for (const id of seenTips as string[]) {
          if (!seen.includes(id)) seen.push(id);
        }
        stored.seenTips = seen;
      }
    }
    const start = stored.startDashboard;
    const dashboard =
      start === null
        ? undefined
        : areaStates.dashboards.dashboards.find(
            (d) => d.id === start.dashboardId && d.deletedAt === null,
          );
    return json(200, {
      ...stored,
      themeLight: stored.themeLight ?? null,
      themeDark: stored.themeDark ?? null,
      regionalFormat: stored.regionalFormat ?? null,
      showTips: stored.showTips !== false,
      seenTips: [...(stored.seenTips ?? [])],
      startDashboard:
        start === null || dashboard === undefined
          ? null
          : { ...start, title: dashboard.versions.at(-1)?.model.title ?? "" },
    });
  }

  async function handle(path: string, method: string, body: unknown): Promise<Response> {
    const hold = holds.get(path);
    if (hold !== undefined) {
      holds.delete(path);
      await hold;
    }
    const wait = waits.get(path);
    if (wait !== undefined) {
      waits.delete(path);
      return new Response(
        JSON.stringify({
          error: {
            code: "rate_limited",
            message: "too many attempts",
            retryAfterSecs: wait.seconds,
            ...(wait.reason === undefined ? {} : { reason: wait.reason }),
          },
        }),
        {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": String(wait.seconds) },
        },
      );
    }
    const failure = failures.get(path);
    if (failure !== undefined && (failure.method === undefined || failure.method === method)) {
      failures.delete(path);
      return error(failure.status, failure.code, failure.field);
    }
    const { state } = server;
    const input = (body ?? {}) as Record<string, unknown>;
    // Signing in (with a password, the local sign-in, through providers) and the sign-in
    // administration (docs/api/sso.md).
    // A second factor, or one that must be set up: the second step comes first.
    if (
      path === "/api/auth/login" &&
      method === "POST" &&
      input.email === state.user.email &&
      input.password === password
    ) {
      const sf = server.security;
      if (sf.totp || sf.passkeys.length > 0 || sf.required !== null) {
        sf.pending = true;
        const answer = await handle("/api/auth/second-factor", "GET", undefined);
        return json(200, { secondFactor: await answer.json() });
      }
    }
    const sso = handleSsoRoute(areaStates.sso, server, path, method, input, password);
    if (sso !== undefined) {
      return sso;
    }

    if (path === "/api/setup" && method === "GET") {
      return json(
        200,
        state.setupNeeded
          ? { needed: true, codeHint: options.codeHint ?? "file", os: options.setupOs }
          : { needed: false },
      );
    }
    if (path === "/api/setup/check" && method === "POST") {
      if (!state.setupNeeded) {
        return error(409, "setup_done");
      }
      const answer = checkCode(input.token);
      return answer ?? json(200, { valid: true });
    }
    if (path === "/api/setup" && method === "POST") {
      if (!state.setupNeeded) {
        return error(409, "setup_done");
      }
      const refused = checkCode(input.token);
      if (refused !== null) {
        return refused;
      }
      if (typeof input.password !== "string" || Array.from(input.password).length < 12) {
        return error(400, "validation");
      }
      state.setupNeeded = false;
      state.signedIn = true;
      state.user = {
        ...state.user,
        name: String(input.name),
        email: String(input.email),
        orgs: [{ id: "o1", name: String(input.orgName), role: "owner" }],
      };
      return json(200, state.user);
    }
    const security = handleSecurityRoute(server.security, path, method, input, {
      user: state.user,
      signedIn: state.signedIn,
      signIn: () => {
        state.signedIn = true;
      },
    });
    if (security !== undefined) {
      return security;
    }
    const reset = state.signedIn
      ? handleResetRoute(server.security, path, method, body)
      : undefined;
    if (reset !== undefined) {
      return reset;
    }
    if (
      (path === "/api/auth/logout" || path === "/api/auth/logout?forgetBrowser=true") &&
      method === "POST"
    ) {
      state.signedIn = false;
      return new Response(null, { status: 204 });
    }
    if (path === "/api/me/preferences" && (method === "GET" || method === "PATCH")) {
      if (!state.signedIn) {
        return error(401, "unauthenticated");
      }
      return preferences(method, input);
    }
    if (path === "/api/branding" && method === "GET") {
      return json(200, state.branding);
    }
    if (path === "/api/about" && method === "GET") {
      if (!state.signedIn) {
        return error(401, "unauthenticated");
      }
      // Server administrators get the build details too (docs/api/shell.md, "About").
      const everyone = { version: "0.1.0", buildDate: "2026-10-25" };
      return json(
        200,
        state.user.isServerAdmin
          ? {
              ...everyone,
              commit: "a1b2c3d4e",
              platform: "linux",
              arch: "x64",
              database: "sqlite",
              configWarnings: ["config.database_password_in_file", "config.unknown_to_this_ui"],
            }
          : everyone,
      );
    }
    // The list the build writes into the bundle (ui/scripts/licenses.mjs).
    if (path === "/third-party-licenses.json" && method === "GET") {
      return json(200, [
        { name: "axum", version: "0.8.9", license: "MIT", source: "rust" },
        { name: "sqlx", version: "0.9.0", license: "MIT OR Apache-2.0", source: "rust" },
        { name: "react", version: "19.3.1", license: "MIT", source: "npm" },
      ]);
    }
    if (path.startsWith("/api/admin/branding/logo") && state.signedIn && state.user.isServerAdmin) {
      // The logo and the one before it, which undo swaps back (docs/api/settings-dashboards.md).
      const current = state.branding.logo ?? null;
      if (path === "/api/admin/branding/logo" && method === "PUT") {
        const logo = {
          contentType: String(input.contentType),
          sha256: `sha${server.calls.length}`,
        };
        Object.assign(state, { previousLogo: current });
        state.branding.logo = logo;
        return json(200, logo);
      }
      if (path === "/api/admin/branding/logo" && method === "DELETE") {
        if (current === null) {
          return error(404, "not_found");
        }
        Object.assign(state, { previousLogo: current });
        state.branding.logo = null;
        return new Response(null, { status: 204 });
      }
      if (path === "/api/admin/branding/logo/restore" && method === "POST") {
        const previous = (state as { previousLogo?: unknown }).previousLogo ?? null;
        Object.assign(state, { previousLogo: current });
        state.branding.logo = previous;
        return json(200, previous);
      }
    }
    if (path === "/api/me" && method === "GET") {
      return state.signedIn ? json(200, state.user) : error(401, "unauthenticated");
    }
    const orgPath = /^\/api\/orgs\/([^/]+)$/.exec(path);
    if (orgPath !== null && method === "GET") {
      if (!state.signedIn) {
        return error(401, "unauthenticated");
      }
      // Not a member answers not_found, as the server does, so ids cannot be probed.
      const membership = state.user.orgs.find(
        (org) => org.id === decodeURIComponent(orgPath[1] ?? ""),
      );
      if (membership === undefined) {
        return error(404, "not_found");
      }
      const gate = state.gates[membership.id];
      if (gate !== undefined) {
        return error(403, gate);
      }
      return json(200, { ...membership, permissions: permissionsOf(membership.role) });
    }
    if (path.startsWith("/api/orgs/")) {
      if (!state.signedIn) {
        return error(401, "unauthenticated");
      }
      const [route = "", query = ""] = path.split("?");
      const membership = state.user.orgs.find(
        (org) => org.id === decodeURIComponent(route.split("/")[3] ?? ""),
      );
      if (membership === undefined) {
        return error(404, "not_found");
      }
      const gate = state.gates[membership.id];
      if (gate !== undefined) {
        return error(403, gate);
      }
      if (route.endsWith("/appearance") && route.split("/").length === 5 && method === "GET") {
        return json(200, state.appearance);
      }
      // A graph read as a stream (board Graph087) answers what the plain query route answers,
      // line by line: the fakes keep one query route each.
      if (route.endsWith("/query/stream") && method === "POST") {
        const plain = await handle(path.replace("/query/stream", "/query"), method, body);
        if (!plain.ok) return plain;
        return new Response(streamLines((await plain.json()) as QueryResponse), {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      const request: FakeRequest = {
        method,
        route,
        search: new URLSearchParams(query),
        body: input,
        permissions: new Set(permissionsOf(membership.role)),
      };
      for (const area of areas) {
        const response = await area.handle(request);
        if (response !== undefined) {
          return response;
        }
      }
    }
    return (
      handle075Route(areaStates.server075, path, method, input) ??
      handleMapRoute(areaStates.map, path, method, input) ??
      handleNetworkRoute(areaStates.network, path, method, input) ??
      handleSharingPublicRoute(areaStates.sharing, path.split("?")[0] ?? path, method, input) ??
      handleCatalogRoute(areaStates.pluginCatalog, path, method, input) ??
      handleAcmeRoute(areaStates.acme, path, method, input) ??
      handleMailRoute(areaStates.mail, server, path, method, input) ??
      handlePluginAdminRoute(areaStates.plugins, path, method, input) ??
      handleAiAdminRoute(areaStates.aiAdmin, server, path, method, input) ??
      handleUsageAdminRoute(areaStates.usage, server, path, method) ??
      handleAdminRoute(server, path, method, body) ??
      error(404, "not_found")
    );
  }

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      server.calls.push({ method, path, body });
      if (server.state.offline) {
        throw new TypeError("Failed to fetch");
      }
      return handle(path, method, body);
    }),
  );
  return server;
}
