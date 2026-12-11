import { createRoute, lazyRouteComponent, redirect } from "@tanstack/react-router";
import { appRoute } from "../../app/baseRoutes";
import { redirectLegacy } from "../settings/legacy";

// Verwaltung (board SettingsRedesign2, step 1): the organization's sections under `/admin/org`,
// the server's under `/admin/server`, in the frame of features/settings. The settings sections
// share one route per level (`$section`); the pages of their own load on first use, so people
// who never open them do not download them. The addresses without a level lead to the new ones.

const adminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin",
  component: lazyRouteComponent(() => import("../settings/SettingsLayout"), "AdminFrame"),
});

/** `/admin`, `/admin/org` and `/admin/server`: the section used last, else the first. */
const startRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/",
  component: lazyRouteComponent(() => import("../settings/SettingsLayout"), "AdminStart"),
});

const orgStartRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org",
  component: lazyRouteComponent(() => import("../settings/SettingsLayout"), "AdminStart"),
});

const serverStartRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server",
  component: lazyRouteComponent(() => import("../settings/SettingsLayout"), "AdminStart"),
});

const orgSectionRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/$section",
  component: lazyRouteComponent(() => import("../settings/SectionPage"), "SectionPage"),
});

const serverSectionRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/$section",
  component: lazyRouteComponent(() => import("../settings/SectionPage"), "SectionPage"),
});

const membersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/members",
  component: lazyRouteComponent(() => import("./org/MembersPage"), "MembersPage"),
});

const teamsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/teams",
  component: lazyRouteComponent(() => import("./org/TeamsPage"), "TeamsPage"),
});

const teamRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/teams/$teamId",
  component: lazyRouteComponent(() => import("./org/TeamPage"), "TeamRoutePage"),
});

const rolesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/roles",
  component: lazyRouteComponent(() => import("./org/RolesPage"), "RolesPage"),
});

const roleRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/roles/$roleId",
  component: lazyRouteComponent(() => import("./org/RoleEditorPage"), "RoleRoutePage"),
});

const serviceAccountsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/service-accounts",
  // The token's date field and the audit texts load with the server sections' catalog.
  component: lazyRouteComponent(() => import("./org/ServiceAccountsPage"), "ServiceAccountsPage"),
});

// Public links and snapshots of the organization (features/sharing).
const sharesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/shares",
  component: lazyRouteComponent(() => import("../sharing/SharesPage"), "SharesPage"),
});

// What the organization's provisioning sets manage (features/provisioning).
const provisioningRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/provisioning",
  component: lazyRouteComponent(
    () => import("../provisioning/ProvisioningPage"),
    "ProvisioningPage",
  ),
});

const auditRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/audit",
  component: lazyRouteComponent(() => import("./org/AuditPage"), "AuditPage"),
});

// Usage insights (features/usage): the organization's for its admins, and under Server every
// organization's for server administrators.
const usageRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/org/usage",
  component: lazyRouteComponent(() => import("../usage/UsagePage"), "UsagePage"),
});

const serverUsageRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/usage",
  component: lazyRouteComponent(() => import("../usage/UsagePage"), "UsagePage"),
});

const usersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/users",
  component: lazyRouteComponent(() => import("./server/UsersPage"), "UsersPage"),
});

const userRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/users/$userId",
  component: lazyRouteComponent(() => import("./server/UserPage"), "UserRoutePage"),
});

const orgsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/organizations",
  component: lazyRouteComponent(() => import("./server/OrgsPage"), "OrgsPage"),
});

// One organization for server admins (RG-2): `tab` picks one of its seven tabs. The page imports
// only the type and labels each tab, so this list stays out of its lazy chunk.
const ORG_TAB_KEYS = [
  "overview",
  "members",
  "teams",
  "roles",
  "settings",
  "quotas",
  "audit",
] as const;
export type OrgTabKey = (typeof ORG_TAB_KEYS)[number];

const orgRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/organizations/$orgId",
  validateSearch: (search: Record<string, unknown>): { tab?: OrgTabKey } => {
    const tab = ORG_TAB_KEYS.find((key) => key === search.tab);
    return tab === undefined || tab === "overview" ? {} : { tab };
  },
  component: lazyRouteComponent(() => import("./server/OrgPage"), "OrgRoutePage"),
});

// The team and role pages of the organization detail's tabs; their lists lead back to the tab.
const orgTeamsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/organizations/$orgId/teams",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/admin/server/organizations/$orgId",
      params,
      search: { tab: "teams" },
      replace: true,
    });
  },
});

const orgTeamRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/organizations/$orgId/teams/$teamId",
  component: lazyRouteComponent(() => import("./server/OrgPage"), "OrgTeamRoutePage"),
});

const orgRolesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/organizations/$orgId/roles",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/admin/server/organizations/$orgId",
      params,
      search: { tab: "roles" },
      replace: true,
    });
  },
});

const orgRoleRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/organizations/$orgId/roles/$roleId",
  component: lazyRouteComponent(() => import("./server/OrgPage"), "OrgRoleRoutePage"),
});

// One page, with the update settings that have no cell in its status strip below it.
const updatesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/updates",
  component: lazyRouteComponent(() => import("../settings/SectionPage"), "UpdatesSectionPage"),
});

const instancesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/instances",
  component: lazyRouteComponent(() => import("./server/InstancesPage"), "InstancesPage"),
});

const serverAuditRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/audit",
  // The action or area to filter by first (`plugins.` from the plugins page).
  validateSearch: (search: Record<string, unknown>): { action?: string } =>
    typeof search.action === "string" && search.action !== "" ? { action: search.action } : {},
  component: lazyRouteComponent(() => import("./server/ServerAuditPage"), "ServerAuditPage"),
});

// One plugin, below its section (Verwaltung > Server > Plugins > the plugin).
const pluginRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/plugins/$pluginId",
  component: lazyRouteComponent(() => import("../plugins/PluginPage"), "PluginRoutePage"),
});

// The addresses without a level, from before the two places: on to the new ones (legacy.ts).
const legacyMembersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/members",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyTeamsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/teams",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyTeamRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/teams/$teamId",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyRolesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/roles",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyRoleRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/roles/$roleId",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyServiceAccountsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/service-accounts",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacySharesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/shares",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyProvisioningRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/provisioning",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyAuditRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/audit",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyUsageRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/usage",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyOrgSettingsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/settings",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

const legacyServerSettingsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/settings",
  beforeLoad: ({ location }) => redirectLegacy(location),
});

// Members and Teams to read, outside the administration (board Access084, D6): for editors and
// viewers. Who manages them is sent on to the administration's pages.
const membersReadRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/members",
  component: lazyRouteComponent(() => import("./org/ReadPages"), "MembersReadPage"),
});

const teamsReadRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/teams",
  component: lazyRouteComponent(() => import("./org/ReadPages"), "TeamsReadPage"),
});

const teamReadRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/teams/$teamId",
  component: lazyRouteComponent(() => import("./org/ReadPages"), "TeamReadRoutePage"),
});

export const adminRoutes = [
  membersReadRoute,
  teamsReadRoute,
  teamReadRoute,
  adminRoute.addChildren([
    startRoute,
    orgStartRoute,
    serverStartRoute,
    orgSectionRoute,
    serverSectionRoute,
    membersRoute,
    teamsRoute,
    teamRoute,
    rolesRoute,
    roleRoute,
    serviceAccountsRoute,
    sharesRoute,
    provisioningRoute,
    auditRoute,
    usageRoute,
    serverUsageRoute,
    usersRoute,
    userRoute,
    orgsRoute,
    orgRoute,
    orgTeamsRoute,
    orgTeamRoute,
    orgRolesRoute,
    orgRoleRoute,
    updatesRoute,
    instancesRoute,
    serverAuditRoute,
    pluginRoute,
    legacyMembersRoute,
    legacyTeamsRoute,
    legacyTeamRoute,
    legacyRolesRoute,
    legacyRoleRoute,
    legacyServiceAccountsRoute,
    legacySharesRoute,
    legacyProvisioningRoute,
    legacyAuditRoute,
    legacyUsageRoute,
    legacyOrgSettingsRoute,
    legacyServerSettingsRoute,
  ]),
] as const;
