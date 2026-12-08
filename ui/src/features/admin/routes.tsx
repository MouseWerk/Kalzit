import { createRoute, lazyRouteComponent, redirect } from "@tanstack/react-router";
import { appRoute } from "../../app/baseRoutes";
import { loadArea } from "../../i18n/i18n";
import { keepHash } from "../settings/keepHash";

// The admin area's pages: the administration with its sections. The user's own account and the
// settings sections moved to the settings page (features/settings); their old addresses
// redirect there. They load on first use, so people who never open them do not download them.

const adminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin",
  component: lazyRouteComponent(() => import("./AdminLayout"), "AdminLayout"),
});

const overviewRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/",
  component: lazyRouteComponent(() => import("./AdminLayout"), "AdminOverview"),
});

const membersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/members",
  component: lazyRouteComponent(() => import("./org/MembersPage"), "MembersPage"),
});

const teamsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/teams",
  component: lazyRouteComponent(() => import("./org/TeamsPage"), "TeamsPage"),
});

const teamRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/teams/$teamId",
  component: lazyRouteComponent(() => import("./org/TeamPage"), "TeamRoutePage"),
});

const rolesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/roles",
  component: lazyRouteComponent(() => import("./org/RolesPage"), "RolesPage"),
});

const roleRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/roles/$roleId",
  component: lazyRouteComponent(() => import("./org/RoleEditorPage"), "RoleRoutePage"),
});

const serviceAccountsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/service-accounts",
  // The token's date field and the audit texts load with the server sections' catalog.
  component: lazyRouteComponent(
    () => loadArea("serverAdmin").then(() => import("./org/ServiceAccountsPage")),
    "ServiceAccountsPage",
  ),
});

const orgSettingsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/settings",
  // Organization settings live in the settings page now.
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/$section",
      params: { section: "organization" },
      replace: true,
      ...keepHash(location),
    });
  },
});

const auditRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/audit",
  component: lazyRouteComponent(
    () => loadArea("serverAdmin").then(() => import("./org/AuditPage")),
    "AuditPage",
  ),
});

// Usage insights, for organization admins and server administrators (features/usage).
const usageRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/usage",
  component: lazyRouteComponent(() => import("../usage/UsagePage"), "UsagePage"),
});

// Public links and snapshots of the organization (features/sharing).
const sharesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/shares",
  component: lazyRouteComponent(
    () => loadArea("sharing").then(() => import("../sharing/SharesPage")),
    "SharesPage",
  ),
});

// What the organization's provisioning sets manage (features/provisioning).
const provisioningRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/provisioning",
  component: lazyRouteComponent(
    () => loadArea("provisioning").then(() => import("../provisioning/ProvisioningPage")),
    "ProvisioningPage",
  ),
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

const serverSettingsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/settings",
  // Server settings live in the settings page now.
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/$section",
      params: { section: "appearance" },
      replace: true,
      ...keepHash(location),
    });
  },
});

// The settings navigation links here (`/admin/server/updates`).
const updatesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/server/updates",
  component: lazyRouteComponent(() => import("./server/UpdatesPage"), "UpdatesPage"),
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
  component: lazyRouteComponent(
    () => loadArea("serverAdmin").then(() => import("./server/ServerAuditPage")),
    "ServerAuditPage",
  ),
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
    overviewRoute,
    membersRoute,
    teamsRoute,
    teamRoute,
    rolesRoute,
    roleRoute,
    serviceAccountsRoute,
    orgSettingsRoute,
    auditRoute,
    sharesRoute,
    provisioningRoute,
    usageRoute,
    usersRoute,
    userRoute,
    orgsRoute,
    orgRoute,
    orgTeamsRoute,
    orgTeamRoute,
    orgRolesRoute,
    orgRoleRoute,
    serverSettingsRoute,
    updatesRoute,
    instancesRoute,
    serverAuditRoute,
  ]),
] as const;
