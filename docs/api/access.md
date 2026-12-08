# Access API: members, teams, roles, grants, administration, self service

The routes of organizations' access model, the server administration of accounts and
organizations, and the signed-in user's own account. Everything here is implemented in
`server/src/routes/{members,teams,roles,grants,admin_users,admin_orgs,me,setup,second_factor,security}.rs`; the rules behind it
are in `server/src/authz.rs` and `docs/ARCHITECTURE.md` ("Authorization").

## Conventions

- All paths are under `/api`. JSON bodies, `camelCase`, ids are UUIDv7 strings, times Unix
  milliseconds. Request bodies reject unknown fields (`validation`).
- Errors: `{"error": {"code", "message", "field"?}}`. `field` names the request field (JSON name)
  for `validation` errors and for the `conflict` errors listed with a field below.
- Access is checked before the handler (and before the body is read):
  - no session: `401 unauthenticated`;
  - `/orgs/{orgId}/...` when the caller is not a member of that organization (or `orgId` is not
    a canonical UUID): `404 not_found`;
  - a missing permission named in the table: `403 forbidden`;
  - `/admin/...` for a signed-in non-admin: `403 forbidden`.
- Lists answer `Page<T>`: `{"items": T[], "nextCursor": string | null}`. Query `?limit=` (1 to
  200, default 50) and `?cursor=` (the `nextCursor` of the previous page). Other values are
  `422 validation` with `field` `limit` or `cursor`; unknown query parameters are
  `422 validation`. Order is newest first unless the route says otherwise.
- Every change writes an audit entry in the same transaction (action listed per route). Audit
  summaries hold ids, role keys, levels and changed field names, never emails, names or passwords.
- `422 validation` is the status of `validation`; `409 conflict` the status of `conflict`.
- `429 rate_limited` always says how long to wait: the header `Retry-After: <seconds>` and the
  same number as `retryAfterSecs` in the error object
  (`{"error": {"code": "rate_limited", "message", "retryAfterSecs": 42}}`). It is the time until
  every budget that refused the attempt has a new window, in whole seconds rounded up, at least 1.
  This holds for sign-in, setup, the setup code check, `POST /me/password` and the connection
  test of unsaved data source settings.

### Role keys

A member's org role and a team's roles are role keys: a built-in name (`owner`, `admin`,
`editor`, `viewer`) or the `id` of a custom role of the same organization. `GET .../roles` lists
them all with their names and permissions.

### The guards

- **Nobody hands out what they do not hold.** Creating or changing a custom role, assigning a
  role, giving a team roles, adding someone to a team (who then gets the team's roles) and creating
  a grant need the caller to hold every permission given. Changes that take rights away (demoting
  or removing a member, removing a team member, deleting a team, changing or deleting a custom
  role, lowering or deleting a grant) also need the caller to hold what is taken away, so nobody
  changes someone with more rights than themselves. Refused with `403 forbidden`; the message
  names the missing permissions.
- **An enabled owner remains.** The last enabled owner of an organization cannot be removed,
  demoted or disabled: `409 conflict` (disabled owners do not count). Owners can only be made by
  owners: they alone hold `org:delete`, which no custom role may contain.
- **The last active server admin** (admin and not disabled) cannot be disabled or lose the role:
  `409 conflict`.
- **Concurrent changes.** Changes within one organization run one after the other, so two equal
  requests at the same moment answer as if sent in sequence (never `500`).
- **Rights changes.** Every successful answer of a route that changes rights (members, teams and
  their members and roles, custom roles, grants, server admins, organizations, SCIM and group
  mappings) carries the header `Kalzit-Rights-Changed: 1`, so a client reads its own permissions
  again (`GET /orgs/{orgId}`): the change may have been to the caller's own role.

## Members

### Member

```ts
interface Member {
  userId: string;
  email: string;
  name: string;
  role: string;      // role key
  roleName: string;  // a custom role's name, the key of a built-in one
  joinedAt: number;
  // The fields up to serverAdmin only for callers with users:write.
  secondFactor?: SecondFactorSummary;
  idpManaged?: boolean;
  joinedBy?: "invitation" | "creator" | "scim_owned" | "mapping" | "direct" | "server_admin" | "legacy";
  serverAdmin?: boolean;           // a server admin, who reaches the organization without it
  technical?: boolean;             // a technical account ("Technical accounts" below)
  signInProvider: string | null;   // the provider or directory last signed in through
  lastActiveAt: number | null;     // the last request of any of the member's sessions
  teams: string[];                 // team names in this organization (the list only; else [])
}
```

The list is read-only for editors (`users:read`): name, address, role and teams. Second factor,
origin, group mapping and server-admin flag are left out for callers without `users:write`, and
`signInProvider` and `lastActiveAt` are `null`: activity is server-wide, so only those who manage
members see it.

`GET /orgs/{orgId}/members?picker=true` is the list for choosing a person (access, team members,
report recipients): it leaves technical accounts out for everyone. Without `picker` they are
listed, marked `technical: true`, only for callers with `users:write`; for everyone else they are
left out as well. `picker` takes `true` or `false`; anything else is `422 validation`.

`joinedBy` (`org_members.joined_by`) records how the person joined: `invitation` (they accepted
an invitation), `creator` (they set up Kalzit with this organization, or a server admin made the
organization with them as its owner), `scim_owned` (an account this organization's SCIM made and
owns), `mapping` (a group mapping of an identity provider a server admin set up), `direct` (an
admin added the account, or SCIM linked an existing account that belonged to no organization;
service accounts too) or `legacy` (every membership from before 0.5.1). The organization's sign-in
rules, password sign-in off (`signin.local_password`, docs/api/sso.md) and its second factor
requirement (`security.two_factor_required`, "Second factor" below), apply to every member on
entering the organization, however they joined ("Organization sign-in rules" below). Only for
`invitation`, `creator`, `scim_owned` and `mapping`, the person's consent, do they also apply at
the sign-in itself: a required second factor is set up during the sign-in, and a password that
the organization turned off does not sign the person in. Accepting a mailed invitation
of an organization one is already a member of turns the membership into `invitation`; a copied
link leaves it as it is. When SCIM's ownership of an account ends (docs/api/scim.md, "Accounts"),
its `scim_owned` memberships become `direct`.

| Method and path | Access | Answer |
|---|---|---|
| `GET /orgs/{orgId}/members` | `users:read` | `200 Page<Member>`, newest member first |
| `GET /orgs/{orgId}/sign-in/password-only` | `settings:write` | `200 { "count", "people": [{ "userId", "name", "email", "role" }] \| null }` (`people` needs `users:read` too) |
| `POST /orgs/{orgId}/members` | `users:write` | `201 Member` |
| `PATCH /orgs/{orgId}/members/{userId}` | `users:write` | `200 Member` |
| `DELETE /orgs/{orgId}/members/{userId}` | `users:write` | `204` |

**`POST`** `{ "email": string, "role": string }` adds an existing account that belongs to no
organization yet (any case and surrounding spaces in the email are fine). A person who already
belongs to an organization joins another one only by accepting an invitation
(docs/api/mail.md, "Invitations"), so the person decides. A server admin working through
server-admin reach ("Server admins in every organization") also adds people who belong to other
organizations; that membership is `server_admin`. The new membership is otherwise `direct`: this
organization's sign-in rules apply to it on entering the organization, not at the sign-in. The
account's row is locked before the
organization's, as on every way of joining, so two organizations cannot add one account at the
same time. Errors:
`validation` `email` (not an address), `validation` `role` (no such role key), `409 conflict`
`email` (already a member, reason `members.already_member`; reason `members.invite_instead` for every other address that cannot be
added directly: one no account has, one whose account belongs to another organization, or one
whose owner has not confirmed it; the answer is the same for all three, after the same check of
the role, so it tells neither whether an account has the address nor anything about its other
organizations), `403` (role exceeds the caller's permissions). The answer also takes the same
time: an address without an account takes the same row lock and runs the same counts as one with
an account. Audit `member.added`; a refusal with `members.invite_instead` is audited in the
organization's log as `member.add_refused` with only the neutral `{ "reason":
"members.invite_instead" }`, since the organization's admins read that log. Which it was goes
only to the server's log (`orgId` `null`, for server administrators) as
`member.add_refused_reason` (resource `org`, `{ "orgId", "emailHash", "why" }`, `why`:
`no_account`, `other_organization` or `email_unconfirmed`; `emailHash` is an HMAC of the address
with the server's secrets key, 32 hex digits, the same for the same address while the key stays,
since no summary holds an address). An organization's view of the log never shows a
summary's `why` (docs/api/settings-dashboards.md, "Audit log").
Memberships from before 0.5.1 stay as they are (`legacy`); their members can leave on their own
(below).

**`PATCH`** `{ "role": string }`. Errors: `404` (not a member), `validation` `role`, `403` (new or
current role exceeds the caller's permissions), `409 conflict` (last owner, reason
`members.last_owner`; an "IdP entscheidet" group mapping decides the role, reason `sso.role_managed`). Audit
`member.role_changed` (only when the role changes).

**`DELETE`** removes the membership, the member's team memberships in this organization and the
grants to them here; the account stays. The caller must hold what the member loses: their org
role, the roles of their teams here and the permissions of their grants. Errors: `404`, `403`,
`409 conflict` (last owner, reason `members.last_owner`). Audit `member.removed`. This organization's SCIM never adds the
person back (docs/api/scim.md, "Users").

### Leaving an organization

| Method and path | Access | Answer |
|---|---|---|
| `DELETE /me/orgs/{orgId}` | signed in (a session, never an API token) | `204` |

Everyone can leave an organization on their own; it ends the membership like `DELETE` above (team
memberships, grants and what the person kept there go with it, the account stays). It is not an
organization route, so no rule of that organization stands in the way: it works with any session
of the person, also while that organization turned password sign-in off and the password no
longer signs them in. Its last enabled owner cannot leave (`409 conflict`, reason
`members.last_owner`); another member becomes owner first. Errors: `404` (not a member). Audit
`member.left` in that organization. The leave sticks for the organization's SCIM, which never
adds the person back (docs/api/scim.md, "Users"), until they accept an invitation again or an
admin adds them. A leave also sticks against the groups of a provider: the person stays out
while the same groups lead them in (see "Groups and manual changes"; board Access084, D15).

### Groups and manual changes

Group mappings of a provider (docs/api/sso.md) lead people into organizations and teams at each
sign-in and directory sync. What an organization decides by hand is kept against them (D15):

- **Removed or left while a group leads in:** the person stays out, also at their next sign-in,
  until someone readmits them, adds them, they accept an invitation, or their groups change (they
  leave the group and later come into it again, or another mapped group leads in).
- **Role lowered by hand:** the groups do not raise it again until the groups change; raising the
  role by hand lets the groups decide again. "IdP entscheidet" locks the role (`sso.role_managed`),
  so such roles are not lowered by hand.
- **"IdP entscheidet" takes over only what it made** (RG-28): a membership or team row that
  existed before the group (by invitation or by hand) stays when the group goes. While the group
  applies, it sets the role (locked as usual); when it goes, the role given by hand applies again,
  raised only by what remaining groups give. Only rows the mapping created end with the group.
- **Per provider:** each provider's groups count on their own. A sign-in through one provider
  compares only that provider's groups with the ones recorded; the groups of another provider
  (for example OIDC next to LDAP) stay as they were, so the decision holds while both lead in.
  When one provider stops leading into the organization, its part of the decision stays until
  the other provider's groups change: the person stays out a little longer rather than coming
  back early.
- **Default organization:** a provider's default organization and role (the unmapped rule)
  counts like a group, so a person removed there also stays out.
- A row an "IdP entscheidet" group keeps in a team is not removed by hand (`409 conflict`,
  `sso.team_managed`), as its role in the organization is not changed by hand.
- The same holds per team: a person removed from a team by hand stays out of it while the same
  groups lead in; adding them by hand again lifts that.

For those who manage members (`users:write`), each `Member` has `groups` (`[{group, provider,
since}]`, the groups that led the person in at their last sign-in through each provider; empty for
none) and `lowered` (`{byName, at, groupRole}` while a role lowered by hand holds, else absent;
`groupRole` is the highest role the groups leading in give now),
next to `joinedBy`.

| Method and path | Access | Answer |
|---|---|---|
| `GET /orgs/{orgId}/members-removed` | `users:write` | `200 { items: [{ userId, email, name, role, byName, removedAt, groups }] }`, newest first, at most 500 |
| `POST /orgs/{orgId}/members-removed/{userId}` | `users:write` | `201 Member`: "Wieder aufnehmen" |

Readmitting gives the role the person had (an owner comes back as admin; a deleted custom role
as viewer), within what the caller holds (`403` otherwise), and lifts the hold; the membership
counts as given by hand (`joinedBy: "direct"`), so "IdP entscheidet" does not end it. The
person's teams follow at their next sign-in. `404` when nobody removed is kept out under that id,
`409 conflict` `members.account_locked` for a locked account. Audit `member.readmitted`.

Sign-ins, directory syncs and registrations write their membership changes into each affected
organization's log as well (RG-31): `sso.memberships_changed` with `cause` (`sso_mapping`,
`ldap_sync`, `issuer_changed`) and the changes there, each with its `group`; a registration writes
`member.added` with `cause: "registration"`.

### Organization sign-in rules

An organization's rules gate every request into it, for every member, whatever `joinedBy` says:
each organization route (`/orgs/{orgId}/...`, the live connection included) checks the session
of the request first.

- **Second factor.** When the server's or the organization's `security.two_factor_required`
  applies to the member there (`everyone`, or `admins` for its administrators; the server's
  `admins` also for server admins), a session that proved no second factor is refused with
  `403 org_second_factor_required` (reason `second_factor.org_required`, `params.orgId`). The
  check is per session, not per account: a session proved one when its sign-in asked for Kalzit's
  second factor, when it confirmed one since (`POST /me/security/confirm`), or when it set one up
  itself. A session whose sign-in took a provider's word for one (`trustProviderMfa`) passes
  while that provider is enabled and still has the switch on; sessions from before 0.5.3 name no
  provider and need a confirmation or a new sign-in. A password session of an account that has
  a second factor, which never proved it, stays out until it confirms it; the UI offers "Confirm
  your second factor" for it and "Set up now" for an account without one.
- **Password sign-in off.** When the organization set `signin.local_password` to `off`, a session
  signed in with a password (not the break-glass admin's, see below) is refused with
  `403 org_provider_sign_in_required` (reason `sso.org_password_off`, `params.orgId`). Sessions
  signed in through an identity provider or a directory pass. Sessions from before 0.5.2 count as
  signed in with a password.

Saving the rules is refused when they would lock people out (`409 conflict`): `off` while no
enabled identity provider or directory leads into the organization (a group mapping, or the
server's rule for people without one; reason `sso.org_local_off_blocked`, `check` =
`providerReady`), or while the saving session was itself signed in with a password or as the
break-glass admin (`check` = `selfViaProvider`: sign in through the provider first); a second
factor rule that would refuse the saving member (reason `second_factor.setup_first`,
`params.setupPath`: set up your own second factor first). The break-glass admin's session, which
always has Kalzit's second factor, passes an organization's `off` inside it.

Turning password sign-in off is not refused when other owners or admins of the organization
have only a password. `GET /orgs/{orgId}/sign-in/password-only` counts them (`count`) and, for a
caller who also holds `users:read`, lists them (`people`; `null` without it): the owners and
administrators (a role holding `users:write`, `roles:write` or `settings:write`) with no confirmed
identity at an enabled provider or directory whose group mapping, for the groups of their last
sign-in through it, or the server's rule for people without a mapped group leads into the
organization; the break-glass admin is not listed. The UI shows them, or their number, before it
saves `off`. Once
it is off they are refused (`org_provider_sign_in_required`) until they sign in through a
provider. Recovery runs through a server admin: `PATCH /admin/orgs/{orgId}/sign-in-rules` below
puts the rule back to the server's.

`PATCH /admin/orgs/{orgId}/sign-in-rules` (server admins) puts the rules back to the server's
when they shut out everyone who could change them: `{ "localPassword"?: "inherit",
"twoFactorRequired"?: "inherit" }`, at least one. It needs the admin's own second factor,
confirmed within the last minutes (`403 confirmation_required`; without one `403`
`second_factor.admin_needs_factor`), answers `200 { "localPassword", "twoFactorRequired" }` (the
values in force now) or `404`, and is audited as `org.sign_in_rules_reset`
(`{ "orgId", "keys" }`, only the rules that changed).

Only that organization is refused. The person's other organizations, their account (`/me`),
the setup of a second factor (`/me/security/...`), leaving the organization ("Leaving an
organization") and signing out stay open; the UI shows a page that explains the rule and offers
the setup or the sign-in through a provider. A server admin who is a member is bound by these
rules as a member; their server-admin reach needs a second factor proved in the session instead
("Server admins in every organization"). Server administration (`/admin/...`) answers to the
server's rules alone. API tokens of service
accounts are not gated by an organization's sign-in rules: they have no session and no second
factor, and they never sign in with a password; limit them with their role, expiry and allowed
addresses ("Service accounts"), and they can never change these rules. Each session records how it was established (`password`, `break_glass`,
`directory` or `provider`, its second factor and its provider or directory) and when it last
proved a second factor, for this check. The members list
(`secondFactor.required`) and the server's overview (`missing`) count every member the rule
applies to.

## Teams

### Team and TeamMember

```ts
interface Team {
  id: string;
  name: string;
  roles: string[];      // role keys, sorted; never "owner"
  memberCount: number;
  createdAt: number;
  admins: { userId: string; name: string }[];   // the team's admins (role "maintainer")
  callerRole: "member" | "maintainer" | null;   // the caller's own role in the team
  // The team's space the caller may open (its first by name): a top-level restricted folder the
  // team owns, not in the trash, that the caller sees and reads (folders:read, dashboards:read);
  // null otherwise.
  spaceFolderId: string | null;
  // The dashboards in that space and its folders that the caller sees; null without a space.
  // Both only in the answers that return a team (list, get, create, rename, set roles).
  spaceDashboards: number | null;
  // How many members a group keeps in the team (team sync, group mappings); the others came by
  // hand. Only in the answers that return one team, for users:read or teams:write.
  groupMembers?: number;
  // The team's settings ("Einstellungen", RG-42): a contact address, and the time zone (IANA
  // name) and start dashboard for members who chose none themselves; null when not set.
  contactEmail: string | null;
  timeZone: string | null;
  // Only in the answers that return one team, and only when the caller may open the dashboard.
  startDashboard: { id: string; title: string } | null;
  // A start dashboard is set that the caller may not open; it is not named. Only in the answers
  // that return one team, and only when true.
  startDashboardHidden?: true;
}

interface TeamMember {
  userId: string;
  email: string;
  name: string;
  role: "member" | "maintainer";
  addedAt: number;
  // Where the member comes from ("Herkunft"), for users:read or teams:write: the groups that
  // lead them in, whether the row came by hand (or by invitation) rather than from a group (a
  // group mapping or team sync made it), and who added them by hand or invited them when that is
  // known. A row removed or added again by hand is no group's any more: it stays when the group
  // goes.
  groups?: { group: string; provider: string; since: number }[];
  byHand?: boolean;
  addedByName?: string;
}
```

| Method and path | Access | Answer |
|---|---|---|
| `GET /orgs/{orgId}/teams` | `teams:read` | `200 Page<Team>` |
| `POST /orgs/{orgId}/teams` | `teams:write` | `201 Team` |
| `GET /orgs/{orgId}/teams/{teamId}` | `teams:read` | `200 Team` |
| `PATCH /orgs/{orgId}/teams/{teamId}` | `teams:write` or Team-Admin of the team | `200 Team` |
| `DELETE /orgs/{orgId}/teams/{teamId}` | `teams:write` | `204` |
| `GET /orgs/{orgId}/teams/{teamId}/members` | `teams:read`, and `users:read` or a member of the team | `200 Page<TeamMember>` |
| `GET /orgs/{orgId}/teams/{teamId}/candidates` | `teams:members` or Team-Admin of the team | `200 { userId, name }[]` |
| `PUT /orgs/{orgId}/teams/{teamId}/members/{userId}` | `teams:members` or maintainer of the team | `200 TeamMember` |
| `DELETE /orgs/{orgId}/teams/{teamId}/members/{userId}` | `teams:members` or maintainer of the team | `204`; `409` `sso.team_managed` for a row an "IdP entscheidet" group keeps |
| `PUT /orgs/{orgId}/teams/{teamId}/roles` | `teams:write` or Team-Admin of the team | `200 Team` |

An unknown team id (or one of another organization) is `404` on every team route. Viewers read
the teams, their roles and admins; a team's member list only those who read the members
(`users:read`, with addresses) or belong to the team (`403` otherwise; names only, `email` is
empty, also in the answer of adding a member). The team role `maintainer` is
shown as "Team-Admin" ("Team admin"): it manages the team's members, its name, the content of
its team spaces and its roles, up to what the Team-Admin holds (board Access084, D13). The routes
a Team-Admin uses are declared for every member (`OrgMember`); the handlers require the
permission or being a Team-Admin of this team (`403` otherwise, `404` for an unknown team).

**`GET .../candidates`** `?q=` lists up to 20 enabled members of the organization who are not in
the team yet, by name only (no address): the picker of Team-Admins without `users:read`.

**`POST`** and **`PATCH`** `{ "name": string }` (trimmed, 1 to 100 characters, no control
characters). Errors: `validation` `name`, `409 conflict` `name` (name taken in the organization,
compared without regard to case, umlauts included).
Audit `team.created`, `team.renamed`.

**`PATCH`** also takes the team's settings, each optional: absent keeps it, `null` (or an empty
string) clears it.

- `contactEmail`: an address (`validation` `contactEmail`, reason `teams.contact_email_invalid`).
- `timeZone`: an IANA name such as `Europe/Berlin` (`validation` `timeZone`, reason
  `teams.time_zone_invalid`). It stands in for the organization's time zone for the team's
  members (`GET /orgs/{orgId}/appearance`).
- `startDashboardId`: a dashboard of the organization, not in the trash, that the caller may
  open (`validation` `startDashboardId`, reason `teams.start_dashboard_unknown`, also for one the
  caller does not see). Members who chose no start dashboard themselves open it on Start, when
  they may open it.

A body with nothing to change is `validation`. A change of the name alone is audited as
`team.renamed`, anything else as `team.settings_changed` with `fields` (the field names, never
the address).

**`DELETE`** `?transferTo=<teamId>|org` removes the team, its memberships, its roles, the grants to
it and the team contexts that named it. Needs the caller to hold the team's roles. What the team
owns (team spaces, folders and dashboards; see "Team spaces") is handed over in the same change:
to another team of the organization, or with `org` to the organization (owner cleared; team-only
content stays team only, so only org admins and grants reach it). A team that owns anything and a
call without `transferTo` answer `409 conflict` field `transferTo`; `transferTo` naming the team
itself or an unknown team is `422 validation` field `transferTo`. Audit `team.deleted` with
`transferTo` and `handedOver` (how many folders and dashboards changed hands). When the team owns
team spaces or team-only content, only org admins and maintainers of both teams (of the deleted
team, for a handover to `org`) may delete it (`403` otherwise, also with `teams:write`); an org
admin who is not a maintainer of both is recorded with `team_space.admin_access`
(`summary.action` `team.deleted`).

**`PUT .../members/{userId}`** `{ "role"?: "member" | "maintainer" }` (default `member`) adds the
member or changes their team role; repeating it changes nothing. The route is declared for
every member (`OrgMember`) and the handler requires `teams:members` or being a maintainer of this
team (`403` otherwise). The caller must hold the team's roles. Errors: `404` (team, or the user is
not a member of the organization), `validation` `role`, `403`. Audit `team.member_added`,
`team.member_changed`.

**`DELETE .../members/{userId}`** Errors: `404` (team, or not in the team), `403`. Audit
`team.member_removed`.

**`PUT .../roles`** `{ "roles": string[] }` replaces the team's roles (duplicates collapse, at most
20). The caller must hold the permissions of every role given and every role taken; a role that
stays changes nothing, so a Team-Admin keeps a stronger role an admin gave and still changes the
others. Errors: `validation` `roles`
(unknown key, `owner`, more than 20), `403`. Audit `team.roles_changed`.

### Team sync

Org admins with `teams:write` link a team to groups of the providers a server admin allowed for the
organization (board Access084, D7). A link leads members of the organization who are in the group
into the team at their next sign-in and takes them out when they leave the group; it never gives a
role and never makes anyone a member of the organization. Members added to the team by hand stay.

| Method and path | Access | Answer |
|---|---|---|
| `GET /orgs/{orgId}/teams/{teamId}/groups` | `teams:read` | `200 { links, serverMappings, providers }` |
| `POST /orgs/{orgId}/teams/{teamId}/groups` | `teams:write` | `{providerId, group}` → `201` link |
| `DELETE /orgs/{orgId}/teams/{teamId}/groups/{linkId}` | `teams:write` | `204` |

`links` are `[{id, providerId, provider, group, createdByName, createdAt, people}]`
(`people`: how many the group led into the team at their last sign-in), `serverMappings` the
server admin's group mappings into this team (`[{group, provider}]`, changed only in Verwaltung >
Anmeldung), `providers` the providers the organization may link (`[{id, name}]`). Linking needs
holding the team's roles, as adding a member does (`403`). Errors: `422` `sso.group_invalid` on
`group`, `422` `sso.team_provider_not_allowed` on `providerId`, `409` `sso.team_group_linked`,
`404`. Audit `team.group_linked`, `team.group_unlinked`. For those who read the members or manage
teams, each `TeamMember` has `groups` (`[{group, provider, since}]`).

## Team spaces

A team space is a restricted folder at the top level that a team owns (`ownerTeamId` on the
folder, `teamSpace: true` in folder answers). Its members get their roles inside it: their org
role plus the team's roles (`PUT .../roles`), and maintainers of the team also `folders:permissions`
and `dashboards:share` there, so they share the space themselves. An editor of the team edits, a
viewer reads. Everyone else sees nothing of the space, its subfolders and dashboards (`404` on
every route, left out of lists, search, the start page lists and the audit view, as for any
restricted folder) until the team or an admin shares the space or a part of it with a grant
(`view` or `edit`, to a team, a person or a role; see "Grants"). Dashboards and library panels
inside follow their folder.

Created with `POST /orgs/{orgId}/folders` `{"name", "ownerTeamId"}` (no `parentId`): by a
maintainer of the team, or by an org admin (`folders:permissions` org-wide). Audit
`folder.created` with `ownerTeamId`. A team space stays at the top level (`422 validation`
`parentId` on a move) and team only: only org admins open it up (`PATCH` `restricted: false`) or
change its owner.

Adding a member to a team that owns team spaces or team-only content is for maintainers of that
team and org admins (`403` for anyone else, also with `teams:members`); an org admin who is not a
maintainer of it is recorded with `team_space.admin_access` (`summary.action`
`team.member_added`).

### Team ownership

A team can also own single folders and dashboards inside shared folders
(`PUT /orgs/{orgId}/folders/{folderId}/owner`, `PUT /orgs/{orgId}/dashboards/{dashboardId}/owner`,
body `{"ownerTeamId": string | null, "visibility": "shared" | "team", "version"?: number}`; a
`version` that is no longer the item's is `409 version_conflict` with `current`):

- `shared`: everyone with access to the place reads it; only members of the owner team (with their
  role there) and grants change, delete, share or annotate it. Members outside the team lose
  `folders:write`, `folders:permissions`, `dashboards:write`, `dashboards:delete`,
  `dashboards:share` and `annotations:write` from their role on it; org admins keep them.
- `team`: team only. For a folder this is `restricted: true`; for a dashboard `teamOnly: true`:
  the dashboard governs itself like a restricted folder, so only the team, grants on the dashboard
  and org admins see it.

Ownership passes down: a dashboard in a team-owned folder belongs to that team unless it has an
owner of its own; the nearest owner decides who edits. Membership in a team that owns a folder
further up still lets its members see the content. `ownerTeamId: null` hands the item to the
organization. Every rule is checked again under the organization's lock (`403` unless noted):

- The caller may edit the item and manage its access: `folders:write` and `folders:permissions` on
  a folder, `dashboards:write` and `dashboards:share` on a dashboard.
- Content their own team does not own (open content, or another team's) needs
  `folders:permissions` on its folder: an org admin, or an `admin` grant there. Team editors change
  owner and visibility only of what their team already owns.
- A team space's owner and visibility are changed by org admins only.
- Inside a team space or another restricted folder, content belongs to that folder's team (or to
  nobody); only org admins hand it to another team, whose members would otherwise gain their roles
  there from someone who may not hand them out.
- The new owner team must be one of the caller's teams unless they are an org admin (`422
  validation` `ownerTeamId` for an unknown team).

Whoever makes an item team only without belonging to its team keeps a grant on it, at the
strongest level within what they held there before (never more). The kept grant is an ordinary
grant to that person: it outlasts their team memberships and stays until someone removes it in
the access dialog. Audit `folder.owner_changed`, `dashboard.owner_changed`.

Moves: moving a folder or dashboard between the open tree and a team space, or between two team
spaces, needs edit rights on both sides (`dashboards:write` on the dashboard and on the target
folder, `folders:write` for folders); moves into or out of other restricted folders still need
`folders:permissions` on both sides. Moving content out of a team space is for maintainers of the
space's team and org admins only; team editors move within the space. A folder moved out takes
content another team owns along only when the caller is a maintainer of that team or an org admin.
Each such move writes `team_space.moved_out` on the item with `spaceId`, `teamId`, `from` and
`to`, library panels included. Content another team owns goes into a team space only through org
admins. These checks run in the move's transaction, after the organization's lock. Library panels
follow the same rules, and move into a team space only while no dashboard outside that space shows
them (`409 conflict`). A dashboard outside a space may show a library panel kept in it only when
the caller maintains the space's team or is an org admin (`403`; checked for the library panels a
save adds, and for all of them when the save moves the dashboard).

### Admins and the audit log

Org admins (members whose org-wide permissions include `folders:permissions`) see and manage every
team space and team-only item, for example when a team is dissolved. Every access whose permission
an admin would not hold without that reach into restricted and team content writes the audit
event `team_space.admin_access` on the resource reached, whatever other grants they hold there:
opening another team's space, a team-only dashboard or a restricted folder (also a space handed to
the organization), changing another team's shared content, saving, moving, trashing, exporting,
the versions, the access dialog, "why can I". The summary names the `permission`, the nearest
owner team in the chain (`teamId`) and the governing restricted resource (`governingType`,
`governingId`). Reading a dashboard's annotations counts as reading the dashboard, so reading
shared content, or reading through an own grant, leaves no entry. Repeated accesses to the same
resource by the same admin are written once per ten
minutes, since opening a dashboard checks access for every panel query. Lists and the folder tree
do not write it.

### Team context

`GET /orgs/{orgId}/team-context` and `PUT /orgs/{orgId}/team-context` (`{"teamId": string |
null}`), access `OrgMember`: the team a member works in, stored per user and organization.

```ts
interface TeamContext {
  teamId: string | null;            // the active team; null: all areas
  teams: {
    id: string;
    name: string;
    member: boolean;                // org admins also get teams they are not in
    maintainer: boolean;
    spaces: { id: string; name: string }[];   // the team's spaces the caller sees, by name
  }[];                              // the caller's teams first, then (org admins) the others
  defaultFolderId: string | null;   // where "New dashboard" puts a dashboard
}
```

The caller may pick their own teams, and org admins every team; another team is `422 validation`
`teamId`. Without a stored choice, or when the stored team is no longer one the caller may pick,
the first of their own teams is active (`null` without a team) for members; callers who may pick
every team (org admins and owners, and server admins, who hold every permission) get `null`, all
areas, so joining a team does not hide the other teams' spaces from them. A stored choice applies
to everyone. `defaultFolderId` is the active
team's first space when the organization setting `dashboards.new_in_team_space` is on and the
caller may create dashboards there.

The team context is a view, not a right. Lists take it as `?team=<teamId>`: `GET .../folders`,
`GET .../dashboards` (and its counts), `GET .../analyses`, `GET .../stars`, `GET .../recents` and
`GET .../pins`. For members they then leave out what lies in other teams' spaces (restricted
top-level folders a team owns), unless a grant to the team, to the caller in person or to one of
their roles reaches it (on the space, a folder in it, or the dashboard). For callers who may pick
every team (org admins and owners, server admins) the team context leaves nothing out (owner
decision, 0.8.6): they keep seeing every restricted folder and every team's space. The lists
answer as without a team context; the chosen team only sets `defaultFolderId`, and the UI puts
its spaces first in the folder tree. The team is checked against the caller's choices on every call (`422 validation` `team`).

## Roles

```ts
interface Role {
  id: string;              // built-in name or custom role id: the role key
  name: string;            // built-in roles: the key; translate by id in the UI
  description: string;     // "" for built-in roles
  builtin: boolean;
  permissions: Permission[];   // catalog order
  createdAt: number | null;    // null for built-in roles
}
```

| Method and path | Access | Answer |
|---|---|---|
| `GET /orgs/{orgId}/roles` | `roles:read` | `200 Page<Role>`, one page: built-ins (owner, admin, editor, viewer), then custom roles by name; `nextCursor` is always `null` |
| `POST /orgs/{orgId}/roles` | `roles:write` | `201 Role` |
| `PATCH /orgs/{orgId}/roles/{roleId}` | `roles:write` | `200 Role` |
| `DELETE /orgs/{orgId}/roles/{roleId}` | `roles:write` | `204` |
| `GET /orgs/{orgId}/roles/{roleId}/holders` | `roles:read` | `200 { "memberCount", "members": [{ "id", "name" }] \| null, "teams": [{ "id", "name" }], "serviceAccounts": [{ "id", "name" }] }` |

An organization has at most 100 custom roles.

**`GET .../holders`** lists who has the role (built-in or custom): the people whose org role it is
(names only with `users:read`, otherwise `members` is `null` and `memberCount` counts them), the
teams that have it as a team role and the service accounts whose role it is, each by name.
Errors: `404` (unknown role).

**`POST`** `{ "name": string, "description"?: string, "permissions": Permission[] }`. Name as for
teams, and not a built-in role name in any case; description at most 500 characters, line breaks
allowed. Errors: `validation` `name` / `description` / `permissions` (unknown permission, or
`org:delete`, which belongs to owners only), `409 conflict` `name` (taken, compared without regard
to case), `409 conflict` (100 custom roles), `403` (permissions the caller does not hold). Audit
`role.created`.

**`PATCH`** `{ "name"?, "description"?, "permissions"? }` (each optional; `permissions` replaces
the set). Errors: `403` (a built-in role id, or the current or new permissions exceed the
caller's), `404` (unknown id), validation and name conflicts as for `POST`. Audit `role.updated`
with the changed field names.

**`DELETE`** removes the role, its use as a team role and the grants to it. With `?moveTo=<role
key>` its holders get that role instead, in the same transaction: members and service accounts as
their org role, teams as a team role (once); the caller must hold every permission of that role
too. Errors: `403` (built-in, or more permissions than the caller, also for `moveTo`), `404`,
`validation` `moveTo` (no such role, or the role itself), `409 conflict` (members have it as their
org role and no `moveTo`; give them another role first). Audit `role.deleted`, with `movedTo` and
the number of members moved.

Who may edit a custom role held by people stronger than the editor: whoever holds every permission
the role had before and has after the change (`ensure_holds`). That can take permissions from a
member whom the same person could not remove from the organization (removing needs also what the
member holds through teams and grants); only the role's own permissions change, so the rule
stands, and the role editor names how many people and teams the change reaches before saving.

## Grants

A grant gives a subject a level on one folder, dashboard, saved analysis or data source. One grant
per subject and resource. Levels include the ones before them:

| Resource | Level | Permissions on the resource |
|---|---|---|
| folder | `view` | `folders:read`, `dashboards:read`, `analyses:read` |
| folder | `edit` | + `folders:write`, `dashboards:write`, `dashboards:delete`, `analyses:write` |
| folder | `admin` | + `folders:permissions`, `dashboards:share` |
| dashboard | `view` | `dashboards:read` |
| dashboard | `edit` | + `dashboards:write`, `dashboards:delete` |
| dashboard | `admin` | + `dashboards:share` |
| analysis | `view` | `analyses:read` |
| analysis | `edit` | + `analyses:write` |
| analysis | `admin` | + `dashboards:share` (sharing an analysis is managed like a dashboard's; docs/api/analyses.md) |
| datasource | `query` | `datasources:query`, `datasources:read` |
| datasource | `edit` | + `datasources:write` |
| datasource | `admin` | + `datasources:permissions` |

Folder grants apply to the folder's subfolders and dashboards. Subjects: `user` (a member's user
id), `team` (a team id), `role` (a role key: every member holding that role, as org role or
through a team). A member's permissions on a resource are their org-wide permissions plus their
grants on it. Grants extend a role: the folder and dashboard routes are open to every member and
check the permission on the resource, so a viewer with an `edit` grant on a folder saves, creates
and deletes dashboards there (`docs/api/settings-dashboards.md`, "Access to folders and
dashboards"); the top level, outside every folder, still takes the org-wide permission. The
folder and dashboard answers carry `access` (`write`, `delete`, `permissions`) computed this way.
Grants on a resource are deleted when it is purged; a grant created while its resource is being
purged answers `404`.

Restricted folders: the nearest restricted folder above a resource (or the resource itself)
governs it. There the org-wide permissions count only for members holding `folders:permissions`
(admins and owners); everyone else needs a grant on that folder or below it, and without one the
folder and what is inside it are `404`. Grants on folders above it do not reach into it, so a
restricted subfolder narrows access: with restricted "Finanzen" (Finance team may view) holding
restricted "Gehaelter" (HR team may view), Finance members see "Finanzen" but not "Gehaelter".

```ts
interface Grant {
  id: string;
  subjectType: "user" | "team" | "role";
  subjectId: string;
  subjectName: string;     // user name, team name, custom role name, or the built-in key
  resourceType: "folder" | "dashboard" | "analysis" | "datasource";
  resourceId: string;
  level: string;
  createdAt: number;
}
```

| Method and path | Access | Answer |
|---|---|---|
| `GET /orgs/{orgId}/grants?resourceType=&resourceId=` | member; on the resource: `folders:permissions`, `dashboards:share` or `datasources:permissions` | `200 Page<Grant>`: the grants on exactly this resource (inherited ones are listed on their folder) |
| `POST /orgs/{orgId}/grants` | as `GET`, for the resource in the body | `201 Grant` (created) or `200 Grant` (level of the existing grant changed or unchanged) |
| `DELETE /orgs/{orgId}/grants/{grantId}` | as `GET`, for the grant's resource | `204` |

The managing permission may come from the role or from an `admin` grant on the resource (or a
folder above it).

Errors common to all three: `404` (the resource or grant does not exist in the organization, the
id is not a UUID, or the caller may not see the resource), `403` (sees it but lacks the managing
permission).

**`GET`**: `validation` `resourceType` (missing or not one of the three), `validation`
`resourceId` (missing), paging errors.

**`POST`** `{ "subjectType", "subjectId", "resourceType", "resourceId", "level" }`. Errors:
`validation` `resourceType`, `validation` `level` (not a level of that resource type),
`validation` `subjectType`, `validation` `subjectId` (no such member, team or role here), `403`
(the level's permissions, or those of the level being replaced, exceed the caller's on the
resource). Audit `grant.created`, `grant.changed` (level changed).

**`DELETE`** Errors: `404`, `403` (as above, for the grant's level). Audit `grant.deleted`.

## Explain

`GET /orgs/{orgId}/explain?permission=&resourceType=&resourceId=`, access `OrgMember`. Why the
caller holds `permission`, org-wide or on one resource (`resourceType` and `resourceId` together,
or neither).

```ts
interface Explanation {
  permission: Permission;
  allowed: boolean;          // sources is not empty
  sources: GrantSource[];
  // Only when not allowed: the organization's roles that give the permission, built-in ones
  // strongest first, then custom roles by name ("Warum darf ich das nicht?"). Custom roles are
  // named only to callers with roles:read.
  givenBy?: { role: string; roleName: string }[];
  // Only when not allowed and the caller lacks roles:read: how many custom roles also give it.
  customRolesGiving?: number;
}

type GrantSource =
  | { kind: "orgRole"; role: string }                                    // built-in org role
  | { kind: "customRole"; roleId: string; roleName: string }             // custom org role
  | { kind: "teamRole"; teamId: string; teamName: string; role: string; roleName: string }
  | { kind: "teamOwner"; teamId: string; teamName: string }               // membership in the
                                                                          // owner team
  | { kind: "grant"; grantId: string; subjectType: string; subjectId: string;
      resourceType: string; resourceId: string; level: string }           // may be on a folder above
  | { kind: "serverAdmin"; needed: boolean };                             // server-admin reach
```

Order: the org role, team roles (by team name), then grants; `serverAdmin` last, for a server
admin, with `needed` false when the membership gives the permission anyway. With a resource in a restricted
folder, role sources are listed only for members holding `folders:permissions`. Errors:
`validation` `permission` (missing or not in the catalog), `validation` `resourceType` /
`resourceId` (one without the other, or an unknown type), `404` (the caller may not see the
resource, or it does not exist).

## Server administration

Every `/admin/...` route needs a server admin. Server admins are not members of every
organization, but reach every one ("Server admins in every organization").

```ts
interface AdminUser {
  id: string;
  email: string;
  name: string;
  isServerAdmin: boolean;
  disabled: boolean;
  createdAt: number;
  secondFactor: SecondFactorSummary;   // see "Second factor"
  signInProvider: string | null;       // the provider or directory of the last sign-in
  lastActiveAt: number | null;         // the last request of any of the account's sessions
  orgs: UserOrg[];                     // the account's memberships, by organization name
  technical: boolean;                  // see "Technical accounts"
  // One account (GET and PATCH /admin/users/{userId}) only:
  emailManagedBy?: string;             // "SCIM" or the directory that manages the address
  pendingEmail?: { email: string; expiresAt: number };   // a new address waiting for its link
}

interface UserOrg {
  id: string;
  name: string;
  role: string;           // role key
  roleName: string;       // a custom role's name, a built-in role's key
  joinedBy: string | null;   // as for Member.joinedBy
  joinedAt: number;
}

interface UserSession {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  signInMethod: string;   // "password", "break_glass", "directory", "provider", or "" (older)
  current: boolean;       // the session of this request
}

interface AdminOrg {
  id: string;
  name: string;
  memberCount: number;            // people, not service accounts
  createdAt: number;
  ownerCount: number;
  dashboards: number;             // outside the trash
  datasources: number;            // outside the trash
  lastActiveAt: number | null;    // the latest request of any member
  deletedAt: number | null;       // in the trash since
  purgeAt: number | null;         // removed for good then
  memberLimit: number | null;     // the members quota in force; null: no limit
  yourRole: string | null;        // the caller's role key here; null: reach as server admin only
}
```

| Method and path | Answer |
|---|---|
| `GET /admin/users` | `200 Page<AdminUser>`, newest first |
| `POST /admin/users` | `201 AdminUser` |
| `GET /admin/users/{userId}` | `200 AdminUser` |
| `PATCH /admin/users/{userId}` | `200 AdminUser` |
| `GET /admin/users/{userId}/deletion` | `200 AccountDeletion`, see "Deleting an account" |
| `DELETE /admin/users/{userId}` | `{ email, transferTo }` → `204`, see "Deleting an account" |
| `POST /admin/users/{userId}/email` | `{ email }` → `202 { pendingEmail, expiresAt }`, see "A new address" |
| `DELETE /admin/users/{userId}/email` | `200 AdminUser`, see "A new address" |
| `GET /admin/users/{userId}/sessions` | `200 Page<UserSession>`, newest first |
| `DELETE /admin/users/{userId}/sessions` | `200 { "ended": number }` |
| `DELETE /admin/users/{userId}/sessions/{sessionId}` | `204` |
| `GET /admin/orgs/{orgId}/team-groups` | `200 { providers: [{ id, name, allowed }] }`: the providers whose groups the organization may link to teams |
| `PUT /admin/orgs/{orgId}/team-groups` | `{providerIds}` → the same answer; audit `org.team_groups_changed` in the organization |
| `GET /admin/orgs?q=&filter=&sort=` | `200 Page<AdminOrg>` plus `total` (every organization outside the trash), `inTrash` and `matched` (those the search and filter find) |
| `POST /admin/orgs` | `201 AdminOrg` |
| `GET /admin/orgs/{orgId}` | `200 OrgDetail`, see "One organization" |
| `PATCH /admin/orgs/{orgId}` | `200 AdminOrg` |
| `GET /admin/orgs/{orgId}/deletion` | `200 Deletion`, see "Deleting an organization" |
| `DELETE /admin/orgs/{orgId}` | `{name}` → `204`, see "Deleting an organization" |
| `POST /admin/orgs/{orgId}/restore` | `200 AdminOrg` |
| `GET /admin/orgs/{orgId}/quotas` | `200 { quotas: Quota[] }`, see "Quotas" |
| `PUT /admin/orgs/{orgId}/quotas` | `{ quotas: [{ kind, max }] }` → the same answer |

**`GET /admin/users`** `?q=&filter=&source=&sort=&limit=&cursor=`: `q` searches names and
addresses (a part, without regard to case); `filter` is one of `serverAdmins`, `locked`, `noOrg`
(in no organization) and `inactive` (no request for 90 days, never active included); `source` is
`local` (accounts no provider or directory links) or a provider's id (accounts linked through
it); `sort` is `created` (newest first, the default), `name` or `lastActive` (most recently active
first, never active last). An unknown filter or sort is `422 validation`.

**`DELETE /admin/users/{userId}/sessions`** signs the account out everywhere (for a stolen
session or device); **`DELETE .../sessions/{sessionId}`** ends one session (`404` for a session of
another account). Both need the admin's second factor confirmed within 10 minutes, as below.
Audit `user.sessions_ended` (server log) with `sessionsEnded`.

**`POST /admin/users`** `{ "name", "email", "password", "isServerAdmin"?: boolean, "orgId"?,
"role"? }` (`isServerAdmin` default `false`). Password: 12 to 1024 characters. With `orgId` the
account joins that organization at once with `role` (default `viewer`; any role key of that
organization except `owner`, which only owners give); without it the server's rule for new
accounts applies: `accounts.default_org` with `accounts.default_role` (`viewer` or `editor`), when
set and the organization exists and is not in the trash (otherwise the account joins nothing).
Either way the membership is `server_admin`, so the organization's sign-in rules apply on
entering it, and it counts against the organization's member quota: a picked organization that is
full refuses the create, the rule's organization that is full is skipped and the answer carries
`notJoined: { orgId, orgName, reason: "orgs.quota_full" }` (also in the `user.created` summary). Organizations are created by
server admins only (`POST /admin/orgs`); no setting lets other people create them. Errors:
`validation` `name` / `email` / `password`, `validation` `orgId` (no such organization, or a
`role` without `orgId`), `validation` `role` (no such role, or `owner`), `409 conflict` `email`
(taken), `409 conflict` reason `orgs.quota_full` (a picked organization). Audit `user.created`, and `member.added` in the
organization with `viaServerAdmin`.

**`PATCH /admin/users/{userId}`** `{ "name"?, "disabled"?, "isServerAdmin"?, "password"?,
"technical"? }`.
Disabling ends all the account's sessions at once. A new password ends the account's sessions.
Your own account is changed under Konto: locking it here is `422 validation` field `disabled`
(reason `users.lock_self`, after the protections below), your own password `422 validation`
field `password` (reason `users.own_password`). Errors: `404`, validation of
`name` / `password`, `409 conflict` (last active server admin, or disabling the last enabled
owner of an organization). Audit `user.updated` (fields
`name`, `isServerAdmin`, `password`, `technical`), `user.disabled`, `user.enabled`.

### One organization

`GET /admin/orgs/{orgId}` is the organization's page for server admins (board Access084, frame 3;
RG-2): the fields of `AdminOrg` and the counts of its overview. It answers for an organization in
the trash too. Its tabs Members, Teams, Roles and Audit log use the organization's own routes
through server-admin reach ("Server admins in every organization"); Quotas and the delete use the
routes below.

```ts
interface OrgDetail extends AdminOrg {
  owners: { userId: string; name: string }[];
  alertRules: number; reports: number; teams: number;
  customRoles: number; serviceAccounts: number;
  publicLinks: number;                 // dashboards' and explorations', not revoked or expired
  signIn: { localPassword: unknown; twoFactorRequired: unknown };   // the organization's rules
}
```

### Technical accounts

A server admin marks an account as technical (`PATCH /admin/users/{userId}` `{ "technical": true }`;
RG-41): an account for a machine or a shared mailbox that signs in like a person. It stays a
member with its role, but no list for choosing a person offers it (`?picker=true` above), the
candidates for a team leave it out, and only those who manage members (`users:write`) see it in
the member list, in a team's members and among the holders of a role. It joins no team
(`PUT .../teams/{teamId}/members/{userId}`: `409 conflict`, reason `teams.technical_account`) and
is no new recipient of a report (`422 validation` field `recipients`, reason
`reports.recipient_technical`); team places and report recipients it had before it was marked
stay. Grants on a dashboard, folder or data source may still name it through the API, for the
machine's own access. Service accounts are a different thing ("Service accounts" below) and are
never in these lists.

### Deleting an account

Deleting an account removes the person from the server (board Access084, frames 8 and 9; RG-7):
the account with its sessions, password, passkeys, second factor, linked sign-ins, AI chats, its
memberships, team memberships and grants. What the person made in an organization (dashboards,
saved analyses, reports, public links and snapshots) goes to a person the server admin picks in
that organization; where nobody can take it over it stays without an owner, and what runs with
its owner's rights (reports, public links) rests. Organizations in the trash are left out: they
neither keep the account nor list its content, and what it made there stays without an owner if
one is restored. When the account was the last owner of such an organization, a restore brings
it back without an owner: its overview shows "No owner", and a server admin names one in
its members tab. The audit log keeps its entries; the account's name is no longer there, so the
UI shows "deleted account".

```ts
interface AccountDeletion {
  name: string;
  email: string;
  blocked?: { reason: string; orgId?: string; orgName?: string };   // a rule below holds
  orgs: {
    orgId: string; orgName: string;
    role: string | null; roleName: string | null;   // null: content without a membership
    dashboards: number; analyses: number; reports: number; publicLinks: number; snapshots: number;
    transfer: boolean;   // the deletion needs a person here (see below)
    candidates: { userId: string; name: string; email: string; role: string; roleName: string }[];
  }[];
}
```

The counts leave out what is in the trash, revoked or expired; public links and snapshots count
those of dashboards and of explorations. `candidates` are the enabled members of the organization
who are not technical accounts, owners and admins first. `transfer` is true where the account owns
anything at all there (counted or not) and there are candidates. **`DELETE /admin/users/{userId}`** `{ "email", "transferTo": { [orgId]: userId } }`:
`email` must be the account's address (case and spaces at the ends do not count; `422 validation`
field `email`, reason `users.email_mismatch`); `transferTo` names one candidate for each
organization with `transfer` (`422 validation` field `transferTo`, reasons
`users.transfer_needed` and `users.transfer_invalid` with `params.orgId`). The server admin
confirms their second factor within the last 10 minutes first (`403 confirmation_required`, reason
`server_admin.fresh_confirmation`). Refused with `409 conflict` and the rule as the reason: one's
own account (`users.delete_self`), the last active server admin (`users.last_server_admin`), the
emergency admin of the local sign-in (`sso.break_glass_protected`) and the last enabled owner of
an organization outside the trash (`users.last_owner`, `params.orgId` and `params.orgName`). Service accounts are
`404` here. Audit `user.deleted` in the server log (`userId`, `orgIds`, `handedOver`,
`takenOverBy`; no name or address) and `member.removed` with `accountDeleted: true` in each
organization.

### A new address

**`POST /admin/users/{userId}/email`** `{ "email" }` (board Access084, frame 9; RG-15) sends a
link to the new address and a message about the change to the old one (docs/api/mail.md). The old
address stays until the person, signed in, opens the link: the same page and route as confirming
an address (`POST /me/email-confirmation/confirm`); the link is valid for 24 hours and only for
that account's session. Confirming sets the new address as confirmed and ends the account's open
address and password links. A new request replaces the waiting one; **`DELETE`** withdraws it.
Errors: `validation` `email` (not an address, or `users.email_same`), `409 conflict` `email` (an
account has it; at confirmation: reason `users.email_taken`), `409 conflict` reason
`users.email_managed` with `params.by` (SCIM or a directory manages the address: change it there),
`409 conflict` reason `mail.reset_unavailable` (no mail server or no public address). Audit
`user.email_change_requested`, `user.email_change_cancelled` and, at the confirmation,
`user.email_changed` (with `requestedBy`).

**`POST /admin/orgs`** `{ "name", "ownerUserId" }` creates the organization with that account as
its owner. Errors: `validation` `name`, `validation` `ownerUserId` (no such account, or it is disabled). Audit
`org.created`.

**`PATCH /admin/orgs/{orgId}`** `{ "name" }`. Errors: `404`, `validation` `name`. Audit
`org.renamed`.

**`GET /admin/orgs`** `?q=&filter=&sort=&limit=&cursor=`: `q` searches the names (a part, without
regard to case); `filter` is `all` (the default; the trash at the end), `active` (outside the
trash), `mine` (those the caller is a member of), `nearQuota` (members at 90 % of the quota or
more) or `trash`; `sort` is `created` (newest first, the default), `name`, `members`,
`dashboards`, `datasources` or `lastActive` (the most first). The counts come from the server. An
unknown filter or sort is `422 validation`.

### Deleting an organization

A deleted organization rests in the trash for the server's trash period
(`orgs.trash_retention_days`, 30 days by default; board Access084, frames 2 to 4). Meanwhile
nobody reaches it: its routes answer `404` for its members, for server admins and for its API and
SCIM tokens, it leaves everyone's `GET /me`, its public links and snapshots answer as unavailable,
its reports do not run, its rules are not evaluated and its alert messages wait. Its memberships
stay as they were, so a restore brings everything back as before. When the period ends the server
removes it with everything that belongs to it (dashboards, data sources with their secrets,
alerting, reports, shares, teams, roles, service accounts and tokens); the accounts of its members
stay. Deleting the only organization of the server is allowed; its members then see that they
belong to no organization.

```ts
interface Deletion {
  name: string;
  dashboards: number; datasources: number; alertRules: number; reports: number;
  teams: number; serviceAccounts: number; tokens: number; publicLinks: number;
  members: number;
  membersOnlyHere: number;     // members in no other organization
  lastOrganization: boolean;   // the only organization on the server
  trashDays: number;
  // What the caller confirms with besides the name (see below).
  confirmWith: "serverAdmin" | "secondFactor" | "password" | "provider";
  signedInAgain: boolean;      // "provider": this session signed in there again just now
}
```

| Method and path | Who | Answer |
|---|---|---|
| `GET /admin/orgs/{orgId}/deletion` | server admin | `200 Deletion`, counted now |
| `DELETE /admin/orgs/{orgId}` | server admin | `{ "name" }` → `204` |
| `POST /admin/orgs/{orgId}/restore` | server admin | `200 AdminOrg`; `404` when it is not in the trash |
| `GET /orgs/{orgId}/deletion` | `org:delete` (owners), people only | `200 Deletion` |
| `DELETE /orgs/{orgId}` | `org:delete` (owners), people only | `{ "name", "password"? }` → `204` |

`name` must be the organization's name; case and spaces at the ends do not count
(`422 validation` field `name`, reason `orgs.name_mismatch`). A server admin, also through the
reach, confirms their second factor within the last 10 minutes first (as for the strongest
changes above; `confirmWith: "serverAdmin"`); an owner who has a second factor confirms it
within the last 5 minutes (`"secondFactor"`, `403 confirmation_required`). An owner without a
second factor sends their password with the name (`"password"`; missing: `422 validation` field
`password`, reason `orgs.password_required`; wrong: `422 validation` field `password`, counted in
the account's password budget like every wrong password); the name is checked first, so a slip
there costs no attempt. A password counts only where the sign-in rules let the owner use it
(the server's rule and those of the organizations they joined); otherwise, and without a
password, the owner signs in at their provider again first (`"provider"`, `POST /me/security/confirm/provider`, within the last 5
minutes; otherwise `403 confirmation_required`). Audit `org.deleted` (with `trashDays` and `confirmedWith`, the `confirmWith` used), `org.restored` and, by the
server, `org.purged`.

### Quotas

Five quotas per organization (board Access084, frame 16): `members` (people, not service
accounts), `dashboards` and `datasources` (outside the trash), `serviceAccounts` and `tokens`
(active tokens of all service accounts together). The server's defaults are the settings
`quotas.members`, `quotas.dashboards`, `quotas.datasources`, `quotas.service_accounts` and
`quotas.tokens` (0, the default, for no limit). A server admin sets an organization's own limit
above or below the default (`max` 0: no limit, `null`: the default again); the organization may
lower each one further, never raise it. The limit in force is the smaller one.

```ts
interface Quota {
  kind: "members" | "dashboards" | "datasources" | "serviceAccounts" | "tokens";
  serverDefault: number | null;   // null: no limit
  serverMax: number | null;       // set by a server admin; null: the default applies
  orgMax: number | null;          // lowered by the organization; null: not lowered
  limit: number | null;           // in force; null: no limit
  used: number;
}
```

| Method and path | Who | Answer |
|---|---|---|
| `GET /admin/orgs/{orgId}/quotas` | server admin | `200 { quotas: Quota[] }` |
| `PUT /admin/orgs/{orgId}/quotas` | server admin | `{ quotas: [{ kind, max }] }`, `max` 0 to 10,000,000 or `null` → the same answer; audit `org.quotas_changed` |
| `GET /orgs/{orgId}/quotas` | `settings:read` | `200 { quotas: Quota[] }` |
| `PUT /orgs/{orgId}/quotas` | `settings:write` | `{ quotas: [{ kind, max }] }`, `max` from 1 or `null` → the same answer; audit `org.quotas_lowered` |

Adding what would pass a limit is `409 conflict`, reason `orgs.quota_full`, params `kind`,
`limit` and `used`: adding a member, readmitting one, accepting an invitation, a registration
joining, creating a dashboard (an import too), a data source, a service account or a token,
restoring a dashboard or data source from the trash, and a provisioning apply that adds more than
it prunes. A group mapping at a sign-in or a directory sync skips a join instead and records it
with the other changes (`skipped: "quota_full"`); the next sign-in tries again. What is there
already stays when a limit is lowered below it.

Granting and revoking the server-admin flag (`POST /admin/users` with `isServerAdmin`, `PATCH
/admin/users/{userId}`) are audited on their own as `user.server_admin_granted` and
`user.server_admin_revoked`, not as a field of `user.updated`. Every other enabled server admin
gets a mail about it (not the person acting, not the person changed), when the server can send
mail.

Creating a server admin, giving or taking the flag and setting a password need the admin's
second factor confirmed in the session within the last 10 minutes (`POST /me/security/confirm`),
so a stolen session cannot make a server admin of its own: `403 confirmation_required`, reason
`server_admin.fresh_confirmation`, param `maxAgeMinutes`. An admin without a second factor sets
one up first (`403 forbidden`, reason `second_factor.admin_needs_factor`, param `setupPath`).
Resetting another person's second factor needs the admin's own factor confirmed within 5 minutes
(plain `403 confirmation_required`, see "Second factor"). The flag is checked again in the
saving transaction: a request that did not confirm because the flag was not going to change is
refused when it changed meanwhile.

### Server admins in every organization

A server admin works in every organization with full access without joining it. The reach comes
from the account's server-admin flag, read on every request; nobody in the organization can take
it away, and it shows in no member list.

- **Who reaches.** Only sessions of people. API tokens never do (they act in their service
  account's organization only), and service accounts are never server admins, whatever their
  account row says. A server admin who is an owner there works with their membership while the
  organization's sign-in rules let the session in; one who is a member below owner, or whom the
  rules refuse, works through the reach, so a weak membership never gives them less. Until the
  session proved its second factor such a member keeps their membership; a route it does not
  cover then answers with the reach's refusal below. Work they started there (reports, public
  links, snapshots) runs the same way.
- **What it gives.** The caller is the role `owner` with every permission. `GET /orgs/{orgId}`
  answers `via: "serverAdmin"` and `member: false` (or `true` for a member whose membership did
  not suffice); everyone else gets `via: "member"`. `GET /me` lists up to three organizations the
  server admin opened this way and is no member of (`serverAdminOrgs: [{ id, name, openedAt }]`,
  newest first; empty for everyone else).
- **Second factor.** The reach needs a second factor proved in the session: at the sign-in, or
  confirmed since (`POST /me/security/confirm`). Without one: `403
  server_admin_second_factor_required` (reason `server_admin.set_up_second_factor`, params
  `orgId`, `setupPath`) when the account has none, `403 server_admin_confirm_required` (reason
  `server_admin.confirm_second_factor`) when it has one. A change of rights (members, roles,
  teams, grants, invitations, service accounts) through the reach needs a confirmation of at most
  10 minutes: `403 confirmation_required`, reason `server_admin.fresh_confirmation`, param
  `maxAgeMinutes: 10`.
- **Audit.** Every entry written through the reach goes into the organization's log with
  `viaServerAdmin: true` (also in its summary). Opening the organization is recorded once per
  session as `org.server_admin_access` (`{ "orgId", "member" }`), later activity at most every 10
  minutes as `org.server_admin_read`, also when the organization is opened outside its own
  routes (the live channel, the start dashboard in `GET /me/preferences`). Work a request starts
  in a task of its own (AI calls and chats, exports) and work running with a server admin's reach
  (reports, public links) is marked the same way. The audit list and export filter on it with
  `viaServerAdmin=true|false`; the CSV has a `viaServerAdmin` column.
- **Work that runs on.** Reports, public links and snapshots a server admin made in an
  organization they are no member of keep running while the account is an enabled server admin,
  and are suspended like any other when it loses the flag or is disabled.
- **Group mappings and SCIM** never change or end a server admin's memberships.

### API tokens and `rights:automate`

The routes that change rights (members, roles, teams' members and roles, team deletion, grants,
invitations) refuse API tokens unless the token's service account holds `rights:automate`: `403
forbidden`, reason `token.rights_automate`. The owner role has it; custom roles may be given it by
an owner. Service accounts and the SCIM token stay for people only (`token.not_for_this_route`).

## Administration overview

`GET /api/orgs/{orgId}/admin/summary` (any member) gives the numbers on the administration's
overview in one request. Each number is present only when the caller may open its section, by the
permission that section's own list checks; the others are left out.

| Field | Present with | Counts |
| --- | --- | --- |
| `members` | `users:read` | People in the organization (service accounts not counted) |
| `teams` | `teams:read` | Teams of the organization |
| `roles` | `roles:read` | The fixed roles and the organization's own |
| `serviceAccounts` | `serviceaccounts:write` | Service accounts of the organization |
| `users` | server administrator | People on the server |
| `orgs` | server administrator | Organizations on the server |

```json
{ "members": 12, "teams": 3, "roles": 6, "serviceAccounts": 1 }
```

## Service accounts

Accounts for scripts and other systems (`server/src/routes/service_accounts.rs`,
`server/src/auth/api_token.rs`). A service account belongs to one organization and holds one
role there: `admin`, `editor`, `viewer` or a custom role, never `owner`. It acts through API
tokens only; it has no password, never signs in, joins no team and receives no grants. Lists of
people (members, server users, team member pickers, member counts) leave service accounts out,
and the member routes answer `404` for them. They have no second factor: a required one never
applies to them, the server's two-factor overview does not count them, and both resets answer
`404`. A service account never becomes an organization's owner (`POST /admin/orgs` refuses it as
`ownerUserId`). Its made-up address (`<id>@service-account.invalid`) gets no mail: inviting it is
`422` (`mail.address_invalid`), a password link for it is neither sent on request nor by an admin
(`404`), and it never counts as a confirmed address. There are no personal tokens for people.

```ts
interface ServiceAccount {
  id: string;
  name: string;            // lowercase letters, digits and hyphens; unique in the organization
  description: string;
  role: string;            // role key, never "owner"
  disabled: boolean;       // its tokens are refused while disabled
  activeTokens: number;    // neither revoked nor expired
  nextExpiry: number | null;   // the soonest expiry of an active token
  lastUsedAt: number | null;
  createdByName: string | null;
  createdAt: number;
}

interface ApiToken {
  id: string;
  name: string;
  prefix: string;          // the visible start, "kz_sa_7f3a9c2e"; names the token in the audit log
  expiresAt: number;
  allowedIps: string[];    // canonical addresses and networks; empty for anywhere
  createdAt: number;
  createdByName: string | null;
  lastUsedAt: number | null;      // after a use that passed every check; written at most once a minute
  lastUsedAddress: string | null;
  revokedAt: number | null;
  revokedByName: string | null;
}
```

| Method and path | Access | Answer |
|---|---|---|
| `GET /orgs/{orgId}/service-accounts` | `serviceaccounts:write` | `200 Page<ServiceAccount>`, by name |
| `POST /orgs/{orgId}/service-accounts` | `serviceaccounts:write` | `201 ServiceAccount` |
| `GET /orgs/{orgId}/service-accounts/{accountId}` | `serviceaccounts:write` | `200 ServiceAccount & { tokens: ApiToken[] }` |
| `PATCH /orgs/{orgId}/service-accounts/{accountId}` | `serviceaccounts:write` | `200 ServiceAccount` |
| `DELETE /orgs/{orgId}/service-accounts/{accountId}` | `serviceaccounts:write` | `204` |
| `POST /orgs/{orgId}/service-accounts/{accountId}/tokens` | `serviceaccounts:write` | `201 ApiToken & { token: string }` |
| `POST /orgs/{orgId}/service-accounts/{accountId}/tokens/{tokenId}/revoke` | `serviceaccounts:write` | `200 ApiToken` |
| `GET /orgs/{orgId}/scim-token` | `serviceaccounts:write` and an admin's permissions | `200 { token: ApiToken \| null }` |
| `POST /orgs/{orgId}/scim-token` | `serviceaccounts:write` and an admin's permissions | `201 ApiToken & { token: string }` |
| `DELETE /orgs/{orgId}/scim-token` | `serviceaccounts:write` and an admin's permissions | `204` |

The SCIM token shows who created it (`createdByName`) and when it was last used (`lastUsedAt`,
`lastUsedAddress`). When its creator no longer holds the admin permissions in the organization
(demoted, removed, left), its admins and owners get one mail per token and the log an entry
`scim.token_creator_lost_admin`; the token keeps working, keeping or replacing it is theirs to
decide (board Access084, D8).

The guards of members apply: giving a role, and acting on an account (changing, deleting, making
or revoking its tokens), needs the caller to hold every permission of the account's role, so
nobody makes a token stronger than themselves. None of these routes can be called with an API
token (`403`, reason `token.not_for_this_route`).

**`POST`** `{ "name", "description"?, "role" }`. Errors: `validation` `name`
(`serviceaccount.name_invalid`), `validation` `role` (no such role, or
`serviceaccount.role_owner`), `409 conflict` `name` (`serviceaccount.name_taken`), `403`. Audit
`service_account.created`.

**`PATCH`** `{ "description"?, "role"?, "disabled"? }`. Audit `service_account.updated`,
`service_account.role_changed`, `service_account.disabled` or `service_account.enabled`, each only
when something changed.

**`DELETE`** deletes the account, its membership and its tokens; what it made stays. Audit
`service_account.deleted`.

**Tokens.** `POST .../tokens` `{ "name", "expiresInDays"?, "expiresAt"?, "allowedIps"? }`. A token
expires after 90 days unless `expiresInDays` (1 to 365) or `expiresAt` (Unix ms, at most 365 days
ahead) says otherwise; giving both is `validation`. `allowedIps` holds up to 50 addresses or
networks (CIDR), IPv4 or IPv6; the client address is the one `security.trusted_proxies` resolves.
The answer is the only one that holds the token itself (`kz_sa_` and 40 hex digits); Kalzit keeps
its SHA-256 and the prefix. Revoking is final and answers the token as it is when it was revoked
before. Revoked and expired tokens stay in `tokens` for 90 days after they ended (in the audit log
for good). Audit `service_account.token_created` and `service_account.token_revoked` with the
token's id and prefix, never the token.

**Using a token.** `Authorization: Bearer kz_sa_...` on any `/orgs/{orgId}/...` route signs the
request in as the service account: the same membership and permission checks run as for a
person, with the account's role, and every other rule (read-only data sources, stored queries
only for viewers) holds alike. Live updates (`/orgs/{orgId}/live`) need a browser session and
answer a token with `401`. A token of another organization answers `404 not_found` like an
organization the caller is not in; on other routes (`/me`, `/admin/...`) it is refused with `403`
(`token.org_routes_only`). Other `Authorization` values are not read, so a proxy's own bearer
token in front of Kalzit leaves the session cookie in charge. Unknown, revoked, expired and
disabled tokens, tokens used from an address outside their list and the SCIM token all answer the
same `401 unauthenticated`; each refusal writes `api_token.refused` with the reason (`unknown`,
`revoked`, `expired`, `account_disabled`, `address_not_allowed`, `wrong_kind`, `other_org`), the
address and the token's prefix when it is known. Only refusals count, per client address, with
the budget of failed sign-ins (`security.login_max_failures` per `security.login_window_secs`), so
working requests never use it up, however many arrive at once. Once it is used up, a token from
that address that would be refused answers `429 rate_limited` until the window ends; a working
token still works, so a few bad tokens behind a shared address cannot lock out the good ones.
Such refusals are audited per address and window, not one entry each: the first writes
`api_token.refused_rate_limited` (reason, `endsAt`, and the prefix when the token has our form,
never the token), and when the window ends `api_token.rate_limit_ended` names that entry
(`entryId`) and how many refusals followed it (`suppressed`). The closing entry is written when
the window ends, or at the address's next token request after that, whichever comes first; a
server that stops in between leaves the first entry without it.

Every audit entry written by a request made with a token names the token next to its service
account: `actorTokenId` and `actorTokenPrefix` in the audit API (`null` otherwise).

**SCIM token.** One per organization, for the SCIM endpoints (docs/api/scim.md); the same rules
(shown once, hashed, revocable, audited, 90 days by default, at most a year) without an IP list.
It provisions people and roles, so its routes need `serviceaccounts:write` and every permission
of the built-in admin role (`403` otherwise), and never an API token.
`POST` `{ "expiresInDays"?, "expiresAt"? }` revokes the current one and answers the new one.
`DELETE` revokes it (`404` without one). Audit `scim.token_created` and `scim.token_revoked`.

## Sign-in rate limits

`POST /auth/login` (`server/src/routes/auth.rs`) finds the account and counts the budgets of an
email in one form whatever its spelling: trimmed, lowercased and with the domain in its IDNA
(`xn--`) form, so `anna@bücher.example` and `anna@xn--bcher-kva.example` are one account and one
budget; asking for a password link and adding a member by email match addresses the same way. It
counts every attempt before the password is checked, each budget under its own lock, and refuses it with `429 rate_limited` (with
`Retry-After` and `retryAfterSecs`) when a budget is used up. Parallel attempts therefore cannot
all pass a budget before the first failure is counted. A correct password gives the attempts
back, within the window they were counted in. `security.login_max_failures` per `security.login_window_secs` (default 10 per 15 minutes)
applies to each of:

- the client address (IPv4 per address, IPv6 per /64), whatever the email;
- the account at that address. Wrong passwords from other addresses never use it up;
- the account from all addresses together (sign-ins only: a signed-in session's password checks,
  `POST /me/password` and `POST /me/security/confirm/password`, use their own budget below and
  never this one, so a stolen session cannot lock the owner out of a new device).
  Used up, it refuses every sign-in of the account from a browser without a known device
  cookie, the right password included, with the whole window as the wait (it tells nothing
  about the account). A guess spread over many addresses so gets this one budget, not the
  budget of every address. An email without an account has the same budget, answered the same
  way, so a refusal does not tell whether the account exists. While the table of such emails is
  full, a new one counts in one of 4096 overflow buckets with the same budget, chosen by an HMAC
  of the email with a key derived from the secrets key; it reaches its refusal after about as
  many failures as an account does.

A refusal by the budget of the email (the last item) carries the reason
`sign_in.address_locked`, so the sign-in page can say that this address is locked rather than
this device; it is answered alike for emails with and without an account. An overflow bucket is
shared by many emails, so its refusal, like those of the other budgets, has no reason. The budget
of the address and of the account at the address come first, so from one browser the wait is
usually this device's; the address lock shows when guesses come from many places. The wait named
is the whole window, an upper bound: the page says "at the latest".

`security.login_max_failures` and the window are public in `GET /branding` on purpose: the
sign-in page names them (Access board), and they are the same for every account and address, so
they tell nothing about one.

Only an attempt that passed its budgets takes a check slot: at most 2 password checks of one
account run at the same moment; more wait up to 2 seconds for a slot, then are refused with
`429 rate_limited` and a wait of 1 second. Sign-ins with a known device cookie, and `POST
/me/password` of a signed-in user, each have 1 slot per account of their own, so guesses holding
the others cannot keep them waiting. Successful sign-ins with a known device cookie also have a
budget of 30 per account and per address in the window, so an account that signs in over and
over cannot keep the threads of known devices busy for others. Password checks of sign-ins
from unknown browsers run on at most one thread per CPU; checks of known devices and signed-in
users run apart from them on a quarter of that, at least one, and hashing new passwords (setup,
an admin's new account or reset, a user's change) on as many threads of its own, so a flood of
guesses never delays the others and hashing never keeps known devices out. Up to 32 checks or
hashes per thread wait their turn, further ones are refused at once with `429 rate_limited`.

Known devices: a successful sign-in sets the cookie `kalzit_device` (`__Host-kalzit_device` over
HTTPS; `HttpOnly`, `SameSite=Lax`, `Path=/`, 90 days, renewed with every sign-in, kept on sign
out). Its value is an expiry, a random part and an HMAC, with a key derived from the secrets
key, over these, the account and its current password hash; it does not name the account, holds
no session and signs nobody in. A sign-in that brings a valid device cookie of the account it
names by email is not refused by the account's shared budget (its failures still count there,
and the budgets of the address and of the account at the address still apply), so an attacker
who uses that budget up cannot lock the owner out of a browser they signed in with before. A
new password, set by the user or an admin, revokes every device cookie of the account; so does a
new secrets key.

A browser that is not the user's own need not become a known device. `POST /auth/login` takes
`"forgetBrowser": true` next to `email` and `password` (the sign-in page's "Shared or borrowed
computer"): the sign-in then sets no device cookie and removes one the browser has (`Max-Age=0`).
Such a sign-in (with a password, its second step, or a passkey alone) also gets a shorter
session: its cookie has no `Max-Age`, so the browser drops it when it closes, and the server ends
the session after at most 12 hours (`sessions.lifetime_hours` when that is shorter); the idle
limit applies as usual.
`POST /auth/logout` keeps the device cookie by default, so the owner's own browser stays known;
`POST /auth/logout?forgetBrowser=true` (or `=1`; the account menu's "Sign out and forget this
browser") removes it too. The query is read leniently: other parameters or values never make
signing out fail, they only keep the device cookie. Both answer as before otherwise.

An IPv6 site (/48) also has a budget for all accounts together: 5 times
`security.login_max_failures` failures per window. Used up, an address in it goes on only with
accounts that are clean at that address (at most 2 failures there), so others' typos behind the
same network never make the owner's account dirty.

A successful sign-in gives the address its attempt back and clears the account's budget at that
address. Windows are measured on a monotonic clock, so a change of the system time neither ends
nor stretches them.

The counts live in memory, one table per kind of key (addresses, accounts at an address,
accounts, emails without an account, sites, password checks, setup codes), so a flood of one
kind never crowds out another. Entries whose window has ended are dropped. The budgets of
existing accounts have a table without a cap (it holds at most one entry per user), from which
nothing is dropped before its window ends, so no flood can reset them. The other tables are
bounded (100 000 / 300 000 entries; 10 000 / 30 000 for password checks, setup codes and
connection tests), and every key belongs to a network (IPv6 /48, IPv4 /24):

- a network holding fewer than 16 entries always gets its new key. At the larger number, room
  is made by dropping the oldest entry that has not used up its attempts from the network with
  the most such entries, so a flood pushes out its own entries. An entry that has used up its
  attempts is never dropped before its window ends;
- a network holding 16 or more gets new keys only while the table has fewer than the smaller
  number.

A client from a network that is not flooding is so always counted. Only a table holding nothing
but used-up entries refuses new keys, until the oldest window ends.

## Setup

The first start (`server/src/routes/setup.rs`). While the server has no user, a one-time setup
code opens setup: generated into `setup-token.txt` in the data folder (never logged), or fixed
by `KALZIT_SETUP_TOKEN`. Dashes, spaces and case do not matter. A generated code is replaced on
every start; the code of the previous start (its file read before it is replaced) is answered as
`setup_token_expired` and never opens setup. A fixed code has no previous code. All three routes
are `Public`.

| Method and path | Answer |
|---|---|
| `GET /setup` | `200 { "needed": boolean, "codeHint"?: "file" \| "docker" \| "fixed", "os"?: "windows" \| "linux" }` |
| `POST /setup/check` | `200 { "valid": true }` |
| `POST /setup` | `200 Me` (as `GET /me`) and the session cookie |

**`GET /setup`** carries `codeHint` only while setup is needed: where the person setting up finds
the code. `fixed` when it comes from `KALZIT_SETUP_TOKEN`, `docker` when the server runs in a
container (`/.dockerenv` or `/run/.containerenv`), else `file`. `os`, also only while setup is
needed, is the server's system family, so the page shows the command that reads the protected
file there (PowerShell as administrator, or `sudo`). It never names a path. `fixed`
tells a visitor that the code was chosen by a person (at least 16 letters or digits) rather than
generated; that is acceptable only because of the budgets below, which keep a guess slow however
many addresses it uses.

**`POST /setup/check`** `{ "token" }` checks the code alone, so the setup page can confirm it
before asking for the rest. Errors: `403 invalid_setup_token` (wrong code), `403
setup_token_expired` (the code of the previous start), `409 setup_done`, `429 rate_limited`. The
answer never contains the code.

**`POST /setup`** `{ "token", "orgName", "name", "email", "password", "language"?, "theme"?,
"timeZone"? }` creates the first organization and its owner (also server admin) and signs them in. When the server requires a second factor (`security.two_factor_required` other than `off`, which before setup only the environment or `kalzit.toml` can set), it opens no session: it answers `200 { "secondFactor": Prompt }` with `setup: true` and the pending cookie, and the owner sets up a second factor through the routes of "Second factor" before the session opens.
The optional fields set the server defaults `appearance.default_language` (`de`, `en`) and
`appearance.default_theme` (`system`, `light`, `dark`, `contrast`), and the new organization's
`appearance.time_zone` (an IANA name such as `Europe/Berlin`), with the rules of the settings
API; left out, they stay as they are. Everything is one transaction. Errors: `403
invalid_setup_token`, `403 setup_token_expired`, `409 setup_done`, `429 rate_limited`, `validation`
with `field` `orgName`, `name`, `email`, `password`, `language`, `theme` or `timeZone`. Audit
`setup.completed`, and `settings.updated` per chosen setting (summary `{ "key", "version",
"setup": true }`, never the value).

Both `POST` routes share two budgets. Only wrong codes (and the code of the previous start) use
them up, so nobody can use up the budget of the person who has the right code:

- per client (IPv4 per address, IPv6 per /48, so a site gets no more tries by using more of its
  /64 networks), the sign-in limits: `security.login_max_failures` wrong codes per
  `security.login_window_secs` (default 10 per 15 minutes). Used up, the client is refused
  before its code is compared, the right code included;
- for all addresses together: `security.setup_max_failures` wrong codes per
  `security.setup_window_secs` (default 100 per hour). Used up, it refuses a client that
  already had more than 2 wrong codes in its own window, so a guess spread over many clients
  gets 3 tries per client instead of the full budget. A clean address (at most 2 wrong codes) is
  still checked, and the right code opens setup.

Refused: `429 rate_limited` with `Retry-After` and `retryAfterSecs` (the wait of the budget that
refused). An attempt refused by the shared budget does not count for the address. A correct
code gives its attempt back; a check after setup is done does not count.

## Self service

For any signed-in user (`Authenticated`). These routes are outside organizations, so a service
account token is refused here with `403` (`token.org_routes_only`, "Service accounts").

```ts
interface Me {
  id: string;
  email: string;
  name: string;
  isServerAdmin: boolean;
  emailConfirmed: boolean;      // false for an account from a passed-on invitation link until confirmed
  orgs: OrgMembership[];        // the caller's memberships, by name (then id); trashed organizations left out
  serverAdminOrgs: RecentOrg[]; // server admins only: up to three organizations opened without membership
}

interface OrgMembership {
  id: string;        // the organization id: `orgId` in every `/orgs/{orgId}/...` route
  name: string;
  role: string;      // a built-in role key or a custom role id
  roleName: string;  // a custom role's name, or the built-in role's key
}

interface RecentOrg {
  id: string;
  name: string;
  openedAt: number;  // Unix ms, newest first
}

interface SessionView {
  id: string;          // opaque; not the token or its hash
  createdAt: number;
  lastSeenAt: number;  // updated at most every 5 minutes
  expiresAt: number;
  current: boolean;    // the session of this request
}
```

| Method and path | Answer |
|---|---|
| `GET /me` | `200 Me` |
| `PATCH /me` | `200 Me` (as `GET /me`) |
| `POST /me/password` | `204` |
| `GET /me/sessions` | `200 Page<SessionView>`, newest first; sessions past their lifetime or idle limit are left out |
| `DELETE /me/sessions/{sessionId}` | `204` |
| `POST /me/sessions/revoke-others` | `200 { "revoked": number }` |

**`GET /me`** (`server/src/routes/auth.rs`, `routes::me`) answers the account of the session and
its organizations: every organization it is a member of, outside the trash, each with its id,
name and role. It is how a person finds an organization's id for the API, the SDKs and
provisioning (`orgs[].id`): open `/api/me` in the browser while signed in, or sign in with
`POST /auth/login` and send the session cookie. A service account token cannot read it; such a
token works only on the routes of its own organization, so the person who sets it up reads the id
here and hands it on with the token; `GET /orgs/{orgId}` with the token then confirms it (`200`
with the organization's name and the account's role).

**`PATCH /me`** `{ "name" }`. Errors: `validation` `name`. Audit `user.updated`.

**`POST /me/password`** `{ "current", "new" }`. Ends every other session of the account; this one
stays. Attempts count against a budget of their own, one per account shared by all its
signed-in sessions (`security.login_max_failures` per window): once it is used up, every browser
the account is signed in with answers `429 rate_limited` here and in `POST
/me/security/confirm/password` until the window ends. Failed checks never count for the
account's shared sign-in budget (see Sign-in rate limits), so they cannot block a sign-in on a
new device. A correct password resets the budget of its own, and the new password revokes
the account's device cookies. Of two changes at the same moment with the same
current password, the second answers `validation` `current`. Errors: `validation` `current` (not correct), `validation` `new`
(policy), `429 rate_limited`. Audit `user.password_changed`.

**Wrong passwords in a session.** Each session counts the wrong passwords given in `POST
/me/password` and `POST /me/security/confirm/password` since its last right one
(`sessions.wrong_passwords`, reset by a right password). The third in a row (or the account's
`security.login_max_failures`, when that is smaller) is audited once as
`user.password_wrong_repeated` with `userId`, the `sessionId` and `attempts`, never the guess;
further wrong ones in the same series are not audited again, and the password budget above
pauses them anyway. The person also gets a mail ("Password entered wrongly several times") when
the server can send mail. A series ends only with a right password, so three typos followed by
the right password still give one audit entry and one mail, once per series. The answer stays
`validation` with the field, as for any wrong password. Another session of the account counts on
its own.

**`DELETE /me/sessions/{sessionId}`** ends one of the caller's sessions (also the current one,
which signs this browser out). Errors: `404` (unknown, or another user's). Audit
`auth.session_ended`.

**`POST /me/sessions/revoke-others`** (no body needed) ends every session but this one. Audit
`auth.sessions_revoked`.

### Recent sign-ins

Every completed sign-in is recorded as the audit entry `auth.signed_in`, whichever way it came:
a password, the break-glass form, OpenID Connect, SAML or a directory (LDAP), with or without
Kalzit's second factor. Its summary holds `method`, the provider's `provider` (slug),
`providerName` and `providerMfa`, `secondFactor`, the `sessionId` it opened and the browser's
`userAgent` (without control characters, at most 256 characters); the address is the entry's
`actorAddress`. The list below reads these entries back, with the refused attempts of the
account: a wrong password (`auth.sign_in_failed`, which now names the account as its resource),
a wrong second factor (`auth.second_factor_failed`) and a provider's refusal after it found the
person (`auth.sso_failed`). They follow the audit log's retention (`audit.retention_days`).

```ts
interface SignIn {
  id: string;                  // the audit entry's id
  at: number;
  result: "success" | "refused";
  // credentials, disabled, password_off, second_factor, or a provider's reason (sso.unmapped, ...)
  reason: string | null;
  method: "password" | "break_glass" | "oidc" | "saml" | "ldap" | "provider" | null;
  provider: string | null;     // slug at the time of the sign-in
  providerName: string | null;
  secondFactor: "passkey" | "totp" | "recovery" | "provider" | null;
  address: string | null;
  userAgent: string | null;
  current: boolean;            // the sign-in that opened the session of this request
}
```

| Method and path | Access | Answer |
|---|---|---|
| `GET /me/sign-ins` | signed in | `200 Page<SignIn>`, the caller's own, newest first |
| `GET /admin/users/{userId}/sign-ins` | server admin | `200 Page<SignIn>`, never `current`; `404` for an unknown account or a service account |

Organization admins see no one's sign-ins here; the audit log of the organization does not hold
them either, since sign-ins belong to the server.

## Second factor

`server/src/auth/second_factor.rs` (with `totp.rs`, `passkeys.rs`, `recovery.rs`) and the routes
in `server/src/routes/{second_factor,security}.rs`. A person may protect their account with an
authenticator app (TOTP), passkeys and recovery codes; the server and each organization can
require it.

### Methods

- **Authenticator app (TOTP, RFC 6238)**: HMAC-SHA-1, 30-second steps, 6 digits. A code is
  accepted for the current step and one step on either side, and each step only once per account
  (a code cannot be used twice, nor an older one after a newer). The key (160 bits) is stored
  AES-GCM encrypted with the secrets key, bound to the account; `kalzit secrets rotate`
  re-encrypts it with the other secrets.
- **Passkeys (WebAuthn)** through webauthn-rs. The relying party is the host of
  `server.public_url`, or without it the host the request named (`Host`, or `X-Forwarded-Host` of
  a trusted proxy) with its scheme; its id is that host name, so passkeys need a host name, not an
  IP address (`second_factor.passkey_host`). No attestation is asked for; user verification is
  preferred (a PIN, fingerprint or face where the authenticator has one); sign counters are
  checked against the counter stored at that moment (under the passkey's row lock), and an assertion whose counter is not above it is refused (a replay or a cloned authenticator); the stored counter never moves back. A passkey is registered to one account only.
- **Recovery codes**: 10 per set, each 16 characters from a 32-letter alphabet without look-alikes
  (80 bits), shown as `xxxx-xxxx-xxxx-xxxx` once, when the set is made. Only a SHA-256 of each,
  bound to the account, is stored; each works once. Input ignores case, spaces and dashes. A set
  comes with the account's first method and goes when its last method is removed.

Codes are compared in constant time. Audit summaries name methods and ids, never keys or codes.

### Policy

| Setting | Scope | Values |
|---|---|---|
| `security.two_factor_required` | server | `off` (default), `admins`, `everyone` |
| `security.two_factor_required` | organization | `inherit` (default: the server's rule), `admins`, `everyone` |
| `security.two_factor_methods` | server | `all` (default), `passkey`, `totp`: what may be set up |

The server's rule is the minimum everywhere; an organization can only add to it (`off` is not
accepted there). `admins` on the server means server admins and the administrators of any
organization; in an organization, its administrators. An administrator is a member whose role
holds `users:write`, `roles:write` or `settings:write`. At the sign-in, a person needs a second
factor when the server's rule or the rule of any organization they joined by consent (`joinedBy`
`invitation`, `creator`, `scim_owned` or `mapping`, "Members") applies to them. Every other member
meets an organization's rule on entering it: without a second factor, that organization answers
`403 org_second_factor_required` until they set one up ("Organization sign-in rules"). Everyone
can leave an organization ("Leaving an organization"). A method turned off
keeps working for those who have it; it can no longer be set up. Where passkeys cannot work (Kalzit opened by an IP address), the authenticator app is offered instead even when only passkeys are allowed (`allowed` says so), so a required setup, the first owner's included, never dead-ends. Changing these settings (also by import or reset) needs a fresh confirmation (`403 confirmation_required`) when the admin has a second factor. There is no grace period: whoever
must have a second factor and has none sets one up at the next sign-in, before a session opens.
The break-glass administrator signs in through the same steps; nothing bypasses the policy.

### Passkey sign-in

A passkey alone signs in (the sign-in page's "Mit Passkey anmelden" and the passkeys the browser
suggests in the address field, `autocomplete="username webauthn"`). The dialog starts without an
account (a discoverable credential) and the answer names the account by the passkey's user
handle. User verification is required, and a verified passkey counts as both factors: the answer
is the session, with `passkey` as its method and its second factor, and the session counts as
freshly confirmed.

| Method and path | Answer |
|---|---|
| `POST /auth/passkey/options` | `200 { "publicKey": PublicKeyCredentialRequestOptionsJSON }` and the cookie `kalzit_passkey` |
| `POST /auth/passkey` | `200 Me` and the session cookie |

Both are `Public`. `GET /auth/providers` says whether they work here (`passkeySignIn`): passkeys
are among `security.two_factor_methods`, Kalzit is opened by a host name, and password sign-in is
not off on the server; otherwise both answer `403 forbidden` with `reason`
`passkey_sign_in.off`. The options carry no mediation; the page asks for the dialog
(`mediation` absent) or the suggestion (`"conditional"`). `kalzit_passkey`
(`__Host-kalzit_passkey` over HTTPS; `HttpOnly`, `SameSite=Lax`, `Path=/`, 5 minutes) names the
started dialog, stored as the SHA-256 of its token; a new start replaces the browser's previous
one, and the first answer uses it up, right or wrong. New dialogs are limited to 120 per address in
10 minutes (`429 rate_limited`, `reason` `passkey_sign_in.busy`); a start that replaces the
browser's own dialog while it lasts is not counted there (of parallel starts with one cookie, only
one replaces it) and has a budget of its own, 600 per address in 10 minutes.

`POST /auth/passkey` takes `{ "credential": PublicKeyCredentialJSON, "forgetBrowser"?: boolean }`.
Without a started dialog it answers `401 invalid_credentials` with `reason`
`passkey_sign_in.expired`. Every other refusal answers alike, `401 invalid_credentials` with
`reason` `passkey_sign_in.refused`: an unknown passkey or account, a signature, origin or
challenge that does not hold, no user verification, a sign counter that does not go up, a
disabled account, a service account, an account without a password of its own (made by an
identity provider or directory), and password sign-in off for the person (the server's or an
organization's `signin.local_password`). A passkey alone takes the password's place, so an
organization that turned password sign-in off also refuses such sessions at its gate. Each answer
counts against the address's budget of failed sign-ins and a sign-in gives it back. Refusals are
audited as `auth.sign_in_failed` with `method: "passkey"`; the reason (`credentials`,
`disabled`, `password_off`) and the account only when the passkey named an existing account.
No device cookie is set (it is bound to a password); `forgetBrowser` works as for passwords.

### Sign-in

`POST /auth/login` answers as before when no second step follows (no method set up and none
required). Otherwise it opens no session and answers `200 { "secondFactor": Prompt }` with the
cookie `kalzit_pending` (`__Host-kalzit_pending` over HTTPS; `HttpOnly`, `SameSite=Lax`,
`Path=/`, 5 minutes). That cookie names the half-signed-in state, a server-side record (only the
SHA-256 of its token is stored) that lives five minutes and is deleted by the request that
completes it. It is not a session: every other route answers `401 unauthenticated` to it. A
password changed or an account disabled meanwhile ends it.

```ts
interface Prompt {
  email: string;
  setup: boolean;                 // no method yet and one is required: set one up first
  methods: ("passkey" | "totp" | "recovery")[];   // what the account can use now
  lastUsed: "passkey" | "totp" | null;
  allowed: { passkey: boolean; totp: boolean };   // what may be set up
  requiredBy: { kind: "server" } | { kind: "org"; id: string; name: string } | null;
  lockedUntil: number | null;
  expiresAt: number;
  linkPassword: boolean;          // the account's own password first (below)
}
type Proof =
  | { method: "totp"; code: string }
  | { method: "recovery"; code: string }
  | { method: "passkey"; credential: PublicKeyCredentialJSON };  // the browser's answer, base64url
```

| Method and path | Answer |
|---|---|
| `GET /auth/second-factor` | `200 Prompt` |
| `POST /auth/second-factor` | `200 { "me": Me, "recoveryCodesRemaining"?: number }` and the session cookie |
| `POST /auth/second-factor/passkey` | `200 { "publicKey": PublicKeyCredentialRequestOptionsJSON }` |
| `POST /auth/second-factor/setup/totp` | `200 TotpSetup` |
| `POST /auth/second-factor/setup/passkey` | `200 { "publicKey": PublicKeyCredentialCreationOptionsJSON }` |
| `POST /auth/second-factor/setup` | `200 { "me": Me, "recoveryCodes": string[] }` and the session cookie |
| `POST /auth/second-factor/password` | `200 { "me": Me }` and the session cookie, or `200 { "secondFactor": Prompt }` when a setup follows |

All are `Public` and need the pending cookie; without a valid one they answer `401
unauthenticated` with `reason` `second_factor.pending_expired`. `POST /auth/second-factor` takes a
`Proof`; `recoveryCodesRemaining` is set after a recovery code. With `setup: true` it answers
`validation` `second_factor.setup_needed`, and the setup routes answer `403` without it.
`POST /auth/second-factor/setup` takes `{ "method": "totp", "code" }` or `{ "method": "passkey",
"name"?, "credential" }` and stores the method with a first set of recovery codes, all in the
transaction that opens the session. A completed sign-in sets the session and device cookies as
`POST /auth/login` does, removes the pending cookie, and counts as a fresh confirmation of the new
session. `POST /auth/logout` also ends a half-signed-in state.

`linkPassword: true` comes after a sign-in through a provider whose identity was linked to an
existing account by its email address and is not confirmed yet, when that account has a password
and no second factor (docs/api/sso.md, "Linking by email"). `POST /auth/second-factor/password`
takes `{ "password" }`, the account's own password; it counts against the account's lockout and
the address's sign-in budget like a wrong code and answers `401 invalid_credentials` (field
`password`) when it is wrong. With `setup: true` the setup of a second factor follows, and the
setup routes and `POST /auth/second-factor` answer `validation` `second_factor.password_first`
until the password was confirmed. A sign-in completed with the password is not a fresh
confirmation of the session. Audit `auth.signed_in` with
`{ "secondFactor": method }`, `user.second_factor_enrolled` after a setup.

```ts
interface TotpSetup {
  secret: string;    // the key in Base32, in groups of four, for typing by hand
  uri: string;       // otpauth://totp/...
  qr: { size: number; path: string } | null;  // the QR code of `uri`: modules per side and an SVG path
  issuer: string;    // the product name and host, as the app shows it
  account: string;   // the email
}
```

### Limits

Wrong codes (app or recovery) are counted per account, whatever browser or address they come
from: 5 within 15 minutes lock the second step of the account for 15 minutes (`429
rate_limited`, `reason` `second_factor.locked`, `params.until` the end in milliseconds, with
`Retry-After`). An attempt is counted before its code is checked, under the account's row lock, so
parallel guesses cannot all be checked before the lock; more attempts at once than the budget are
refused (`second_factor.busy`). A correct code starts the count over. Passkeys cannot be guessed
and are not locked. On top, every wrong code counts against the address's budget of failed
sign-ins (see Sign-in rate limits). A lockout and each used recovery code are audited
(`auth.second_factor_locked`, `auth.recovery_code_used`; every wrong code
`auth.second_factor_failed`) and, once a mail server is set up, mailed to the person.

### Own account

For any signed-in user (`Authenticated`).

```ts
interface SecurityStatus {
  required: boolean;
  requiredBy: Prompt["requiredBy"];
  allowed: { passkey: boolean; totp: boolean };
  totp: { createdAt: number; lastUsedAt: number | null } | null;
  passkeys: { id: string; name: string; createdAt: number; lastUsedAt: number | null }[];
  recoveryCodes: { remaining: number; total: number; createdAt: number } | null;
  confirmedUntil: number | null;   // this session's fresh confirmation, while it lasts
  passwordConfirmedUntil: number | null;   // this session's fresh password confirmation
  freshSignInUntil: number | null;   // this session counts as just signed in until then
  providerSignInUntil: number | null;   // this session's provider sign-in stands in for the password
  providerConfirmedUntil: number | null;   // this session signed in again at its provider until then
  // the OpenID Connect provider this session signed in through (enabled, with the account's
  // confirmed identity): the one `POST /me/security/confirm/provider` goes to
  reauthProvider: { slug: string; name: string } | null;
  lockedUntil: number | null;
  hasPassword: boolean;
  // the providers and directories the account signs in through, in the sign-in page's order;
  // `username` is the account's name there (null when the provider sent none)
  linked: { provider: string; kind: "oidc" | "saml" | "ldap"; username: string | null }[];
}
```

| Method and path | Answer |
|---|---|
| `GET /me/security` | `200 SecurityStatus` |
| `POST /me/security/confirm` | `200 { "confirmedUntil": number }` |
| `POST /me/security/confirm/passkey` | `200 { "publicKey": ... }` (request options) |
| `POST /me/security/confirm/password` | `200 { "passwordConfirmedUntil": number }` |
| `POST /me/security/confirm/provider` | `200 { "url": string }` and the binding cookie; the browser goes to `url` |
| `POST /me/security/totp/setup` | `200 TotpSetup` |
| `POST /me/security/totp` | `200 { "recoveryCodes": string[] \| null }` |
| `DELETE /me/security/totp` | `204` |
| `POST /me/security/passkeys/setup` | `200 { "publicKey": ... }` (creation options) |
| `POST /me/security/passkeys` | `201 { "passkey", "recoveryCodes": string[] \| null }` |
| `PATCH /me/security/passkeys/{passkeyId}` | `200` the passkey |
| `DELETE /me/security/passkeys/{passkeyId}` | `204` |
| `POST /me/security/recovery-codes` | `200 { "recoveryCodes": string[] }` |

**Fresh confirmation.** `POST /me/security/confirm` takes a `Proof` (for a passkey, after
`POST /me/security/confirm/passkey`) and lets this session make changes for 5 minutes; codes
count against the account's lockout; a confirmation is audited (`user.second_factor_confirmed`, the method). Removing a method, new recovery codes, `POST /me/password`
and, on an account that already has a method, adding or replacing one answer `403
confirmation_required` without it. A sign-in with a second factor counts as one.

**The first method.** On an account with a password and no method yet, `/totp/setup`, `/totp`,
`/passkeys/setup` and `/passkeys` need a fresh confirmation of the password: `POST
/me/security/confirm/password` `{ "password" }` (wrong: `422 validation` with `field`
`password`; it shares the budget of `POST /me/password`, `login_max_failures` per window for the
account's sessions, and never counts toward the account's sign-in lockout) lets this session set
up the first method for 5 minutes. It is only for that: an account that has a method answers
`409 conflict` with reason `second_factor.has_factor` without checking the password (it confirms
with its method), and an account without a password answers `409 conflict` with reason
`second_factor.no_password` at once. An account with a password that also has a confirmed
identity at an enabled provider or directory may instead set up its first method within 5
minutes of signing in through it (`sessions.created_at`; `SecurityStatus.providerSignInUntil`).
Without either they answer `403 confirmation_required` with reason
`second_factor.confirm_password`. A session someone took over cannot plant a factor of its own
that way once those 5 minutes are over. Within 5 minutes of a sign-in through a provider or
directory it can, as for an account without a password (below): that window is an accepted
residual risk, since such a session just proved the provider's or directory's sign-in. An account with neither a password nor a method (one that signs in only through a
provider or a directory) sets up its first method only in a session that signed in within the
last 5 minutes (`sessions.created_at`); an older one answers `403 confirmation_required` with
reason `second_factor.sign_in_again`, and the UI offers "Sign in again" (sign out, then the
provider's sign-in). `SecurityStatus.freshSignInUntil` says until when the session counts as
just signed in.

When that session signed in through an OpenID Connect provider (`SecurityStatus.reauthProvider`:
enabled, with the account's confirmed identity), a fresh sign-in is not enough, since a browser
still signed in at the provider passes it without anyone typing anything: the first method
answers `403 confirmation_required` with reason `second_factor.reauthenticate` (`params.provider`
the provider's name, `params.slug` its slug) until the session signed in again there. `POST
/me/security/confirm/provider` `{ "returnTo"?: string }` (a path of this server, as for the
sign-in's `returnTo`) starts it: it answers the provider's authorization URL with `max_age=0` and
`prompt=login` (OpenID Connect Core 1.0, 3.1.2.1), with state, nonce and PKCE as for a sign-in,
and sets the binding cookie. It counts against the address's budget for starting sign-ins
(`429 rate_limited`). The callback (`/auth/oidc/{slug}/callback`, the same redirect URI as the
sign-in) opens no new session; it takes the result only when the browser still holds the session
that started it, the ID token's `auth_time` is no earlier than the start (5 seconds of clock
skew allowed) and later than the session's own sign-in, and the person is the
account's confirmed identity at that provider. The provider must honor `max_age` (and send
`auth_time` when asked for it): one that ignores `max_age=0` answers the time of its earlier
sign-in, which is refused as `reauth=stale`, so its people cannot set up a first method until an
admin fixes the provider. Then this session counts as confirmed at the
provider for 5 minutes (`sessions.provider_confirmed_at`, `SecurityStatus.providerConfirmedUntil`),
which also stands in for the password of an account that has one, and the audit gets
`user.provider_reauthenticated` (`userId`, `provider`). The browser returns to `returnTo` with
`reauth=done`; a refusal returns with `reauth=stale` (no fresh `auth_time`), `reauth=cancelled`,
`reauth=unavailable`, `reauth=expired` (the start ran out before the provider answered; the browser
still holds the session that started it) or `reauth=failed` (another person, another session, an
error) and is
audited as `auth.sso_failed` with reason `sso.reauth_stale`, `sso.reauth_other_person`,
`sso.reauth_other_session` or `sso.reauth_invalid`. An account that has a method answers `409
conflict` (`second_factor.has_factor`); a session from a password, SAML or a directory answers
`409 conflict` (`second_factor.no_reauth_provider`) and keeps the rules above; a provider that
cannot be reached answers `409 conflict` (`second_factor.reauth_unavailable`). Saving the first method ends every other session
of the account (`sessionsEnded` in the audit entry), as a new password does, also when it is set
up during a sign-in; the session that set it up counts as having proved it for the organization
sign-in rules, but not as a fresh confirmation for weakening changes.

**`POST /me/security/totp`** `{ "code" }` checks the first code of the key from
`/totp/setup` (valid 10 minutes) and stores it, replacing an app set up before. A wrong code
answers `422 invalid_code` with `field` `code` and leaves the setup open. **`POST
/me/security/passkeys`** `{ "name"?, "credential" }` (name up to 60 characters, default
`Passkey`). Both answer the first set of recovery codes when the account had no method before.
Removing the last method while a second factor is required is `409 conflict` (checked again inside the removal's transaction under the account's row lock, so two removals at once cannot both pass)
(`second_factor.last_method`); removing the last method otherwise also removes the recovery
codes. Errors: `403 forbidden` `second_factor.method_off`, `422 validation`
`second_factor.setup_expired` (start again), `second_factor.passkey_refused` (the browser's answer
does not hold), `409 conflict` `second_factor.passkey_known`. Audit `user.second_factor_enrolled`,
`user.second_factor_removed` (`{ "userId", "method", "passkeyId"? }`), `user.passkey_renamed`,
`user.recovery_codes_generated`.

### Reset by an admin

| Method and path | Access | Answer |
|---|---|---|
| `POST /orgs/{orgId}/members/{userId}/second-factor/reset` | `users:write` | `200 { "removed", "sessionsEnded" }` |
| `POST /admin/users/{userId}/second-factor/reset` | server admin | `200 { "removed", "sessionsEnded" }` |
| `GET /admin/security/two-factor` | server admin | `200 { "server", "orgs": [{ "id", "name", "policy", "effective", "missing" }], "accounts", "withFactor" }` |

In the overview, `accounts` counts the server's active people (no service accounts) and
`withFactor` those of them with an app or a passkey.

A reset takes `{ "reason"? }` (up to 200 characters, kept in the audit entry), removes the app,
passkeys, recovery codes, lockout and any half-signed-in state of the account and ends all its
sessions; at the next sign-in the person sets up a new factor if one is required. The admin
confirms with their own second factor first (`POST /me/security/confirm`, then the reset within 5
minutes; `403 confirmation_required`), and must have one (`403` `second_factor.admin_needs_factor`).
Nobody resets their own here (`second_factor.reset_self`). An organization admin can reset only
members of their organization alone who are not server admins and hold nothing the admin does not;
other accounts need a server admin (`second_factor.reset_needs_server_admin`). Audit
`user.second_factor_reset` (`{ "userId", "removed", "sessionsEnded", "reason"? }`), and the person
is mailed once a mail server is set up.

Lists of people carry `secondFactor: { methods: ("passkey" | "totp")[], lockedUntil: number |
null, required: boolean }`: `GET /orgs/{orgId}/members` (required by the server or this
organization) and `GET /admin/users` (by the server or any of the person's organizations).
`GET /admin/security/two-factor` lists every organization with its own value, the rule that
applies there (the stricter of server and organization) and how many members must set up a
second factor at their next sign-in.

### Sign-ins through identity providers

`auth::second_factor::FirstStep` is the hook for sign-ins that do not use a local password:
`Provider { provider_id, mfa_done, provider_mfa_trusted, confirm_link }` skips Kalzit's second
factor only when the provider says it checked one (`mfa_done`, such as OIDC `amr`) and the
provider's switch in Kalzit trusts that (`provider_mfa_trusted`, off by default, and never on the
first sign-in that links an identity by email); otherwise Kalzit asks. `Directory` (LDAP) always
asks. `confirm_link` marks an unconfirmed link by email: the account's second factor, or without
one its password (`linkPassword`), is asked once, and the link counts as confirmed when that
second step completes. `routes::second_factor::finish_first_step` opens the session or starts the
second step for any of them.

## Reasons

Errors of the routes above carry `error.reason` and `error.params` like those of the data source
routes (docs/api/datasources.md, "Reasons"); the UI translates them. The request reasons
(`request.name_length`, ...) are listed there.

### Members

| Reason | Code | When |
|---|---|---|
| `members.invite_instead` | `409 conflict` | adding an address that cannot be added directly (no account has it, it belongs to another organization, or it is unconfirmed; the answer does not say which): invite the person instead |
| `members.last_owner` | `409 conflict` | the last owner of an organization leaving it, being removed or losing the owner role |
| `members.already_member` | `409 conflict` | adding or readmitting a person who is already a member |
| `members.account_locked` | `409 conflict` | readmitting a person whose account is locked |

### Organizations

| Reason | Params | When |
|---|---|---|
| `orgs.name_mismatch` | | `422 validation` on `name`: deleting an organization with a name that is not its own |
| `orgs.password_required` | | `422 validation` on `password`: an owner without a second factor deletes the organization without their password |
| `orgs.quota_full` | `kind`, `limit`, `used` | `409 conflict`: adding would pass the organization's quota of `kind` (see "Quotas") |
| `orgs.quota_above_server` | `limit` | `422 validation` on the kind: an organization raises a quota above what the server allows it |

### Teams

| Reason | Code | When |
|---|---|---|
| `teams.contact_email_invalid` | `422 validation` | `contactEmail` is not an address |
| `teams.time_zone_invalid` | `422 validation` | `timeZone` is not a time zone the server knows |
| `teams.technical_account` | `409 conflict` | adding a technical account to a team ("Technical accounts") |
| `teams.start_dashboard_unknown` | `422 validation` | `startDashboardId` names no dashboard of the organization that the caller may open (unknown, in the trash, or hidden from them) |

### Server-admin reach

See "Server admins in every organization".

| Reason | Code | When |
|---|---|---|
| `server_admin.set_up_second_factor` | `403 server_admin_second_factor_required` | a server admin without a second factor opens an organization through the reach; `params.orgId`, `params.setupPath` |
| `server_admin.confirm_second_factor` | `403 server_admin_confirm_required` | a server admin whose session proved no second factor opens an organization through the reach; `params.orgId` |
| `server_admin.fresh_confirmation` | `403 confirmation_required` | a change of rights through the reach without a confirmation of at most 10 minutes; `params.maxAgeMinutes` |

### Server administration

| Reason | Code | When |
|---|---|---|
| `users.lock_self` | `422 validation` | a server admin locks their own account in the server administration (field `disabled`); it is changed under Konto |
| `users.own_password` | `422 validation` | a server admin sets their own password in the server administration (field `password`); Konto changes it with the current one |
| `users.delete_self` | `409 conflict` | deleting one's own account in the server administration |
| `users.last_server_admin` | `409 conflict` | deleting the last active server admin |
| `users.last_owner` | `409 conflict` | deleting the last enabled owner of an organization; `params.orgId`, `params.orgName` |
| `users.email_mismatch` | `422 validation` | deleting an account with an address that is not its own (field `email`) |
| `users.transfer_needed` | `422 validation` | deleting an account without naming who takes over its content in an organization (field `transferTo`; `params.orgId`) |
| `users.transfer_invalid` | `422 validation` | the named person cannot take over the content there (field `transferTo`; `params.orgId`) |
| `users.email_managed` | `409 conflict` | a new address for an account whose address SCIM or a directory manages; `params.by` |
| `users.email_same` | `422 validation` | a new address that is the account's address already (field `email`) |
| `users.email_taken` | `409 conflict` | confirming a new address another account took meanwhile |

### Second factor

| Reason | Code | When |
|---|---|---|
| `second_factor.pending_expired` | `401 unauthenticated` | the half-signed-in state is missing, expired, used or ended |
| `second_factor.locked` | `429 rate_limited` | too many wrong codes; `params.until` |
| `second_factor.busy` | `429 rate_limited` | more code attempts at once than the budget |
| `second_factor.setup_needed` | `422 validation` | the account must set up a second factor first |
| `second_factor.password_first` | `422 validation` | the account's password comes first (`linkPassword`) |
| `second_factor.password_not_asked` | `422 validation` | `POST /auth/second-factor/password` for a sign-in that does not ask for it |
| `second_factor.setup_done` | `409 conflict` | a forced setup when the account got a second factor meanwhile |
| `second_factor.setup_expired` | `422 validation` | the app setup or passkey dialog was not started or expired |
| `second_factor.no_totp` | `422 validation` | the account has no authenticator app |
| `second_factor.no_passkey` | `422 validation` | the account has no passkey |
| `second_factor.none` | `422 validation` | new recovery codes without any method |
| `second_factor.passkey_host` | `422 validation` | passkeys need a host name, not an IP address |
| `second_factor.passkey_refused` | `422 validation`, `422 invalid_code` | the browser's passkey answer does not hold |
| `second_factor.passkey_known` | `409 conflict` | this passkey is registered already |
| `second_factor.last_method` | `409 conflict` | the last method while a second factor is required |
| `second_factor.method_off` | `403 forbidden` | the method is turned off on this server |
| `passkey_sign_in.off` | `403 forbidden` | signing in with a passkey alone does not work here (passkeys off, an IP address, or password sign-in off on the server) |
| `passkey_sign_in.busy` | `429 rate_limited` | too many new passkey dialogs from this address; the page falls back to the password |
| `passkey_sign_in.expired` | `401 invalid_credentials` | no started passkey dialog for this answer, or it ended |
| `passkey_sign_in.refused` | `401 invalid_credentials` | the passkey signs no one in (one answer for every reason) |
| `second_factor.admin_needs_factor` | `403 forbidden` | a reset, a server-admin flag given or taken, a server admin created or a password set by an admin without a second factor of their own |
| `second_factor.reset_self` | `403 forbidden` | an admin's reset of their own second factor |
| `second_factor.reset_needs_server_admin` | `403 forbidden` | the account belongs to another organization or is a server admin |
| `second_factor.org_required` | `403 org_second_factor_required` | the organization requires a second factor of this member and the session proved none; `params.orgId` |
| `second_factor.confirm_password` | `403 confirmation_required` | the first method of an account with a password, without a fresh password confirmation |
| `second_factor.sign_in_again` | `403 confirmation_required` | the first method of an account without a password, in a session signed in more than 5 minutes ago |
| `second_factor.reauthenticate` | `403 confirmation_required` | the first method of an account without a password whose session signed in through an OpenID Connect provider, before it signed in there again; `params.provider`, `params.slug` |
| `second_factor.no_reauth_provider` | `409 conflict` | `POST /me/security/confirm/provider` in a session that did not sign in through an OpenID Connect provider the account is linked to |
| `second_factor.reauth_unavailable` | `409 conflict` | `POST /me/security/confirm/provider` while the provider's discovery cannot be loaded |
| `second_factor.has_factor` | `409 conflict` | `POST /me/security/confirm/password` on an account that has a method; it confirms with the method |
| `second_factor.no_password` | `409 conflict` | `POST /me/security/confirm/password` on an account without a password |
| `second_factor.setup_first` | `409 conflict` | saving an organization's second factor rule that would refuse the saving member, who has none; `params.setupPath` |
| `sso.org_local_off_blocked` | `409 conflict` | an organization's password sign-in `off` would lock people out; `params.check` is `providerReady` or `selfViaProvider` |
| `sso.org_password_off` | `403 org_provider_sign_in_required` | the organization turned password sign-in off and the session was signed in with a password; `params.orgId` |

`invalid_code` (`422`) is a wrong or used code; `confirmation_required` (`403`) a change that
needs a fresh confirmation.

### Self-registration

The routes of docs/api/mail.md, "Self-registration".

| Reason | Code | When |
|---|---|---|
| `signup.disabled` | `409 conflict` | self-registration is off (`registration.enabled`) |
| `signup.no_domains` | `409 conflict` | `registration.allowed_domains` names no domain |
| `signup.mail_unavailable` | `409 conflict` | no mail server or no `server.public_url`: the confirmation link cannot go out |
| `signup.no_organization` | `409 conflict`, `422 validation` | `registration.default_org` names no organization (or an approval names one that does not exist) |
| `signup.password_sign_in_off` | `409 conflict` | password sign-in is off on the server or in the default organization; `422` on `orgId` when approving into an organization where it is off |
| `signup.domain_not_allowed` | `403 forbidden` | the address's domain is not in `registration.allowed_domains`; `422` on `orgId` when approving after the domain was taken off the list |
| `signup.too_many` | `429 rate_limited` | more starts from this client address (per hour), for this email address or on the whole server (per day) than the settings allow |
| `signup.invalid_link` | `404 not_found` | the confirmation link is unknown, used or expired |
| `signup.account_exists` | `409 conflict` | an account with the address was made meanwhile |
| `signup.not_pending` | `404 not_found` | approving or rejecting a registration that does not wait for a decision (or waited longer than 14 days) |
| `signup.role_too_high` | `422 validation` | an approval names a role above editor |
### Service accounts and tokens

| Reason | Params | When |
|---|---|---|
| `serviceaccount.name_invalid` | `max` | `422 validation` on `name`: not 1 to `max` lowercase letters, digits and hyphens, or starts with a hyphen |
| `serviceaccount.name_taken` | | `409 conflict` on `name`: another service account of the organization has this name |
| `serviceaccount.role_owner` | | `422 validation` on `role`: a service account cannot be an owner |
| `token.expiry_out_of_range` | `maxDays` | `422 validation` on `expiresInDays` or `expiresAt`: not in the future, or more than `maxDays` days ahead |
| `token.ip_invalid` | `line`, `value` | `422 validation` on `allowedIps`: entry `line` (from 1) is no address or network |
| `token.ip_too_many` | `max` | `422 validation` on `allowedIps`: more than `max` entries |
| `token.not_for_this_route` | | `403 forbidden`: API tokens cannot manage service accounts or tokens, nor change an organization's sign-in rules (`security.two_factor_required`, `security.two_factor_methods`, `signin.local_password`) |
| `token.org_routes_only` | | `403 forbidden`: an API token was sent to a route outside its organization |
| `token.rights_automate` | | `403 forbidden`: an API token changes members, roles, teams, invitations or grants while its service account does not hold `rights:automate` |
