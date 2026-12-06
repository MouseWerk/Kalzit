//! Organizations on this server, for server administrators (docs/api/access.md, "Server
//! administration").

use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::json;

use std::collections::HashMap;

use super::support::{Actor, QueryParams, audit, decode_cursor, encode_cursor, page_limit};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::auth::SessionUser;
use crate::authz::{Access, BuiltinRole};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::shapes::Page;

pub fn routes() -> Vec<RouteDef> {
    vec![
        route(Method::GET, "/admin/orgs", Access::ServerAdmin, list),
        route(Method::POST, "/admin/orgs", Access::ServerAdmin, create),
        route(Method::GET, "/admin/orgs/{orgId}", Access::ServerAdmin, detail),
        route(Method::PATCH, "/admin/orgs/{orgId}", Access::ServerAdmin, rename),
        route(Method::DELETE, "/admin/orgs/{orgId}", Access::ServerAdmin, delete_org).changes_rights(),
        route(Method::GET, "/admin/orgs/{orgId}/deletion", Access::ServerAdmin, deletion),
        route(Method::POST, "/admin/orgs/{orgId}/restore", Access::ServerAdmin, restore).changes_rights(),
        route(Method::GET, "/admin/orgs/{orgId}/quotas", Access::ServerAdmin, quotas),
        route(Method::PUT, "/admin/orgs/{orgId}/quotas", Access::ServerAdmin, set_quotas),
        route(Method::PATCH, "/admin/orgs/{orgId}/sign-in-rules", Access::ServerAdmin, reset_sign_in_rules),
        route(Method::GET, "/admin/orgs/{orgId}/team-groups", Access::ServerAdmin, team_groups),
        route(Method::PUT, "/admin/orgs/{orgId}/team-groups", Access::ServerAdmin, set_team_groups).changes_rights(),
    ]
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AdminOrg {
    id: String,
    name: String,
    member_count: i64,
    created_at: i64,
    owner_count: i64,
    dashboards: i64,
    datasources: i64,
    /// The latest request of any member; `None`: none yet.
    last_active_at: Option<i64>,
    /// Set while the organization is in the trash, with when it will be removed for good.
    deleted_at: Option<i64>,
    purge_at: Option<i64>,
    /// The members quota in force; `None`: no limit.
    #[sqlx(skip)]
    member_limit: Option<i64>,
    /// The caller's role here when they are a member; `None`: they reach it as server admin only.
    #[sqlx(skip)]
    your_role: Option<String>,
}

const ORG_COLUMNS: &str = "SELECT o.id, o.name, o.created_at, o.deleted_at, o.purge_at, \
     (SELECT COUNT(*) FROM org_members m JOIN users u ON u.id = m.user_id \
      WHERE m.org_id = o.id AND u.service_account = 0) AS member_count, \
     (SELECT COUNT(*) FROM org_members m WHERE m.org_id = o.id AND m.role = 'owner') AS owner_count, \
     (SELECT COUNT(*) FROM dashboards d WHERE d.org_id = o.id AND d.deleted_at IS NULL) AS dashboards, \
     (SELECT COUNT(*) FROM datasources s WHERE s.org_id = o.id AND s.deleted_at IS NULL) AS datasources, \
     (SELECT MAX(s.last_seen_at) FROM sessions s JOIN org_members m ON m.user_id = s.user_id \
      WHERE m.org_id = o.id) AS last_active_at FROM orgs o";

async fn load<'c, E>(db: E, org_id: &str) -> ApiResult<AdminOrg>
where
    E: sqlx::Executor<'c, Database = sqlx::Any>,
{
    // Built from constants only, so nothing from the request reaches the SQL text.
    sqlx::query_as(sqlx::AssertSqlSafe(format!("{ORG_COLUMNS} WHERE o.id = $1")))
        .bind(org_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// `load` with the members quota in force and the caller's role.
async fn load_for(state: &AppState, org_id: &str, caller: &str) -> ApiResult<AdminOrg> {
    let mut one = vec![load(&state.db, org_id).await?];
    complete(state, &mut one, caller).await?;
    Ok(one.remove(0))
}

/// Fills in the members quota in force and the caller's role for `orgs`.
async fn complete(state: &AppState, orgs: &mut [AdminOrg], caller: &str) -> ApiResult<()> {
    use crate::orgs::{Defaults, Quota, limit_of};
    let defaults = Defaults::load(state).await?;
    let quotas: Vec<(String, Option<i64>, Option<i64>)> =
        sqlx::query_as("SELECT org_id, server_max, org_max FROM org_quotas WHERE kind = $1")
            .bind(Quota::Members.key())
            .fetch_all(&state.db)
            .await?;
    let quotas: HashMap<String, (Option<i64>, Option<i64>)> =
        quotas.into_iter().map(|(org, server, own)| (org, (server, own))).collect();
    let roles: Vec<(String, String)> = sqlx::query_as("SELECT org_id, role FROM org_members WHERE user_id = $1")
        .bind(caller)
        .fetch_all(&state.db)
        .await?;
    let roles: HashMap<String, String> = roles.into_iter().collect();
    for org in orgs {
        let (server, own) = quotas.get(&org.id).copied().unwrap_or((None, None));
        org.member_limit = limit_of(defaults.of(Quota::Members), server, own);
        org.your_role = roles.get(&org.id).cloned();
    }
    Ok(())
}

/// `?q=&filter=&sort=&limit=&cursor=`: a part of the name, which organizations, the order, and the
/// page.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    q: Option<String>,
    filter: Option<ListFilter>,
    sort: Option<ListSort>,
    limit: Option<u32>,
    cursor: Option<String>,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
enum ListFilter {
    /// Every organization, those in the trash at the end.
    #[default]
    All,
    /// Not in the trash (where one can switch to).
    Active,
    /// Those the caller is a member of.
    Mine,
    /// Members at 90 % of the quota or more (board Access084, frame 2).
    NearQuota,
    /// In the trash.
    Trash,
}

/// The order: newest first (default), by name, or the most first for the counts and the latest
/// activity.
#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
enum ListSort {
    #[default]
    Created,
    Name,
    Members,
    Dashboards,
    Datasources,
    LastActive,
}

/// Near the quota from 90 % of it.
fn near_quota(org: &AdminOrg) -> bool {
    org.member_limit.is_some_and(|limit| org.member_count * 10 >= limit * 9)
}

/// One page of organizations, with how many there are (not counting the trash), how many rest in
/// the trash and how many match the search and filter, so a search over many organizations can say
/// how many it found.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OrgPage {
    #[serde(flatten)]
    page: Page<AdminOrg>,
    total: i64,
    in_trash: i64,
    matched: i64,
}

/// The organizations of the server, counted by the server (board Access084, frame 2; RG-44).
/// There are few of them, so the whole list is read, filtered and ordered here; the cursor is the
/// position.
async fn list(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    QueryParams(q): QueryParams<ListQuery>,
) -> ApiResult<Json<OrgPage>> {
    let limit = i64::from(page_limit(q.limit)?);
    let offset: i64 = decode_cursor(q.cursor.as_deref())?.unwrap_or(0).max(0);
    let mut rows: Vec<AdminOrg> =
        sqlx::query_as(sqlx::AssertSqlSafe(ORG_COLUMNS.to_string())).fetch_all(&state.db).await?;
    complete(&state, &mut rows, &admin.id).await?;
    let in_trash = rows.iter().filter(|o| o.deleted_at.is_some()).count() as i64;
    let total = rows.len() as i64 - in_trash;
    let needle = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_lowercase);
    let filter = q.filter.unwrap_or_default();
    rows.retain(|o| {
        needle.as_ref().is_none_or(|n| o.name.to_lowercase().contains(n.as_str()))
            && match filter {
                ListFilter::All => true,
                ListFilter::Active => o.deleted_at.is_none(),
                ListFilter::Mine => o.deleted_at.is_none() && o.your_role.is_some(),
                ListFilter::NearQuota => o.deleted_at.is_none() && near_quota(o),
                ListFilter::Trash => o.deleted_at.is_some(),
            }
    });
    let sort = q.sort.unwrap_or_default();
    rows.sort_by(|a, b| {
        let by = match sort {
            ListSort::Created => b.created_at.cmp(&a.created_at),
            ListSort::Name => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
            ListSort::Members => b.member_count.cmp(&a.member_count),
            ListSort::Dashboards => b.dashboards.cmp(&a.dashboards),
            ListSort::Datasources => b.datasources.cmp(&a.datasources),
            ListSort::LastActive => b.last_active_at.unwrap_or(0).cmp(&a.last_active_at.unwrap_or(0)),
        };
        // The trash at the end, then the chosen order, then the id so pages never overlap.
        a.deleted_at.is_some().cmp(&b.deleted_at.is_some()).then(by).then_with(|| b.id.cmp(&a.id))
    });
    let matched = rows.len() as i64;
    let items: Vec<AdminOrg> = rows.into_iter().skip(offset as usize).take(limit as usize).collect();
    let next_cursor = (offset + limit < matched).then(|| encode_cursor(&(offset + limit)));
    Ok(Json(OrgPage { page: Page { items, next_cursor }, total, in_trash, matched }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateRequest {
    name: String,
    /// An existing account that becomes the organization's first owner. Server admins are not
    /// members of every organization, so someone has to own it.
    owner_user_id: String,
}

async fn create(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(req): JsonBody<CreateRequest>,
) -> ApiResult<(StatusCode, Json<AdminOrg>)> {
    let name = super::clean_name(&req.name, "name").map_err(|e| e.with_field("name"))?;
    let id = super::new_id();
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    // Locks the owner's row, which also makes the transaction write first (docs/ARCHITECTURE.md,
    // "write first"): a disable of that account waits for this to finish.
    let owner =
        sqlx::query("UPDATE users SET disabled = disabled WHERE id = $1 AND disabled = 0 AND service_account = 0")
            .bind(&req.owner_user_id)
            .execute(&mut *tx)
            .await?;
    // A disabled account cannot sign in, so it could not use the organization it owns; a service
    // account belongs to one organization and is never an owner.
    if owner.rows_affected() == 0 {
        return Err(ApiError::validation("no such account, or it is disabled").with_field("ownerUserId"));
    }
    sqlx::query("INSERT INTO orgs (id, name, created_at) VALUES ($1, $2, $3)")
        .bind(&id)
        .bind(&name)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    // A first owner the server admin chose did not consent themselves (`authz::CONSENTED_JOINS`):
    // the organization's sign-in rules apply to them on entering it, not at the sign-in. A server
    // admin who makes themselves the owner created it.
    let joined_by = if req.owner_user_id == admin.id { "creator" } else { "server_admin" };
    sqlx::query("INSERT INTO org_members (org_id, user_id, role, created_at, joined_by) VALUES ($1, $2, $3, $4, $5)")
        .bind(&id)
        .bind(&req.owner_user_id)
        .bind(BuiltinRole::Owner.as_str())
        .bind(now)
        .bind(joined_by)
        .execute(&mut *tx)
        .await?;
    // Owner of another organization now: no SCIM owns the account any more.
    crate::scim::release(&mut tx, &req.owner_user_id, Some(&id)).await?;
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: now };
    let summary = json!({ "orgId": id, "ownerUserId": req.owner_user_id });
    audit(&mut tx, &actor, Some(&id), "org.created", ("org", &id), summary).await?;
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(load_for(&state, &id, &admin.id).await?)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RenameRequest {
    name: String,
}

async fn rename(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(org_id): Path<String>,
    JsonBody(req): JsonBody<RenameRequest>,
) -> ApiResult<Json<AdminOrg>> {
    let name = super::clean_name(&req.name, "name").map_err(|e| e.with_field("name"))?;
    let mut tx = crate::db::begin(&state.db).await?;
    let done =
        sqlx::query("UPDATE orgs SET name = $1 WHERE id = $2").bind(&name).bind(&org_id).execute(&mut *tx).await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: state.clock.now_ms() };
    let summary = json!({ "orgId": org_id, "fields": ["name"] });
    audit(&mut tx, &actor, Some(&org_id), "org.renamed", ("org", &org_id), summary).await?;
    crate::db::commit(tx).await?;
    Ok(Json(load_for(&state, &org_id, &admin.id).await?))
}

/// The organization sign-in rules a server admin can put back to the server's (`inherit`) when they
/// shut everyone out of an organization (docs/api/access.md, "Organization sign-in rules").
const SIGN_IN_RULES: [&str; 2] = ["signin.local_password", "security.two_factor_required"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignInRulesRequest {
    /// Only `inherit`: the server's rule applies again.
    local_password: Option<String>,
    two_factor_required: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SignInRules {
    local_password: serde_json::Value,
    two_factor_required: serde_json::Value,
}

/// Puts an organization's sign-in rules back to the server's, for a server admin who confirmed
/// their own second factor within the last minutes. The recovery when the organization's rules
/// shut out everyone who could change them.
async fn reset_sign_in_rules(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    Path(org_id): Path<String>,
    JsonBody(req): JsonBody<SignInRulesRequest>,
) -> ApiResult<Json<SignInRules>> {
    use crate::auth::second_factor as sf;
    let mut keys = Vec::new();
    for (key, value, field) in [
        (SIGN_IN_RULES[0], &req.local_password, "localPassword"),
        (SIGN_IN_RULES[1], &req.two_factor_required, "twoFactorRequired"),
    ] {
        match value.as_deref() {
            None => {}
            Some("inherit") => keys.push(key),
            Some(_) => return Err(ApiError::validation(format!("{field} can only be inherit")).with_field(field)),
        }
    }
    if keys.is_empty() {
        return Err(ApiError::validation("name a rule to put back").with_field("localPassword"));
    }
    let now = state.clock.now_ms();
    if !sf::methods(&state.db, &admin.id).await?.any() {
        return Err(
            ApiError::forbidden("set up your own second factor first").because("second_factor.admin_needs_factor")
        );
    }
    let token = crate::auth::session::read_cookie(&headers, info.https).ok_or_else(ApiError::unauthenticated)?;
    sf::require_fresh(&state.db, &crate::auth::session::hash_token(&token), now).await?;
    load(&state.db, &org_id).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    crate::authz::lock_org(&mut tx, &org_id).await?;
    let mut changed = Vec::new();
    for key in &keys {
        let stored: Option<(i64, String)> =
            sqlx::query_as("SELECT version, value FROM org_settings WHERE org_id = $1 AND key = $2")
                .bind(&org_id)
                .bind(key)
                .fetch_optional(&mut *tx)
                .await?;
        let Some((version, value)) = stored else { continue };
        // Already the server's rule (never set, reset, or `inherit` stored).
        if value == "null" || value == "\"inherit\"" {
            continue;
        }
        if crate::settings::reset(&mut tx, Some(&org_id), key, version, &admin.id, now).await?.is_none() {
            return Err(ApiError::new(StatusCode::CONFLICT, "conflict", "the rule changed meanwhile; try again"));
        }
        changed.push(*key);
    }
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: now };
    let summary = json!({ "orgId": org_id, "keys": changed });
    audit(&mut tx, &actor, Some(&org_id), "org.sign_in_rules_reset", ("org", &org_id), summary).await?;
    crate::db::commit(tx).await?;
    crate::settings::cache(&state).invalidate(Some(&org_id));
    Ok(Json(SignInRules {
        local_password: crate::settings::get_org(&state, &org_id, SIGN_IN_RULES[0]).await?,
        two_factor_required: crate::settings::get_org(&state, &org_id, SIGN_IN_RULES[1]).await?,
    }))
}

/// The providers whose groups the organization may link to its teams (team sync, board Access084
/// D7), and every provider to choose from.
async fn team_groups(State(state): State<AppState>, Path(org_id): Path<String>) -> ApiResult<Json<serde_json::Value>> {
    load(&state.db, &org_id).await?;
    let providers: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT p.id, p.name, CASE WHEN EXISTS (SELECT 1 FROM org_team_group_providers a WHERE a.org_id = $1 \
         AND a.provider_id = p.id) THEN 1 ELSE 0 END FROM sso_providers p ORDER BY p.position, p.name",
    )
    .bind(&org_id)
    .fetch_all(&state.db)
    .await?;
    let providers: Vec<serde_json::Value> = providers
        .into_iter()
        .map(|(id, name, allowed)| json!({ "id": id, "name": name, "allowed": allowed != 0 }))
        .collect();
    Ok(Json(json!({ "providers": providers })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TeamGroupsRequest {
    provider_ids: Vec<String>,
}

/// Sets the providers whose groups the organization's admins may link to teams. Links of a provider
/// taken away stay stored but lead nobody in until it is allowed again.
async fn set_team_groups(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(org_id): Path<String>,
    JsonBody(req): JsonBody<TeamGroupsRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let mut tx = crate::db::begin(&state.db).await?;
    crate::authz::lock_org(&mut tx, &org_id).await?;
    load(&mut *tx, &org_id).await?;
    let mut ids: Vec<String> = req.provider_ids;
    ids.sort();
    ids.dedup();
    for id in &ids {
        let known: Option<(i64,)> =
            sqlx::query_as("SELECT 1 FROM sso_providers WHERE id = $1").bind(id).fetch_optional(&mut *tx).await?;
        if known.is_none() {
            return Err(ApiError::validation("no such provider").with_field("providerIds"));
        }
    }
    sqlx::query("DELETE FROM org_team_group_providers WHERE org_id = $1").bind(&org_id).execute(&mut *tx).await?;
    for id in &ids {
        sqlx::query("INSERT INTO org_team_group_providers (org_id, provider_id) VALUES ($1, $2)")
            .bind(&org_id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    let now = state.clock.now_ms();
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: now };
    let summary = json!({ "orgId": org_id, "providerIds": ids });
    audit(&mut tx, &actor, Some(&org_id), "org.team_groups_changed", ("org", &org_id), summary).await?;
    crate::db::commit(tx).await?;
    team_groups(State(state), Path(org_id)).await
}

/// An owner of the organization, for the overview of its detail page.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Owner {
    user_id: String,
    name: String,
}

/// The organization detail for server admins (RG-2, board Access084, frame 3, tab "Übersicht"):
/// the list's row plus its owners, what it holds and its sign-in rules, counted by the server.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OrgDetail {
    #[serde(flatten)]
    org: AdminOrg,
    owners: Vec<Owner>,
    alert_rules: i64,
    reports: i64,
    teams: i64,
    custom_roles: i64,
    service_accounts: i64,
    /// Public links that still answer: not revoked, not expired, of dashboards and explorations.
    public_links: i64,
    /// The organization's own sign-in rules; `"inherit"` (or null) where the server's apply.
    sign_in: SignInRules,
}

async fn detail(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Path(org_id): Path<String>,
) -> ApiResult<Json<OrgDetail>> {
    let org = load_for(&state, &org_id, &admin.id).await?;
    let db = &state.db;
    let owners: Vec<Owner> = sqlx::query_as(
        "SELECT u.id AS user_id, u.name FROM org_members m JOIN users u ON u.id = m.user_id \
         WHERE m.org_id = $1 AND m.role = 'owner' ORDER BY LOWER(u.name), u.id",
    )
    .bind(&org_id)
    .fetch_all(db)
    .await?;
    let count = |sql: &'static str| {
        let org_id = org_id.clone();
        async move {
            let (n,): (i64,) = sqlx::query_as(sql).bind(&org_id).fetch_one(db).await?;
            Ok::<i64, ApiError>(n)
        }
    };
    let (public_links,): (i64,) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM public_links WHERE org_id = $1 AND revoked_at IS NULL AND expires_at > $2) \
         + (SELECT COUNT(*) FROM exploration_links WHERE org_id = $1 AND revoked_at IS NULL AND expires_at > $2)",
    )
    .bind(&org_id)
    .bind(state.clock.now_ms())
    .fetch_one(db)
    .await?;
    Ok(Json(OrgDetail {
        alert_rules: count("SELECT COUNT(*) FROM alert_rules WHERE org_id = $1").await?,
        reports: count("SELECT COUNT(*) FROM reports WHERE org_id = $1").await?,
        teams: count("SELECT COUNT(*) FROM teams WHERE org_id = $1").await?,
        custom_roles: count("SELECT COUNT(*) FROM roles WHERE org_id = $1").await?,
        service_accounts: count("SELECT COUNT(*) FROM service_accounts WHERE org_id = $1").await?,
        public_links,
        sign_in: SignInRules {
            local_password: crate::settings::get_org(&state, &org_id, SIGN_IN_RULES[0]).await?,
            two_factor_required: crate::settings::get_org(&state, &org_id, SIGN_IN_RULES[1]).await?,
        },
        owners,
        org,
    }))
}

/// What deleting the organization takes, counted now (board Access084, frame 4).
async fn deletion(State(state): State<AppState>, Path(org_id): Path<String>) -> ApiResult<Json<crate::orgs::Deletion>> {
    Ok(Json(crate::orgs::deletion(&state, &org_id).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DeleteRequest {
    /// The organization's name as typed to confirm; case and spaces at the ends do not count.
    pub(super) name: String,
}

/// Moves the organization into the trash, for a server admin who confirmed their second factor
/// within the last minutes and typed its name (RG-6, D2).
async fn delete_org(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    Path(org_id): Path<String>,
    JsonBody(req): JsonBody<DeleteRequest>,
) -> ApiResult<StatusCode> {
    crate::auth::server_admin::require_fresh_for(&state, &admin.id, &headers, &info).await?;
    trash(&state, &admin.id, &info, &org_id, &req.name, "serverAdmin").await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The typed name does not name the organization.
pub(super) fn name_mismatch() -> ApiError {
    ApiError::validation("type the organization's name to confirm").with_field("name").because("orgs.name_mismatch")
}

/// Moves `org_id` into the trash for `by` once `typed` names it: audited as `org.deleted`, with
/// what the deletion was confirmed with (`Deletion::confirm_with`).
pub(super) async fn trash(
    state: &AppState,
    by: &str,
    info: &RequestInfo,
    org_id: &str,
    typed: &str,
    confirmed_with: &str,
) -> ApiResult<()> {
    let now = state.clock.now_ms();
    let days = crate::orgs::trash_days(state).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    crate::authz::lock_org(&mut tx, org_id).await?;
    let row: Option<(String,)> = sqlx::query_as("SELECT name FROM orgs WHERE id = $1 AND deleted_at IS NULL")
        .bind(org_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some((name,)) = row else { return Err(ApiError::not_found()) };
    if !crate::orgs::name_matches(&name, typed) {
        return Err(name_mismatch());
    }
    crate::orgs::move_to_trash(&mut tx, org_id, by, days, now).await?;
    let actor = Actor { user_id: by, info, at_ms: now };
    let summary = json!({ "orgId": org_id, "name": name, "trashDays": days, "confirmedWith": confirmed_with });
    audit(&mut tx, &actor, Some(org_id), "org.deleted", ("org", org_id), summary).await?;
    crate::db::commit(tx).await?;
    Ok(())
}

/// Takes the organization out of the trash: everything in it works again as before.
async fn restore(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(org_id): Path<String>,
) -> ApiResult<Json<AdminOrg>> {
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    crate::authz::lock_org(&mut tx, &org_id).await?;
    crate::orgs::restore(&mut tx, &org_id).await?;
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: now };
    audit(&mut tx, &actor, Some(&org_id), "org.restored", ("org", &org_id), json!({ "orgId": org_id })).await?;
    crate::db::commit(tx).await?;
    Ok(Json(load_for(&state, &org_id, &admin.id).await?))
}

#[derive(Serialize)]
pub(super) struct Quotas {
    pub(super) quotas: Vec<crate::orgs::QuotaView>,
}

async fn quotas(State(state): State<AppState>, Path(org_id): Path<String>) -> ApiResult<Json<Quotas>> {
    load(&state.db, &org_id).await?;
    let mut conn = state.db.acquire().await?;
    Ok(Json(Quotas { quotas: crate::orgs::quotas(&state, &mut conn, &org_id).await? }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct QuotaChange {
    pub(super) kind: String,
    /// The new limit; `null` clears it.
    pub(super) max: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct QuotasRequest {
    pub(super) quotas: Vec<QuotaChange>,
}

/// The largest quota that can be set.
pub(super) const QUOTA_MAX: i64 = 10_000_000;

/// The kind of one change, checked.
pub(super) fn quota_kind(change: &QuotaChange) -> ApiResult<crate::orgs::Quota> {
    crate::orgs::Quota::parse(&change.kind)
        .ok_or_else(|| ApiError::validation(format!("{} is no quota", change.kind)).with_field("quotas"))
}

/// Sets what this organization may have, above or below the server's default (`max` 0: no limit,
/// `null`: the default again). What the organization lowered itself stays.
async fn set_quotas(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(org_id): Path<String>,
    JsonBody(req): JsonBody<QuotasRequest>,
) -> ApiResult<Json<Quotas>> {
    let mut changes = Vec::new();
    for change in &req.quotas {
        let quota = quota_kind(change)?;
        if change.max.is_some_and(|m| !(0..=QUOTA_MAX).contains(&m)) {
            return Err(ApiError::validation(format!("a quota is 0 to {QUOTA_MAX}")).with_field(quota.key()));
        }
        changes.push((quota, change.max));
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    crate::authz::lock_org(&mut tx, &org_id).await?;
    load(&mut *tx, &org_id).await?;
    for (quota, max) in &changes {
        crate::orgs::set_quota(&mut tx, &org_id, *quota, Some(*max), None).await?;
    }
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: now };
    let summary = json!({
        "orgId": org_id,
        "quotas": changes.iter().map(|(q, max)| json!({ "kind": q.key(), "max": max })).collect::<Vec<_>>(),
    });
    audit(&mut tx, &actor, Some(&org_id), "org.quotas_changed", ("org", &org_id), summary).await?;
    let quotas = crate::orgs::quotas(&state, &mut tx, &org_id).await?;
    crate::db::commit(tx).await?;
    Ok(Json(Quotas { quotas }))
}
