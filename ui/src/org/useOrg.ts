import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { Me, OrgMembership } from "../api/auth";
import type { Permission } from "../api/generated/shapes";
import { orgQuery } from "../api/orgs";
import { withBase } from "../lib/basePath";
import { readPreference, writePreference } from "../lib/storage";

const appRoute = getRouteApi("/_app");

/** Kept in this browser per account: the organization last switched to. */
function orgKey(userId: string): string {
  return `kalzit.org.${userId}`;
}

/** The name of the organization last switched to, for one opened through server-admin reach. */
function orgNameKey(userId: string): string {
  return `kalzit.orgName.${userId}`;
}

/**
 * The organization the UI works in: the one last picked in the workspace menu while the user is
 * still a member of it, else the first membership from /api/me; a server admin may belong to none.
 * A server admin also works in an organization they opened through their reach, without a
 * membership (`viaServerAdmin`); losing the role falls back to the first membership (board
 * Access084, frame 6).
 */
/** The organizations a server admin works in without a membership, by id. */
const viaServerAdmin = new Map<string, OrgMembership>();

export function currentOrgOf(me: Me): OrgMembership | undefined {
  const chosen = readPreference(orgKey(me.id));
  const member = me.orgs.find((org) => org.id === chosen);
  if (member !== undefined) {
    return member;
  }
  if (me.isServerAdmin && chosen !== null) {
    const name =
      me.serverAdminOrgs?.find((org) => org.id === chosen)?.name ??
      readPreference(orgNameKey(me.id));
    if (name !== null && name !== "") {
      // The same object while id and name stay, so hooks and memos that depend on it do not see
      // a new organization on every render.
      const known = viaServerAdmin.get(chosen);
      if (known?.name === name) {
        return known;
      }
      const opened: OrgMembership = {
        id: chosen,
        name,
        role: "owner",
        roleName: "owner",
        viaServerAdmin: true,
      };
      viaServerAdmin.set(chosen, opened);
      return opened;
    }
  }
  return me.orgs[0];
}

/**
 * Works in another organization from now on. Every page reads its organization when it loads, so
 * the app starts over: on the start page of the new one, or on `to` (a path of the app, such as
 * a data source to change there). `name` names an organization the server admin opens without a
 * membership.
 */
export function switchOrg(me: Me, orgId: string, name?: string, to = "/"): void {
  writePreference(orgKey(me.id), orgId);
  if (name !== undefined) {
    writePreference(orgNameKey(me.id), name);
  }
  window.location.assign(withBase(to));
}

export function useCurrentOrg(): OrgMembership | undefined {
  const { me } = appRoute.useRouteContext();
  return currentOrgOf(me);
}

export interface OrgPermissions {
  /**
   * True when the permission is granted in the current organization. Typed with the generated
   * permission catalog, so a misspelled permission fails the typecheck.
   */
  has: (permission: Permission) => boolean;
  /** Whether the user is a server admin; that is server-wide, not an org permission. */
  isServerAdmin: boolean;
  /** False until the permissions arrived; hide actions until then rather than flash them. */
  loaded: boolean;
}

/**
 * Effective permissions in the current organization, for hiding actions the user cannot take.
 * Only a convenience: the server checks every request on its own.
 */
export function useOrgPermissions(): OrgPermissions {
  const { me } = appRoute.useRouteContext();
  const org = currentOrgOf(me);
  const query = useQuery({
    ...orgQuery(org?.id ?? ""),
    enabled: org !== undefined,
  });
  return orgPermissionsOf(
    query.data?.permissions,
    me.isServerAdmin,
    org === undefined || query.data !== undefined || query.isError,
  );
}

/** The permissions from what `GET /api/orgs/{orgId}` answered (none while it has not). */
export function orgPermissionsOf(
  permissions: readonly string[] | undefined,
  isServerAdmin: boolean,
  loaded: boolean,
): OrgPermissions {
  // Strings, not Permission: the server may grant permissions newer than this UI knows.
  const granted = new Set<string>(permissions ?? []);
  return {
    has: (permission) => granted.has(permission),
    isServerAdmin,
    loaded,
  };
}
