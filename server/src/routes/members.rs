//! The members of an organization and their roles (docs/api/access.md, "Members").

use std::collections::BTreeSet;

use axum::extract::{Path, State};
use axum::http::{Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::support::{Actor, Paging, QueryParams, audit, conflict};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::authz::{
    Access, BuiltinRole, OrgCtx, Permission, ResourceType, RoleInfo, ensure_holds, ensure_owner_remains,
    level_permissions, lock_org, lock_owners, lock_role, resolve_role,
};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::shapes::Page;

pub fn routes() -> Vec<RouteDef> {
    vec![
        route(Method::GET, "/orgs/{orgId}/members", Access::Org(Permission::UsersRead), list),
        route(
            Method::GET,
            "/orgs/{orgId}/sign-in/password-only",
            Access::Org(Permission::SettingsWrite),
            password_only,
        ),
        route(Method::POST, "/orgs/{orgId}/members", Access::Org(Permission::UsersWrite), add)
            .changes_rights()
            .rights(),
        route(Method::PATCH, "/orgs/{orgId}/members/{userId}", Access::Org(Permission::UsersWrite), change_role)
            .changes_rights()
            .rights(),
        route(Method::DELETE, "/orgs/{orgId}/members/{userId}", Access::Org(Permission::UsersWrite), remove)
            .changes_rights()
            .rights(),
        route(Method::GET, "/orgs/{orgId}/members-removed", Access::Org(Permission::UsersWrite), removed_list),
        route(Method::POST, "/orgs/{orgId}/members-removed/{userId}", Access::Org(Permission::UsersWrite), readmit)
            .changes_rights()
            .rights(),
    ]
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    user_id: String,
    email: String,
    name: String,
    /// A built-in role name or a custom role id.
    role: String,
    /// The role's display name: a custom role's name, the key of a built-in one.
    #[sqlx(skip)]
    role_name: String,
    joined_at: i64,
    /// The member's second factor (`auth::second_factor::Summary`); `required` by the server or
    /// this organization. Only for those who manage members (`users:write`), like the fields
    /// below it.
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    second_factor: Option<crate::auth::second_factor::Summary>,
    #[serde(skip)]
    sf_totp: i64,
    #[serde(skip)]
    sf_passkeys: i64,
    #[serde(skip)]
    sf_locked_until: Option<i64>,
    #[serde(skip)]
    sf_server_admin: i64,
    /// An "IdP entscheidet" group mapping decides the role (docs/api/sso.md).
    #[sqlx(try_from = "i64")]
    #[serde(skip_serializing_if = "IdpManaged::hidden")]
    idp_managed: IdpManaged,
    /// How the member joined (`invitation`, `creator`, `scim_owned`, `mapping`, `direct`,
    /// `server_admin`, `legacy`). This organization's sign-in rules bind every member on
    /// entering it (`auth::org_gate`); the first five also apply them at the sign-in.
    #[serde(skip_serializing_if = "Option::is_none")]
    joined_by: Option<String>,
    /// The member is a server admin, who keeps full access here without this membership.
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    server_admin: Option<bool>,
    /// A technical account (RG-41). In lists, for those who manage members only: nobody else
    /// sees technical accounts in the list at all.
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    technical: Option<bool>,
    #[serde(skip)]
    technical_flag: i64,
    /// The provider or directory the member last signed in through; none for a password account.
    sign_in_provider: Option<String>,
    /// The last request of any of the member's sessions.
    last_active_at: Option<i64>,
    /// The member's teams in this organization, by name (in lists only).
    #[sqlx(skip)]
    teams: Vec<String>,
    /// The groups that lead the member into this organization, as of their last sign-in through
    /// each provider (docs/api/access.md, "Groups and manual changes"). For those who manage members.
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    groups: Option<Vec<GroupOrigin>>,
    /// The role was lowered by hand while groups lead in; the groups do not raise it again until
    /// they change. For those who manage members.
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    lowered: Option<Decision>,
    /// The caller may change this member's role: they hold the member's role and no group mapping
    /// decides it (the guards of `PATCH`). For those who manage members, in lists (RG-18).
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    can_change: Option<bool>,
    /// The caller may remove this member: they hold what the member loses (role, team roles,
    /// grants), no group mapping decides it, and it is not the last enabled owner (the guards of
    /// `DELETE`). For those who manage members, in lists.
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    can_remove: Option<bool>,
}

/// A group that leads someone into an organization or team, and the provider it comes from.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GroupOrigin {
    pub group: String,
    pub provider: String,
    pub since: i64,
}

/// A decision against the groups: who made it and when; the role the groups gave then.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    by_name: Option<String>,
    at: i64,
    group_role: String,
}

/// The groups that lead members of `org_id` into it (`team_id` `None`) or one of its teams, per
/// person.
pub(crate) async fn group_origins(
    state: &AppState,
    org_id: &str,
    team_id: Option<&str>,
) -> ApiResult<std::collections::HashMap<String, Vec<GroupOrigin>>> {
    let rows: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT g.user_id, g.group_name, p.name, g.since FROM membership_groups g \
         JOIN sso_providers p ON p.id = g.provider_id WHERE g.org_id = $1 AND g.team_id = $2 \
         AND g.group_name <> '' ORDER BY g.since, g.group_name",
    )
    .bind(org_id)
    .bind(team_id.unwrap_or(""))
    .fetch_all(&state.db)
    .await?;
    let mut out: std::collections::HashMap<String, Vec<GroupOrigin>> = std::collections::HashMap::new();
    for (user_id, group, provider, since) in rows {
        out.entry(user_id).or_default().push(GroupOrigin { group, provider, since });
    }
    Ok(out)
}

/// Fills in where each member's place comes from: their groups and a role lowered by hand.
async fn with_origins(state: &AppState, org_id: &str, members: &mut [Member]) -> ApiResult<()> {
    let mut groups = group_origins(state, org_id, None).await?;
    let lowered: Vec<(String, Option<String>, i64, String)> = sqlx::query_as(
        "SELECT h.user_id, (SELECT u.name FROM users u WHERE u.id = h.by_user_id), h.created_at, h.group_role \
         FROM membership_holds h WHERE h.org_id = $1 AND h.team_id = '' AND h.kind = 'lowered'",
    )
    .bind(org_id)
    .fetch_all(&state.db)
    .await?;
    for m in members.iter_mut() {
        m.groups = Some(groups.remove(&m.user_id).unwrap_or_default());
        m.lowered = lowered.iter().find(|(user, ..)| *user == m.user_id).map(|(_, by_name, at, group_role)| Decision {
            by_name: by_name.clone(),
            at: *at,
            group_role: group_role.clone(),
        });
    }
    Ok(())
}

/// A 0/1 column as a JSON boolean; `None` once hidden from someone who does not manage members.
#[derive(Serialize, Clone, Copy)]
#[serde(transparent)]
struct IdpManaged(Option<bool>);

impl IdpManaged {
    fn hidden(&self) -> bool {
        self.0.is_none()
    }
}

impl From<i64> for IdpManaged {
    fn from(v: i64) -> Self {
        Self(Some(v != 0))
    }
}

const MEMBER_COLUMNS: &str = "SELECT u.id AS user_id, u.email, u.name, m.role, m.created_at AS joined_at, \
     u.is_server_admin AS sf_server_admin, u.technical AS technical_flag, (SELECT COUNT(*) FROM user_totp t WHERE t.user_id = u.id) AS sf_totp, \
     (SELECT COUNT(*) FROM user_passkeys p WHERE p.user_id = u.id) AS sf_passkeys, \
     (SELECT l.locked_until FROM second_factor_lockouts l WHERE l.user_id = u.id) AS sf_locked_until, \
     CASE WHEN EXISTS (SELECT 1 FROM sso_managed s WHERE s.user_id = m.user_id AND s.org_id = m.org_id \
     AND s.team_id = '') OR EXISTS (SELECT 1 FROM scim_managed c WHERE c.user_id = m.user_id \
     AND c.org_id = m.org_id AND c.team_id = '') THEN 1 ELSE 0 END AS idp_managed, m.joined_by, \
     (SELECT p.name FROM sso_identities i JOIN sso_providers p ON p.id = i.provider_id WHERE i.user_id = u.id \
     ORDER BY i.last_sign_in_at DESC LIMIT 1) AS sign_in_provider, \
     (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_active_at \
     FROM org_members m JOIN users u ON u.id = m.user_id";

/// Fills in the members' teams in this organization, by name.
async fn with_teams(state: &AppState, org_id: &str, members: &mut [Member]) -> ApiResult<()> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT tm.user_id, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE t.org_id = $1",
    )
    .bind(org_id)
    .fetch_all(&state.db)
    .await?;
    for m in members.iter_mut() {
        m.teams = rows.iter().filter(|(user, _)| *user == m.user_id).map(|(_, name)| name.clone()).collect();
        m.teams.sort_by(|a, b| crate::collation::compare(a, b));
    }
    Ok(())
}

/// Fills in the display names of the members' roles (a custom role's name, a built-in role's key).
async fn with_role_names(state: &AppState, org_id: &str, members: &mut [Member]) -> ApiResult<()> {
    let names: std::collections::HashMap<String, String> =
        sqlx::query_as::<_, (String, String)>("SELECT id, name FROM roles WHERE org_id = $1")
            .bind(org_id)
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .collect();
    for m in members.iter_mut() {
        m.role_name = names.get(&m.role).cloned().unwrap_or_else(|| m.role.clone());
    }
    Ok(())
}

/// Fills in what the caller may do with each member, by the same guards the changes pass
/// (`current_role_checked`, `ensure_not_idp_managed`), so the UI offers exactly what the server
/// allows (RG-18). Read without locks: a change meanwhile is still refused by the change itself.
async fn with_actions(state: &AppState, ctx: &OrgCtx, members: &mut [Member]) -> ApiResult<()> {
    use std::collections::HashMap;
    let mut conn = state.db.acquire().await?;
    // One read each for the whole list: the enabled owners, the team roles and the direct grants
    // of the organization's people; roles resolve once per key.
    let owners: Vec<(String,)> = sqlx::query_as(
        "SELECT m.user_id FROM org_members m JOIN users u ON u.id = m.user_id \
         WHERE m.org_id = $1 AND m.role = 'owner' AND u.disabled = 0",
    )
    .bind(&ctx.org_id)
    .fetch_all(&mut *conn)
    .await?;
    let team_roles: Vec<(String, String)> = sqlx::query_as(
        "SELECT m.user_id, r.role FROM team_roles r JOIN teams t ON t.id = r.team_id \
         JOIN team_members m ON m.team_id = t.id WHERE t.org_id = $1",
    )
    .bind(&ctx.org_id)
    .fetch_all(&mut *conn)
    .await?;
    let grants: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT subject_id, resource_type, level FROM resource_grants WHERE org_id = $1 AND subject_type = 'user'",
    )
    .bind(&ctx.org_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut roles: HashMap<String, BTreeSet<Permission>> = HashMap::new();
    let keys = members.iter().map(|m| m.role.clone()).chain(team_roles.iter().map(|(_, role)| role.clone()));
    for key in keys.collect::<BTreeSet<_>>() {
        let held = resolve_role(&mut *conn, &ctx.org_id, &key).await?.map(|r| r.permissions).unwrap_or_default();
        roles.insert(key, held);
    }
    let mut through: HashMap<&str, BTreeSet<Permission>> = HashMap::new();
    for (user_id, role) in &team_roles {
        through.entry(user_id.as_str()).or_default().extend(roles.get(role).cloned().unwrap_or_default());
    }
    for (user_id, resource_type, level) in &grants {
        if let Some(t) = ResourceType::parse(resource_type) {
            through.entry(user_id.as_str()).or_default().extend(level_permissions(t, level).unwrap_or_default());
        }
    }
    for m in members.iter_mut() {
        let role = roles.get(&m.role).cloned().unwrap_or_default();
        let managed = m.idp_managed.0.unwrap_or(false);
        let holds_role = role.is_subset(&ctx.permissions);
        let mut taken = role;
        taken.extend(through.get(m.user_id.as_str()).cloned().unwrap_or_default());
        // As `authz::ensure_owner_remains` counts: an enabled owner other than this one.
        let last_owner = m.role == BuiltinRole::Owner.as_str() && owners.iter().all(|(id,)| *id == m.user_id);
        m.can_change = Some(holds_role && !managed);
        m.can_remove = Some(taken.is_subset(&ctx.permissions) && !managed && !last_owner);
    }
    Ok(())
}

/// Fills in the members' second factor: whether the server or this organization requires one of
/// them, what they have and a running lockout.
async fn with_second_factor(state: &AppState, org_id: &str, members: &mut [Member]) -> ApiResult<()> {
    use crate::auth::second_factor as sf;
    let server = sf::server_requirement(state).await?;
    let own = sf::org_requirement(state, org_id).await?;
    let now = state.clock.now_ms();
    let mut admin_roles = std::collections::HashMap::new();
    for m in members.iter_mut() {
        let admin = match admin_roles.get(&m.role) {
            Some(admin) => *admin,
            None => {
                let admin = sf::is_admin_role(&state.db, org_id, &m.role).await?;
                admin_roles.insert(m.role.clone(), admin);
                admin
            }
        };
        // Every member meets this organization's rule on entering it (`auth::org_gate`), however
        // they joined.
        let rule = sf::MembershipRule { org_id: org_id.into(), org_name: String::new(), requirement: own, admin };
        let required = sf::resolve(server, m.sf_server_admin != 0, std::slice::from_ref(&rule)).is_some();
        m.second_factor = Some(sf::summary(m.sf_totp, m.sf_passkeys, m.sf_locked_until, required, now));
    }
    Ok(())
}

async fn load<'c, E>(db: E, org_id: &str, user_id: &str) -> ApiResult<Member>
where
    E: sqlx::Executor<'c, Database = sqlx::Any>,
{
    sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{MEMBER_COLUMNS} WHERE m.org_id = $1 AND m.user_id = $2 AND u.service_account = 0"
    )))
    .bind(org_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// A member as the routes that change members answer it (for those who manage members), after
/// the change's commit.
async fn complete(state: &AppState, org_id: &str, member: Member) -> ApiResult<Member> {
    let mut one = [member];
    with_role_names(state, org_id, &mut one).await?;
    with_second_factor(state, org_id, &mut one).await?;
    with_origins(state, org_id, &mut one).await?;
    let [mut member] = one;
    member.server_admin = Some(member.sf_server_admin != 0);
    member.technical = Some(member.technical_flag != 0);
    Ok(member)
}

/// `?picker=&limit=&cursor=`: `picker=true` lists the people to pick from (a team's new member, a
/// grant, a report's recipients), without technical accounts (RG-41).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    picker: Option<bool>,
    limit: Option<u32>,
    cursor: Option<String>,
}

async fn list(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(q): QueryParams<ListQuery>,
) -> ApiResult<Json<Page<Member>>> {
    let paging = Paging::new(q.limit, q.cursor.as_deref())?;
    let manages = ctx.permissions.contains(&Permission::UsersWrite);
    // Technical accounts are left out of every picker, and of the list for those who do not
    // manage members (board Access084, frame 7).
    let shows_technical = manages && q.picker != Some(true);
    let mut rows: Vec<Member> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{MEMBER_COLUMNS} WHERE m.org_id = $1 AND u.service_account = 0 AND (m.created_at < $2 OR (m.created_at = $2 AND u.id < $3)) \
         AND (u.technical = 0 OR $5 = 1) ORDER BY m.created_at DESC, u.id DESC LIMIT $4"
    )))
    .bind(&ctx.org_id)
    .bind(paging.before_time())
    .bind(paging.before_id())
    .bind(paging.fetch_limit())
    .bind(i64::from(shows_technical))
    .fetch_all(&state.db)
    .await?;
    with_teams(&state, &ctx.org_id, &mut rows).await?;
    with_role_names(&state, &ctx.org_id, &mut rows).await?;
    if manages {
        for m in &mut rows {
            m.technical = Some(m.technical_flag != 0);
        }
        with_second_factor(&state, &ctx.org_id, &mut rows).await?;
        with_origins(&state, &ctx.org_id, &mut rows).await?;
        with_actions(&state, &ctx, &mut rows).await?;
        for m in &mut rows {
            m.server_admin = Some(m.sf_server_admin != 0);
        }
    } else {
        // Editors and viewers read the list (docs/api/access.md, "Members"): name, address, role
        // and teams. Second factor, origin, activity and sign-in are for those who manage members.
        for m in &mut rows {
            m.last_active_at = None;
            m.sign_in_provider = None;
            m.joined_by = None;
            m.idp_managed = IdpManaged(None);
        }
    }
    Ok(Json(paging.page(rows, |m| (m.joined_at, m.user_id.as_str()))))
}

/// The answer of `password_only`: how many, and who for a caller who may read the members.
#[derive(Serialize)]
struct PasswordOnlyAnswer {
    count: usize,
    people: Option<Vec<crate::auth::org_gate::PasswordOnly>>,
}

/// How many owners and administrators could not enter the organization any more once its
/// password sign-in is off, and who (`auth::org_gate::password_only_admins`): the UI warns before
/// saving. Names and addresses only for a caller who may also read the members (`users:read`);
/// otherwise the count alone.
async fn password_only(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
) -> ApiResult<Json<PasswordOnlyAnswer>> {
    let people = crate::auth::org_gate::password_only_admins(&state, &ctx.org_id).await?;
    let count = people.len();
    let people = ctx.permissions.contains(&Permission::UsersRead).then_some(people);
    Ok(Json(PasswordOnlyAnswer { count, people }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddRequest {
    email: String,
    role: String,
}

async fn add(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(req): JsonBody<AddRequest>,
) -> ApiResult<(StatusCode, Json<Member>)> {
    let email = super::normalize_email(&req.email).map_err(|e| e.with_field("email"))?;
    let mut tx = crate::db::begin(&state.db).await?;
    // The account with the address in any of its forms (`routes::email_key`).
    let found = super::person_with_email(&mut tx, &email).await?;
    let user: Option<(String, i64)> =
        sqlx::query_as("SELECT id, email_confirmed FROM users WHERE id = $1 AND service_account = 0")
            .bind(found.as_deref().unwrap_or(NO_ACCOUNT))
            .fetch_optional(&mut *tx)
            .await?;
    // Adding works for existing accounts only; invitations by mail come with `users:invite`. No
    // account answers as one that cannot be added (below), after the same work as for an account
    // (the row lock, the role, both counts, with an id no account has), so neither the answer nor
    // its time tells whether an account has the address.
    let (user_id, confirmed) = match user {
        Some((id, confirmed)) => (Some(id), confirmed),
        None => (None, 0),
    };
    let subject = user_id.as_deref().unwrap_or(NO_ACCOUNT);
    // The account's row first (user rows come before organization rows in the lock order): every
    // way of joining an organization takes it, so the check below that the account belongs to no
    // organization cannot race another organization's join on PostgreSQL.
    sqlx::query("UPDATE users SET disabled = disabled WHERE id = $1").bind(subject).execute(&mut *tx).await?;
    // Then the organization, so that two requests adding the same account run one after the other
    // and the second finds the membership.
    lock_org(&mut tx, &ctx.org_id).await?;
    let role = assignable_role(&mut tx, &ctx, &req.role).await?;
    let (existing,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM org_members WHERE org_id = $1 AND user_id = $2")
        .bind(&ctx.org_id)
        .bind(subject)
        .fetch_one(&mut *tx)
        .await?;
    if existing > 0 {
        return Err(conflict("this account is already a member").with_field("email").because("members.already_member"));
    }
    // Only an account in no organization yet whose owner confirmed its address is added directly.
    // A person who already belongs to an organization joins another one only by accepting an
    // invitation, so they decide themselves; an address nobody proved to read (an account from a
    // copied invitation link) names nobody for sure (docs/api/mail.md, "Email confirmation").
    // Both answer the same, so the answer tells nothing about the account's other organizations.
    let (elsewhere,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM org_members WHERE user_id = $1").bind(subject).fetch_one(&mut *tx).await?;
    // A server admin working through their reach sees every account anyway: they put a person who
    // already works in another organization in directly (docs/api/access.md, "Server admins in
    // every organization"), and they are told why an address cannot be added. Only through the
    // reach, which has the second factor proved: as a member they are bound like everyone else.
    let by_server_admin = ctx.via_server_admin();
    let Some(user_id) = user_id else {
        drop(tx);
        return Err(refuse_add(&state, &ctx, &info, &email, "no_account").await);
    };
    if (elsewhere > 0 && !by_server_admin) || confirmed == 0 {
        drop(tx);
        let why = if confirmed == 0 { "email_unconfirmed" } else { "other_organization" };
        return Err(refuse_add(&state, &ctx, &info, &email, why).await);
    }
    let now = state.clock.now_ms();
    // Added by an admin or a server admin, not by the person: this organization's sign-in rules
    // apply to them on entering it (`auth::org_gate`), not at the sign-in (`authz::CONSENTED_JOINS`).
    let joined_by = if by_server_admin { "server_admin" } else { "direct" };
    crate::orgs::ensure_room(&state, &mut tx, &ctx.org_id, crate::orgs::Quota::Members, 1).await?;
    sqlx::query("INSERT INTO org_members (org_id, user_id, role, created_at, joined_by) VALUES ($1, $2, $3, $4, $5)")
        .bind(&ctx.org_id)
        .bind(&user_id)
        .bind(&role.key)
        .bind(now)
        .bind(joined_by)
        .execute(&mut *tx)
        .await?;
    crate::scim::release(&mut tx, &user_id, Some(&ctx.org_id)).await?;
    rejoined(&mut tx, &ctx.org_id, &user_id).await?;
    let actor = Actor { user_id: &ctx.user.id, info: &info, at_ms: now };
    let summary = json!({ "userId": user_id, "role": role.key });
    audit(&mut tx, &actor, Some(&ctx.org_id), "member.added", ("user", &user_id), summary).await?;
    let member = load(&mut *tx, &ctx.org_id, &user_id).await?;
    crate::db::commit(tx).await?;
    // A server admin decided for the person, so the person is told (board Access084, D4).
    if by_server_admin && user_id != ctx.user.id {
        crate::mail::notify_added_by_server_admin(&state, &ctx.user.id, &user_id, &ctx.org_id, &role.key);
    }
    Ok((StatusCode::CREATED, Json(complete(&state, &ctx.org_id, member).await?)))
}

/// The user id the no-account path of `add` locks and counts with: no account has it.
const NO_ACCOUNT: &str = "";

/// The one answer to an address that cannot be added directly (`members.invite_instead`),
/// recorded outside the rolled back transaction: the organization's log gets
/// `member.add_refused` with that neutral reason only, since its admins read the log; why
/// (`no_account`, `other_organization`, `email_unconfirmed`) and the address's hash go to the server's
/// log as `member.add_refused_reason`, for server administrators. A busy database does not change
/// the answer.
async fn refuse_add(state: &AppState, ctx: &OrgCtx, info: &RequestInfo, email: &str, why: &str) -> ApiError {
    let now = state.clock.now_ms();
    let event = crate::audit::AuditEvent {
        org_id: Some(&ctx.org_id),
        actor_user_id: Some(&ctx.user.id),
        actor_address: Some(info.client_ip.to_string()),
        action: "member.add_refused",
        resource_type: None,
        resource_id: None,
        summary: json!({ "reason": "members.invite_instead" }),
        at_ms: now,
    };
    let detail = crate::audit::AuditEvent {
        org_id: None,
        actor_user_id: Some(&ctx.user.id),
        actor_address: Some(info.client_ip.to_string()),
        action: "member.add_refused_reason",
        resource_type: Some("org"),
        resource_id: Some(&ctx.org_id),
        summary: json!({ "orgId": ctx.org_id, "emailHash": crate::audit::email_hash(state, email), "why": why }),
        at_ms: now,
    };
    let recorded = crate::audit::record_all(&state.db, &[event, detail]).await;
    if let Err(err) = recorded {
        tracing::warn!("recording a refused member addition in the audit log failed: {err}");
    }
    let refusal = conflict("this account cannot be added directly; invite the person instead")
        .with_field("email")
        .because("members.invite_instead");
    // Server admins see every account anyway; only they learn why.
    if ctx.via_server_admin() { refusal.param("why", why) } else { refusal }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RoleRequest {
    role: String,
}

/// The role to give, resolved and locked inside the transaction so it cannot be deleted meanwhile,
/// and within what the caller holds.
async fn assignable_role(tx: &mut sqlx::AnyConnection, ctx: &OrgCtx, key: &str) -> ApiResult<RoleInfo> {
    let role = lock_role(tx, &ctx.org_id, key)
        .await?
        .ok_or_else(|| ApiError::validation("no such role").with_field("role"))?;
    ensure_holds(&ctx.permissions, &role.permissions)?;
    Ok(role)
}

/// What a member loses besides their org role when they leave: the roles of their teams here and
/// their own grants.
pub(crate) async fn held_through_membership(
    tx: &mut sqlx::AnyConnection,
    org_id: &str,
    user_id: &str,
) -> ApiResult<BTreeSet<Permission>> {
    let mut out = BTreeSet::new();
    let team_roles: Vec<(String,)> = sqlx::query_as(
        "SELECT r.role FROM team_roles r JOIN teams t ON t.id = r.team_id \
         JOIN team_members m ON m.team_id = t.id WHERE t.org_id = $1 AND m.user_id = $2",
    )
    .bind(org_id)
    .bind(user_id)
    .fetch_all(&mut *tx)
    .await?;
    for (key,) in team_roles {
        if let Some(info) = resolve_role(&mut *tx, org_id, &key).await? {
            out.extend(info.permissions);
        }
    }
    let grants: Vec<(String, String)> = sqlx::query_as(
        "SELECT resource_type, level FROM resource_grants WHERE org_id = $1 AND subject_type = 'user' AND subject_id = $2",
    )
    .bind(org_id)
    .bind(user_id)
    .fetch_all(&mut *tx)
    .await?;
    for (resource_type, level) in grants {
        if let Some(t) = ResourceType::parse(&resource_type) {
            out.extend(level_permissions(t, &level).unwrap_or_default());
        }
    }
    Ok(out)
}

/// The member's current role inside the transaction, after the organization and its owner rows
/// are locked, with the guards every change of a member passes: the caller holds what the member
/// loses (nobody changes someone with more rights than themselves), and an enabled owner remains.
/// `new_role` is `None` when the member is removed.
async fn current_role_checked(
    tx: &mut sqlx::AnyConnection,
    ctx: &OrgCtx,
    user_id: &str,
    new_role: Option<&str>,
) -> ApiResult<String> {
    let owners = lock_owners(tx, &ctx.org_id, user_id).await?;
    // Service accounts are changed in their own routes (`routes::service_accounts`).
    let current: Option<(String,)> = sqlx::query_as(
        "SELECT m.role FROM org_members m JOIN users u ON u.id = m.user_id \
         WHERE m.org_id = $1 AND m.user_id = $2 AND u.service_account = 0",
    )
    .bind(&ctx.org_id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((current,)) = current else { return Err(ApiError::not_found()) };
    let mut taken = resolve_role(&mut *tx, &ctx.org_id, &current).await?.map(|r| r.permissions).unwrap_or_default();
    if new_role.is_none() {
        taken.extend(held_through_membership(tx, &ctx.org_id, user_id).await?);
    }
    ensure_holds(&ctx.permissions, &taken)?;
    ensure_owner_remains(&current, new_role, owners)?;
    Ok(current)
}

async fn change_role(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, user_id)): Path<(String, String)>,
    JsonBody(req): JsonBody<RoleRequest>,
) -> ApiResult<Json<Member>> {
    let mut tx = crate::db::begin(&state.db).await?;
    lock_org(&mut tx, &ctx.org_id).await?;
    let role = assignable_role(&mut tx, &ctx, &req.role).await?;
    let previous = current_role_checked(&mut tx, &ctx, &user_id, Some(&role.key)).await?;
    if previous != role.key {
        ensure_not_idp_managed(&mut tx, &ctx.org_id, &user_id).await?;
        sqlx::query("UPDATE org_members SET role = $1 WHERE org_id = $2 AND user_id = $3")
            .bind(&role.key)
            .bind(&ctx.org_id)
            .bind(&user_id)
            .execute(&mut *tx)
            .await?;
        // A role lowered by hand while groups lead in stays until the groups change; raised again,
        // the groups decide once more (D15).
        let now = state.clock.now_ms();
        let lower = match (crate::sso::mapping::rank(&previous), crate::sso::mapping::rank(&role.key)) {
            (Some(from), Some(to)) => to < from,
            // A custom role either way: the groups replace it only upwards, so it is kept by hand.
            _ => true,
        };
        if lower {
            let by = Some(ctx.user.id.as_str());
            // What the groups would give now, for "Die Gruppe gäbe ..." (nothing when none leads in).
            let default_role = crate::sso::unmapped(&state).await?.role;
            let given = crate::sso::mapping::group_role(&mut tx, &user_id, &ctx.org_id, &default_role).await?;
            if let Some(given) = given {
                crate::sso::mapping::record_hold(&mut tx, &user_id, &ctx.org_id, "", "lowered", &given, by, now)
                    .await?;
            }
        } else {
            crate::sso::mapping::clear_hold(&mut tx, &user_id, &ctx.org_id, "").await?;
        }
        let actor = Actor { user_id: &ctx.user.id, info: &info, at_ms: now };
        let summary = json!({ "userId": user_id, "from": previous, "to": role.key });
        audit(&mut tx, &actor, Some(&ctx.org_id), "member.role_changed", ("user", &user_id), summary).await?;
    }
    let member = load(&mut *tx, &ctx.org_id, &user_id).await?;
    crate::db::commit(tx).await?;
    Ok(Json(complete(&state, &ctx.org_id, member).await?))
}

async fn remove(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, user_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let mut tx = crate::db::begin(&state.db).await?;
    lock_org(&mut tx, &ctx.org_id).await?;
    let role = current_role_checked(&mut tx, &ctx, &user_id, None).await?;
    ensure_not_idp_managed(&mut tx, &ctx.org_id, &user_id).await?;
    remove_membership(&mut tx, &ctx.org_id, &user_id).await?;
    left(&mut tx, &ctx.org_id, &user_id, &role, Some(&ctx.user.id), state.clock.now_ms()).await?;
    let actor = Actor { user_id: &ctx.user.id, info: &info, at_ms: state.clock.now_ms() };
    audit(&mut tx, &actor, Some(&ctx.org_id), "member.removed", ("user", &user_id), json!({ "userId": user_id }))
        .await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The person left `org_id` or an admin removed them: this organization's SCIM never adds them
/// back (`sso::mapping`, `scim_users.left_at`), and neither do the groups of a provider that lead
/// them in now, while those groups stay the same (`membership_holds`, D15); until they join again
/// by invitation or an admin adds or readmits them (`rejoined`). Not for SCIM's own deactivation,
/// which a reactivation undoes. `role` is the role they had, `by` who removed them.
pub async fn left(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    user_id: &str,
    role: &str,
    by: Option<&str>,
    now: i64,
) -> ApiResult<()> {
    sqlx::query("UPDATE scim_users SET left_at = $1 WHERE org_id = $2 AND user_id = $3")
        .bind(now)
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    crate::sso::mapping::record_hold(&mut *conn, user_id, org_id, "", "removed", role, by, now).await
}

/// The person is a member of `org_id` again by an invitation or an admin's adding: SCIM may keep
/// them in step from now on.
pub async fn rejoined(conn: &mut sqlx::AnyConnection, org_id: &str, user_id: &str) -> ApiResult<()> {
    sqlx::query("UPDATE scim_users SET left_at = NULL WHERE org_id = $1 AND user_id = $2")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    crate::sso::mapping::clear_hold(&mut *conn, user_id, org_id, "").await
}

/// Someone removed by hand (or who left) while groups of a provider still lead them in: they stay
/// out until readmitted (board Access084, frame 13, "Mit Entfernten").
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    user_id: String,
    email: String,
    name: String,
    /// The role they had, given again on readmission.
    role: String,
    /// Who removed them; themselves when they left.
    by_name: Option<String>,
    removed_at: i64,
    #[sqlx(skip)]
    groups: Vec<GroupOrigin>,
}

async fn removed_list(State(state): State<AppState>, Extension(ctx): Extension<OrgCtx>) -> ApiResult<Json<Value>> {
    let mut rows: Vec<Removed> = sqlx::query_as(
        "SELECT u.id AS user_id, u.email, u.name, h.group_role AS role, \
         (SELECT b.name FROM users b WHERE b.id = h.by_user_id) AS by_name, h.created_at AS removed_at \
         FROM membership_holds h JOIN users u ON u.id = h.user_id \
         WHERE h.org_id = $1 AND h.team_id = '' AND h.kind = 'removed' \
         AND NOT EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = h.org_id AND m.user_id = h.user_id) \
         ORDER BY h.created_at DESC, u.id DESC LIMIT 500",
    )
    .bind(&ctx.org_id)
    .fetch_all(&state.db)
    .await?;
    let mut groups = group_origins(&state, &ctx.org_id, None).await?;
    for r in &mut rows {
        r.groups = groups.remove(&r.user_id).unwrap_or_default();
    }
    Ok(Json(json!({ "items": rows })))
}

/// "Wieder aufnehmen": a person removed while groups lead in becomes a member again with the role
/// they had, within what the caller holds; their teams follow at the next sign-in.
async fn readmit(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, user_id)): Path<(String, String)>,
) -> ApiResult<(StatusCode, Json<Member>)> {
    let mut tx = crate::db::begin(&state.db).await?;
    lock_org(&mut tx, &ctx.org_id).await?;
    let held = crate::sso::mapping::hold(&mut tx, &user_id, &ctx.org_id, "").await?;
    let Some(held) = held.filter(|h| h.kind == "removed") else { return Err(ApiError::not_found()) };
    let account: Option<(i64,)> = sqlx::query_as("SELECT disabled FROM users WHERE id = $1 AND service_account = 0")
        .bind(&user_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some((disabled,)) = account else { return Err(ApiError::not_found()) };
    if disabled != 0 {
        return Err(conflict("this account is locked").because("members.account_locked"));
    }
    let (existing,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM org_members WHERE org_id = $1 AND user_id = $2")
        .bind(&ctx.org_id)
        .bind(&user_id)
        .fetch_one(&mut *tx)
        .await?;
    if existing > 0 {
        return Err(conflict("this account is already a member").because("members.already_member"));
    }
    // An owner comes back as an admin at most: owners are made by owners, in Members.
    let key = if held.group_role == "owner" { "admin" } else { held.group_role.as_str() };
    let role = match lock_role(&mut tx, &ctx.org_id, key).await? {
        Some(role) => role,
        // A custom role deleted meanwhile: the lowest role.
        None => lock_role(&mut tx, &ctx.org_id, "viewer").await?.ok_or_else(ApiError::not_found)?,
    };
    ensure_holds(&ctx.permissions, &role.permissions)?;
    crate::orgs::ensure_room(&state, &mut tx, &ctx.org_id, crate::orgs::Quota::Members, 1).await?;
    let now = state.clock.now_ms();
    // An admin's decision, like adding: a membership by hand, which "IdP entscheidet" does not end
    // (RG-28).
    sqlx::query(
        "INSERT INTO org_members (org_id, user_id, role, created_at, joined_by) VALUES ($1, $2, $3, $4, 'direct')",
    )
    .bind(&ctx.org_id)
    .bind(&user_id)
    .bind(&role.key)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    crate::scim::release(&mut tx, &user_id, Some(&ctx.org_id)).await?;
    rejoined(&mut tx, &ctx.org_id, &user_id).await?;
    let actor = Actor { user_id: &ctx.user.id, info: &info, at_ms: now };
    let summary = json!({ "userId": user_id, "role": role.key });
    audit(&mut tx, &actor, Some(&ctx.org_id), "member.readmitted", ("user", &user_id), summary).await?;
    let member = load(&mut *tx, &ctx.org_id, &user_id).await?;
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(complete(&state, &ctx.org_id, member).await?)))
}

/// Ends `user_id`'s membership in `org_id` with everything that belongs to it there; the account
/// and its memberships elsewhere stay. Inside a transaction that holds `lock_org`; also used when
/// an "IdP entscheidet" group mapping ends a membership (`sso::mapping`).
pub async fn remove_membership(conn: &mut sqlx::AnyConnection, org_id: &str, user_id: &str) -> ApiResult<()> {
    // A role by hand kept for after an "IdP entscheidet" group ends with the membership (RG-28).
    sqlx::query("DELETE FROM membership_hand_roles WHERE org_id = $1 AND user_id = $2")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    // Team memberships and grants in this organization go with the membership; the account and
    // its memberships elsewhere stay.
    sqlx::query("DELETE FROM team_members WHERE user_id = $1 AND team_id IN (SELECT id FROM teams WHERE org_id = $2)")
        .bind(user_id)
        .bind(org_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM resource_grants WHERE org_id = $1 AND subject_type = 'user' AND subject_id = $2")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    // So does what they kept of panels in this organization (`panel_state.rs`).
    sqlx::query("DELETE FROM panel_view_state WHERE org_id = $1 AND user_id = $2")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    // And their chats of "Fragen" in this organization (`ai::chats`), with their messages.
    sqlx::query(
        "DELETE FROM ai_chat_feedback WHERE chat_id IN (SELECT id FROM ai_chats WHERE org_id = $1 AND user_id = $2)",
    )
    .bind(org_id)
    .bind(user_id)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM ai_chat_messages WHERE chat_id IN (SELECT id FROM ai_chats WHERE org_id = $1 AND user_id = $2)",
    )
    .bind(org_id)
    .bind(user_id)
    .execute(&mut *conn)
    .await?;
    sqlx::query("DELETE FROM ai_chats WHERE org_id = $1 AND user_id = $2")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    for sql in [
        "DELETE FROM sso_managed WHERE org_id = $1 AND user_id = $2",
        "DELETE FROM scim_managed WHERE org_id = $1 AND user_id = $2",
    ] {
        sqlx::query(sql).bind(org_id).bind(user_id).execute(&mut *conn).await?;
    }
    sqlx::query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Refuses changing a member whose role an "IdP entscheidet" group mapping decides
/// (docs/api/sso.md).
async fn ensure_not_idp_managed(conn: &mut sqlx::AnyConnection, org_id: &str, user_id: &str) -> ApiResult<()> {
    if crate::sso::mapping::is_managed(&mut *conn, org_id, user_id).await? {
        return Err(
            conflict("a group mapping of the identity provider decides this member's role").because("sso.role_managed")
        );
    }
    Ok(())
}
