import { type ParsedLocation, redirect } from "@tanstack/react-router";

/**
 * The addresses before the two places (board SettingsRedesign2, step 1): `/settings/<section>`,
 * `/account` and the administration's pages without a level. Each leads to its new address for
 * good, with the setting (`#key`) and the query kept, so bookmarks and links keep working.
 */

/** `/settings/<id>`: the section ids of sections.ts and where they live now. */
export const SETTINGS_ADDRESSES: Readonly<Record<string, string>> = {
  appearance: "/admin/server/appearance",
  general: "/admin/server/general",
  network: "/admin/server/network",
  outbound: "/admin/server/outbound",
  cors: "/admin/server/cors",
  security: "/admin/server/security",
  sharing: "/admin/server/sharing",
  signin: "/admin/server/signin",
  registration: "/admin/server/registration",
  email: "/admin/server/email",
  datasources: "/admin/server/datasources",
  map: "/admin/server/map",
  graph: "/admin/server/graph",
  plugins: "/admin/server/plugins",
  ai: "/admin/server/ai",
  alerting: "/admin/server/alerting",
  reports: "/admin/server/reports",
  storage: "/admin/server/storage",
  accountRules: "/admin/server/account-rules",
  quotas: "/admin/server/quotas",
  backups: "/admin/server/backups",
  updates: "/admin/server/updates",
  transfer: "/admin/server/transfer",
  about: "/admin/server/about",
  organization: "/admin/org/general",
  "org-sharing": "/admin/org/sharing",
  "org-ai": "/admin/org/ai",
  "org-alerting": "/admin/org/alerting",
  "org-reports": "/admin/org/reports",
  "org-graph": "/admin/org/graph",
  "org-plugins": "/admin/org/plugins",
  "org-apps": "/admin/org/apps",
  profile: "/account/profile",
  "account-security": "/account/security",
  shortcuts: "/account/shortcuts",
  "my-shares": "/account/shares",
};

/** The administration's pages of one organization, which had no level in their address. */
const ORG_PAGES = [
  "members",
  "teams",
  "roles",
  "service-accounts",
  "shares",
  "provisioning",
  "audit",
  "usage",
] as const;

/**
 * The new address of an earlier one, or undefined when the address is not an earlier one. The
 * settings index (`/settings`) depends on the person and is decided where it is opened.
 */
export function legacyAddress(pathname: string): string | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/$/, "") : pathname;
  const parts = path.split("/").slice(1);
  if (parts[0] === "settings" && parts.length >= 2) {
    const [, id = "", ...below] = parts;
    const target = SETTINGS_ADDRESSES[decodeURIComponent(id)];
    // A section that never existed: the settings' start decides, as for `/settings`.
    if (target === undefined) {
      return "/settings";
    }
    // One plugin, below its section (`/settings/plugins/<id>`).
    return below.length === 0 ? target : `${target}/${below.join("/")}`;
  }
  if (path === "/account") {
    return "/account/profile";
  }
  if (parts[0] !== "admin" || parts.length < 2) {
    return undefined;
  }
  const [, first = "", ...rest] = parts;
  if (first === "settings" && rest.length === 0) {
    return "/admin/org/general";
  }
  if (first === "server" && rest[0] === "settings" && rest.length === 1) {
    return "/admin/server/appearance";
  }
  if ((ORG_PAGES as readonly string[]).includes(first)) {
    return `/admin/org/${[first, ...rest].join("/")}`;
  }
  return undefined;
}

/**
 * For a route's `beforeLoad`: on to the new address with the hash and the query kept. The query
 * goes along as it came, since the pages below keep their own (`?tab=` of the organization detail).
 */
export function redirectLegacy(location: ParsedLocation): void {
  const target = legacyAddress(location.pathname);
  if (target === undefined) {
    return;
  }
  throw redirect({
    // A path without parameters: the router takes it as it is.
    to: target as "/",
    search: location.search as never,
    ...(location.hash === "" ? {} : { hash: location.hash }),
    replace: true,
  });
}
