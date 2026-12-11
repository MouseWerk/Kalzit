import type { LinkProps } from "@tanstack/react-router";
import { createContext, useContext } from "react";
import type { Permission } from "../../api/generated/shapes";
import type { MessageKey } from "../../i18n/i18n";
import { type OrgPermissions, useCurrentOrg, useOrgPermissions } from "../../org/useOrg";

export interface AdminAccess {
  /** The organization the sections work on; undefined for a server admin without one. */
  orgId: string | undefined;
  orgName: string | undefined;
  /** True when the permission is granted in the current organization. */
  has: (permission: Permission) => boolean;
  isServerAdmin: boolean;
  loaded: boolean;
}

/** An address in the administration, as the links and redirects of its pages take it. */
export type AdminTo = NonNullable<LinkProps["to"]>;

/**
 * Where the organization pages link to: the administration of the current organization, or the
 * organization detail of server administration (RG-2), which shows the same lists for another
 * organization without switching the workspace.
 */
export interface AdminLinks {
  teams: AdminTo;
  team: (teamId: string) => AdminTo;
  roles: AdminTo;
  role: (roleId: string) => AdminTo;
}

const OWN_LINKS: AdminLinks = {
  teams: "/admin/org/teams",
  team: (teamId) => `/admin/org/teams/${encodeURIComponent(teamId)}` as AdminTo,
  roles: "/admin/org/roles",
  role: (roleId) => `/admin/org/roles/${encodeURIComponent(roleId)}` as AdminTo,
};

/**
 * Another organization the administration's pages work on: the organization detail of server
 * administration renders the members, teams and roles pages inside it. `embedded`: the pages
 * leave out their own heading, as tabs of the detail page.
 */
export interface AdminScope {
  access: AdminAccess;
  links: AdminLinks;
  embedded: boolean;
}

export const AdminScopeContext = createContext<AdminScope | undefined>(undefined);

/** The addresses the organization pages link to (`AdminLinks`). */
export function useAdminLinks(): AdminLinks {
  return useContext(AdminScopeContext)?.links ?? OWN_LINKS;
}

/** Whether the page renders as a tab of the organization detail, without its own heading. */
export function useEmbeddedSection(): boolean {
  return useContext(AdminScopeContext)?.embedded ?? false;
}

/**
 * What the signed-in user may do in the administration. Only for hiding: the server checks
 * every request on its own.
 */
export function useAdminAccess(): AdminAccess {
  const scope = useContext(AdminScopeContext);
  const org = useCurrentOrg();
  const permissions = useOrgPermissions();
  if (scope !== undefined) {
    return scope.access;
  }
  return {
    orgId: org?.id,
    orgName: org?.name,
    has: (permission) => org !== undefined && permissions.has(permission),
    isServerAdmin: permissions.isServerAdmin,
    loaded: permissions.loaded,
  };
}

/** `allowed` for a section: undefined while loading, so nothing flashes. */
export function allowedWhen(access: AdminAccess, allowed: boolean): boolean | undefined {
  return access.loaded ? allowed : undefined;
}

/** A page of Verwaltung the command palette offers, with who may open it. */
export interface AdminPageLink {
  to: AdminTo;
  label: MessageKey;
  /** Hides the page without the needed permissions; the server checks every request anyway. */
  visible: (access: OrgPermissions) => boolean;
}

/**
 * The pages of Verwaltung the command palette lists (the settings sections are found through
 * the settings search). Kept small: the palette is part of the first page load.
 */
export const ADMIN_PAGES: readonly AdminPageLink[] = [
  { to: "/admin/org/members", label: "admin.members.title", visible: (a) => a.has("users:read") },
  { to: "/admin/org/teams", label: "admin.teams.title", visible: (a) => a.has("teams:read") },
  { to: "/admin/org/roles", label: "admin.roles.title", visible: (a) => a.has("roles:read") },
  {
    to: "/admin/org/service-accounts",
    label: "admin.serviceAccounts.title",
    visible: (a) => a.has("serviceaccounts:write"),
  },
  { to: "/admin/org/shares", label: "admin.shares.title", visible: (a) => a.has("org:write") },
  {
    to: "/admin/org/provisioning",
    label: "admin.provisioning.title",
    visible: (a) => a.has("provisioning:read"),
  },
  {
    to: "/admin/org/general" as AdminTo,
    label: "admin.orgSettings.title",
    visible: (a) => a.has("settings:read"),
  },
  { to: "/admin/org/audit", label: "admin.audit.title", visible: (a) => a.has("audit:read") },
  {
    to: "/admin/org/usage",
    label: "usage.title",
    visible: (a) => a.has("audit:read") && !a.isServerAdmin,
  },
  { to: "/admin/server/users", label: "admin.users.title", visible: (a) => a.isServerAdmin },
  { to: "/admin/server/organizations", label: "admin.orgs.title", visible: (a) => a.isServerAdmin },
  {
    to: "/admin/server/appearance" as AdminTo,
    label: "admin.serverSettings.title",
    visible: (a) => a.isServerAdmin,
  },
  { to: "/admin/server/updates", label: "admin.updates.title", visible: (a) => a.isServerAdmin },
  {
    to: "/admin/server/instances",
    label: "admin.instances.title",
    visible: (a) => a.isServerAdmin,
  },
  { to: "/admin/server/audit", label: "admin.serverAudit.title", visible: (a) => a.isServerAdmin },
  { to: "/admin/server/usage", label: "usage.title", visible: (a) => a.isServerAdmin },
];
