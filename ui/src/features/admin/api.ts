/**
 * Calls of the administration area: organization members, teams, roles, grants, explain, settings
 * and audit log, the server administration, and the signed-in user's own account. The shapes
 * follow the server's API documents (docs/api/access.md, docs/api/settings-dashboards.md); every
 * response is checked, so a mismatch fails as `invalid_response` instead of rendering half a page.
 */
import { type DownloadedFile, expectShape, isRecord, request, requestFile } from "../../api/client";
import type { ExportLanguage } from "../../api/generated/shapes";
import { isSummary, type SecondFactorSummary } from "../security/api";

// Small shape checks, combined per type below.

type Check = (value: unknown) => boolean;

export const isString: Check = (value) => typeof value === "string";
export const isNumber: Check = (value) => typeof value === "number" && Number.isFinite(value);
const isBoolean: Check = (value) => typeof value === "boolean";
const isAny: Check = () => true;

export function nullable(check: Check): Check {
  return (value) => value === null || check(value);
}

function oneOf(...values: readonly string[]): Check {
  return (value) => typeof value === "string" && values.includes(value);
}

export function arrayOf(check: Check): Check {
  return (value) => Array.isArray(value) && value.every(check);
}

export function shape<T>(fields: Record<keyof T, Check>): (value: unknown) => value is T {
  return (value): value is T =>
    isRecord(value) && Object.entries<Check>(fields).every(([name, check]) => check(value[name]));
}

/** A list page, `Page<T>`: `{ items, nextCursor }`. */
export interface ListPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** Every list route answers `Page<T>`; anything else is a contract mismatch. */
function pageOf<T>(guard: (value: unknown) => value is T) {
  return (value: unknown): value is ListPage<T> =>
    isRecord(value) &&
    Array.isArray(value.items) &&
    value.items.every(guard) &&
    (value.nextCursor === null || typeof value.nextCursor === "string");
}

async function getPage<T>(
  path: string,
  guard: (value: unknown) => value is T,
  what: string,
  signal?: AbortSignal,
): Promise<ListPage<T>> {
  return expectShape(await request("GET", path, undefined, { signal }), pageOf(guard), what);
}

async function send<T>(
  method: "POST" | "PUT" | "PATCH",
  path: string,
  body: unknown,
  guard: (value: unknown) => value is T,
  what: string,
): Promise<T> {
  return expectShape(await request(method, path, body), guard, what);
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(name, String(value));
    }
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

export const enc = encodeURIComponent;

function orgPath(orgId: string, rest: string): string {
  return `/api/orgs/${enc(orgId)}${rest}`;
}

/** The largest page the server hands out (`?limit=` 1 to 200); pickers ask for this much. */
export const MAX_PAGE_SIZE = 200;

// Members

export interface Member {
  userId: string;
  email: string;
  name: string;
  /** A role key: a built-in name (owner, admin, editor, viewer) or a custom role id. */
  role: string;
  /** The role as shown: a custom role's name, a built-in role's key. */
  roleName?: string | undefined;
  joinedAt: number;
  /**
   * An "IdP decides" group mapping sets the role (docs/api/sso.md): it is locked here, and
   * changing or removing the member answers `sso.role_managed`.
   */
  idpManaged?: boolean | undefined;
  /** The member's second factor; `required` by the server or this organization. */
  secondFactor?: SecondFactorSummary | undefined;
  /** The provider or directory the member last signed in through; null for a password account. */
  signInProvider?: string | null | undefined;
  /** The last request of any of the member's sessions. */
  lastActiveAt?: number | null | undefined;
  /** The member's teams in this organization, by name (lists only). */
  teams?: string[] | undefined;
  /**
   * How the member joined (`invitation`, `creator`, `scim_owned`, `mapping`, `direct`,
   * `server_admin`, `legacy`); for those who manage members.
   */
  joinedBy?: string | null | undefined;
  /** The groups that lead the member in, per provider; for those who manage members. */
  groups?: GroupOrigin[] | undefined;
  /** A role lowered by hand while groups lead in; the groups do not raise it again. */
  lowered?: LoweredRole | undefined;
  /** The member is a server admin, who keeps full access here anyway; for those who manage members. */
  serverAdmin?: boolean | undefined;
  /** A technical account (RG-41); for those who manage members, who alone see them in the list. */
  technical?: boolean | undefined;
  /**
   * What the caller may do with this member, by the server's own guards (lists, for those who
   * manage members): change the role, remove them. Absent from older answers.
   */
  canChange?: boolean | undefined;
  canRemove?: boolean | undefined;
}

/** A group of a sign-in provider that leads someone into an organization or a team. */
export interface GroupOrigin {
  group: string;
  provider: string;
  since: number;
}

/** Who lowered a role against the groups, when, and the role the groups would give. */
export interface LoweredRole {
  byName: string | null;
  at: number;
  groupRole: string;
}

const isGroupOrigin = shape<GroupOrigin>({ group: isString, provider: isString, since: isNumber });

const optionalGroups: Check = (value) => value === undefined || arrayOf(isGroupOrigin)(value);

const isLowered = shape<LoweredRole>({
  byName: (value) => value === null || isString(value),
  at: isNumber,
  groupRole: isString,
});

/** Answers before the second factor (and the fakes of tests) leave it out. */
const optionalSummary: Check = (value) => value === undefined || isSummary(value);

const isMember = shape<Member>({
  userId: isString,
  email: isString,
  name: isString,
  role: isString,
  roleName: (value) => value === undefined || isString(value),
  joinedAt: isNumber,
  idpManaged: (value) => value === undefined || isBoolean(value),
  secondFactor: optionalSummary,
  signInProvider: (value) => value === undefined || value === null || isString(value),
  lastActiveAt: (value) => value === undefined || value === null || isNumber(value),
  teams: (value) => value === undefined || (Array.isArray(value) && value.every(isString)),
  joinedBy: (value) => value === undefined || value === null || isString(value),
  groups: optionalGroups,
  lowered: (value) => value === undefined || isLowered(value),
  serverAdmin: (value) => value === undefined || isBoolean(value),
  technical: (value) => value === undefined || isBoolean(value),
  canChange: (value) => value === undefined || isBoolean(value),
  canRemove: (value) => value === undefined || isBoolean(value),
});

/** Someone removed by hand while groups still lead them in; they stay out until readmitted. */
export interface RemovedMember {
  userId: string;
  email: string;
  name: string;
  /** The role they had, given again on readmission. */
  role: string;
  /** Who removed them; their own name when they left. */
  byName: string | null;
  removedAt: number;
  groups: GroupOrigin[];
}

const isRemovedMember = shape<RemovedMember>({
  userId: isString,
  email: isString,
  name: isString,
  role: isString,
  byName: (value) => value === null || isString(value),
  removedAt: isNumber,
  groups: arrayOf(isGroupOrigin),
});

/** The people kept out against their groups (`users:write`). */
export async function listRemovedMembers(orgId: string): Promise<RemovedMember[]> {
  const body = expectShape(
    await request("GET", orgPath(orgId, "/members-removed")),
    shape<{ items: RemovedMember[] }>({ items: arrayOf(isRemovedMember) }),
    "removed members",
  );
  return body.items;
}

/** "Wieder aufnehmen": the person becomes a member again with the role they had. */
export function readmitMember(orgId: string, userId: string) {
  return send(
    "POST",
    orgPath(orgId, `/members-removed/${enc(userId)}`),
    undefined,
    isMember,
    "member",
  );
}

export function listMembers(orgId: string, cursor?: string, limit?: number, signal?: AbortSignal) {
  const path = orgPath(orgId, `/members${query({ cursor, limit })}`);
  return getPage(path, isMember, "members", signal);
}

/**
 * The members to pick from (a team's new member, a grant, a report's recipients): without
 * technical accounts, which the server leaves out of every picker (RG-41).
 */
export function listPickableMembers(
  orgId: string,
  cursor?: string,
  limit?: number,
  signal?: AbortSignal,
) {
  const path = orgPath(orgId, `/members${query({ picker: true, cursor, limit })}`);
  return getPage(path, isMember, "members", signal);
}

export function addMember(orgId: string, input: { email: string; role: string }) {
  return send("POST", orgPath(orgId, "/members"), input, isMember, "member");
}

export function changeMemberRole(orgId: string, userId: string, role: string) {
  return send("PATCH", orgPath(orgId, `/members/${enc(userId)}`), { role }, isMember, "member");
}

export async function removeMember(orgId: string, userId: string) {
  await request("DELETE", orgPath(orgId, `/members/${enc(userId)}`));
}

// Teams

export const TEAM_ROLES = ["member", "maintainer"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/** A team may have at most this many roles (server rule). */
export const MAX_TEAM_ROLES = 20;

export interface Team {
  id: string;
  name: string;
  /** Role keys, sorted; never "owner". */
  roles: string[];
  memberCount: number;
  createdAt: number;
  /** The team's Team-Admins (team role `maintainer`), by name. */
  admins?: { userId: string; name: string }[] | undefined;
  /** The caller's own role in the team, `null` when they are not in it. */
  callerRole?: TeamRole | null | undefined;
  /** The team's space the caller may open, `null` when there is none they may read. */
  spaceFolderId?: string | null | undefined;
  /** The dashboards in that space the caller sees; `null` without a space. */
  spaceDashboards?: number | null | undefined;
  /** How many members a group keeps in the team; for those who read where members come from. */
  groupMembers?: number | undefined;
  /** The team's contact address (RG-42), `null` when none is set. */
  contactEmail?: string | null | undefined;
  /** The time zone for members without their own, `null` for the organization's. */
  timeZone?: string | null | undefined;
  /** The start dashboard for members without their own, when the caller may open it. */
  startDashboard?: { id: string; title: string } | null | undefined;
  /** A start dashboard is set that the caller may not open; it is not named. */
  startDashboardHidden?: boolean | undefined;
}

/** What `PATCH` changes: absent keeps a setting, `null` clears it (not the name). */
export interface TeamPatch {
  name?: string;
  contactEmail?: string | null;
  startDashboardId?: string | null;
  timeZone?: string | null;
}

const isTeamStart = shape<{ id: string; title: string }>({ id: isString, title: isString });

const isTeamAdmin = shape<{ userId: string; name: string }>({ userId: isString, name: isString });

const isTeam = shape<Team>({
  id: isString,
  name: isString,
  roles: arrayOf(isString),
  memberCount: isNumber,
  createdAt: isNumber,
  admins: (value) => value === undefined || arrayOf(isTeamAdmin)(value),
  callerRole: (value) => value === undefined || value === null || oneOf(...TEAM_ROLES)(value),
  spaceFolderId: (value) => value === undefined || value === null || isString(value),
  spaceDashboards: (value) => value === undefined || value === null || isNumber(value),
  groupMembers: (value) => value === undefined || isNumber(value),
  contactEmail: (value) => value === undefined || nullable(isString)(value),
  timeZone: (value) => value === undefined || nullable(isString)(value),
  startDashboard: (value) => value === undefined || nullable(isTeamStart)(value),
  startDashboardHidden: (value) => value === undefined || typeof value === "boolean",
});

/** Someone a Team-Admin may add to their team: a name, no address. */
export interface TeamCandidate {
  userId: string;
  name: string;
}

const isTeamCandidate = shape<TeamCandidate>({ userId: isString, name: isString });

/** Up to 20 members of the organization not in the team yet, by name (for Team-Admins). */
export async function listTeamCandidates(
  orgId: string,
  teamId: string,
  search: string,
  signal?: AbortSignal,
): Promise<TeamCandidate[]> {
  const path = orgPath(orgId, `/teams/${enc(teamId)}/candidates${query({ q: search })}`);
  return expectShape(
    await request("GET", path, undefined, { signal }),
    arrayOf(isTeamCandidate) as (value: unknown) => value is TeamCandidate[],
    "team candidates",
  );
}

export interface TeamMember {
  userId: string;
  email: string;
  name: string;
  role: TeamRole;
  addedAt: number;
  /** The groups that lead the member into the team; for those who read members or manage teams. */
  groups?: GroupOrigin[] | undefined;
  /** Whether the member came by hand rather than from a group; for the same readers. */
  byHand?: boolean | undefined;
  /** Who added the member by hand, when known; for the same readers. */
  addedByName?: string | undefined;
}

const isTeamMember = shape<TeamMember>({
  userId: isString,
  email: isString,
  name: isString,
  role: oneOf(...TEAM_ROLES),
  addedAt: isNumber,
  groups: optionalGroups,
  byHand: (value) => value === undefined || typeof value === "boolean",
  addedByName: (value) => value === undefined || isString(value),
});

/** A team linked to a group of a sign-in provider (team sync). */
export interface TeamGroupLink {
  id: string;
  providerId: string;
  provider: string;
  group: string;
  createdByName: string | null;
  createdAt: number;
  /** How many people the group leads into the team, as of their last sign-in. */
  people: number;
}

export interface TeamGroups {
  links: TeamGroupLink[];
  /** The server admin's group mappings into this team; changed only in Verwaltung > Anmeldung. */
  serverMappings: { group: string; provider: string }[];
  /** The providers the organization may link teams to. */
  providers: { id: string; name: string }[];
}

const isTeamGroups = shape<TeamGroups>({
  links: arrayOf(
    shape<TeamGroupLink>({
      id: isString,
      providerId: isString,
      provider: isString,
      group: isString,
      createdByName: nullable(isString),
      createdAt: isNumber,
      people: isNumber,
    }),
  ),
  serverMappings: arrayOf(
    shape<{ group: string; provider: string }>({ group: isString, provider: isString }),
  ),
  providers: arrayOf(shape<{ id: string; name: string }>({ id: isString, name: isString })),
});

export async function fetchTeamGroups(orgId: string, teamId: string): Promise<TeamGroups> {
  const path = orgPath(orgId, `/teams/${enc(teamId)}/groups`);
  return expectShape(await request("GET", path), isTeamGroups, "team groups");
}

export function linkTeamGroup(
  orgId: string,
  teamId: string,
  input: { providerId: string; group: string },
) {
  const path = orgPath(orgId, `/teams/${enc(teamId)}/groups`);
  return send("POST", path, input, isAny as (value: unknown) => value is unknown, "team group");
}

export async function unlinkTeamGroup(orgId: string, teamId: string, linkId: string) {
  await request("DELETE", orgPath(orgId, `/teams/${enc(teamId)}/groups/${enc(linkId)}`));
}

export function listTeams(orgId: string, cursor?: string, limit?: number) {
  return getPage(orgPath(orgId, `/teams${query({ cursor, limit })}`), isTeam, "teams");
}

export async function fetchTeam(orgId: string, teamId: string): Promise<Team> {
  return expectShape(await request("GET", orgPath(orgId, `/teams/${enc(teamId)}`)), isTeam, "team");
}

export function createTeam(orgId: string, name: string) {
  return send("POST", orgPath(orgId, "/teams"), { name }, isTeam, "team");
}

export function renameTeam(orgId: string, teamId: string, name: string) {
  return updateTeam(orgId, teamId, { name });
}

/** Renames a team and changes its settings (RG-42); Team-Admins may. */
export function updateTeam(orgId: string, teamId: string, patch: TeamPatch) {
  return send("PATCH", orgPath(orgId, `/teams/${enc(teamId)}`), patch, isTeam, "team");
}

/**
 * Deletes a team; what it owns (team spaces, folders, dashboards) goes to `transferTo`: another
 * team's id, or `org` for the organization.
 */
export async function deleteTeam(orgId: string, teamId: string, transferTo = "org") {
  await request("DELETE", orgPath(orgId, `/teams/${enc(teamId)}${query({ transferTo })}`));
}

export function listTeamMembers(orgId: string, teamId: string, cursor?: string) {
  const path = orgPath(orgId, `/teams/${enc(teamId)}/members${query({ cursor })}`);
  return getPage(path, isTeamMember, "team members");
}

/** Adds the member to the team, or changes their team role. */
export function putTeamMember(orgId: string, teamId: string, userId: string, role: TeamRole) {
  const path = orgPath(orgId, `/teams/${enc(teamId)}/members/${enc(userId)}`);
  return send("PUT", path, { role }, isTeamMember, "team member");
}

export async function removeTeamMember(orgId: string, teamId: string, userId: string) {
  await request("DELETE", orgPath(orgId, `/teams/${enc(teamId)}/members/${enc(userId)}`));
}

export function setTeamRoles(orgId: string, teamId: string, roles: string[]) {
  const path = orgPath(orgId, `/teams/${enc(teamId)}/roles`);
  return send("PUT", path, { roles }, isTeam, "team");
}

// Service accounts and API tokens (docs/api/access.md, "Service accounts")

export interface ServiceAccount {
  id: string;
  name: string;
  description: string;
  /** A role key; never "owner". */
  role: string;
  disabled: boolean;
  activeTokens: number;
  nextExpiry: number | null;
  lastUsedAt: number | null;
  createdByName: string | null;
  createdAt: number;
}

const serviceAccountFields = {
  id: isString,
  name: isString,
  description: isString,
  role: isString,
  disabled: isBoolean,
  activeTokens: isNumber,
  nextExpiry: nullable(isNumber),
  lastUsedAt: nullable(isNumber),
  createdByName: nullable(isString),
  createdAt: isNumber,
};

const isServiceAccount = shape<ServiceAccount>(serviceAccountFields);

export interface ApiToken {
  id: string;
  name: string;
  /** The visible start of the token; the rest is never shown again. */
  prefix: string;
  expiresAt: number;
  allowedIps: string[];
  createdAt: number;
  createdByName: string | null;
  lastUsedAt: number | null;
  lastUsedAddress: string | null;
  revokedAt: number | null;
  revokedByName: string | null;
}

const apiTokenFields = {
  id: isString,
  name: isString,
  prefix: isString,
  expiresAt: isNumber,
  allowedIps: arrayOf(isString),
  createdAt: isNumber,
  createdByName: nullable(isString),
  lastUsedAt: nullable(isNumber),
  lastUsedAddress: nullable(isString),
  revokedAt: nullable(isNumber),
  revokedByName: nullable(isString),
};

const isApiToken = shape<ApiToken>(apiTokenFields);

export interface ServiceAccountDetail extends ServiceAccount {
  tokens: ApiToken[];
}

const isServiceAccountDetail = shape<ServiceAccountDetail>({
  ...serviceAccountFields,
  tokens: arrayOf(isApiToken),
});

/** A token as it is made: the only answer that holds the token itself. */
export interface CreatedToken extends ApiToken {
  token: string;
}

const isCreatedToken = shape<CreatedToken>({ ...apiTokenFields, token: isString });

/** The organization's SCIM (docs/api/scim.md, "Administration"). */
export interface ScimStatus {
  enabled: boolean;
  /** The base URL to enter in the directory. */
  endpoint: string;
  token: ApiToken | null;
  /**
   * When the token's creator was found to no longer hold the admin permissions here and the
   * admins and owners were told; the token keeps working.
   */
  creatorLostAdminAt?: number | null | undefined;
  stats: ScimStats;
}

export interface ScimStats {
  since: number;
  created: number;
  deactivated: number;
  /** Existing accounts linked to new SCIM users. */
  linked: number;
  groups: number;
  mappedGroups: number;
  lastError: ScimLastError | null;
}

export interface ScimLastError {
  at: number;
  action: string;
  reason: string | null;
  status: number | null;
}

const isScimLastError = shape<ScimLastError>({
  at: isNumber,
  action: isString,
  reason: nullable(isString),
  status: nullable(isNumber),
});

const isScimStats = shape<ScimStats>({
  since: isNumber,
  created: isNumber,
  deactivated: isNumber,
  linked: isNumber,
  groups: isNumber,
  mappedGroups: isNumber,
  lastError: nullable(isScimLastError),
});

const isScimStatus = shape<ScimStatus>({
  enabled: isBoolean,
  endpoint: isString,
  token: nullable(isApiToken),
  creatorLostAdminAt: (value) => value === undefined || value === null || isNumber(value),
  stats: isScimStats,
});

export interface TokenInput {
  name: string;
  expiresInDays?: number;
  expiresAt?: number;
  allowedIps: string[];
}

export function listServiceAccounts(orgId: string, cursor?: string) {
  const path = orgPath(orgId, `/service-accounts${query({ cursor })}`);
  return getPage(path, isServiceAccount, "service accounts");
}

export async function fetchServiceAccount(orgId: string, accountId: string) {
  const path = orgPath(orgId, `/service-accounts/${enc(accountId)}`);
  return expectShape(await request("GET", path), isServiceAccountDetail, "service account");
}

export function createServiceAccount(
  orgId: string,
  input: { name: string; description: string; role: string },
) {
  return send(
    "POST",
    orgPath(orgId, "/service-accounts"),
    input,
    isServiceAccount,
    "service account",
  );
}

export function updateServiceAccount(
  orgId: string,
  accountId: string,
  input: { description?: string; role?: string; disabled?: boolean },
) {
  const path = orgPath(orgId, `/service-accounts/${enc(accountId)}`);
  return send("PATCH", path, input, isServiceAccount, "service account");
}

export async function deleteServiceAccount(orgId: string, accountId: string) {
  await request("DELETE", orgPath(orgId, `/service-accounts/${enc(accountId)}`));
}

export function createApiToken(orgId: string, accountId: string, input: TokenInput) {
  const path = orgPath(orgId, `/service-accounts/${enc(accountId)}/tokens`);
  return send("POST", path, input, isCreatedToken, "token");
}

export function revokeApiToken(orgId: string, accountId: string, tokenId: string) {
  const path = orgPath(orgId, `/service-accounts/${enc(accountId)}/tokens/${enc(tokenId)}/revoke`);
  return send("POST", path, {}, isApiToken, "token");
}

/** `since`: where today's counts start (the start of the viewer's day). */
export async function fetchScimStatus(orgId: string, since: number) {
  const answer = await request("GET", orgPath(orgId, `/scim${query({ since })}`));
  return expectShape(answer, isScimStatus, "SCIM");
}

export function setScimEnabled(orgId: string, enabled: boolean) {
  return send("PUT", orgPath(orgId, "/scim"), { enabled }, isScimStatus, "SCIM");
}

export function createScimToken(orgId: string) {
  return send("POST", orgPath(orgId, "/scim-token"), {}, isCreatedToken, "SCIM token");
}

export async function revokeScimToken(orgId: string) {
  await request("DELETE", orgPath(orgId, "/scim-token"));
}

// Roles

export interface Role {
  /** The role key: a built-in name or a custom role id. */
  id: string;
  /** Built-in roles carry their key here; the UI translates them by id. */
  name: string;
  description: string;
  builtin: boolean;
  /** Strings, not Permission: the server may know permissions newer than this UI. */
  permissions: string[];
  createdAt: number | null;
}

const isRole = shape<Role>({
  id: isString,
  name: isString,
  description: isString,
  builtin: isBoolean,
  permissions: arrayOf(isString),
  createdAt: nullable(isNumber),
});

/** An organization has at most this many custom roles (server rule). */
export const MAX_CUSTOM_ROLES = 100;
/** The longest role description the server accepts. */
export const MAX_ROLE_DESCRIPTION = 500;

export interface RoleInput {
  name: string;
  description: string;
  permissions: string[];
}

/** Every role of the organization; the server answers them as one page. */
export async function listRoles(orgId: string): Promise<Role[]> {
  return (await getPage(orgPath(orgId, "/roles"), isRole, "roles")).items;
}

export function createRole(orgId: string, input: RoleInput) {
  return send("POST", orgPath(orgId, "/roles"), input, isRole, "role");
}

export function updateRole(orgId: string, roleId: string, input: Partial<RoleInput>) {
  return send("PATCH", orgPath(orgId, `/roles/${enc(roleId)}`), input, isRole, "role");
}

/** Deletes a custom role; with `moveTo` its holders get that role instead. */
export async function deleteRole(orgId: string, roleId: string, moveTo?: string) {
  await request("DELETE", orgPath(orgId, `/roles/${enc(roleId)}${query({ moveTo })}`));
}

/** Who holds a role: people (names with `users:read`), teams and service accounts. */
export interface RoleHolders {
  memberCount: number;
  members: { id: string; name: string }[] | null;
  teams: { id: string; name: string }[];
  serviceAccounts: { id: string; name: string }[];
}

const isNamed = shape<{ id: string; name: string }>({ id: isString, name: isString });

const isRoleHolders = shape<RoleHolders>({
  memberCount: isNumber,
  members: (value) => value === null || arrayOf(isNamed)(value),
  teams: arrayOf(isNamed),
  serviceAccounts: arrayOf(isNamed),
});

export async function getRoleHolders(orgId: string, roleId: string): Promise<RoleHolders> {
  const path = orgPath(orgId, `/roles/${enc(roleId)}/holders`);
  return expectShape(await request("GET", path), isRoleHolders, "role holders");
}

// Grants and explain

export const RESOURCE_TYPES = ["folder", "dashboard", "datasource"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const SUBJECT_TYPES = ["user", "team", "role"] as const;
export type SubjectType = (typeof SUBJECT_TYPES)[number];

export const GRANT_LEVELS = ["view", "edit", "admin", "query"] as const;
export type GrantLevel = (typeof GRANT_LEVELS)[number];

/** Folders and dashboards are viewed, data sources are queried (docs/api/access.md, Grants). */
export function levelsFor(resourceType: ResourceType): readonly GrantLevel[] {
  return resourceType === "datasource" ? ["query", "edit", "admin"] : ["view", "edit", "admin"];
}

export interface Grant {
  id: string;
  subjectType: SubjectType;
  subjectId: string;
  /** User name, team name, custom role name, or the built-in role key. */
  subjectName: string;
  resourceType: ResourceType;
  resourceId: string;
  level: GrantLevel;
  createdAt: number;
}

const isGrant = shape<Grant>({
  id: isString,
  subjectType: oneOf(...SUBJECT_TYPES),
  subjectId: isString,
  subjectName: isString,
  resourceType: oneOf(...RESOURCE_TYPES),
  resourceId: isString,
  level: oneOf(...GRANT_LEVELS),
  createdAt: isNumber,
});

export interface GrantInput {
  subjectType: SubjectType;
  subjectId: string;
  resourceType: ResourceType;
  resourceId: string;
  level: GrantLevel;
}

/**
 * The grants on exactly this resource. Answers `forbidden` when the caller may not manage its
 * access, which is how the access dialog learns whether it may change anything.
 */
export function listGrants(
  orgId: string,
  resourceType: ResourceType,
  resourceId: string,
  cursor?: string,
) {
  const path = orgPath(orgId, `/grants${query({ resourceType, resourceId, cursor })}`);
  return getPage(path, isGrant, "grants");
}

/** Creates the grant, or changes the level of the subject's existing grant on the resource. */
export function addGrant(orgId: string, input: GrantInput) {
  return send("POST", orgPath(orgId, "/grants"), input, isGrant, "grant");
}

export async function removeGrant(orgId: string, grantId: string) {
  await request("DELETE", orgPath(orgId, `/grants/${enc(grantId)}`));
}

export type GrantSource =
  | { kind: "orgRole"; role: string }
  | { kind: "customRole"; roleId: string; roleName: string }
  | { kind: "teamRole"; teamId: string; teamName: string; role: string; roleName: string }
  | { kind: "teamOwner"; teamId: string; teamName: string }
  /** Server-admin reach; `needed` is false when the membership gives it anyway. */
  | { kind: "serverAdmin"; needed: boolean }
  | {
      kind: "grant";
      grantId: string;
      subjectType: SubjectType;
      subjectId: string;
      resourceType: ResourceType;
      resourceId: string;
      level: GrantLevel;
    };

const SOURCE_CHECKS: Record<GrantSource["kind"], (value: Record<string, unknown>) => boolean> = {
  orgRole: shape<{ role: string }>({ role: isString }),
  customRole: shape<{ roleId: string; roleName: string }>({ roleId: isString, roleName: isString }),
  teamRole: shape<{ teamId: string; teamName: string; role: string; roleName: string }>({
    teamId: isString,
    teamName: isString,
    role: isString,
    roleName: isString,
  }),
  teamOwner: shape<{ teamId: string; teamName: string }>({ teamId: isString, teamName: isString }),
  serverAdmin: shape<{ needed: boolean }>({ needed: isBoolean }),
  grant: shape<Omit<Extract<GrantSource, { kind: "grant" }>, "kind">>({
    grantId: isString,
    subjectType: oneOf(...SUBJECT_TYPES),
    subjectId: isString,
    resourceType: oneOf(...RESOURCE_TYPES),
    resourceId: isString,
    level: oneOf(...GRANT_LEVELS),
  }),
};

function isGrantSource(value: unknown): value is GrantSource {
  return (
    isRecord(value) &&
    typeof value.kind === "string" &&
    Object.hasOwn(SOURCE_CHECKS, value.kind) &&
    SOURCE_CHECKS[value.kind as GrantSource["kind"]](value)
  );
}

export interface Explanation {
  permission: string;
  allowed: boolean;
  sources: GrantSource[];
  /** When not allowed: the organization's roles that give the permission ("why not"). */
  givenBy?: { role: string; roleName: string }[] | undefined;
  /** Without `roles:read`: how many custom roles also give it; their names are left out. */
  customRolesGiving?: number | undefined;
}

const isRoleRef = shape<{ role: string; roleName: string }>({ role: isString, roleName: isString });

const isExplanation = shape<Explanation>({
  permission: isString,
  allowed: isBoolean,
  sources: arrayOf(isGrantSource),
  givenBy: (value) => value === undefined || arrayOf(isRoleRef)(value),
  customRolesGiving: (value) => value === undefined || isNumber(value),
});

export async function explainPermission(
  orgId: string,
  permission: string,
  resource?: { type: ResourceType; id: string },
): Promise<Explanation> {
  const path = orgPath(
    orgId,
    `/explain${query({ permission, resourceType: resource?.type, resourceId: resource?.id })}`,
  );
  return expectShape(await request("GET", path), isExplanation, "explain");
}

// Settings (organization and server have the same shape and versioned update)

export const SETTING_SOURCES = ["env", "file", "database", "default"] as const;
export type SettingSource = (typeof SETTING_SOURCES)[number];

export interface Setting {
  key: string;
  scope: "server" | "org";
  value: unknown;
  default: unknown;
  source: SettingSource;
  /** False: set in the environment or kalzit.toml, or never changeable in the UI. */
  editable: boolean;
  /** A whole number, also while an organization's value inherits the server's. */
  integer?: boolean;
  /** The stored version an update must name; 0 when never saved. */
  version: number;
  /** English, from the server; shown only for a key this UI has no texts for (catalog.ts). */
  description: string;
  updatedAt: number | null;
  updatedBy: string | null;
}

export const isSetting = shape<Setting>({
  key: isString,
  scope: oneOf("server", "org"),
  value: isAny,
  default: isAny,
  source: oneOf(...SETTING_SOURCES),
  editable: isBoolean,
  integer: (value) => value === undefined || isBoolean(value),
  version: isNumber,
  description: isString,
  updatedAt: nullable(isNumber),
  updatedBy: nullable(isString),
});

/**
 * Set in kalzit.toml or the environment, or changeable only there: the page shows the value with
 * a turned-off control and a lock hint, and offers no undo for it.
 */
export function isLockedSetting(setting: Pick<Setting, "source" | "editable">): boolean {
  return setting.source === "file" || setting.source === "env" || !setting.editable;
}

export async function listOrgSettings(orgId: string): Promise<Setting[]> {
  return (await getPage(orgPath(orgId, "/settings"), isSetting, "settings")).items;
}

/** An owner or administrator with no sign-in through a provider or directory into the org. */
export interface PasswordOnlyAdmin {
  userId: string;
  name: string;
  email: string;
  role: string;
}

function isPasswordOnlyAdmin(value: unknown): value is PasswordOnlyAdmin {
  return (
    isRecord(value) &&
    typeof value.userId === "string" &&
    typeof value.name === "string" &&
    typeof value.email === "string" &&
    typeof value.role === "string"
  );
}

/**
 * How many owners and administrators could no longer enter the organization once its password
 * sign-in is off, and who; `people` is `null` for a caller without `users:read`
 * (docs/api/access.md, "Organization sign-in rules").
 */
export interface PasswordOnlyAdmins {
  count: number;
  people: PasswordOnlyAdmin[] | null;
}

export async function listPasswordOnlyAdmins(orgId: string): Promise<PasswordOnlyAdmins> {
  return expectShape(
    await request("GET", orgPath(orgId, "/sign-in/password-only")),
    (value): value is PasswordOnlyAdmins =>
      isRecord(value) &&
      typeof value.count === "number" &&
      (value.people === null ||
        (Array.isArray(value.people) && value.people.every(isPasswordOnlyAdmin))),
    "password-only admins",
  );
}

export function updateOrgSetting(orgId: string, key: string, value: unknown, version: number) {
  const path = orgPath(orgId, `/settings/${enc(key)}`);
  return send("PATCH", path, { value, version }, isSetting, "setting");
}

export async function listServerSettings(): Promise<Setting[]> {
  return (await getPage("/api/admin/settings", isSetting, "server settings")).items;
}

export function updateServerSetting(key: string, value: unknown, version: number) {
  const path = `/api/admin/settings/${enc(key)}`;
  return send("PATCH", path, { value, version }, isSetting, "setting");
}

// Audit

export interface AuditEvent {
  id: string;
  /** Null for server events such as sign-ins. */
  orgId: string | null;
  actorUserId: string | null;
  actorName: string | null;
  actorAddress: string | null;
  /** The prefix of the API token the change was made with; absent from older servers. */
  actorTokenPrefix?: string | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  /** Ids and changed field names, never secrets or typed text. */
  summary: Record<string, unknown>;
  createdAt: number;
  /** The resource's current name where the caller may see it; absent from older servers. */
  resourceName?: string;
}

const isAuditEvent = shape<AuditEvent>({
  id: isString,
  orgId: nullable(isString),
  actorUserId: nullable(isString),
  actorName: nullable(isString),
  actorAddress: nullable(isString),
  actorTokenPrefix: (value) => value === undefined || nullable(isString)(value),
  action: isString,
  resourceType: nullable(isString),
  resourceId: nullable(isString),
  summary: isRecord,
  createdAt: isNumber,
  resourceName: (value) => value === undefined || isString(value),
});

export interface AuditFilter {
  actor?: string | undefined;
  /** An action or an area prefix such as `team.`. */
  action?: string | undefined;
  /** Unix milliseconds, inclusive. */
  from?: number | undefined;
  /** Unix milliseconds, exclusive. */
  to?: number | undefined;
  /** Server audit log only: one organization. */
  orgId?: string | undefined;
  /** Only what was done through server-admin reach (`true`), or only the rest (`false`). */
  viaServerAdmin?: boolean | undefined;
}

/** Org audit log, or the server's when `orgId` is null. */
export function listAudit(
  orgId: string | null,
  filter: AuditFilter,
  cursor?: string,
  options: { limit?: number | undefined; signal?: AbortSignal | undefined } = {},
) {
  const base = orgId === null ? "/api/admin/audit" : orgPath(orgId, "/audit");
  const params = orgId === null ? filter : { ...filter, orgId: undefined };
  const path = `${base}${query({ ...params, cursor, limit: options.limit })}`;
  return getPage(path, isAuditEvent, "audit", options.signal);
}

export type AuditExportFormat = "csv" | "json";

/**
 * Every event the filters match, as a file (the list's rights: `audit:read`, or a server
 * administrator for the server's log). The server records the export in the log itself.
 */
export function exportAudit(
  orgId: string | null,
  filter: AuditFilter,
  format: AuditExportFormat,
  language: ExportLanguage,
  signal?: AbortSignal,
): Promise<DownloadedFile> {
  const path = orgId === null ? "/api/admin/audit/export" : orgPath(orgId, "/audit/export");
  const body: Record<string, unknown> = { format };
  if (format === "csv") body.language = language;
  const filters = orgId === null ? filter : { ...filter, orgId: undefined };
  for (const [name, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") body[name] = value;
  }
  return requestFile(path, body, { signal });
}

// Server administration

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  isServerAdmin: boolean;
  disabled: boolean;
  createdAt: number;
  /** The account's second factor; `required` by the server or any of its organizations. */
  secondFactor?: SecondFactorSummary | undefined;
  /** The provider or directory of the last sign-in; null for a password account. */
  signInProvider?: string | null | undefined;
  /** The last request of any of the account's sessions. */
  lastActiveAt?: number | null | undefined;
  /** The account's memberships, by organization name. */
  orgs?: UserOrg[] | undefined;
  /** Only after a create: the rule's organization the account did not join, and why. */
  notJoined?: NotJoined | undefined;
  /** A technical account: left out of person pickers (RG-41). Absent from older answers. */
  technical?: boolean | undefined;
  /** Who keeps the address up to date (`SCIM` or a directory's name); one account only. */
  emailManagedBy?: string | undefined;
  /** A new address waiting for the person's confirmation; one account only. */
  pendingEmail?: PendingEmail | undefined;
}

/** A change of address that waits for the person to confirm it (RG-15). */
export interface PendingEmail {
  email: string;
  expiresAt: number;
}

const isPendingEmail = shape<PendingEmail>({ email: isString, expiresAt: isNumber });

/** The organization of the rule for new accounts that a new account did not join (quota full). */
export interface NotJoined {
  orgId: string;
  orgName: string;
  reason: string;
}

const isNotJoined = shape<NotJoined>({ orgId: isString, orgName: isString, reason: isString });

/** One membership of an account, as server administration sees it. */
export interface UserOrg {
  id: string;
  name: string;
  role: string;
  /** A custom role's name, a built-in role's key. */
  roleName: string;
  joinedBy: string | null;
  joinedAt: number;
}

const isUserOrg = shape<UserOrg>({
  id: isString,
  name: isString,
  role: isString,
  roleName: isString,
  joinedBy: nullable(isString),
  joinedAt: isNumber,
});

export const isAdminUser = shape<AdminUser>({
  id: isString,
  email: isString,
  name: isString,
  isServerAdmin: isBoolean,
  disabled: isBoolean,
  createdAt: isNumber,
  secondFactor: optionalSummary,
  signInProvider: (value) => value === undefined || nullable(isString)(value),
  lastActiveAt: (value) => value === undefined || nullable(isNumber)(value),
  orgs: (value) => value === undefined || arrayOf(isUserOrg)(value),
  notJoined: (value) => value === undefined || isNotJoined(value),
  technical: (value) => value === undefined || isBoolean(value),
  emailManagedBy: (value) => value === undefined || isString(value),
  pendingEmail: (value) => value === undefined || isPendingEmail(value),
});

/** The filters of the server's account list (docs/api/access.md, "Server administration"). */
export const USER_FILTERS = ["serverAdmins", "locked", "noOrg", "inactive"] as const;
export type UserFilter = (typeof USER_FILTERS)[number];

/** A session of an account, as server administration sees it. */
export interface UserSession {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  /** `password`, `break_glass`, `directory`, `provider`, or empty for older sessions. */
  signInMethod: string;
  current: boolean;
}

const isUserSession = shape<UserSession>({
  id: isString,
  createdAt: isNumber,
  lastSeenAt: isNumber,
  expiresAt: isNumber,
  signInMethod: isString,
  current: isBoolean,
});

export async function fetchUser(userId: string): Promise<AdminUser> {
  return expectShape(await request("GET", `/api/admin/users/${enc(userId)}`), isAdminUser, "user");
}

export function listUserSessions(userId: string, cursor?: string) {
  const path = `/api/admin/users/${enc(userId)}/sessions${query({ cursor })}`;
  return getPage(path, isUserSession, "sessions");
}

/** Signs the account out everywhere; answers how many sessions ended. */
export async function endUserSessions(userId: string): Promise<number> {
  const body = await request("DELETE", `/api/admin/users/${enc(userId)}/sessions`);
  const ended = isRecord(body) ? body.ended : undefined;
  return expectShape(ended, (value): value is number => isNumber(value), "sessions ended");
}

export async function endUserSession(userId: string, sessionId: string) {
  await request("DELETE", `/api/admin/users/${enc(userId)}/sessions/${enc(sessionId)}`);
}

export interface NewUserInput {
  name: string;
  email: string;
  password: string;
  isServerAdmin: boolean;
  /**
   * The organization the account joins at once, with `role`; without it the server's rule for new
   * accounts applies (docs/api/access.md, "Server administration").
   */
  orgId?: string | undefined;
  role?: string | undefined;
}

export type UserPatch = Partial<{
  name: string;
  disabled: boolean;
  isServerAdmin: boolean;
  password: string;
  technical: boolean;
}>;

/** The order of the account list: newest first (default), by name, or most recently active. */
export const USER_SORTS = ["created", "name", "lastActive"] as const;
export type UserSort = (typeof USER_SORTS)[number];

export function listUsers(
  cursor?: string,
  limit?: number,
  search?: {
    q?: string | undefined;
    filter?: UserFilter | undefined;
    /** `local` for password accounts, or a provider's id. */
    source?: string | undefined;
    sort?: UserSort | undefined;
  },
) {
  const params = {
    cursor,
    limit,
    q: search?.q,
    filter: search?.filter,
    source: search?.source,
    sort: search?.sort === "created" ? undefined : search?.sort,
  };
  return getPage(`/api/admin/users${query(params)}`, isAdminUser, "users");
}

export function createUser(input: NewUserInput) {
  return send("POST", "/api/admin/users", input, isAdminUser, "user");
}

export function updateUser(userId: string, patch: UserPatch) {
  return send("PATCH", `/api/admin/users/${enc(userId)}`, patch, isAdminUser, "user");
}

export interface AdminOrg {
  id: string;
  name: string;
  /** People, not service accounts. */
  memberCount: number;
  createdAt: number;
  ownerCount: number;
  dashboards: number;
  datasources: number;
  lastActiveAt: number | null;
  /** In the trash since, and removed for good then; both `null` outside the trash. */
  deletedAt: number | null;
  purgeAt: number | null;
  /** The members quota in force; `null`: no limit. */
  memberLimit: number | null;
  /** The caller's role key here; `null`: they reach it as server admin only. */
  yourRole: string | null;
}

export const isAdminOrg = shape<AdminOrg>({
  id: isString,
  name: isString,
  memberCount: isNumber,
  createdAt: isNumber,
  ownerCount: isNumber,
  dashboards: isNumber,
  datasources: isNumber,
  lastActiveAt: nullable(isNumber),
  deletedAt: nullable(isNumber),
  purgeAt: nullable(isNumber),
  memberLimit: nullable(isNumber),
  yourRole: nullable(isString),
});

/**
 * A page of organizations: how many there are outside the trash, how many rest in it and how
 * many the search and filter find.
 */
export type OrgPage = ListPage<AdminOrg> & { total: number; inTrash: number; matched: number };

function isOrgPage(value: unknown): value is OrgPage {
  return (
    pageOf(isAdminOrg)(value) &&
    isRecord(value) &&
    typeof value.total === "number" &&
    typeof value.inTrash === "number" &&
    typeof value.matched === "number"
  );
}

export const ORG_FILTERS = ["all", "mine", "nearQuota", "trash"] as const;
export type OrgFilter = (typeof ORG_FILTERS)[number] | "active";
export const ORG_SORTS = [
  "created",
  "name",
  "members",
  "dashboards",
  "datasources",
  "lastActive",
] as const;
export type OrgSort = (typeof ORG_SORTS)[number];

/**
 * Organizations on the server; `q` searches the names on the server. Without `view` only those
 * outside the trash, newest first (the pickers); the server's list chooses filter and order.
 */
export async function listOrgs(
  cursor?: string,
  limit?: number,
  q?: string,
  view: { filter: OrgFilter; sort?: OrgSort } = { filter: "active" },
): Promise<OrgPage> {
  const path = `/api/admin/orgs${query({ cursor, limit, q: q?.trim(), filter: view.filter, sort: view.sort })}`;
  return expectShape(await request("GET", path), isOrgPage, "organizations");
}

/** What deleting an organization takes, counted by the server when the dialog opens. */
export interface OrgDeletion {
  name: string;
  dashboards: number;
  datasources: number;
  alertRules: number;
  reports: number;
  teams: number;
  serviceAccounts: number;
  tokens: number;
  publicLinks: number;
  members: number;
  membersOnlyHere: number;
  lastOrganization: boolean;
  trashDays: number;
  /**
   * What the caller confirms with besides the name: the server admin's or the owner's second
   * factor, the owner's password (no second factor), or a sign-in again at their provider (no
   * second factor, no password).
   */
  confirmWith: OrgDeleteConfirmation;
  /** For `provider`: the session signed in at the provider again within the last minutes. */
  signedInAgain: boolean;
}

export const ORG_DELETE_CONFIRMATIONS = [
  "serverAdmin",
  "secondFactor",
  "password",
  "provider",
] as const;
export type OrgDeleteConfirmation = (typeof ORG_DELETE_CONFIRMATIONS)[number];

const isOrgDeletion = shape<OrgDeletion>({
  name: isString,
  dashboards: isNumber,
  datasources: isNumber,
  alertRules: isNumber,
  reports: isNumber,
  teams: isNumber,
  serviceAccounts: isNumber,
  tokens: isNumber,
  publicLinks: isNumber,
  members: isNumber,
  membersOnlyHere: isNumber,
  lastOrganization: isBoolean,
  trashDays: isNumber,
  confirmWith: (value) => ORG_DELETE_CONFIRMATIONS.some((option) => option === value),
  signedInAgain: isBoolean,
});

/** Where a route runs: the server administration, or the organization itself (its owners). */
export type OrgScope = "server" | "org";

function scopedOrgPath(scope: OrgScope, orgId: string, rest: string): string {
  return scope === "server" ? `/api/admin/orgs/${enc(orgId)}${rest}` : orgPath(orgId, rest);
}

export async function fetchOrgDeletion(scope: OrgScope, orgId: string): Promise<OrgDeletion> {
  const path = scopedOrgPath(scope, orgId, "/deletion");
  return expectShape(await request("GET", path), isOrgDeletion, "organization deletion");
}

/**
 * Moves the organization into the trash; `name` as typed to confirm, `password` for an owner
 * without a second factor (`confirmWith: "password"`).
 */
export async function deleteOrg(
  scope: OrgScope,
  orgId: string,
  name: string,
  password?: string,
): Promise<void> {
  await request(
    "DELETE",
    scopedOrgPath(scope, orgId, ""),
    password === undefined ? { name } : { name, password },
  );
}

export function restoreOrg(orgId: string) {
  return send("POST", `/api/admin/orgs/${enc(orgId)}/restore`, {}, isAdminOrg, "organization");
}

export const QUOTA_KINDS = [
  "members",
  "dashboards",
  "datasources",
  "serviceAccounts",
  "tokens",
] as const;
export type QuotaKind = (typeof QUOTA_KINDS)[number];

/** One quota of an organization (docs/api/access.md, "Quotas"); `null` limits are no limit. */
export interface Quota {
  kind: QuotaKind;
  serverDefault: number | null;
  serverMax: number | null;
  orgMax: number | null;
  limit: number | null;
  used: number;
}

const isQuota = shape<Quota>({
  kind: oneOf(...QUOTA_KINDS),
  serverDefault: nullable(isNumber),
  serverMax: nullable(isNumber),
  orgMax: nullable(isNumber),
  limit: nullable(isNumber),
  used: isNumber,
});

const isQuotas = shape<{ quotas: Quota[] }>({ quotas: arrayOf(isQuota) });

export async function fetchQuotas(scope: OrgScope, orgId: string): Promise<Quota[]> {
  const path = scopedOrgPath(scope, orgId, "/quotas");
  return (await expectShape(await request("GET", path), isQuotas, "quotas")).quotas;
}

/**
 * Sets one quota: from the server administration its limit for the organization (0: none,
 * `null`: the server's default), from the organization its own lower one (`null`: not lowered).
 */
export async function setQuota(
  scope: OrgScope,
  orgId: string,
  kind: QuotaKind,
  max: number | null,
): Promise<Quota[]> {
  const path = scopedOrgPath(scope, orgId, "/quotas");
  return (await send("PUT", path, { quotas: [{ kind, max }] }, isQuotas, "quotas")).quotas;
}

export function createOrg(input: { name: string; ownerUserId: string }) {
  return send("POST", "/api/admin/orgs", input, isAdminOrg, "organization");
}

export function renameOrg(orgId: string, name: string) {
  return send("PATCH", `/api/admin/orgs/${enc(orgId)}`, { name }, isAdminOrg, "organization");
}

/** The organization's sign-in rules in force after a reset (docs/api/access.md). */
export interface OrgSignInRules {
  localPassword: unknown;
  twoFactorRequired: unknown;
}

const isOrgSignInRules = (value: unknown): value is OrgSignInRules =>
  isRecord(value) && "localPassword" in value && "twoFactorRequired" in value;

/**
 * Puts an organization's password and second factor rules back to the server's, for a server
 * admin who confirmed their own second factor (`confirmation_required` otherwise).
 */
export function resetOrgSignInRules(orgId: string) {
  return send(
    "PATCH",
    `/api/admin/orgs/${enc(orgId)}/sign-in-rules`,
    { localPassword: "inherit", twoFactorRequired: "inherit" },
    isOrgSignInRules,
    "sign-in rules",
  );
}

/** The providers whose groups an organization may link to its teams (team sync). */
export interface OrgTeamGroups {
  providers: { id: string; name: string; allowed: boolean }[];
}

const isOrgTeamGroups = shape<OrgTeamGroups>({
  providers: arrayOf(
    shape<{ id: string; name: string; allowed: boolean }>({
      id: isString,
      name: isString,
      allowed: isBoolean,
    }),
  ),
});

export async function fetchOrgTeamGroups(orgId: string): Promise<OrgTeamGroups> {
  const path = `/api/admin/orgs/${enc(orgId)}/team-groups`;
  return expectShape(await request("GET", path), isOrgTeamGroups, "team group providers");
}

export function setOrgTeamGroups(orgId: string, providerIds: string[]) {
  const path = `/api/admin/orgs/${enc(orgId)}/team-groups`;
  return send("PUT", path, { providerIds }, isOrgTeamGroups, "team group providers");
}

// The signed-in user's own account

export interface Session {
  id: string;
  createdAt: number;
  /** Updated at most every 5 minutes. */
  lastSeenAt: number;
  expiresAt: number;
  /** The session of this browser. */
  current: boolean;
}

const isSession = shape<Session>({
  id: isString,
  createdAt: isNumber,
  lastSeenAt: isNumber,
  expiresAt: isNumber,
  current: isBoolean,
});

export async function updateMyName(name: string) {
  await request("PATCH", "/api/me", { name });
}

/** Changes the password; the server ends every other session of the account. */
export async function changeMyPassword(input: { current: string; new: string }) {
  await request("POST", "/api/me/password", input);
}

export function listMySessions(cursor?: string) {
  return getPage(`/api/me/sessions${query({ cursor })}`, isSession, "sessions");
}

export async function revokeSession(sessionId: string) {
  await request("DELETE", `/api/me/sessions/${enc(sessionId)}`);
}

/** Leaves one of the user's own organizations (docs/api/access.md, "Leaving an organization"). */
export async function leaveOrg(orgId: string) {
  await request("DELETE", `/api/me/orgs/${enc(orgId)}`);
}

export async function revokeOtherSessions(): Promise<number> {
  const body = await request("POST", "/api/me/sessions/revoke-others");
  const revoked = isRecord(body) ? body.revoked : undefined;
  return expectShape(revoked, (value): value is number => isNumber(value), "revoke others");
}

// Query keys: everything of an organization's administration under one prefix, so a change can
// refresh what depends on it (a removed member also leaves its teams).

export const adminKeys = {
  org: (orgId: string) => ["admin", "org", orgId] as const,
  members: (orgId: string) => ["admin", "org", orgId, "members"] as const,
  teams: (orgId: string) => ["admin", "org", orgId, "teams"] as const,
  team: (orgId: string, teamId: string) => ["admin", "org", orgId, "teams", teamId] as const,
  roles: (orgId: string) => ["admin", "org", orgId, "roles"] as const,
  serviceAccounts: (orgId: string) => ["admin", "org", orgId, "service-accounts"] as const,
  serviceAccount: (orgId: string, accountId: string) =>
    ["admin", "org", orgId, "service-accounts", accountId] as const,
  scim: (orgId: string) => ["admin", "org", orgId, "scim"] as const,
  grants: (orgId: string, type: ResourceType, id: string) =>
    ["admin", "org", orgId, "grants", type, id] as const,
  explain: (orgId: string, permission: string, type?: ResourceType, id?: string) =>
    ["admin", "org", orgId, "explain", permission, type ?? "", id ?? ""] as const,
  orgSettings: (orgId: string) => ["admin", "org", orgId, "settings"] as const,
  quotas: (scope: OrgScope, orgId: string) => ["admin", scope, orgId, "quotas"] as const,
  audit: (orgId: string | null, filter: AuditFilter) =>
    ["admin", "audit", orgId ?? "server", filter] as const,
  server: ["admin", "server"] as const,
  users: ["admin", "server", "users"] as const,
  user: (userId: string) => ["admin", "server", "users", "one", userId] as const,
  userSessions: (userId: string) =>
    ["admin", "server", "users", "one", userId, "sessions"] as const,
  orgs: ["admin", "server", "orgs"] as const,
  orgDetail: (orgId: string) => ["admin", "server", "orgs", "one", orgId] as const,
  accountDeletion: (userId: string) =>
    ["admin", "server", "users", "one", userId, "deletion"] as const,
  serverSettings: ["admin", "server", "settings"] as const,
  sessions: ["admin", "me", "sessions"] as const,
};
