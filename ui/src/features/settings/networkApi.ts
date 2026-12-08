/**
 * Outbound connections (docs/api/network.md, board Network086): the server's network profiles,
 * the route of each Kalzit service and the profiles an organization may pick. Profiles save once
 * after a passed test; routes and releases apply at once, with undo.
 */
import { expectShape, isRecord, request } from "../../api/client";
import type {
  NetworkOverview,
  NetworkProfileBody,
  NetworkProfileView,
  NetworkReleaseBody,
  NetworkRouteChange,
  NetworkTestResult,
  OrgNetworkProfiles,
} from "../../api/generated/shapes";

export type {
  NetworkMode,
  NetworkOverview,
  NetworkProfileBody,
  NetworkProfileView,
  NetworkRoute,
  NetworkShared,
  NetworkTestResult,
  NetworkTestStep,
  OrgNetworkProfile,
  OrgNetworkProfiles,
} from "../../api/generated/shapes";

/** The built-in profiles: "Direkt" is fixed, "Standard" holds the proxy of earlier versions. */
export const DIRECT = "direct";
export const STANDARD = "standard";

export const networkKey = ["admin", "network"] as const;
export const orgNetworkKey = (orgId: string) => ["orgs", orgId, "network", "profiles"] as const;

const isOverview = (value: unknown): value is NetworkOverview =>
  isRecord(value) && Array.isArray(value.profiles) && Array.isArray(value.routes);
const isProfile = (value: unknown): value is NetworkProfileView =>
  isRecord(value) && typeof value.id === "string" && isRecord(value.usage);
const isTest = (value: unknown): value is NetworkTestResult =>
  isRecord(value) && typeof value.ok === "boolean" && Array.isArray(value.steps);
const isRouteChange = (value: unknown): value is NetworkRouteChange =>
  isRecord(value) && isRecord(value.route) && typeof value.previousProfile === "string";
const isOrgProfiles = (value: unknown): value is OrgNetworkProfiles =>
  isRecord(value) && Array.isArray(value.profiles);

export async function getNetwork(): Promise<NetworkOverview> {
  return expectShape(await request("GET", "/api/admin/network"), isOverview, "network");
}

/** Tests the form's values; `id` names the stored profile whose password is used when none is typed. */
export async function testProfile(
  profile: NetworkProfileBody,
  id: string | undefined,
  target: string,
): Promise<NetworkTestResult> {
  const body = { profile, id, target: target.trim() === "" ? undefined : target.trim() };
  return expectShape(
    await request("POST", "/api/admin/network/test", body),
    isTest,
    "network test",
  );
}

export async function createProfile(profile: NetworkProfileBody): Promise<NetworkProfileView> {
  return expectShape(
    await request("POST", "/api/admin/network/profiles", profile),
    isProfile,
    "network profile",
  );
}

export async function updateProfile(
  id: string,
  profile: NetworkProfileBody,
): Promise<NetworkProfileView> {
  return expectShape(
    await request("PUT", `/api/admin/network/profiles/${encodeURIComponent(id)}`, profile),
    isProfile,
    "network profile",
  );
}

export async function deleteProfile(id: string): Promise<void> {
  await request("DELETE", `/api/admin/network/profiles/${encodeURIComponent(id)}`);
}

export async function releaseProfile(
  id: string,
  release: NetworkReleaseBody,
): Promise<NetworkProfileView> {
  return expectShape(
    await request("PUT", `/api/admin/network/profiles/${encodeURIComponent(id)}/release`, release),
    isProfile,
    "network profile",
  );
}

/** Routes a service through a profile; `null` gives the route back to its default. */
export async function setRoute(route: string, profile: string | null): Promise<NetworkRouteChange> {
  const path = `/api/admin/network/routes/${encodeURIComponent(route)}`;
  return expectShape(
    profile === null ? await request("DELETE", path) : await request("PUT", path, { profile }),
    isRouteChange,
    "network route",
  );
}

export async function getOrgProfiles(orgId: string): Promise<OrgNetworkProfiles> {
  return expectShape(
    await request("GET", `/api/orgs/${encodeURIComponent(orgId)}/network/profiles`),
    isOrgProfiles,
    "network profiles",
  );
}

/** The body of a profile as the form edits it. */
export interface ProfileDraft {
  name: string;
  description: string;
  mode: NetworkProfileBody["mode"];
  proxyUrl: string;
  resolveByProxy: boolean;
  /** One exception per line. */
  noProxy: string;
  username: string;
  /** A new password; empty keeps the stored one. */
  password: string;
  clearPassword: boolean;
  caPem: string;
  proxyPinSha256: string;
  connectTimeoutSecs: number;
}

export const EMPTY_DRAFT: ProfileDraft = {
  name: "",
  description: "",
  mode: "manual",
  proxyUrl: "",
  resolveByProxy: false,
  noProxy: "",
  username: "",
  password: "",
  clearPassword: false,
  caPem: "",
  proxyPinSha256: "",
  connectTimeoutSecs: 10,
};

export function draftOf(profile: NetworkProfileView): ProfileDraft {
  return {
    name: profile.name,
    description: profile.description,
    mode: profile.mode,
    proxyUrl: profile.proxyUrl,
    resolveByProxy: profile.resolveByProxy,
    noProxy: profile.noProxy.join("\n"),
    username: profile.username,
    password: "",
    clearPassword: false,
    caPem: profile.caPem,
    proxyPinSha256: profile.proxyPinSha256,
    connectTimeoutSecs: profile.connectTimeoutSecs,
  };
}

export function bodyOf(draft: ProfileDraft): NetworkProfileBody {
  const manual = draft.mode === "manual";
  const body: NetworkProfileBody = {
    name: draft.name.trim(),
    description: draft.description.trim(),
    mode: draft.mode,
    proxyUrl: manual ? draft.proxyUrl.trim() : "",
    resolveByProxy: manual && draft.resolveByProxy,
    noProxy: draft.noProxy
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== ""),
    username: manual ? draft.username.trim() : "",
    caPem: draft.caPem.trim(),
    proxyPinSha256: manual ? draft.proxyPinSha256.trim() : "",
    connectTimeoutSecs: draft.connectTimeoutSecs,
  };
  if (draft.password !== "") {
    body.password = draft.password;
  }
  if (draft.clearPassword) {
    body.clearPassword = true;
  }
  return body;
}

/**
 * The values a test covers (everything but name, description and exceptions): a save of a
 * changed connection needs a passed test of exactly these.
 */
export function connectionOf(draft: ProfileDraft): string {
  const body = bodyOf(draft);
  return JSON.stringify([
    body.mode,
    body.proxyUrl,
    body.resolveByProxy,
    body.username,
    draft.password,
    draft.clearPassword,
    body.caPem,
    body.proxyPinSha256,
    body.connectTimeoutSecs,
  ]);
}

/** The proxy's scheme, host and port without any sign-in, for lists. */
export function proxyHost(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return url;
  }
}
