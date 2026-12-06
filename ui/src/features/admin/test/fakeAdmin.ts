import type { FakeServer } from "../../../test/fakeServer";
import { TEST_PASSWORD } from "../../../test/fakeServer";
import type { ClusterView } from "../server/instancesApi";

/**
 * The administration routes of the fake server (test/fakeServer.ts registers them), written from
 * the server's API documents (docs/api/access.md and docs/api/settings-dashboards.md on the
 * server branches), not from the UI's own types: the wire shapes below are declared here on
 * purpose, so a UI that drifts from the server fails these tests.
 *
 * Modelled: `Page<T>` lists with `limit` and `cursor`, request bodies and query strings that
 * reject unknown fields (`422 validation`), route permissions (`403`, from `callerPermissions`),
 * "nobody gives or takes more than they hold", the last owner and last active server admin
 * (`409 conflict`), the custom role limit, versioned settings with `version_conflict` and
 * `current`, and the audit action names the server writes.
 */

interface WireMember {
  userId: string;
  email: string;
  name: string;
  role: string;
  joinedAt: number;
  /** An "IdP decides" group mapping sets the role (docs/api/sso.md). */
  idpManaged?: boolean;
  /** The names of the member's teams. */
  teams?: string[];
  /** A server admin, who keeps full access anyway. */
  serverAdmin?: boolean;
  /** What the caller may do with the member, by the server's guards (lists). */
  canChange?: boolean;
  canRemove?: boolean;
  /** A technical account (RG-41): pickers and people who do not manage members never see it. */
  technical?: boolean;
}

interface WireTeamMember {
  userId: string;
  email: string;
  name: string;
  role: "member" | "maintainer";
  addedAt: number;
  groups?: { group: string; provider: string; since: number }[];
  byHand?: boolean;
  addedByName?: string;
}

interface WireTeam {
  id: string;
  name: string;
  roles: string[];
  memberCount: number;
  createdAt: number;
  admins?: { userId: string; name: string }[];
  callerRole?: "member" | "maintainer" | null;
  spaceFolderId?: string | null;
  spaceDashboards?: number | null;
  groupMembers?: number;
  contactEmail?: string | null;
  timeZone?: string | null;
  startDashboard?: { id: string; title: string } | null;
  startDashboardHidden?: boolean;
}

interface WireRole {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  permissions: string[];
  createdAt: number | null;
}

interface WireGrant {
  id: string;
  subjectType: string;
  subjectId: string;
  subjectName: string;
  resourceType: string;
  resourceId: string;
  level: string;
  createdAt: number;
}

interface WireSetting {
  key: string;
  scope: "server" | "org";
  value: unknown;
  default: unknown;
  source: "env" | "file" | "database" | "default";
  editable: boolean;
  integer?: boolean;
  version: number;
  description: string;
  updatedAt: number | null;
  updatedBy: string | null;
}

interface WireAuditEvent {
  id: string;
  orgId: string | null;
  actorUserId: string | null;
  actorName: string | null;
  actorAddress: string | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  summary: Record<string, unknown>;
  createdAt: number;
  /** The resource's current name, as the list (not the export) sends it. */
  resourceName?: string;
  /** Done through server-admin reach, without a membership. */
  viaServerAdmin?: boolean;
}

interface WireAdminUser {
  id: string;
  email: string;
  name: string;
  isServerAdmin: boolean;
  disabled: boolean;
  createdAt: number;
  technical?: boolean;
  /** SCIM or the directory that manages the address (RG-15). */
  emailManagedBy?: string;
  pendingEmail?: { email: string; expiresAt: number };
}

interface WireAdminOrg {
  id: string;
  name: string;
  memberCount: number;
  createdAt: number;
  ownerCount?: number;
  dashboards?: number;
  datasources?: number;
  lastActiveAt?: number | null;
  deletedAt?: number | null;
  purgeAt?: number | null;
  memberLimit?: number | null;
  yourRole?: string | null;
}

type WireQuota = {
  kind: string;
  serverDefault: number | null;
  serverMax: number | null;
  orgMax: number | null;
  limit: number | null;
  used: number;
};

const QUOTA_KINDS = ["members", "dashboards", "datasources", "serviceAccounts", "tokens"];

/** An organization as the server sends it: the fields a test leaves out at their defaults. */
function wireOrg(org: WireAdminOrg) {
  return {
    ownerCount: 1,
    dashboards: 0,
    datasources: 0,
    lastActiveAt: null,
    deletedAt: null,
    purgeAt: null,
    memberLimit: null,
    yourRole: null,
    ...org,
  };
}

/** The quotas of `orgId` in the fake: what is stored, the limit the smaller one. */
function quotasOf(state: FakeAdminState, orgId: string): WireQuota[] {
  return QUOTA_KINDS.map((kind) => {
    const stored = state.quotas[`${orgId}:${kind}`] ?? { serverMax: null, orgMax: null };
    const ceiling = stored.serverMax === 0 ? null : stored.serverMax;
    const limit =
      ceiling === null
        ? stored.orgMax
        : stored.orgMax === null
          ? ceiling
          : Math.min(ceiling, stored.orgMax);
    return {
      kind,
      serverDefault: null,
      ...stored,
      limit,
      used: kind === "members" ? state.members.length : 0,
    };
  });
}

/** Sets quotas from a request body; `scope` says whose limit. */
function setQuotas(state: FakeAdminState, orgId: string, input: unknown, scope: "server" | "org") {
  const fields = body(input, ["quotas"]);
  const changes = Array.isArray(fields.quotas) ? fields.quotas : [];
  for (const change of changes as { kind: string; max: number | null }[]) {
    if (!QUOTA_KINDS.includes(change.kind)) {
      refuse("validation", "quotas");
    }
    const key = `${orgId}:${change.kind}`;
    const stored = state.quotas[key] ?? { serverMax: null, orgMax: null };
    if (scope === "server") {
      stored.serverMax = change.max;
    } else {
      const ceiling = stored.serverMax === 0 ? null : stored.serverMax;
      if (change.max !== null && ceiling !== null && change.max > ceiling) {
        refuse("validation", change.kind, {
          reason: "orgs.quota_above_server",
          params: { limit: String(ceiling) },
        });
      }
      stored.orgMax = change.max;
    }
    state.quotas[key] = stored;
  }
  return json(200, { quotas: quotasOf(state, orgId) });
}

/** What deleting `org` takes, as the server counts it. */
function deletionOf(
  state: FakeAdminState,
  org: { name: string },
  confirmWith: FakeAdminState["deleteConfirm"] | "serverAdmin",
) {
  return {
    confirmWith,
    signedInAgain: state.signedInAgain,
    name: org.name,
    dashboards: 3,
    datasources: 1,
    alertRules: 0,
    reports: 0,
    teams: state.teams.length,
    serviceAccounts: 0,
    tokens: 0,
    publicLinks: 0,
    members: state.members.length,
    membersOnlyHere: 1,
    lastOrganization: state.orgs.length <= 1,
    trashDays: 30,
  };
}

interface WireSession {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  current: boolean;
}

type WireExplainSource = Record<string, unknown> & { kind: string };

export interface FakeAdminState {
  /** Accounts made in the server administration that joined an organization at once. */
  createdJoins: { userId: string; orgId: string; role: string }[];
  /** The rule for new accounts names an organization that is full: creates without a pick skip it. */
  fullRuleOrg?: { orgId: string; orgName: string } | undefined;
  /** What the signed-in member holds in the organization; every permission by default. */
  callerPermissions: Set<string>;
  /** Whether the caller manages access to every resource (from a role or an admin grant). */
  managesResources: boolean;
  members: WireMember[];
  /** Accounts signed out everywhere through the server administration. */
  endedSessions: Set<string>;
  /** Who took over a deleted account's content, per organization (RG-7). */
  accountTransfers: { userId: string; orgId: string; to: string }[];
  teams: (WireTeam & { members: WireTeamMember[] })[];
  roles: WireRole[];
  grants: WireGrant[];
  explain: WireExplainSource[];
  orgSettings: WireSetting[];
  audit: WireAuditEvent[];
  users: WireAdminUser[];
  /** Accounts that belong to another organization: they join only by invitation. */
  elsewhere: Set<string>;
  /** Owners and admins without a provider sign-in into the organization (`/sign-in/password-only`). */
  passwordOnly: { userId: string; name: string; email: string; role: string }[];
  orgs: WireAdminOrg[];
  /** Quotas by `orgId:kind`: what a server admin set and what the organization lowered. */
  quotas: Record<string, { serverMax: number | null; orgMax: number | null }>;
  /** Organizations their owners deleted (`DELETE /api/orgs/{orgId}`). */
  deletedOrgs: string[];
  /** How the signed-in owner confirms deleting their organization (`confirmWith`). */
  deleteConfirm: "secondFactor" | "password" | "provider";
  /** For `provider`: the session signed in at the provider again just now. */
  signedInAgain: boolean;
  serverSettings: WireSetting[];
  sessions: WireSession[];
  password: string;
  /** Items per list page when the request names no limit; tests lower it to exercise paging. */
  pageSize: number;
  /** The server's query cache (`/api/admin/query-cache`). */
  queryCache: {
    enabled: boolean;
    maxBytes: number;
    entries: number;
    bytes: number;
    hits: number;
    misses: number;
  };
  /** The servers on the database (`/api/admin/instances`). */
  instances: ClusterView;
  /** People removed by hand while groups still lead them in (`/members-removed`). */
  removed: {
    userId: string;
    email: string;
    name: string;
    role: string;
    byName: string | null;
    removedAt: number;
    groups: { group: string; provider: string; since: number }[];
    /** A locked account: readmitting it is refused (`members.account_locked`). */
    locked?: boolean;
  }[];
  /** Team rows an "IdP entscheidet" group keeps, as `teamId:userId` (`sso.team_managed`). */
  teamKept: string[];
  /** Sign-in providers, and whether the organization may link teams to their groups. */
  providers: { id: string; name: string; allowed: boolean }[];
  /** Team sync: teams linked to groups of providers (`/teams/{id}/groups`). */
  teamLinks: {
    id: string;
    teamId: string;
    providerId: string;
    group: string;
    createdByName: string | null;
    createdAt: number;
    people: number;
  }[];
}

const DAY = 86_400_000;
// A fixed point in time (2026-03-01), so dates in tests do not depend on the clock.
const T0 = Date.UTC(2026, 2, 1);

// The catalog and the built-in roles as the server pins them (server/src/authz.rs).
const ALL_PERMISSIONS = [
  "dashboards:read",
  "dashboards:write",
  "dashboards:delete",
  "dashboards:share",
  "dashboards:public",
  "folders:read",
  "folders:write",
  "folders:permissions",
  "datasources:query",
  "datasources:read",
  "datasources:write",
  "datasources:permissions",
  "analyses:read",
  "analyses:write",
  "data:export",
  "annotations:write",
  "alerts:read",
  "alerts:write",
  "alerts:contacts",
  "teams:read",
  "teams:write",
  "teams:members",
  "users:read",
  "users:invite",
  "users:write",
  "roles:read",
  "roles:write",
  "serviceaccounts:write",
  "audit:read",
  "plugins:configure",
  "settings:read",
  "settings:write",
  "provisioning:read",
  "provisioning:write",
  "rights:automate",
  "org:write",
  "org:delete",
];
const VIEWER = ["dashboards:read", "folders:read", "analyses:read", "alerts:read", "teams:read"];
const EDITOR = [
  ...VIEWER,
  "dashboards:write",
  "dashboards:delete",
  "dashboards:share",
  "folders:write",
  "datasources:query",
  "datasources:read",
  "analyses:write",
  "data:export",
  "annotations:write",
  "alerts:write",
  "users:read",
];
const OWNER = ALL_PERMISSIONS;
const ADMIN = ALL_PERMISSIONS.filter(
  (permission) => permission !== "org:delete" && permission !== "rights:automate",
);

function builtInRole(id: string, permissions: string[]): WireRole {
  return { id, name: id, description: "", builtin: true, permissions, createdAt: null };
}

function setting(
  key: string,
  scope: "server" | "org",
  value: unknown,
  extra: Partial<WireSetting> = {},
): WireSetting {
  return {
    key,
    scope,
    value,
    default: value,
    source: "default",
    editable: true,
    version: 0,
    description: `The setting ${key}`,
    updatedAt: null,
    updatedBy: null,
    ...extra,
  };
}

function initialState(server: FakeServer): FakeAdminState {
  const me = server.state.user;
  const orgId = me.orgs[0]?.id ?? null;
  return {
    createdJoins: [],
    callerPermissions: new Set(ALL_PERMISSIONS),
    managesResources: true,
    endedSessions: new Set(),
    accountTransfers: [],
    members: [
      { userId: me.id, email: me.email, name: me.name, role: "owner", joinedAt: T0 },
      {
        userId: "u2",
        email: "grace@example.com",
        name: "Grace Hopper",
        role: "editor",
        joinedAt: T0 + DAY,
      },
      {
        userId: "u3",
        email: "alan@example.com",
        name: "Alan Turing",
        role: "viewer",
        joinedAt: T0 + 2 * DAY,
      },
    ],
    teams: [
      {
        id: "t1",
        name: "Analysts",
        roles: [],
        memberCount: 1,
        createdAt: T0,
        members: [
          {
            userId: "u2",
            email: "grace@example.com",
            name: "Grace Hopper",
            role: "maintainer",
            addedAt: T0,
          },
        ],
      },
    ],
    roles: [
      builtInRole("owner", OWNER),
      builtInRole("admin", ADMIN),
      builtInRole("editor", EDITOR),
      builtInRole("viewer", VIEWER),
      {
        id: "r1",
        name: "Auditor",
        description: "Reads the audit log",
        builtin: false,
        permissions: ["audit:read"],
        createdAt: T0,
      },
    ],
    grants: [
      {
        id: "g1",
        subjectType: "team",
        subjectId: "t1",
        subjectName: "Analysts",
        resourceType: "dashboard",
        resourceId: "d1",
        level: "edit",
        createdAt: T0,
      },
    ],
    explain: [
      { kind: "orgRole", role: "owner" },
      { kind: "teamRole", teamId: "t1", teamName: "Analysts", role: "r1", roleName: "Auditor" },
    ],
    orgSettings: [setting("dashboards.default_time_range", "org", { from: "now-6h", to: "now" })],
    audit: [
      {
        id: "a1",
        orgId,
        action: "team.created",
        actorUserId: me.id,
        actorName: me.name,
        actorAddress: "192.0.2.10",
        resourceType: "team",
        resourceId: "t1",
        summary: { teamId: "t1" },
        resourceName: "Analysts",
        createdAt: T0 + 3 * DAY,
      },
      {
        id: "a2",
        orgId: null,
        action: "auth.signed_in",
        actorUserId: "u2",
        actorName: "Grace Hopper",
        actorAddress: "192.0.2.11",
        resourceType: null,
        resourceId: null,
        summary: {},
        createdAt: T0 + 2 * DAY,
      },
      {
        id: "a3",
        orgId,
        action: "settings.updated",
        actorUserId: null,
        actorName: null,
        actorAddress: null,
        resourceType: "setting",
        resourceId: "dashboards.default_time_range",
        summary: { key: "dashboards.default_time_range", version: 2 },
        createdAt: T0 + DAY,
      },
      {
        id: "a4",
        orgId,
        action: "plugin.future_action",
        actorUserId: null,
        actorName: null,
        actorAddress: null,
        resourceType: null,
        resourceId: null,
        summary: { fields: ["name", "role"] },
        createdAt: T0,
      },
    ],
    elsewhere: new Set(),
    passwordOnly: [],
    users: [
      {
        id: me.id,
        email: me.email,
        name: me.name,
        isServerAdmin: me.isServerAdmin,
        disabled: false,
        createdAt: T0,
      },
      {
        id: "u2",
        email: "grace@example.com",
        name: "Grace Hopper",
        isServerAdmin: false,
        disabled: false,
        createdAt: T0 + DAY,
      },
      {
        id: "u3",
        email: "alan@example.com",
        name: "Alan Turing",
        isServerAdmin: false,
        disabled: false,
        createdAt: T0 + 2 * DAY,
      },
    ],
    orgs: me.orgs.map((org) => ({ id: org.id, name: org.name, memberCount: 3, createdAt: T0 })),
    quotas: {},
    deletedOrgs: [],
    deleteConfirm: "password",
    signedInAgain: false,
    removed: [],
    teamKept: [],
    providers: [{ id: "p1", name: "Entra ID", allowed: true }],
    teamLinks: [],
    serverSettings: [
      setting("audit.retention_days", "server", 365, {
        source: "env",
        editable: false,
        description: "How long audit events are kept",
      }),
      setting("datasources.query_timeout_secs", "server", 30, {
        source: "file",
        editable: false,
      }),
      setting("appearance.default_theme", "server", "system"),
      setting("appearance.default_theme_light", "server", "light"),
      setting("appearance.default_theme_dark", "server", "dark"),
      setting("datasources.max_rows", "server", 100000),
      setting("graph.max_exploration_bytes", "server", 2_000_000, { integer: true }),
      setting("graph.max_note_chars", "server", 2000, { integer: true }),
      setting("sessions.lifetime_hours", "server", 720, { editable: false }),
    ],
    sessions: [
      {
        id: "s1",
        createdAt: T0 + 2 * DAY,
        lastSeenAt: T0 + 3 * DAY,
        expiresAt: T0 + 30 * DAY,
        current: true,
      },
      {
        id: "s2",
        createdAt: T0 + DAY,
        lastSeenAt: T0 + DAY,
        expiresAt: T0 + 29 * DAY,
        current: false,
      },
      { id: "s3", createdAt: T0, lastSeenAt: T0, expiresAt: T0 + 28 * DAY, current: false },
    ],
    password: TEST_PASSWORD,
    pageSize: 50,
    queryCache: {
      enabled: true,
      maxBytes: 268_435_456,
      entries: 12,
      bytes: 3_400_000,
      hits: 30,
      misses: 10,
    },
    instances: {
      mode: "cluster",
      database: "postgres",
      transport: "notify",
      leaderSince: T0,
      leaderTerm: 3,
      heartbeatSecs: 5,
      leaseSecs: 15,
      instances: [
        {
          id: "0196f2c1-aaaa-7000-8000-000000000001",
          host: "kalzit-a",
          version: "0.5.0",
          address: "0.0.0.0:3000",
          startedAt: T0,
          heartbeatAt: T0 + DAY,
          stoppedAt: null,
          alive: true,
          leader: true,
          current: true,
        },
        {
          id: "0196f2c1-bbbb-7000-8000-000000000002",
          host: "kalzit-b",
          version: "0.4.1",
          address: "0.0.0.0:3000",
          startedAt: T0,
          heartbeatAt: T0 + DAY,
          stoppedAt: null,
          alive: true,
          leader: false,
          current: false,
        },
        {
          id: "0196f2c1-cccc-7000-8000-000000000003",
          host: "kalzit-c",
          version: "0.4.1",
          address: "0.0.0.0:3000",
          startedAt: T0,
          heartbeatAt: T0,
          stoppedAt: T0 + 1000,
          alive: false,
          leader: false,
          current: false,
        },
      ],
    },
  };
}

const states = new WeakMap<FakeServer, FakeAdminState>();

/** The administration data of a fake server, created on first use; tests read and change it. */
export function fakeAdmin(server: FakeServer): FakeAdminState {
  let state = states.get(server);
  if (state === undefined) {
    state = initialState(server);
    states.set(server, state);
  }
  return state;
}

// Answers

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function error(status: number, code: string, field?: string, extra: object = {}): Response {
  const message = `server message for ${code}`;
  // A reason and its params belong to the error itself, like on the server; the rest (for
  // example the current version of a conflict) sits next to it.
  const { reason, params, ...rest } = extra as { reason?: string; params?: object };
  const detail = reason === undefined ? {} : params === undefined ? { reason } : { reason, params };
  return json(status, {
    error: field === undefined ? { code, message, ...detail } : { code, message, field, ...detail },
    ...rest,
  });
}

const STATUS: Record<string, number> = {
  validation: 422,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  version_conflict: 409,
  unauthenticated: 401,
};

/** A refusal; thrown inside handlers and turned into the error answer. */
class Refusal {
  constructor(
    readonly code: string,
    readonly field?: string,
    readonly extra: object = {},
  ) {}
}

function refuse(code: string, field?: string, extra?: object): never {
  throw new Refusal(code, field, extra);
}

const noContent = () => new Response(null, { status: 204 });

// Request checks, as the server does them

type Input = Record<string, unknown>;

/** Bodies reject unknown fields and missing required ones. */
function body(
  input: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Input {
  const record = (input ?? {}) as Input;
  for (const name of Object.keys(record)) {
    if (!required.includes(name) && !optional.includes(name)) {
      refuse("validation", name);
    }
  }
  for (const name of required) {
    if (record[name] === undefined) {
      refuse("validation", name);
    }
  }
  return record;
}

/** Query strings reject unknown parameters. */
function params(search: URLSearchParams, allowed: readonly string[]): URLSearchParams {
  for (const name of search.keys()) {
    if (!allowed.includes(name)) {
      refuse("validation", name);
    }
  }
  return search;
}

const PAGING = ["limit", "cursor"];

function page<T>(items: readonly T[], search: URLSearchParams, size: number): Response {
  return json(200, pageBody(items, search, size));
}

function pageBody<T>(items: readonly T[], search: URLSearchParams, size: number) {
  const limitText = search.get("limit");
  const limit = limitText === null ? size : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    refuse("validation", "limit");
  }
  const cursorText = search.get("cursor");
  const start = cursorText === null ? 0 : Number(cursorText);
  if (!Number.isInteger(start) || start < 0) {
    refuse("validation", "cursor");
  }
  const end = start + Math.min(limit, size);
  return {
    items: items.slice(start, end),
    nextCursor: end < items.length ? String(end) : null,
  };
}

let nextId = 100;
const newId = (prefix: string) => `${prefix}${nextId++}`;

function needs(state: FakeAdminState, permission: string): void {
  if (!state.callerPermissions.has(permission)) {
    refuse("forbidden");
  }
}

function roleKeyPermissions(state: FakeAdminState, key: string): string[] | undefined {
  return state.roles.find((role) => role.id === key)?.permissions;
}

/** Nobody gives or takes away what they do not hold. */
function holds(state: FakeAdminState, permissions: readonly string[]): void {
  if (!permissions.every((permission) => state.callerPermissions.has(permission))) {
    refuse("forbidden");
  }
}

function holdsRoles(state: FakeAdminState, keys: readonly string[]): void {
  for (const key of keys) {
    holds(state, roleKeyPermissions(state, key) ?? []);
  }
}

function name(value: unknown, field = "name"): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed === "" || trimmed.length > 100 || /\p{Cc}/u.test(trimmed)) {
    refuse("validation", field);
  }
  return trimmed;
}

/**
 * Answers an administration route, or undefined when the path is not one of them. Registered in
 * test/fakeServer.ts before its final not_found.
 */
/** The parts of an organization whose changes change rights, as the server marks them. */
const RIGHTS_PARTS = new Set(["members", "teams", "roles", "grants"]);

/** A successful change of rights carries `Kalzit-Rights-Changed`, as on the server. */
function rightsChanged(answer: Response): Response {
  if (!answer.ok) {
    return answer;
  }
  const headers = new Headers(answer.headers);
  headers.set("Kalzit-Rights-Changed", "1");
  return new Response(answer.body, { status: answer.status, headers });
}

export function handleAdminRoute(
  server: FakeServer,
  rawPath: string,
  method: string,
  input: unknown,
): Response | undefined {
  const url = new URL(rawPath, "http://kalzit.test");
  const path = url.pathname;
  // The organization's own deletion (`DELETE /api/orgs/{orgId}`) has no part after the id.
  const isOrg =
    path.startsWith("/api/orgs/") && (path.split("/").length > 4 || method === "DELETE");
  const isAdmin = path.startsWith("/api/admin/");
  const isMe = path.startsWith("/api/me") && !(path === "/api/me" && method === "GET");
  if (!isOrg && !isAdmin && !isMe) {
    return undefined;
  }
  if (!server.state.signedIn) {
    return error(401, "unauthenticated");
  }
  const state = fakeAdmin(server);
  try {
    if (isMe) {
      return handleMe(server, state, path, method, input, url.searchParams);
    }
    if (isAdmin) {
      if (!server.state.user.isServerAdmin) {
        return error(403, "forbidden");
      }
      return handleServerAdmin(server, state, path, method, input, url.searchParams);
    }
    const [, , , orgId = "", ...rest] = path.split("/").map(decodeURIComponent);
    if (!server.state.user.orgs.some((org) => org.id === orgId)) {
      return error(404, "not_found");
    }
    const answer = handleOrg(server, state, orgId, rest, method, input, url.searchParams);
    return method !== "GET" && RIGHTS_PARTS.has(rest[0] ?? "") ? rightsChanged(answer) : answer;
  } catch (caught) {
    if (caught instanceof Refusal) {
      return error(STATUS[caught.code] ?? 500, caught.code, caught.field, caught.extra);
    }
    throw caught;
  }
}

function handleMe(
  server: FakeServer,
  state: FakeAdminState,
  path: string,
  method: string,
  input: unknown,
  search: URLSearchParams,
): Response {
  if (path === "/api/me" && method === "PATCH") {
    const fields = body(input, ["name"]);
    server.state.user = { ...server.state.user, name: name(fields.name) };
    return json(200, server.state.user);
  }
  if (path === "/api/me/password" && method === "POST") {
    const fields = body(input, ["current", "new"]);
    if (fields.current !== state.password) {
      refuse("validation", "current");
    }
    if (typeof fields.new !== "string" || Array.from(fields.new).length < 12) {
      refuse("validation", "new");
    }
    state.password = fields.new;
    state.sessions = state.sessions.filter((session) => session.current);
    return noContent();
  }
  if (path === "/api/me/sessions" && method === "GET") {
    return page(state.sessions, params(search, PAGING), state.pageSize);
  }
  if (path === "/api/me/sessions/revoke-others" && method === "POST") {
    const revoked = state.sessions.filter((session) => !session.current).length;
    state.sessions = state.sessions.filter((session) => session.current);
    return json(200, { revoked });
  }
  // Leaving an organization; as here the only owner, an owner stays.
  const leaving = /^\/api\/me\/orgs\/([^/]+)$/.exec(path);
  if (leaving !== null && method === "DELETE") {
    const org = server.state.user.orgs.find((candidate) => candidate.id === leaving[1]);
    if (org === undefined) {
      refuse("not_found");
    }
    if (org.role === "owner") {
      return json(409, {
        error: { code: "conflict", message: "last owner", reason: "members.last_owner" },
      });
    }
    server.state.user = {
      ...server.state.user,
      orgs: server.state.user.orgs.filter((candidate) => candidate.id !== org.id),
    };
    return noContent();
  }
  const session = /^\/api\/me\/sessions\/([^/]+)$/.exec(path);
  if (session !== null && method === "DELETE") {
    if (!state.sessions.some((candidate) => candidate.id === session[1])) {
      refuse("not_found");
    }
    state.sessions = state.sessions.filter((candidate) => candidate.id !== session[1]);
    return noContent();
  }
  return refuse("not_found");
}

function owners(state: FakeAdminState): number {
  // Disabled owners do not count (docs/api/access.md, "An enabled owner remains").
  return state.members.filter(
    (member) =>
      member.role === "owner" &&
      state.users.find((user) => user.id === member.userId)?.disabled !== true,
  ).length;
}

function handleOrg(
  server: FakeServer,
  state: FakeAdminState,
  orgId: string,
  rest: string[],
  method: string,
  input: unknown,
  search: URLSearchParams,
): Response {
  const [area, id, sub, subId] = rest;

  if (area === "quotas" && id === undefined && method === "GET") {
    return json(200, { quotas: quotasOf(state, orgId) });
  }
  if (area === "quotas" && id === undefined && method === "PUT") {
    return setQuotas(state, orgId, input, "org");
  }
  if (area === undefined && method === "DELETE") {
    const org = server.state.user.orgs.find((candidate) => candidate.id === orgId);
    const typed = String(body(input, ["name"], ["password"]).name)
      .trim()
      .toLowerCase();
    if (typed !== (org?.name ?? "").trim().toLowerCase()) {
      refuse("validation", "name", { reason: "orgs.name_mismatch" });
    }
    if (state.deleteConfirm === "provider" && !state.signedInAgain) {
      refuse("confirmation_required");
    }
    if (state.deleteConfirm === "password") {
      const given = body(input, ["name"], ["password"]).password;
      if (given === undefined) {
        refuse("validation", "password", { reason: "orgs.password_required" });
      }
      if (given !== TEST_PASSWORD) {
        refuse("validation", "password");
      }
    }
    state.deletedOrgs.push(orgId);
    return noContent();
  }
  if (area === "deletion" && id === undefined && method === "GET") {
    const org = server.state.user.orgs.find((candidate) => candidate.id === orgId);
    return json(200, deletionOf(state, { name: org?.name ?? "" }, state.deleteConfirm));
  }

  if (area === "admin" && id === "summary" && method === "GET") {
    // As the server: a number only where the caller may open its section.
    const may = (permission: string) => state.callerPermissions.has(permission);
    return json(200, {
      ...(may("users:read") ? { members: state.members.length } : {}),
      ...(may("teams:read") ? { teams: state.teams.length } : {}),
      ...(may("roles:read") ? { roles: state.roles.length } : {}),
      ...(may("serviceaccounts:write")
        ? // The fake models no service accounts (they have their own fake).
          { serviceAccounts: 0 }
        : {}),
      ...(server.state.user.isServerAdmin
        ? { users: state.users.length, orgs: state.orgs.length }
        : {}),
    });
  }
  if (area === "members") {
    return members(state, id, method, input, search);
  }
  if (area === "members-removed") {
    needs(state, "users:write");
    if (id === undefined && method === "GET") {
      return json(200, { items: state.removed });
    }
    const person = state.removed.find((candidate) => candidate.userId === id);
    if (person === undefined || method !== "POST") {
      refuse("not_found");
    }
    if (person.locked === true) {
      return json(409, {
        error: { code: "conflict", message: "locked", reason: "members.account_locked" },
      });
    }
    const role = person.role === "owner" ? "admin" : person.role;
    holds(state, roleKeyPermissions(state, role) ?? ALL_PERMISSIONS);
    state.removed = state.removed.filter((candidate) => candidate !== person);
    const member = {
      userId: person.userId,
      email: person.email,
      name: person.name,
      role,
      joinedAt: T0 + 30 * DAY,
      joinedBy: "direct",
      groups: person.groups,
    };
    state.members.push(member);
    return json(201, member);
  }
  if (area === "teams") {
    return teams(server, state, id, sub, subId, method, input, search);
  }
  if (area === "roles") {
    return roles(state, id, sub, method, input, search);
  }
  if (area === "grants") {
    return grants(state, id, method, input, search);
  }
  if (area === "explain" && id === undefined && method === "GET") {
    params(search, ["permission", "resourceType", "resourceId"]);
    const permission = search.get("permission");
    if (permission === null || !ALL_PERMISSIONS.includes(permission)) {
      refuse("validation", "permission");
    }
    if ((search.get("resourceType") === null) !== (search.get("resourceId") === null)) {
      refuse("validation", "resourceType");
    }
    const sources = state.callerPermissions.has(permission) ? state.explain : [];
    if (sources.length > 0) {
      return json(200, { permission, allowed: true, sources });
    }
    // "Why not": the roles that give it, built-in ones strongest first, then custom ones.
    // Custom roles by name only for those who read roles; the others get a count.
    const giving = state.roles.filter((role) => role.permissions.includes(permission));
    const named = state.callerPermissions.has("roles:read");
    const givenBy = giving
      .filter((role) => named || role.builtin)
      .map((role) => ({ role: role.id, roleName: role.name }));
    const custom = giving.filter((role) => !role.builtin).length;
    return json(200, {
      permission,
      allowed: false,
      sources,
      givenBy,
      ...(named ? {} : { customRolesGiving: custom }),
    });
  }
  if (area === "sign-in" && id === "password-only" && method === "GET") {
    needs(state, "settings:write");
    const people = state.callerPermissions.has("users:read") ? state.passwordOnly : null;
    return json(200, { count: state.passwordOnly.length, people });
  }
  if (area === "settings") {
    needs(state, id === undefined ? "settings:read" : "settings:write");
    if (id === undefined && method === "GET") {
      return page(state.orgSettings, params(search, PAGING), state.pageSize);
    }
    return (
      settingsExtras(server, state.orgSettings, "org", id, method, input) ??
      patchSetting(server, state.orgSettings, id, method, input)
    );
  }
  if (area === "audit" && id === undefined && method === "GET") {
    needs(state, "audit:read");
    return audit(
      state.audit.filter((event) => event.orgId === orgId),
      search,
      state.pageSize,
      false,
    );
  }
  return refuse("not_found");
}

function members(
  state: FakeAdminState,
  id: string | undefined,
  method: string,
  input: unknown,
  search: URLSearchParams,
): Response {
  if (id === undefined && method === "GET") {
    needs(state, "users:read");
    const query = params(search, [...PAGING, "picker"]);
    // As the server: technical accounts only for people who manage members, never in a picker.
    const shows = state.callerPermissions.has("users:write") && query.get("picker") !== "true";
    const listed = shows ? state.members : state.members.filter((member) => !member.technical);
    return page(listed, query, state.pageSize);
  }
  needs(state, "users:write");
  if (id === undefined && method === "POST") {
    const fields = body(input, ["email", "role"]);
    const email = String(fields.email).trim().toLowerCase();
    const user = state.users.find((candidate) => candidate.email === email);
    if (!email.includes("@")) {
      refuse("validation", "email");
    }
    const permissions = roleKeyPermissions(state, String(fields.role));
    if (permissions === undefined) {
      refuse("validation", "role");
    }
    if (user !== undefined && state.members.some((member) => member.userId === user.id)) {
      refuse("conflict", "email", { reason: "members.already_member" });
    }
    // No account answers as one that cannot be added directly: the answer does not tell which
    // addresses have an account.
    if (user === undefined || state.elsewhere.has(user.id)) {
      return json(409, {
        error: {
          code: "conflict",
          message: "invite instead",
          field: "email",
          reason: "members.invite_instead",
        },
      });
    }
    holds(state, permissions);
    const member = {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: String(fields.role),
      joinedAt: T0 + 10 * DAY,
    };
    state.members.push(member);
    return json(201, member);
  }
  const member = state.members.find((candidate) => candidate.userId === id);
  if (member === undefined) {
    refuse("not_found");
  }
  if (member.idpManaged === true && (method === "PATCH" || method === "DELETE")) {
    return json(409, {
      error: { code: "conflict", message: "role managed", reason: "sso.role_managed" },
    });
  }
  holds(state, roleKeyPermissions(state, member.role) ?? ALL_PERMISSIONS);
  const lastOwner = member.role === "owner" && owners(state) === 1;
  if (method === "PATCH") {
    const fields = body(input, ["role"]);
    const permissions = roleKeyPermissions(state, String(fields.role));
    if (permissions === undefined) {
      refuse("validation", "role");
    }
    holds(state, permissions);
    if (lastOwner && fields.role !== "owner") {
      refuse("conflict", undefined, { reason: "members.last_owner" });
    }
    member.role = String(fields.role);
    return json(200, member);
  }
  if (method === "DELETE") {
    if (lastOwner) {
      refuse("conflict", undefined, { reason: "members.last_owner" });
    }
    state.members = state.members.filter((candidate) => candidate !== member);
    return noContent();
  }
  return refuse("not_found");
}

/** A team as the server answers it: its Team-Admins and the caller's own role in it. */
function teamView(team: FakeAdminState["teams"][number], caller: string): WireTeam {
  const { members: _members, ...view } = team;
  return {
    ...view,
    memberCount: team.members.length,
    admins: team.members
      .filter((member) => member.role === "maintainer")
      .map((member) => ({ userId: member.userId, name: member.name })),
    callerRole: team.members.find((member) => member.userId === caller)?.role ?? null,
    spaceFolderId: team.spaceFolderId ?? null,
    spaceDashboards: team.spaceFolderId == null ? null : (team.spaceDashboards ?? 0),
  };
}

function teams(
  server: FakeServer,
  state: FakeAdminState,
  id: string | undefined,
  sub: string | undefined,
  subId: string | undefined,
  method: string,
  input: unknown,
  search: URLSearchParams,
): Response {
  if (id === undefined && method === "GET") {
    needs(state, "teams:read");
    const caller = server.state.user.id;
    return page(
      state.teams.map((team) => teamView(team, caller)),
      params(search, PAGING),
      state.pageSize,
    );
  }
  if (id === undefined && method === "POST") {
    needs(state, "teams:write");
    const teamName = name(body(input, ["name"]).name);
    if (state.teams.some((team) => team.name.toLowerCase() === teamName.toLowerCase())) {
      refuse("conflict", "name");
    }
    const team = {
      id: newId("t"),
      name: teamName,
      roles: [],
      memberCount: 0,
      createdAt: T0,
      members: [],
    };
    state.teams.push(team);
    return json(201, teamView(team, server.state.user.id));
  }
  const team = state.teams.find((candidate) => candidate.id === id);
  if (team === undefined) {
    refuse("not_found");
  }
  const caller = server.state.user.id;
  // Team-Admins rename their team and set the roles they hold (docs/api/access.md, Teams).
  const teamAdmin = team.members.some(
    (member) => member.userId === caller && member.role === "maintainer",
  );
  if (sub === undefined) {
    if (method === "GET") {
      needs(state, "teams:read");
      return json(200, teamView(team, caller));
    }
    if (method === "PATCH") {
      if (!teamAdmin) {
        needs(state, "teams:write");
      }
      // The name and the settings (RG-42): absent keeps, null clears.
      const patch = body(input, [], ["name", "contactEmail", "startDashboardId", "timeZone"]);
      if (patch.name !== undefined) {
        const teamName = name(patch.name);
        if (
          state.teams.some(
            (other) => other !== team && other.name.toLowerCase() === teamName.toLowerCase(),
          )
        ) {
          refuse("conflict", "name");
        }
        team.name = teamName;
      }
      if (patch.contactEmail !== undefined) {
        const email = typeof patch.contactEmail === "string" ? patch.contactEmail.trim() : "";
        if (email !== "" && !email.includes("@")) {
          refuse("validation", "contactEmail", { reason: "teams.contact_email_invalid" });
        }
        team.contactEmail = email === "" ? null : email;
      }
      if (patch.timeZone !== undefined) {
        team.timeZone = typeof patch.timeZone === "string" ? patch.timeZone : null;
      }
      if (patch.startDashboardId !== undefined) {
        const id = patch.startDashboardId;
        team.startDashboard = typeof id === "string" ? { id, title: id } : null;
        delete team.startDashboardHidden;
      }
      return json(200, teamView(team, caller));
    }
    needs(state, "teams:write");
    if (method === "DELETE") {
      holdsRoles(state, team.roles);
      state.teams = state.teams.filter((candidate) => candidate !== team);
      return noContent();
    }
  }
  if (sub === "roles" && method === "PUT") {
    if (!teamAdmin) {
      needs(state, "teams:write");
    }
    const roles = body(input, ["roles"]).roles;
    if (!Array.isArray(roles)) {
      refuse("validation", "roles");
    }
    const next = [...new Set(roles.map(String))].sort();
    if (
      next.length > 20 ||
      next.some((key) => key === "owner" || roleKeyPermissions(state, key) === undefined)
    ) {
      refuse("validation", "roles");
    }
    // Only the roles added or removed are checked against what the caller holds.
    holdsRoles(state, [
      ...next.filter((key) => !team.roles.includes(key)),
      ...team.roles.filter((key) => !next.includes(key)),
    ]);
    team.roles = next;
    return json(200, teamView(team, caller));
  }
  if (sub === "candidates" && method === "GET") {
    if (!state.callerPermissions.has("teams:members") && !teamAdmin) {
      refuse("forbidden");
    }
    const needle = (search.get("q") ?? "").toLowerCase();
    return json(
      200,
      state.members
        .filter((member) => !team.members.some((inTeam) => inTeam.userId === member.userId))
        .filter((member) => member.name.toLowerCase().includes(needle))
        .slice(0, 20)
        .map((member) => ({ userId: member.userId, name: member.name })),
    );
  }
  if (sub === "groups") {
    if (method === "GET") {
      needs(state, "teams:read");
      return json(200, {
        links: state.teamLinks
          .filter((link) => link.teamId === team.id)
          .map(({ teamId: _teamId, ...link }) => ({
            ...link,
            provider: state.providers.find((p) => p.id === link.providerId)?.name ?? "",
          })),
        serverMappings: [],
        providers: state.providers
          .filter((provider) => provider.allowed)
          .map(({ id: providerId, name: providerName }) => ({
            id: providerId,
            name: providerName,
          })),
      });
    }
    needs(state, "teams:write");
    if (method === "POST" && subId === undefined) {
      const fields = body(input, ["providerId", "group"]);
      const group = String(fields.group).trim();
      if (group === "" || group.length > 256) {
        return json(422, {
          error: {
            code: "validation",
            message: "group",
            field: "group",
            reason: "sso.group_invalid",
          },
        });
      }
      if (!state.providers.some((p) => p.allowed && p.id === fields.providerId)) {
        return json(422, {
          error: {
            code: "validation",
            message: "provider",
            field: "providerId",
            reason: "sso.team_provider_not_allowed",
          },
        });
      }
      if (
        state.teamLinks.some(
          (link) =>
            link.teamId === team.id &&
            link.providerId === fields.providerId &&
            link.group === group,
        )
      ) {
        return json(409, {
          error: { code: "conflict", message: "linked", reason: "sso.team_group_linked" },
        });
      }
      const link = {
        id: newId("g"),
        teamId: team.id,
        providerId: String(fields.providerId),
        group,
        createdByName: server.state.user.name,
        createdAt: T0 + 40 * DAY,
        people: 0,
      };
      state.teamLinks.push(link);
      return json(201, link);
    }
    if (method === "DELETE" && subId !== undefined) {
      if (!state.teamLinks.some((link) => link.id === subId && link.teamId === team.id)) {
        refuse("not_found");
      }
      state.teamLinks = state.teamLinks.filter((link) => link.id !== subId);
      return noContent();
    }
    return refuse("not_found");
  }
  if (sub === "members") {
    if (subId === undefined && method === "GET") {
      needs(state, "teams:read");
      // The names need users:read or a place in the team.
      if (!team.members.some((member) => member.userId === caller)) {
        needs(state, "users:read");
      }
      return page(team.members, params(search, PAGING), state.pageSize);
    }
    if (!state.callerPermissions.has("teams:members") && !teamAdmin) {
      refuse("forbidden");
    }
    holdsRoles(state, team.roles);
    if (method === "PUT") {
      const fields = body(input, [], ["role"]);
      const role = fields.role ?? "member";
      if (role !== "member" && role !== "maintainer") {
        refuse("validation", "role");
      }
      const existing = team.members.find((member) => member.userId === subId);
      if (existing !== undefined) {
        existing.role = role;
        return json(200, existing);
      }
      const member = state.members.find((candidate) => candidate.userId === subId);
      if (member === undefined) {
        refuse("not_found");
      }
      const added = {
        userId: member.userId,
        email: member.email,
        name: member.name,
        role,
        addedAt: T0 + 10 * DAY,
      } as const;
      team.members.push(added);
      return json(200, added);
    }
    if (method === "DELETE") {
      if (!team.members.some((member) => member.userId === subId)) {
        refuse("not_found");
      }
      if (state.teamKept.includes(`${team.id}:${subId}`)) {
        return json(409, {
          error: { code: "conflict", message: "kept", reason: "sso.team_managed" },
        });
      }
      team.members = team.members.filter((member) => member.userId !== subId);
      return noContent();
    }
  }
  return refuse("not_found");
}

function permissionsOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => ALL_PERMISSIONS.includes(String(item)))) {
    refuse("validation", "permissions");
  }
  const permissions = value.map(String);
  // Only the built-in owner role holds org:delete.
  if (permissions.includes("org:delete")) {
    refuse("validation", "permissions");
  }
  return permissions;
}

function roleName(state: FakeAdminState, value: unknown, except?: WireRole): string {
  const roleName = name(value);
  if (["owner", "admin", "editor", "viewer"].includes(roleName.toLowerCase())) {
    refuse("validation", "name");
  }
  if (
    state.roles.some(
      (role) => role !== except && role.name.toLowerCase() === roleName.toLowerCase(),
    )
  ) {
    refuse("conflict", "name");
  }
  return roleName;
}

function description(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (Array.from(text).length > 500) {
    refuse("validation", "description");
  }
  return text;
}

function roles(
  state: FakeAdminState,
  id: string | undefined,
  sub: string | undefined,
  method: string,
  input: unknown,
  search: URLSearchParams,
): Response {
  if (id === undefined && method === "GET") {
    needs(state, "roles:read");
    params(search, PAGING);
    return json(200, { items: state.roles, nextCursor: null });
  }
  needs(state, "roles:write");
  if (id === undefined && method === "POST") {
    const fields = body(input, ["name", "permissions"], ["description"]);
    const role: WireRole = {
      id: newId("r"),
      name: roleName(state, fields.name),
      description: description(fields.description),
      builtin: false,
      permissions: permissionsOf(fields.permissions),
      createdAt: T0 + 10 * DAY,
    };
    if (state.roles.filter((candidate) => !candidate.builtin).length >= 100) {
      refuse("conflict");
    }
    holds(state, role.permissions);
    state.roles.push(role);
    return json(201, role);
  }
  const role = state.roles.find((candidate) => candidate.id === id);
  if (role === undefined) {
    refuse("not_found");
  }
  if (sub === "holders" && method === "GET") {
    needs(state, "roles:read");
    const people = state.members.filter((member) => member.role === role.id);
    return json(200, {
      memberCount: people.length,
      members: state.callerPermissions.has("users:read")
        ? people.map((member) => ({ id: member.userId, name: member.name }))
        : null,
      teams: state.teams
        .filter((team) => team.roles.includes(role.id))
        .map((team) => ({ id: team.id, name: team.name })),
      serviceAccounts: [],
    });
  }
  if (role.builtin) {
    refuse("forbidden");
  }
  holds(state, role.permissions);
  if (method === "PATCH") {
    const fields = body(input, [], ["name", "description", "permissions"]);
    const next = {
      name: fields.name === undefined ? role.name : roleName(state, fields.name, role),
      description:
        fields.description === undefined ? role.description : description(fields.description),
      permissions:
        fields.permissions === undefined ? role.permissions : permissionsOf(fields.permissions),
    };
    holds(state, next.permissions);
    Object.assign(role, next);
    return json(200, role);
  }
  if (method === "DELETE") {
    params(search, ["moveTo"]);
    const moveTo = search.get("moveTo");
    if (moveTo !== null) {
      const target = state.roles.find((candidate) => candidate.id === moveTo);
      if (target === undefined || target === role) {
        refuse("validation", "moveTo");
      }
      holds(state, target.permissions);
      for (const member of state.members) {
        if (member.role === role.id) member.role = target.id;
      }
      for (const team of state.teams) {
        if (team.roles.includes(role.id)) {
          team.roles = [...new Set(team.roles.map((key) => (key === role.id ? target.id : key)))];
        }
      }
    }
    if (state.members.some((member) => member.role === role.id)) {
      refuse("conflict");
    }
    state.roles = state.roles.filter((candidate) => candidate !== role);
    return noContent();
  }
  return refuse("not_found");
}

const LEVELS: Record<string, string[]> = {
  folder: ["view", "edit", "admin"],
  dashboard: ["view", "edit", "admin"],
  datasource: ["query", "edit", "admin"],
};

function grants(
  state: FakeAdminState,
  id: string | undefined,
  method: string,
  input: unknown,
  search: URLSearchParams,
): Response {
  const manage = () => {
    if (!state.managesResources) {
      refuse("forbidden");
    }
  };
  if (id === undefined && method === "GET") {
    params(search, ["resourceType", "resourceId", ...PAGING]);
    const type = search.get("resourceType");
    if (type === null || LEVELS[type] === undefined) {
      refuse("validation", "resourceType");
    }
    if (search.get("resourceId") === null) {
      refuse("validation", "resourceId");
    }
    manage();
    const list = state.grants.filter(
      (grant) => grant.resourceType === type && grant.resourceId === search.get("resourceId"),
    );
    return page(list, search, state.pageSize);
  }
  if (id === undefined && method === "POST") {
    const fields = body(input, ["subjectType", "subjectId", "resourceType", "resourceId", "level"]);
    const type = String(fields.resourceType);
    const levels = LEVELS[type];
    if (levels === undefined) {
      refuse("validation", "resourceType");
    }
    if (!levels.includes(String(fields.level))) {
      refuse("validation", "level");
    }
    manage();
    const subjectType = String(fields.subjectType);
    const subjectId = String(fields.subjectId);
    let subjectName: string | undefined;
    if (subjectType === "user") {
      subjectName = state.members.find((member) => member.userId === subjectId)?.name;
    } else if (subjectType === "team") {
      subjectName = state.teams.find((team) => team.id === subjectId)?.name;
    } else if (subjectType === "role") {
      subjectName = state.roles.find((role) => role.id === subjectId)?.name;
    } else {
      refuse("validation", "subjectType");
    }
    if (subjectName === undefined) {
      refuse("validation", "subjectId");
    }
    const existing = state.grants.find(
      (grant) =>
        grant.subjectType === subjectType &&
        grant.subjectId === subjectId &&
        grant.resourceType === type &&
        grant.resourceId === String(fields.resourceId),
    );
    if (existing !== undefined) {
      existing.level = String(fields.level);
      return json(200, existing);
    }
    const grant: WireGrant = {
      id: newId("g"),
      subjectType,
      subjectId,
      subjectName,
      resourceType: type,
      resourceId: String(fields.resourceId),
      level: String(fields.level),
      createdAt: T0 + 10 * DAY,
    };
    state.grants.push(grant);
    return json(201, grant);
  }
  if (id !== undefined && method === "DELETE") {
    if (!state.grants.some((grant) => grant.id === id)) {
      refuse("not_found");
    }
    manage();
    state.grants = state.grants.filter((grant) => grant.id !== id);
    return noContent();
  }
  return refuse("not_found");
}

const SETTING_VALUES: Record<string, (value: unknown) => boolean> = {
  "appearance.default_theme": (value) =>
    typeof value === "string" && ["system", "light", "dark", "contrast"].includes(value),
  "appearance.default_theme_light": (value) =>
    typeof value === "string" && ["light", "paper", "calcite"].includes(value),
  "appearance.default_theme_dark": (value) =>
    typeof value === "string" && ["dark", "graphite", "night"].includes(value),
  "datasources.max_rows": (value) =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10_000_000,
  "dashboards.default_time_range": (value) =>
    typeof value === "object" &&
    value !== null &&
    typeof (value as Input).from === "string" &&
    typeof (value as Input).to === "string",
  // A JSON setting as a newer server could add one (settings.test.tsx).
  "future.limits": (value) =>
    typeof value === "object" && value !== null && typeof (value as Input).rows === "number",
};

/**
 * Export, import preview and batch (docs/api/settings-dashboards.md, "Export and import"): the
 * export holds the editable settings, the batch applies all changes or none.
 */
function settingsExtras(
  server: FakeServer,
  settings: WireSetting[],
  scope: "server" | "org",
  id: string | undefined,
  method: string,
  input: unknown,
): Response | undefined {
  const locked = (setting: WireSetting) =>
    !setting.editable || setting.source === "env" || setting.source === "file";
  if (id === "export" && method === "GET") {
    return json(200, {
      format: "kalzit.settings",
      formatVersion: 1,
      scope,
      exportedAt: T0,
      settings: Object.fromEntries(
        settings
          .filter((setting) => !locked(setting))
          .map((setting) => [setting.key, setting.value]),
      ),
    });
  }
  if (id === "import" && method === "POST") {
    const document = body(input, ["document"]).document as Input;
    if (document?.format !== "kalzit.settings" || document.scope !== scope) {
      refuse("validation", "document");
    }
    const items = Object.entries((document.settings ?? {}) as Input).map(([key, value]) => {
      const stored = settings.find((setting) => setting.key === key);
      if (stored === undefined) {
        return { key, status: "unknown", current: null, imported: value, version: 0 };
      }
      const status = locked(stored)
        ? "locked"
        : !(SETTING_VALUES[key]?.(value) ?? true)
          ? "invalid"
          : JSON.stringify(value) === JSON.stringify(stored.value)
            ? "same"
            : "change";
      return {
        key,
        status,
        current: stored.value,
        imported: value,
        version: stored.version,
        source: stored.source,
      };
    });
    return json(200, { items, nextCursor: null });
  }
  if (id === "batch" && method === "POST") {
    const changes = body(input, ["changes"]).changes as {
      key: string;
      value?: unknown;
      reset?: boolean;
      version: number;
    }[];
    for (const change of changes) {
      const stored = settings.find((setting) => setting.key === change.key);
      if (stored === undefined || (change.reset === true) === "value" in change) {
        refuse("validation", "changes");
      }
      if (locked(stored)) {
        refuse("conflict");
      }
      if (change.reset !== true && !(SETTING_VALUES[stored.key]?.(change.value) ?? true)) {
        refuse("validation", "changes");
      }
      if (stored.version !== change.version) {
        refuse("version_conflict", undefined, { current: { items: settings, nextCursor: null } });
      }
    }
    const saved = changes.map((change) => {
      const stored = settings.find((setting) => setting.key === change.key) as WireSetting;
      if (change.reset === true) {
        // The stored value goes: the default applies again, and the version keeps counting
        // (a setting never saved stays at 0).
        stored.value = stored.default;
        stored.version = stored.version === 0 ? 0 : stored.version + 1;
        stored.source = "default";
        syncThemeDefault(server, stored);
        return stored;
      }
      stored.value = change.value;
      stored.version += 1;
      stored.source = "database";
      stored.updatedAt = T0 + 10 * DAY;
      stored.updatedBy = server.state.user.id;
      return stored;
    });
    return json(200, { items: saved, nextCursor: null });
  }
  return undefined;
}

function patchSetting(
  server: FakeServer,
  settings: WireSetting[],
  key: string | undefined,
  method: string,
  input: unknown,
): Response {
  const stored = settings.find((candidate) => candidate.key === key);
  if (stored === undefined || method !== "PATCH") {
    refuse("not_found");
  }
  const fields = body(input, ["value", "version"]);
  if (!stored.editable || stored.source === "env") {
    refuse("conflict");
  }
  if (!(SETTING_VALUES[stored.key]?.(fields.value) ?? true)) {
    refuse("validation", "value");
  }
  if (fields.version !== stored.version) {
    refuse("version_conflict", undefined, { current: stored });
  }
  stored.value = fields.value;
  stored.version += 1;
  stored.source = "database";
  stored.updatedAt = T0 + 10 * DAY;
  stored.updatedBy = server.state.user.id;
  syncThemeDefault(server, stored);
  return json(200, stored);
}

/** The brand and every user's preferences read the theme defaults, as on the server. */
function syncThemeDefault(server: FakeServer, stored: WireSetting): void {
  const fields = {
    "appearance.default_theme": ["defaultTheme", "theme"],
    "appearance.default_theme_light": ["defaultThemeLight", "themeLight"],
    "appearance.default_theme_dark": ["defaultThemeDark", "themeDark"],
  } as const;
  const field = fields[stored.key as keyof typeof fields];
  if (field !== undefined) {
    server.state.branding[field[0]] = stored.value;
    server.state.preferences.defaults[field[1]] = String(stored.value);
  }
}

function audit(
  events: readonly WireAuditEvent[],
  search: URLSearchParams,
  size: number,
  server: boolean,
): Response {
  params(search, [
    "actor",
    "action",
    "resourceType",
    "resourceId",
    "from",
    "to",
    "viaServerAdmin",
    ...(server ? ["orgId"] : []),
    ...PAGING,
  ]);
  const time = (name: string) => {
    const text = search.get(name);
    if (text === null) {
      return undefined;
    }
    const value = Number(text);
    if (!Number.isInteger(value)) {
      refuse("validation", name);
    }
    return value;
  };
  const from = time("from");
  const to = time("to");
  if (from !== undefined && to !== undefined && from > to) {
    refuse("validation", "from");
  }
  const actor = search.get("actor");
  const action = search.get("action");
  const orgId = search.get("orgId");
  const via = search.get("viaServerAdmin");
  if (via !== null && via !== "true" && via !== "false") {
    refuse("validation", "viaServerAdmin");
  }
  const matching = events.filter(
    (event) =>
      (via === null || (event.viaServerAdmin === true) === (via === "true")) &&
      (actor === null || event.actorUserId === actor) &&
      (action === null || event.action.startsWith(action)) &&
      (orgId === null || event.orgId === orgId) &&
      (from === undefined || event.createdAt >= from) &&
      (to === undefined || event.createdAt < to),
  );
  return page(matching, search, size);
}

/** An account with its organizations, as the server lists them (the fake has one organization). */
function withOrgs(server: FakeServer, state: FakeAdminState, user: WireAdminUser) {
  const org = server.state.user.orgs[0];
  const membership = state.members.find((member) => member.userId === user.id);
  return {
    ...user,
    orgs:
      org === undefined || membership === undefined
        ? []
        : [
            {
              id: org.id,
              name: org.name,
              role: membership.role,
              roleName: membership.role,
              joinedBy: "invitation",
              joinedAt: membership.joinedAt,
            },
          ],
  };
}

interface WireAccountDeletion {
  name: string;
  email: string;
  blocked?: { reason: string; orgId?: string; orgName?: string };
  orgs: {
    orgId: string;
    orgName: string;
    role: string | null;
    roleName: string | null;
    dashboards: number;
    analyses: number;
    reports: number;
    publicLinks: number;
    snapshots: number;
    transfer: boolean;
    candidates: { userId: string; name: string; email: string; role: string; roleName: string }[];
  }[];
}

/**
 * What deleting an account takes (RG-7), as the server counts it: the fake's one organization,
 * with two dashboards of the account when it is a member there, and who may take them over.
 */
function accountDeletionOf(
  server: FakeServer,
  state: FakeAdminState,
  user: WireAdminUser,
): WireAccountDeletion {
  const org = server.state.user.orgs[0];
  const membership = state.members.find((member) => member.userId === user.id);
  const base = { name: user.name, email: user.email };
  if (user.id === server.state.user.id) {
    return { ...base, blocked: { reason: "users.delete_self" }, orgs: [] };
  }
  if (org !== undefined && membership?.role === "owner" && owners(state) === 1) {
    return {
      ...base,
      blocked: { reason: "users.last_owner", orgId: org.id, orgName: org.name },
      orgs: [],
    };
  }
  if (org === undefined || membership === undefined) {
    return { ...base, orgs: [] };
  }
  const candidates = state.members
    .filter((member) => member.userId !== user.id && member.technical !== true)
    .map((member) => ({
      userId: member.userId,
      name: member.name,
      email: member.email,
      role: member.role,
      roleName: member.role,
    }));
  return {
    ...base,
    orgs: [
      {
        orgId: org.id,
        orgName: org.name,
        role: membership.role,
        roleName: membership.role,
        dashboards: 2,
        analyses: 0,
        reports: 0,
        publicLinks: 0,
        snapshots: 0,
        transfer: candidates.length > 0,
        candidates,
      },
    ],
  };
}

/** Deletes an account with its typed address and who takes over its content. */
function deleteAccountIn(
  server: FakeServer,
  state: FakeAdminState,
  user: WireAdminUser,
  input: unknown,
): Response {
  const fields = body(input, ["email"], ["transferTo"]);
  if (String(fields.email).trim().toLowerCase() !== user.email.toLowerCase()) {
    refuse("validation", "email", { reason: "users.email_mismatch" });
  }
  const info = accountDeletionOf(server, state, user);
  if (info.blocked !== undefined) {
    return json(409, {
      error: { code: "conflict", message: "protected", reason: info.blocked.reason },
    });
  }
  const transferTo = (fields.transferTo ?? {}) as Record<string, string>;
  for (const org of info.orgs.filter((candidate) => candidate.transfer)) {
    const to = transferTo[org.orgId];
    if (to === undefined) {
      refuse("validation", "transferTo", { reason: "users.transfer_needed" });
    }
    if (!org.candidates.some((candidate) => candidate.userId === to)) {
      refuse("validation", "transferTo", { reason: "users.transfer_invalid" });
    }
    state.accountTransfers.push({ userId: user.id, orgId: org.orgId, to });
  }
  state.users = state.users.filter((candidate) => candidate.id !== user.id);
  state.members = state.members.filter((member) => member.userId !== user.id);
  return noContent();
}

/** A new address waits for the person's confirmation (RG-15); DELETE withdraws it. */
function changeEmailIn(
  server: FakeServer,
  state: FakeAdminState,
  user: WireAdminUser,
  method: string,
  input: unknown,
): Response {
  if (method === "DELETE") {
    delete user.pendingEmail;
    return json(200, withOrgs(server, state, user));
  }
  if (method !== "POST") {
    refuse("not_found");
  }
  const email = String(body(input, ["email"]).email)
    .trim()
    .toLowerCase();
  if (user.emailManagedBy !== undefined) {
    refuse("conflict", "email", {
      reason: "users.email_managed",
      params: { by: user.emailManagedBy },
    });
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    refuse("validation", "email");
  }
  if (email === user.email) {
    refuse("validation", "email", { reason: "users.email_same" });
  }
  if (state.users.some((other) => other.id !== user.id && other.email === email)) {
    refuse("conflict", "email");
  }
  user.pendingEmail = { email, expiresAt: T0 + 40 * DAY };
  return json(202, { pendingEmail: email, expiresAt: user.pendingEmail.expiresAt });
}

/** One organization for server admins (RG-2): the list's fields and the overview's counts. */
function orgDetailOf(state: FakeAdminState, org: WireAdminOrg) {
  const ownerIds = state.members.filter((member) => member.role === "owner");
  return {
    ...wireOrg(org),
    owners: ownerIds.map((member) => ({ userId: member.userId, name: member.name })),
    alertRules: 0,
    reports: 0,
    teams: state.teams.length,
    customRoles: state.roles.length,
    serviceAccounts: 0,
    publicLinks: 0,
    signIn: { localPassword: "inherit", twoFactorRequired: "inherit" },
  };
}

function handleServerAdmin(
  server: FakeServer,
  state: FakeAdminState,
  path: string,
  method: string,
  input: unknown,
  search: URLSearchParams,
): Response {
  const [, , , area = "", id, part] = path.split("/").map(decodeURIComponent);
  if (area === "instances" && id === undefined && method === "GET") {
    return json(200, state.instances);
  }
  if (area === "query-cache" && id === undefined) {
    if (method === "GET") {
      return json(200, state.queryCache);
    }
    if (method === "DELETE") {
      state.queryCache = { ...state.queryCache, entries: 0, bytes: 0 };
      return noContent();
    }
  }
  if (area === "users") {
    if (id === undefined && method === "GET") {
      // Search and the filters of the real server, as far as the fake knows the facts.
      const q = (search.get("q") ?? "").toLowerCase();
      const filter = search.get("filter");
      // The fake knows no provider identities: every account signs in with a password.
      const source = search.get("source");
      const sort = search.get("sort");
      const matching = state.users.filter(
        (user) =>
          (q === "" ||
            user.name.toLowerCase().includes(q) ||
            user.email.toLowerCase().includes(q)) &&
          (filter !== "serverAdmins" || user.isServerAdmin) &&
          (filter !== "locked" || user.disabled) &&
          (filter !== "noOrg" || !state.members.some((member) => member.userId === user.id)) &&
          (source === null || source === "local"),
      );
      if (sort === "name") {
        matching.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      } else if (sort !== null && sort !== "lastActive") {
        refuse("validation", "sort");
      }
      const searchParams = new URLSearchParams(search);
      searchParams.delete("q");
      searchParams.delete("filter");
      searchParams.delete("source");
      searchParams.delete("sort");
      return page(
        matching.map((user) => withOrgs(server, state, user)),
        params(searchParams, PAGING),
        state.pageSize,
      );
    }
    if (id !== undefined && part === undefined && method === "GET") {
      const user = state.users.find((candidate) => candidate.id === id);
      if (user === undefined) {
        refuse("not_found");
      }
      return json(200, withOrgs(server, state, user));
    }
    if (id !== undefined && part === "sessions") {
      if (!state.users.some((candidate) => candidate.id === id)) {
        refuse("not_found");
      }
      const open = state.endedSessions.has(id)
        ? []
        : [
            {
              id: `s-${id}`,
              createdAt: T0,
              lastSeenAt: T0 + DAY,
              expiresAt: T0 + 30 * DAY,
              signInMethod: "password",
              current: false,
            },
          ];
      if (method === "GET") {
        return page(open, params(search, PAGING), state.pageSize);
      }
      if (method === "DELETE") {
        state.endedSessions.add(id);
        return json(200, { ended: open.length });
      }
    }
    if (id === undefined && method === "POST") {
      const fields = body(input, ["name", "email", "password"], ["isServerAdmin", "orgId", "role"]);
      if (fields.role !== undefined && fields.orgId === undefined) {
        refuse("validation", "orgId");
      }
      if (fields.orgId !== undefined && !state.orgs.some((org) => org.id === fields.orgId)) {
        refuse("validation", "orgId");
      }
      if (fields.role === "owner") {
        refuse("validation", "role");
      }
      const email = String(fields.email).trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        refuse("validation", "email");
      }
      if (typeof fields.password !== "string" || Array.from(fields.password).length < 12) {
        refuse("validation", "password");
      }
      if (state.users.some((user) => user.email === email)) {
        refuse("conflict", "email");
      }
      const user: WireAdminUser = {
        id: newId("u"),
        email,
        name: name(fields.name),
        isServerAdmin: fields.isServerAdmin === true,
        disabled: false,
        createdAt: T0 + 20 * DAY,
      };
      state.users.push(user);
      if (fields.orgId !== undefined) {
        state.createdJoins.push({
          userId: user.id,
          orgId: String(fields.orgId),
          role: String(fields.role ?? "viewer"),
        });
      } else if (state.fullRuleOrg !== undefined) {
        return json(201, {
          ...user,
          notJoined: { ...state.fullRuleOrg, reason: "orgs.quota_full" },
        });
      }
      return json(201, user);
    }
    const user = state.users.find((candidate) => candidate.id === id);
    if (user === undefined) {
      refuse("not_found");
    }
    if (part === "deletion" && method === "GET") {
      return json(200, accountDeletionOf(server, state, user));
    }
    if (part === undefined && method === "DELETE") {
      return deleteAccountIn(server, state, user, input);
    }
    if (part === "email") {
      return changeEmailIn(server, state, user, method, input);
    }
    if (method !== "PATCH") {
      refuse("not_found");
    }
    const fields = body(input, [], ["name", "disabled", "isServerAdmin", "password", "technical"]);
    const activeAdmins = state.users.filter(
      (candidate) => candidate.isServerAdmin && !candidate.disabled,
    );
    const lastAdmin = user.isServerAdmin && !user.disabled && activeAdmins.length === 1;
    if (lastAdmin && (fields.isServerAdmin === false || fields.disabled === true)) {
      refuse("conflict");
    }
    // Disabling the last enabled owner of an organization is refused as well.
    const ownsAlone =
      state.members.some((member) => member.userId === user.id && member.role === "owner") &&
      owners(state) === 1;
    if (fields.disabled === true && !user.disabled && ownsAlone) {
      refuse("conflict");
    }
    if (fields.password !== undefined && Array.from(String(fields.password)).length < 12) {
      refuse("validation", "password");
    }
    if (fields.name !== undefined) user.name = name(fields.name);
    if (typeof fields.disabled === "boolean") user.disabled = fields.disabled;
    if (typeof fields.isServerAdmin === "boolean") user.isServerAdmin = fields.isServerAdmin;
    if (typeof fields.technical === "boolean") user.technical = fields.technical;
    if (user.id === server.state.user.id) {
      server.state.user = { ...server.state.user, isServerAdmin: user.isServerAdmin };
    }
    return json(200, user);
  }
  if (area === "orgs") {
    if (id === undefined && method === "GET") {
      const query = params(search, [...PAGING, "q", "filter", "sort"]);
      const needle = (query.get("q") ?? "").trim().toLowerCase();
      const filter = query.get("filter") ?? "all";
      const all = state.orgs.map(wireOrg);
      const found = all
        .filter((org) => org.name.toLowerCase().includes(needle))
        .filter((org) =>
          filter === "trash"
            ? org.deletedAt !== null
            : filter === "all"
              ? true
              : filter === "mine"
                ? org.deletedAt === null && org.yourRole !== null
                : filter === "nearQuota"
                  ? org.deletedAt === null &&
                    org.memberLimit !== null &&
                    org.memberCount * 10 >= org.memberLimit * 9
                  : org.deletedAt === null,
        )
        .sort((a, b) => Number(a.deletedAt !== null) - Number(b.deletedAt !== null));
      const inTrash = all.filter((org) => org.deletedAt !== null).length;
      return json(200, {
        ...pageBody(found, search, state.pageSize),
        total: all.length - inTrash,
        inTrash,
        matched: found.length,
      });
    }
    if (id === undefined && method === "POST") {
      const fields = body(input, ["name", "ownerUserId"]);
      if (!state.users.some((user) => user.id === fields.ownerUserId && !user.disabled)) {
        refuse("validation", "ownerUserId");
      }
      const org: WireAdminOrg = {
        id: newId("o"),
        name: name(fields.name),
        memberCount: 1,
        createdAt: T0 + 20 * DAY,
      };
      state.orgs.push(org);
      return json(201, wireOrg(org));
    }
    const org = state.orgs.find((candidate) => candidate.id === id);
    if (org !== undefined && part === undefined && method === "GET") {
      return json(200, orgDetailOf(state, org));
    }
    if (org !== undefined && part === "deletion" && method === "GET") {
      return json(200, deletionOf(state, org, "serverAdmin"));
    }
    if (org !== undefined && part === undefined && method === "DELETE") {
      const typed = String(body(input, ["name"]).name)
        .trim()
        .toLowerCase();
      if (typed !== org.name.trim().toLowerCase()) {
        refuse("validation", "name", { reason: "orgs.name_mismatch" });
      }
      org.deletedAt = T0 + 40 * DAY;
      org.purgeAt = T0 + 70 * DAY;
      return noContent();
    }
    if (org !== undefined && part === "restore" && method === "POST") {
      if ((org.deletedAt ?? null) === null) {
        refuse("not_found");
      }
      org.deletedAt = null;
      org.purgeAt = null;
      return json(200, wireOrg(org));
    }
    if (org !== undefined && part === "quotas" && method === "GET") {
      return json(200, { quotas: quotasOf(state, org.id) });
    }
    if (org !== undefined && part === "quotas" && method === "PUT") {
      return setQuotas(state, org.id, input, "server");
    }
    if (org !== undefined && part === "team-groups" && (method === "GET" || method === "PUT")) {
      if (method === "PUT") {
        const fields = body(input, ["providerIds"]);
        const ids = Array.isArray(fields.providerIds) ? fields.providerIds.map(String) : [];
        if (ids.some((providerId) => !state.providers.some((p) => p.id === providerId))) {
          refuse("validation", "providerIds");
        }
        for (const provider of state.providers) {
          provider.allowed = ids.includes(provider.id);
        }
      }
      return json(200, { providers: state.providers });
    }
    if (org === undefined || method !== "PATCH") {
      refuse("not_found");
    }
    if (part === "sign-in-rules") {
      // Puts the organization's sign-in rules back to the server's (docs/api/access.md).
      body(input, ["localPassword", "twoFactorRequired"]);
      return json(200, { localPassword: "inherit", twoFactorRequired: "inherit" });
    }
    org.name = name(body(input, ["name"]).name);
    return json(200, wireOrg(org));
  }
  if (area === "settings") {
    if (id === undefined && method === "GET") {
      return page(state.serverSettings, params(search, PAGING), state.pageSize);
    }
    return (
      settingsExtras(server, state.serverSettings, "server", id, method, input) ??
      patchSetting(server, state.serverSettings, id, method, input)
    );
  }
  if (area === "audit" && id === undefined && method === "GET") {
    return audit(state.audit, search, state.pageSize, true);
  }
  return refuse("not_found");
}
