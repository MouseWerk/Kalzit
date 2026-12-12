import type { MessageKey } from "../../i18n/i18n";
import type { OrgPermissions } from "../../org/useOrg";
import { findSection, type SettingsAccess } from "./sections";

/**
 * The two places of the settings (board SettingsRedesign2, frames 3 and 16, step 1): Konto for
 * the person (`/account/<section>`) and Verwaltung for the organization and the server
 * (`/admin/org/<section>`, `/admin/server/<section>`). Each entry is one section of the section
 * list, in the order and groups of the board (D2). The list only hides what a person may not
 * open; the server checks every request on its own.
 */

export type Level = "org" | "server" | "account";

/** How wide the content column is: 44rem for settings, 72rem for lists and tables (D10). */
export type ColumnWidth = "settings" | "list";

export interface FrameSection {
  level: Level;
  /** The section's segment of the address (`network` in `/admin/server/network`). */
  slug: string;
  /** The small heading of the group it is listed under; the account has no groups. */
  group?: MessageKey;
  label: MessageKey;
  /** The settings section (sections.ts) the page shows; absent for a page of its own. */
  settings?: string;
  width: ColumnWidth;
  /** Whether the section is listed for the person. */
  visible: (access: SettingsAccess) => boolean;
  /**
   * Whether the person may open its address, if more people may than see it listed ("Über
   * Kalzit", which everyone reads from the Help menu). Defaults to `visible`.
   */
  open?: (access: SettingsAccess) => boolean;
}

const serverAdmin = ({ permissions }: SettingsAccess) => permissions.isServerAdmin;

/** A permission in the current organization; never without one. */
const inOrg =
  (check: (permissions: OrgPermissions) => boolean) =>
  ({ permissions, orgId }: SettingsAccess) =>
    orgId !== undefined && check(permissions);

/** The rule of a settings section, so the list and the section page share it. */
function settingsVisible(id: string): (access: SettingsAccess) => boolean {
  const section = findSection(id);
  if (section === undefined) {
    throw new Error(`unknown settings section ${id}`);
  }
  return section.visible;
}

function settings(
  level: Level,
  slug: string,
  id: string,
  label: MessageKey,
  group: MessageKey | undefined,
  width: ColumnWidth = "settings",
): FrameSection {
  return {
    level,
    slug,
    ...(group === undefined ? {} : { group }),
    label,
    settings: id,
    width,
    visible: settingsVisible(id),
  };
}

const ORG_PEOPLE: MessageKey = "settings.frame.group.orgPeople";
const ORG_SETTINGS: MessageKey = "settings.frame.group.orgSettings";
const ORG_OPERATIONS: MessageKey = "settings.frame.group.operations";
const SERVER_PEOPLE: MessageKey = "settings.frame.group.people";
const SERVER_ACCESS: MessageKey = "settings.frame.group.access";
const SERVER_BASICS: MessageKey = "settings.frame.group.basics";
const SERVER_FEATURES: MessageKey = "settings.frame.group.features";
const SERVER_OPERATIONS: MessageKey = "settings.frame.group.operations";

export const FRAME_SECTIONS: readonly FrameSection[] = [
  // Verwaltung > Organisation: people and permissions, settings, operations.
  {
    level: "org",
    slug: "members",
    group: ORG_PEOPLE,
    label: "admin.members.title",
    width: "list",
    visible: inOrg((p) => p.has("users:read")),
  },
  {
    level: "org",
    slug: "teams",
    group: ORG_PEOPLE,
    label: "admin.teams.title",
    width: "list",
    visible: inOrg((p) => p.has("teams:read")),
  },
  {
    level: "org",
    slug: "roles",
    group: ORG_PEOPLE,
    label: "admin.roles.title",
    width: "list",
    visible: inOrg((p) => p.has("roles:read")),
  },
  {
    level: "org",
    slug: "service-accounts",
    group: ORG_PEOPLE,
    label: "admin.serviceAccounts.title",
    width: "list",
    visible: inOrg((p) => p.has("serviceaccounts:write")),
  },
  settings("org", "general", "organization", "settings.section.general.label", ORG_SETTINGS),
  settings("org", "sharing", "org-sharing", "settings.section.sharing.label", ORG_SETTINGS),
  settings("org", "alerting", "org-alerting", "settings.section.alerting.label", ORG_SETTINGS),
  settings("org", "reports", "org-reports", "settings.section.reports.label", ORG_SETTINGS),
  settings("org", "ai", "org-ai", "settings.section.ai.label", ORG_SETTINGS),
  settings("org", "graph", "org-graph", "settings.section.graph.label", ORG_SETTINGS),
  settings("org", "plugins", "org-plugins", "settings.section.plugins.label", ORG_SETTINGS, "list"),
  settings("org", "apps", "org-apps", "settings.section.orgApps.label", ORG_SETTINGS, "list"),
  {
    level: "org",
    slug: "shares",
    group: ORG_OPERATIONS,
    label: "admin.shares.title",
    width: "list",
    // The server lists everyone's links and snapshots for organization admins only.
    visible: inOrg((p) => p.has("org:write")),
  },
  {
    level: "org",
    slug: "provisioning",
    group: ORG_OPERATIONS,
    label: "admin.provisioning.title",
    width: "list",
    visible: inOrg((p) => p.has("provisioning:read")),
  },
  {
    level: "org",
    slug: "audit",
    group: ORG_OPERATIONS,
    label: "admin.audit.title",
    width: "list",
    visible: inOrg((p) => p.has("audit:read")),
  },
  {
    level: "org",
    slug: "usage",
    group: ORG_OPERATIONS,
    label: "usage.title",
    width: "list",
    // Server administrators find the same page under Server, where it covers every organization.
    visible: inOrg((p) => p.has("audit:read") && !p.isServerAdmin),
    open: ({ permissions, orgId }) =>
      permissions.isServerAdmin || (orgId !== undefined && permissions.has("audit:read")),
  },
  {
    // An organization's own export and import, for its admins without the server's: server
    // administrators have the same page under Server > Betrieb.
    level: "org",
    slug: "transfer",
    group: ORG_OPERATIONS,
    label: "settings.frame.transfer",
    settings: "transfer",
    width: "settings",
    visible: inOrg((p) => p.has("settings:write") && !p.isServerAdmin),
  },

  // Verwaltung > Server: people, access, basics, features, operations (D2).
  {
    level: "server",
    slug: "users",
    group: SERVER_PEOPLE,
    label: "admin.users.title",
    width: "list",
    visible: serverAdmin,
  },
  {
    level: "server",
    slug: "organizations",
    group: SERVER_PEOPLE,
    label: "admin.orgs.title",
    width: "list",
    visible: serverAdmin,
  },
  settings("server", "signin", "signin", "settings.section.signin.label", SERVER_ACCESS),
  settings(
    "server",
    "registration",
    "registration",
    "settings.section.registration.label",
    SERVER_ACCESS,
  ),
  settings("server", "security", "security", "settings.section.security.label", SERVER_ACCESS),
  settings(
    "server",
    "account-rules",
    "accountRules",
    "settings.section.accountRules.label",
    SERVER_ACCESS,
  ),
  settings("server", "general", "general", "settings.section.general.label", SERVER_BASICS),
  settings(
    "server",
    "appearance",
    "appearance",
    "settings.section.appearance.label",
    SERVER_BASICS,
  ),
  settings("server", "network", "network", "settings.section.network.label", SERVER_BASICS),
  settings("server", "outbound", "outbound", "settings.section.outbound.label", SERVER_BASICS),
  settings("server", "cors", "cors", "settings.section.cors.label", SERVER_BASICS),
  settings("server", "email", "email", "settings.section.email.label", SERVER_BASICS),
  settings(
    "server",
    "datasources",
    "datasources",
    "settings.section.datasources.label",
    SERVER_FEATURES,
  ),
  settings("server", "graph", "graph", "settings.section.graph.label", SERVER_FEATURES),
  settings("server", "map", "map", "settings.section.map.label", SERVER_FEATURES),
  settings("server", "sharing", "sharing", "settings.section.sharing.label", SERVER_FEATURES),
  settings("server", "alerting", "alerting", "settings.section.alerting.label", SERVER_FEATURES),
  settings("server", "reports", "reports", "settings.section.reports.label", SERVER_FEATURES),
  settings("server", "ai", "ai", "settings.section.ai.label", SERVER_FEATURES),
  settings(
    "server",
    "plugins",
    "plugins",
    "settings.section.plugins.label",
    SERVER_FEATURES,
    "list",
  ),
  settings("server", "storage", "storage", "settings.section.storage.label", SERVER_OPERATIONS),
  settings("server", "quotas", "quotas", "settings.section.quotas.label", SERVER_OPERATIONS),
  settings("server", "backups", "backups", "admin.updates.backups.title", SERVER_OPERATIONS),
  {
    // One page: the Updates page with the settings that have no cell there below it.
    level: "server",
    slug: "updates",
    group: SERVER_OPERATIONS,
    label: "admin.updates.title",
    settings: "updates",
    width: "list",
    visible: serverAdmin,
  },
  {
    level: "server",
    slug: "instances",
    group: SERVER_OPERATIONS,
    label: "admin.instances.title",
    width: "list",
    visible: serverAdmin,
  },
  {
    level: "server",
    slug: "audit",
    group: SERVER_OPERATIONS,
    label: "admin.audit.title",
    width: "list",
    visible: serverAdmin,
  },
  {
    level: "server",
    slug: "usage",
    group: SERVER_OPERATIONS,
    label: "usage.title",
    width: "list",
    visible: serverAdmin,
  },
  {
    level: "server",
    slug: "transfer",
    group: SERVER_OPERATIONS,
    label: "settings.frame.transfer",
    settings: "transfer",
    width: "settings",
    visible: serverAdmin,
    // Earlier links reach it from the organization's admins too; the page offers them their part.
    open: settingsVisible("transfer"),
  },
  {
    level: "server",
    slug: "about",
    group: SERVER_OPERATIONS,
    label: "settings.section.about.label",
    settings: "about",
    width: "settings",
    visible: serverAdmin,
    // Everyone may read it; it opens from the Help menu.
    open: () => true,
  },

  // Konto: for the person.
  settings("account", "profile", "profile", "settings.section.profile.label", undefined),
  settings(
    "account",
    "security",
    "account-security",
    "settings.section.accountSecurity.label",
    undefined,
  ),
  settings("account", "shortcuts", "shortcuts", "settings.section.shortcuts.label", undefined),
  settings("account", "shares", "my-shares", "settings.section.myShares.label", undefined, "list"),
];

/** The address of a section. */
export function framePath(section: Pick<FrameSection, "level" | "slug">): string {
  return section.level === "account"
    ? `/account/${section.slug}`
    : `/admin/${section.level}/${section.slug}`;
}

export function findFrameSection(level: Level, slug: string): FrameSection | undefined {
  return FRAME_SECTIONS.find((section) => section.level === level && section.slug === slug);
}

/** Whether the person may open the section's address. */
export function mayOpen(section: FrameSection, access: SettingsAccess): boolean {
  return (section.open ?? section.visible)(access);
}

/** The level and section an address belongs to, also for a page below a section. */
export function frameSectionAt(pathname: string): FrameSection | undefined {
  const parts = pathname.split("/");
  if (parts[1] === "account") {
    return findFrameSection("account", parts[2] ?? "");
  }
  if (parts[1] === "admin" && (parts[2] === "org" || parts[2] === "server")) {
    return findFrameSection(parts[2], parts[3] ?? "");
  }
  return undefined;
}

/** The level an address is on; undefined outside the two places or on `/admin` itself. */
export function levelAt(pathname: string): Level | undefined {
  const parts = pathname.split("/");
  if (parts[1] === "account") {
    return "account";
  }
  if (parts[1] === "admin" && (parts[2] === "org" || parts[2] === "server")) {
    return parts[2];
  }
  return undefined;
}

/** The sections of a level the person sees listed, in board order. */
export function visibleSections(level: Level, access: SettingsAccess): FrameSection[] {
  return FRAME_SECTIONS.filter((section) => section.level === level && section.visible(access));
}

/**
 * Where a settings section (sections.ts) lives for this person: the listed place first, so an
 * organization admin's export opens under Organisation and a server admin's under Server.
 */
export function settingsSectionPath(id: string, access: SettingsAccess): string | undefined {
  const places = FRAME_SECTIONS.filter((section) => section.settings === id);
  const place = places.find((section) => section.visible(access)) ?? places[0];
  return place === undefined ? undefined : framePath(place);
}
