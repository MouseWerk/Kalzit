import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { forgetDrafts } from "../features/dashboards/draftStore";
import { withBase } from "../lib/basePath";
import { resetLiveClients } from "../live/client";
import { forgetPrimed } from "../shell/primedOrgs";
import { endSession, expectShape, isApiError, isRecord, request } from "./client";

export const ORG_ROLES = ["owner", "admin", "editor", "viewer"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export interface OrgMembership {
  id: string;
  name: string;
  /** One of the fixed roles, or a custom role's id. */
  role: OrgRole | (string & {});
  /** The role's display name: a custom role's name, a built-in role's key. */
  roleName?: string | undefined;
  /**
   * Opened through server-admin reach, without a membership (docs/api/access.md, "Server admins
   * in every organization"); set by the UI, never by the server's list of memberships.
   */
  viaServerAdmin?: boolean | undefined;
}

/** An organization a server admin opened lately through their reach, without a membership. */
export interface RecentServerAdminOrg {
  id: string;
  name: string;
  openedAt: number;
}

export interface Me {
  id: string;
  email: string;
  name: string;
  isServerAdmin: boolean;
  /**
   * False for an account made from an invitation link an admin passed on, until its owner
   * confirms the address by mail (docs/api/mail.md, "Email confirmation").
   */
  emailConfirmed?: boolean;
  orgs: OrgMembership[];
  /** For server admins: the organizations opened lately without a membership, newest first. */
  serverAdminOrgs?: RecentServerAdminOrg[] | undefined;
}

/** Where the setup code can be found on this server; sent only while setup is needed. */
export type SetupCodeHint = "file" | "docker" | "fixed";

/** The server's system family, sent only while setup is needed; never a path. */
export type ServerOs = "windows" | "linux";

export interface SetupStatus {
  needed: boolean;
  codeHint?: SetupCodeHint | undefined;
  os?: ServerOs | undefined;
}

export interface SetupInput {
  token: string;
  orgName: string;
  name: string;
  email: string;
  password: string;
  /** Defaults for everyone: the server's language and theme, the organization's time zone. */
  language?: string;
  theme?: string;
  timeZone?: string;
}

export interface LoginInput {
  email: string;
  password: string;
  /** "This is not my browser": the browser is not remembered as a device of the account. */
  forgetBrowser?: boolean;
}

function isOrgMembership(value: unknown): value is OrgMembership {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    // Any string: an unknown (custom) role must not make the whole user unreadable.
    typeof value.role === "string"
  );
}

export function isMe(value: unknown): value is Me {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.email === "string" &&
    typeof value.name === "string" &&
    typeof value.isServerAdmin === "boolean" &&
    Array.isArray(value.orgs) &&
    value.orgs.every(isOrgMembership)
  );
}

const CODE_HINTS: readonly string[] = ["file", "docker", "fixed"];
const SERVER_OS: readonly string[] = ["windows", "linux"];

function isSetupStatus(value: unknown): value is SetupStatus {
  return (
    isRecord(value) &&
    typeof value.needed === "boolean" &&
    (value.codeHint === undefined ||
      (typeof value.codeHint === "string" && CODE_HINTS.includes(value.codeHint))) &&
    (value.os === undefined || (typeof value.os === "string" && SERVER_OS.includes(value.os)))
  );
}

export async function fetchSetupStatus(): Promise<SetupStatus> {
  return expectShape(
    await request("GET", "/api/setup", undefined, { sessionless: true }),
    isSetupStatus,
    "setup status",
  );
}

/** Checks the setup code on its own; resolves when it is the current one. */
export async function checkSetupCode(token: string): Promise<void> {
  await request("POST", "/api/setup/check", { token });
}

/**
 * Completes setup. When the server requires a second factor (set in its environment or
 * kalzit.toml), the first owner sets one up first: the answer is then the second step's prompt.
 */
export async function completeSetup(input: SetupInput): Promise<Me | { secondFactor: unknown }> {
  const body = await request("POST", "/api/setup", input);
  if (isRecord(body) && "secondFactor" in body) {
    return { secondFactor: body.secondFactor };
  }
  return expectShape(body, isMe, "setup");
}

/**
 * Signs in. With a second factor the password opens no session yet: the answer is the second
 * step's prompt (`secondFactor`, checked by features/security), and the session follows it.
 */
export async function login(input: LoginInput): Promise<Me | { secondFactor: unknown }> {
  const body = await request("POST", "/api/auth/login", input);
  if (isRecord(body) && "secondFactor" in body) {
    return { secondFactor: body.secondFactor };
  }
  return expectShape(body, isMe, "login");
}

/**
 * The fixed sign-in of `/anmelden/lokal` (docs/api/sso.md): the same body and answers as
 * `login`; with password sign-in off only the break-glass admin gets in.
 */
export async function loginLocal(input: LoginInput): Promise<Me | { secondFactor: unknown }> {
  const body = await request("POST", "/api/auth/login/local", input);
  if (isRecord(body) && "secondFactor" in body) {
    return { secondFactor: body.secondFactor };
  }
  return expectShape(body, isMe, "login");
}

/**
 * Starts a sign-in with a passkey alone (docs/api/access.md, "Passkey sign-in"): the options of
 * the browser's dialog, for any account. The server keeps the dialog for five minutes in a cookie
 * of its own; a new start replaces it.
 */
export async function passkeySignInOptions(signal?: AbortSignal): Promise<unknown> {
  return request("POST", "/api/auth/passkey/options", {}, signal === undefined ? {} : { signal });
}

/** The browser's answer to `passkeySignInOptions`: a session, as after a password and its factor. */
export async function passkeySignIn(input: {
  credential: unknown;
  forgetBrowser?: boolean;
}): Promise<Me> {
  return expectShape(await request("POST", "/api/auth/passkey", input), isMe, "passkey sign-in");
}

/** Where the password form stands on the sign-in page while providers are set up. */
export type PasswordForm = "expanded" | "collapsed" | "hidden";

/** One button of the sign-in page: "Sign in with <name>". */
export interface SignInProvider {
  slug: string;
  name: string;
  kind: string;
}

/** `GET /api/auth/providers`: the enabled identity providers in their order. */
export interface SignInProviders {
  providers: SignInProvider[];
  passwordForm: PasswordForm;
  /** False when the server turned password sign-in off. */
  localSignIn: boolean;
  /**
   * Whether a passkey alone signs in here ("Mit Passkey anmelden" and the suggestion in the
   * address field); absent from servers before 0.8.2.
   */
  passkeySignIn?: boolean;
}

const PASSWORD_FORMS: readonly string[] = ["expanded", "collapsed", "hidden"];

function isSignInProviders(value: unknown): value is SignInProviders {
  return (
    isRecord(value) &&
    Array.isArray(value.providers) &&
    value.providers.every(
      (provider) =>
        isRecord(provider) &&
        typeof provider.slug === "string" &&
        typeof provider.name === "string" &&
        typeof provider.kind === "string",
    ) &&
    typeof value.passwordForm === "string" &&
    PASSWORD_FORMS.includes(value.passwordForm) &&
    typeof value.localSignIn === "boolean" &&
    (value.passkeySignIn === undefined || typeof value.passkeySignIn === "boolean")
  );
}

export async function fetchSignInProviders(): Promise<SignInProviders> {
  return expectShape(
    await request("GET", "/api/auth/providers", undefined, { sessionless: true }),
    isSignInProviders,
    "sign-in providers",
  );
}

export const signInProvidersQuery = queryOptions({
  queryKey: ["signInProviders"],
  queryFn: fetchSignInProviders,
  staleTime: 60_000,
});

/** The address that starts a sign-in through a provider; the browser navigates there. */
export function ssoStartUrl(slug: string, returnTo: string): string {
  return withBase(
    `/api/auth/sso/${encodeURIComponent(slug)}/start?returnTo=${encodeURIComponent(returnTo)}`,
  );
}

/**
 * Signs out; with `forgetBrowser` the browser is no longer a known device of the account. The
 * session ends here first (`endSession`): every other request of it is cancelled and none is sent
 * until it is over, so nothing comes back as a 401 of the session that ended. `then` runs once the
 * server answered, before requests go out again: leaving the signed-in pages and dropping their
 * data belong there.
 */
export async function logout(forgetBrowser = false, then?: () => unknown): Promise<void> {
  await endSession(
    () =>
      request(
        "POST",
        forgetBrowser ? "/api/auth/logout?forgetBrowser=true" : "/api/auth/logout",
        undefined,
        { sessionless: true },
      ),
    then,
  );
}

/** The signed-in user, or null when there is no valid session. */
export async function fetchMe(): Promise<Me | null> {
  try {
    // Sessionless: the sign-in page asks it while a session ends, and a 401 only means "none".
    return expectShape(
      await request("GET", "/api/me", undefined, { sessionless: true }),
      isMe,
      "me",
    );
  } catch (error) {
    if (isApiError(error, "unauthenticated")) {
      return null;
    }
    throw error;
  }
}

export const setupStatusQuery = queryOptions({
  queryKey: ["setup"],
  queryFn: fetchSetupStatus,
  // Setup happens once per installation; the UI updates the cache itself after it completes.
  staleTime: Number.POSITIVE_INFINITY,
});

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: fetchMe,
  staleTime: 60_000,
});

/**
 * Drops everything cached for the account that was signed in (preferences, organizations, data),
 * keeping only the session itself and the setup status: after a session ends, or when another
 * account signs in, nothing of the previous one may answer for the new one.
 */
export function forgetAccountData(queryClient: QueryClient): void {
  const keep = new Set<unknown>([meQuery.queryKey[0], setupStatusQuery.queryKey[0]]);
  queryClient.removeQueries({ predicate: (query) => !keep.has(query.queryKey[0]) });
  // Unsaved dashboard drafts kept in this tab belong to the account that made them.
  forgetDrafts();
  // The next sign-in loads the sidebar's data before its first frame again.
  forgetPrimed();
  // Live connections ran with the session that ended.
  resetLiveClients();
}
