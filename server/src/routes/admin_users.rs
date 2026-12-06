//! Accounts on this server, for server administrators (docs/api/access.md, "Server
//! administration").

use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::support::{
    Actor, PageQuery, Paging, QueryParams, audit, conflict, decode_cursor, encode_cursor, is_unique_violation,
    page_limit,
};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::auth::{SessionUser, password, session};
use crate::authz::{Access, ensure_admin_remains, lock_orgs_left_without_owner, lock_server_admins};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::shapes::Page;

pub fn routes() -> Vec<RouteDef> {
    vec![
        route(Method::GET, "/admin/users", Access::ServerAdmin, list),
        route(Method::POST, "/admin/users", Access::ServerAdmin, create).changes_rights(),
        route(Method::GET, "/admin/users/{userId}", Access::ServerAdmin, get_one),
        route(Method::PATCH, "/admin/users/{userId}", Access::ServerAdmin, update).changes_rights(),
        route(Method::GET, "/admin/users/{userId}/sessions", Access::ServerAdmin, list_sessions),
        route(Method::DELETE, "/admin/users/{userId}/sessions", Access::ServerAdmin, end_sessions),
        route(Method::DELETE, "/admin/users/{userId}/sessions/{sessionId}", Access::ServerAdmin, end_session),
    ]
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AdminUser {
    id: String,
    email: String,
    name: String,
    #[sqlx(try_from = "i64")]
    is_server_admin: Flag,
    #[sqlx(try_from = "i64")]
    disabled: Flag,
    /// A technical account (RG-41): left out of person pickers, and out of member lists for those
    /// who do not manage members.
    #[sqlx(try_from = "i64")]
    technical: Flag,
    created_at: i64,
    /// The account's second factor; `required` by the server or any of its organizations.
    #[sqlx(skip)]
    second_factor: crate::auth::second_factor::Summary,
    /// The provider or directory the account last signed in through; none for a password account.
    sign_in_provider: Option<String>,
    /// The last request of any of the account's sessions.
    last_active_at: Option<i64>,
    /// The organizations the account is a member of, sorted by name.
    #[sqlx(skip)]
    orgs: Vec<UserOrg>,
    /// Who keeps the address up to date, when it is not the server admin: `SCIM`, or the name of
    /// the directory the account signs in through (RG-15). Only in the answers about one account.
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    email_managed_by: Option<String>,
    /// A new address waiting for the person's confirmation, until it expires. Only in the answers
    /// about one account.
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_email: Option<PendingEmail>,
    /// Only in the answer of a create: the organization of the server's rule for new accounts
    /// that the account did not join, and why (`orgs.quota_full`).
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    not_joined: Option<NotJoined>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NotJoined {
    org_id: String,
    org_name: String,
    reason: String,
}

/// A change of address that waits for the person (`admin_accounts::change_email`).
#[derive(Serialize, sqlx::FromRow, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PendingEmail {
    email: String,
    expires_at: i64,
}

/// What `joins_on_create` decided.
enum Join {
    None,
    Joined(String, crate::authz::RoleInfo),
    /// The rule's organization has no room; the account is made without it.
    Skipped(NotJoined),
}

/// One membership of an account, as server administration lists it.
#[derive(Serialize, sqlx::FromRow, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UserOrg {
    #[serde(skip)]
    user_id: String,
    id: String,
    name: String,
    /// A built-in role name or a custom role id.
    role: String,
    /// The role's display name: a custom role's name, the key of a built-in one.
    role_name: String,
    /// How the account joined (`routes::members::Member::joined_by`).
    joined_by: Option<String>,
    joined_at: i64,
}

/// A 0/1 column (portable SQL has no boolean) as a JSON boolean.
#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(transparent)]
struct Flag(bool);

impl From<i64> for Flag {
    fn from(v: i64) -> Self {
        Flag(v != 0)
    }
}

/// People only: service accounts are managed in their organization (`routes::service_accounts`).
const USER_COLUMNS: &str = "SELECT id, email, name, is_server_admin, disabled, technical, created_at, \
     (SELECT p.name FROM sso_identities i JOIN sso_providers p ON p.id = i.provider_id WHERE i.user_id = users.id \
     ORDER BY i.last_sign_in_at DESC LIMIT 1) AS sign_in_provider, \
     (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = users.id) AS last_active_at \
     FROM users WHERE service_account = 0";

/// Accounts without a request for this long count as inactive (`ListFilter::Inactive`).
const INACTIVE_MS: i64 = 90 * 24 * 60 * 60_000;

/// Fills in the accounts' memberships, sorted by organization name.
async fn with_orgs(db: &sqlx::AnyPool, users: &mut [AdminUser]) -> ApiResult<()> {
    if users.is_empty() {
        return Ok(());
    }
    // Numbered from the ids' count only, so nothing from the request reaches the SQL text.
    let marks = (1..=users.len()).map(|i| format!("${i}")).collect::<Vec<_>>().join(", ");
    let sql = format!(
        "SELECT m.user_id, o.id, o.name, m.role, COALESCE(r.name, m.role) AS role_name, m.joined_by, \
         m.created_at AS joined_at FROM org_members m JOIN orgs o ON o.id = m.org_id \
         LEFT JOIN roles r ON r.org_id = m.org_id AND r.id = m.role WHERE m.user_id IN ({marks})"
    );
    let mut query = sqlx::query_as::<_, UserOrg>(sqlx::AssertSqlSafe(sql));
    for user in users.iter() {
        query = query.bind(user.id.clone());
    }
    let rows = query.fetch_all(db).await?;
    for user in users.iter_mut() {
        user.orgs = rows.iter().filter(|o| o.user_id == user.id).cloned().collect();
        user.orgs.sort_by(|a, b| crate::collation::compare(&a.name, &b.name).then_with(|| a.id.cmp(&b.id)));
    }
    Ok(())
}

/// Fills in the accounts' second factor.
async fn with_second_factor(state: &AppState, users: &mut [AdminUser]) -> ApiResult<()> {
    use crate::auth::second_factor as sf;
    let now = state.clock.now_ms();
    for user in users.iter_mut() {
        let has = sf::methods(&state.db, &user.id).await?;
        let required = sf::required_for(state, &user.id, user.is_server_admin.0).await?.is_some();
        let locked = sf::locked_until(&state.db, &user.id, now).await?;
        user.second_factor =
            sf::summary(i64::from(has.totp.is_some()), has.passkeys.len() as i64, locked, required, now);
    }
    Ok(())
}

async fn load<'c, E>(db: E, user_id: &str) -> ApiResult<AdminUser>
where
    E: sqlx::Executor<'c, Database = sqlx::Any>,
{
    sqlx::query_as(sqlx::AssertSqlSafe(format!("{USER_COLUMNS} AND id = $1")))
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// `?q=&filter=&source=&sort=&limit=&cursor=`: a search in names and addresses, one filter, the
/// sign-in source (`local`, or a provider's id) and the order.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    q: Option<String>,
    filter: Option<ListFilter>,
    source: Option<String>,
    sort: Option<ListSort>,
    limit: Option<u32>,
    cursor: Option<String>,
}

/// The order of the account list: newest first (default), by name, or most recently active first.
#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum ListSort {
    Created,
    Name,
    LastActive,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum ListFilter {
    /// Server admins only.
    ServerAdmins,
    /// Locked accounts.
    Locked,
    /// Accounts in no organization.
    NoOrg,
    /// Accounts without a request for 90 days (`INACTIVE_MS`), accounts never active included.
    Inactive,
}

async fn list(
    State(state): State<AppState>,
    QueryParams(q): QueryParams<ListQuery>,
) -> ApiResult<Json<Page<AdminUser>>> {
    let sort = q.sort.unwrap_or(ListSort::Created);
    // Newest first pages by creation; the other orders page by position (`cursor` an offset).
    let paging = if sort == ListSort::Created { Some(Paging::new(q.limit, q.cursor.as_deref())?) } else { None };
    let offset: i64 = if paging.is_none() { decode_cursor(q.cursor.as_deref())?.unwrap_or(0).max(0) } else { 0 };
    let limit = i64::from(page_limit(q.limit)?);
    let pattern =
        q.q.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| super::dashboards::like_contains(&s.to_lowercase()));
    // One constant condition per filter and order, so nothing from the request reaches the SQL
    // text; the parameters after `$4` are numbered as they are used.
    let mut next = 5;
    let mut placeholder = || {
        let p = format!("${next}");
        next += 1;
        p
    };
    let filter = match q.filter {
        None => String::new(),
        Some(ListFilter::ServerAdmins) => " AND is_server_admin = 1".into(),
        Some(ListFilter::Locked) => " AND disabled = 1".into(),
        Some(ListFilter::NoOrg) => " AND NOT EXISTS (SELECT 1 FROM org_members m WHERE m.user_id = users.id)".into(),
        Some(ListFilter::Inactive) => format!(
            " AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id AND s.last_seen_at > {})",
            placeholder()
        ),
    };
    let source = q.source.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let source_filter = match source {
        None => String::new(),
        // Password accounts: no provider or directory links them.
        Some("local") => " AND NOT EXISTS (SELECT 1 FROM sso_identities i WHERE i.user_id = users.id)".into(),
        Some(_) => format!(
            " AND EXISTS (SELECT 1 FROM sso_identities i WHERE i.user_id = users.id AND i.provider_id = {})",
            placeholder()
        ),
    };
    // `$1` and `$2` page newest first; the other orders keep them in the text so every bound
    // parameter is used.
    let page_clause = match sort {
        ListSort::Created => "AND (created_at < $1 OR (created_at = $1 AND id < $2))",
        _ => "AND CAST($1 AS BIGINT) IS NOT NULL AND CAST($2 AS TEXT) IS NOT NULL",
    };
    let order = match sort {
        ListSort::Created => "created_at DESC, id DESC",
        ListSort::Name => "LOWER(name), id",
        ListSort::LastActive => {
            "COALESCE((SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = users.id), 0) DESC, id DESC"
        }
    };
    let offset_clause = if sort == ListSort::Created { String::new() } else { format!(" OFFSET {}", placeholder()) };
    let sql = format!(
        "{USER_COLUMNS}{filter}{source_filter} AND (CAST($4 AS TEXT) IS NULL OR LOWER(name) LIKE $4 ESCAPE '\\' \
         OR LOWER(email) LIKE $4 ESCAPE '\\') {page_clause} ORDER BY {order} LIMIT $3{offset_clause}"
    );
    let (before_time, before_id, fetch) = match &paging {
        Some(p) => (p.before_time(), p.before_id().to_string(), p.fetch_limit()),
        None => (0, String::new(), limit + 1),
    };
    let mut query = sqlx::query_as::<_, AdminUser>(sqlx::AssertSqlSafe(sql))
        .bind(before_time)
        .bind(before_id)
        .bind(fetch)
        .bind(pattern);
    if q.filter == Some(ListFilter::Inactive) {
        query = query.bind(state.clock.now_ms() - INACTIVE_MS);
    }
    if let Some(provider) = source.filter(|s| *s != "local") {
        query = query.bind(provider.to_string());
    }
    if sort != ListSort::Created {
        query = query.bind(offset);
    }
    let mut rows = query.fetch_all(&state.db).await?;
    with_second_factor(&state, &mut rows).await?;
    with_orgs(&state.db, &mut rows).await?;
    match paging {
        Some(paging) => Ok(Json(paging.page(rows, |u| (u.created_at, u.id.as_str())))),
        None => {
            let more = rows.len() as i64 > limit;
            rows.truncate(limit as usize);
            let next_cursor = more.then(|| encode_cursor(&(offset + limit)));
            Ok(Json(Page { items: rows, next_cursor }))
        }
    }
}

/// One account with its memberships.
async fn get_one(State(state): State<AppState>, Path(user_id): Path<String>) -> ApiResult<Json<AdminUser>> {
    Ok(Json(load_one(&state, &user_id).await?))
}

/// One account with everything the user detail shows: memberships, second factor, who manages
/// its address and a change waiting for confirmation.
pub(super) async fn load_one(state: &AppState, user_id: &str) -> ApiResult<AdminUser> {
    let mut one = [load(&state.db, user_id).await?];
    with_second_factor(state, &mut one).await?;
    with_orgs(&state.db, &mut one).await?;
    let [mut user] = one;
    user.email_managed_by = email_manager(&state.db, user_id).await?;
    user.pending_email = sqlx::query_as(
        "SELECT new_email AS email, expires_at FROM email_changes WHERE user_id = $1 AND used_at IS NULL \
         AND expires_at > $2 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(user_id)
    .bind(state.clock.now_ms())
    .fetch_optional(&state.db)
    .await?;
    Ok(user)
}

/// Who keeps the account's address up to date besides the server admin: SCIM, which sets it on
/// every change from the identity provider (`scim::users`), or a directory whose sync does
/// (`sso::sync`). `None`: only Kalzit.
pub(super) async fn email_manager<'c, E>(db: E, user_id: &str) -> ApiResult<Option<String>>
where
    E: sqlx::Executor<'c, Database = sqlx::Any>,
{
    let row: Option<(String,)> = sqlx::query_as(
        "SELECT 'SCIM' AS by_name FROM scim_users s WHERE s.user_id = $1 \
         UNION ALL SELECT p.name AS by_name FROM sso_identities i JOIN sso_providers p ON p.id = i.provider_id \
         WHERE i.user_id = $1 AND p.kind = 'ldap'",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(by,)| by))
}

/// `load` for the routes of `admin_accounts`.
pub(super) async fn load_user<'c, E>(db: E, user_id: &str) -> ApiResult<AdminUser>
where
    E: sqlx::Executor<'c, Database = sqlx::Any>,
{
    load(db, user_id).await
}

impl AdminUser {
    pub(super) fn email(&self) -> &str {
        &self.email
    }
    pub(super) fn name(&self) -> &str {
        &self.name
    }
    pub(super) fn is_active_server_admin(&self) -> bool {
        self.is_server_admin.0 && !self.disabled.0
    }
}

/// A session of an account as server administration sees it: no token, no address.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct UserSession {
    id: String,
    created_at: i64,
    last_seen_at: i64,
    expires_at: i64,
    /// `password`, `break_glass`, `directory`, `provider`, or empty for older sessions.
    sign_in_method: String,
    /// The session of this request.
    #[sqlx(skip)]
    current: bool,
    #[serde(skip)]
    token_hash: String,
}

async fn list_sessions(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    Path(user_id): Path<String>,
    QueryParams(q): QueryParams<PageQuery>,
) -> ApiResult<Json<Page<UserSession>>> {
    load(&state.db, &user_id).await?;
    let paging = Paging::new(q.limit, q.cursor.as_deref())?;
    let now = state.clock.now_ms();
    let mut rows: Vec<UserSession> = sqlx::query_as(
        "SELECT id, token_hash, created_at, last_seen_at, expires_at, sign_in_method FROM sessions \
         WHERE user_id = $1 AND (created_at < $2 OR (created_at = $2 AND id < $3)) \
         AND expires_at > $5 AND last_seen_at > $6 ORDER BY created_at DESC, id DESC LIMIT $4",
    )
    .bind(&user_id)
    .bind(paging.before_time())
    .bind(paging.before_id())
    .bind(paging.fetch_limit())
    // Ended sessions wait for the hourly cleanup, but they are gone for everyone (`routes::me`).
    .bind(now)
    .bind(session::idle_cutoff(&state.config.sessions, now))
    .fetch_all(&state.db)
    .await?;
    let own = session::read_cookie(&headers, info.https).map(|t| session::hash_token(&t));
    for row in &mut rows {
        row.current = own.as_deref() == Some(row.token_hash.as_str());
    }
    Ok(Json(paging.page(rows, |s| (s.created_at, s.id.as_str()))))
}

/// How many sessions a sign-out ended.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ended {
    ended: u64,
}

/// Signs an account out everywhere, for a stolen session or device: every session ends, the
/// admin's own one too when it is their own account. Needs the admin's second factor confirmed
/// within `server_admin::FRESH_MS`.
async fn end_sessions(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    Path(user_id): Path<String>,
) -> ApiResult<Json<Ended>> {
    crate::auth::server_admin::require_fresh_for(&state, &admin.id, &headers, &info).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    load(&mut *tx, &user_id).await?;
    let ended = session::delete_for_user(&mut *tx, &user_id, None).await?;
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: state.clock.now_ms() };
    let summary = json!({ "userId": user_id, "sessionsEnded": ended });
    audit(&mut tx, &actor, None, "user.sessions_ended", ("user", &user_id), summary).await?;
    crate::db::commit(tx).await?;
    Ok(Json(Ended { ended }))
}

/// Ends one session of an account, with a confirmation as for `end_sessions`.
async fn end_session(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    Path((user_id, session_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    crate::auth::server_admin::require_fresh_for(&state, &admin.id, &headers, &info).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    // Another account's session id answers like an unknown one.
    let done = sqlx::query("DELETE FROM sessions WHERE id = $1 AND user_id = $2")
        .bind(&session_id)
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: state.clock.now_ms() };
    let summary = json!({ "userId": user_id, "sessionId": session_id, "sessionsEnded": 1 });
    audit(&mut tx, &actor, None, "user.sessions_ended", ("user", &user_id), summary).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateRequest {
    name: String,
    email: String,
    password: String,
    #[serde(default)]
    is_server_admin: bool,
    /// The organization the account joins at once, with `role`; without it the server's rule for
    /// new accounts applies (`accounts.default_org`, RG-38).
    #[serde(default)]
    org_id: Option<String>,
    #[serde(default)]
    role: Option<String>,
}

/// Where a new account made here should join, read before the transaction (settings come from
/// the pool): the organization and role the server admin picked (`true`), else the server's rule
/// for new accounts (`accounts.default_org` and `accounts.default_role`, `false`), else nowhere.
async fn wanted_join(state: &AppState, req: &CreateRequest) -> ApiResult<Option<(String, String, bool)>> {
    Ok(match (&req.org_id, &req.role) {
        (Some(org), role) => Some((org.clone(), role.clone().unwrap_or_else(|| "viewer".to_string()), true)),
        (None, Some(_)) => return Err(ApiError::validation("a role needs an organization").with_field("orgId")),
        (None, None) => {
            let org = crate::settings::get(state, "accounts.default_org").await?;
            let org = org.as_str().unwrap_or_default().trim().to_string();
            if org.is_empty() {
                return Ok(None);
            }
            let role = crate::settings::get(state, "accounts.default_role").await?;
            Some((org, role.as_str().unwrap_or("viewer").to_string(), false))
        }
    })
}

/// Checks the join `wanted_join` found, inside the transaction that makes the account. A picked
/// organization that does not exist or rests in the trash is a field error, a full member quota
/// refuses the create; the rule's organization gone is skipped silently, and full is skipped with
/// a notice in the answer (the account is still made).
async fn joins_on_create(
    defaults: &crate::orgs::Defaults,
    conn: &mut sqlx::AnyConnection,
    wanted: Option<(String, String, bool)>,
) -> ApiResult<Join> {
    let Some((org_id, role, picked)) = wanted else { return Ok(Join::None) };
    let live: Option<(String,)> = sqlx::query_as("SELECT name FROM orgs WHERE id = $1 AND deleted_at IS NULL")
        .bind(&org_id)
        .fetch_optional(&mut *conn)
        .await?;
    let Some((org_name,)) = live else {
        return if picked {
            Err(ApiError::validation("no such organization").with_field("orgId"))
        } else {
            Ok(Join::None)
        };
    };
    crate::authz::lock_org(conn, &org_id).await?;
    let role = crate::authz::lock_role(conn, &org_id, &role)
        .await?
        .ok_or_else(|| ApiError::validation("no such role").with_field("role"))?;
    // Owners are made by owners, in Members.
    if role.key == crate::authz::BuiltinRole::Owner.as_str() {
        return Err(ApiError::validation("a new account cannot start as owner").with_field("role"));
    }
    if picked {
        crate::orgs::ensure_room_with(defaults, conn, &org_id, crate::orgs::Quota::Members, 1).await?;
    } else if !crate::orgs::has_room(defaults, conn, &org_id, crate::orgs::Quota::Members).await? {
        return Ok(Join::Skipped(NotJoined { org_id, org_name, reason: "orgs.quota_full".to_string() }));
    }
    Ok(Join::Joined(org_id, role))
}

/// Audit actions of giving and taking the server-admin flag (docs/api/access.md, "Server
/// administration").
const SERVER_ADMIN_GRANTED: &str = "user.server_admin_granted";
const SERVER_ADMIN_REVOKED: &str = "user.server_admin_revoked";

fn email_taken() -> ApiError {
    conflict("an account with this email exists already").with_field("email")
}

async fn create(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    JsonBody(req): JsonBody<CreateRequest>,
) -> ApiResult<(StatusCode, Json<AdminUser>)> {
    let name = super::clean_name(&req.name, "name").map_err(|e| e.with_field("name"))?;
    let email = super::normalize_email(&req.email).map_err(|e| e.with_field("email"))?;
    password::check_policy(&req.password).map_err(|e| ApiError::validation(e).with_field("password"))?;
    if req.is_server_admin {
        crate::auth::server_admin::require_fresh_for(&state, &admin.id, &headers, &info).await?;
    }
    let wanted = wanted_join(&state, &req).await?;
    let defaults = crate::orgs::Defaults::load(&state).await?;
    let hash = password::hash(req.password).await?;

    let id = super::new_id();
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    // The same address in another form of its domain (`routes::email_key`) is taken too, also by
    // a service account. Under the address's lock, so two forms created at once cannot both pass.
    super::lock_email(&mut tx, &email).await?;
    if !super::all_accounts_with_email(&mut tx, &email).await?.is_empty() {
        return Err(email_taken());
    }
    sqlx::query(
        "INSERT INTO users (id, email, name, password_hash, is_server_admin, disabled, created_at) \
         VALUES ($1, $2, $3, $4, $5, 0, $6)",
    )
    .bind(&id)
    .bind(&email)
    .bind(&name)
    .bind(&hash)
    .bind(i64::from(req.is_server_admin))
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| if is_unique_violation(&e) { email_taken() } else { e.into() })?;
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: now };
    let join = joins_on_create(&defaults, &mut tx, wanted).await?;
    let mut summary = json!({ "userId": id, "isServerAdmin": req.is_server_admin });
    // The rule's organization without room: recorded here, said in the answer.
    let mut not_joined = None;
    if let Join::Skipped(skipped) = &join {
        summary["notJoined"] = json!({ "orgId": skipped.org_id, "reason": skipped.reason });
        not_joined = Some(skipped.clone());
    }
    audit(&mut tx, &actor, None, "user.created", ("user", &id), summary).await?;
    // A server admin's add, not the person's own consent: the organization's sign-in rules apply
    // on entering it (`joined_by = 'server_admin'`, as for adding in Members).
    if let Join::Joined(org_id, role) = join {
        sqlx::query(
            "INSERT INTO org_members (org_id, user_id, role, created_at, joined_by) VALUES ($1, $2, $3, $4, 'server_admin')",
        )
        .bind(&org_id)
        .bind(&id)
        .bind(&role.key)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        let summary = json!({ "userId": id, "role": role.key, "viaServerAdmin": true });
        audit(&mut tx, &actor, Some(&org_id), "member.added", ("user", &id), summary).await?;
    }
    if req.is_server_admin {
        audit(&mut tx, &actor, None, SERVER_ADMIN_GRANTED, ("user", &id), json!({ "userId": id })).await?;
    }
    let mut user = load(&mut *tx, &id).await?;
    user.not_joined = not_joined;
    crate::db::commit(tx).await?;
    if req.is_server_admin {
        crate::mail::notify_server_admin_change(&state, &admin.id, &id, true);
    }
    Ok((StatusCode::CREATED, Json(user)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateRequest {
    name: Option<String>,
    disabled: Option<bool>,
    is_server_admin: Option<bool>,
    password: Option<String>,
    technical: Option<bool>,
}

async fn update(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    Path(user_id): Path<String>,
    JsonBody(req): JsonBody<UpdateRequest>,
) -> ApiResult<Json<AdminUser>> {
    let name =
        req.name.as_deref().map(|n| super::clean_name(n, "name").map_err(|e| e.with_field("name"))).transpose()?;
    // Your own password goes through Konto, which needs the current one.
    if user_id == admin.id && req.password.is_some() {
        return Err(ApiError::validation("change your own password under Account, with your current one")
            .with_field("password")
            .because("users.own_password"));
    }
    let hash = match req.password {
        Some(new) => {
            password::check_policy(&new).map_err(|e| ApiError::validation(e).with_field("password"))?;
            Some(password::hash(new).await?)
        }
        None => None,
    };

    // Checked before the transaction, which must not wait on reads of its own: whether the flag
    // changes is known only from the stored row, so the transaction checks again below.
    let flag_changes = match req.is_server_admin {
        Some(wanted) => load(&state.db, &user_id).await?.is_server_admin.0 != wanted,
        None => false,
    };
    let confirmed = flag_changes || hash.is_some();
    if confirmed {
        crate::auth::server_admin::require_fresh_for(&state, &admin.id, &headers, &info).await?;
    }
    let mut tx = crate::db::begin(&state.db).await?;
    let admins = lock_server_admins(&mut tx).await?;
    let current = load(&mut *tx, &user_id).await?;
    let disabled = req.disabled.unwrap_or(current.disabled.0);
    let is_admin = req.is_server_admin.unwrap_or(current.is_server_admin.0);
    // The flag changed meanwhile, so this request now changes it without the confirmation.
    if is_admin != current.is_server_admin.0 && !confirmed {
        return Err(crate::auth::server_admin::fresh_required());
    }
    super::sso::ensure_break_glass_kept(&state, &user_id, disabled, is_admin).await?;
    ensure_admin_remains(current.is_server_admin.0 && !current.disabled.0, is_admin && !disabled, admins)?;
    if disabled && !current.disabled.0 && lock_orgs_left_without_owner(&mut tx, &user_id).await? > 0 {
        return Err(conflict(
            "this account is the last enabled owner of an organization; make someone else owner first",
        ));
    }
    // Locking your own account here would end your own work at once; the protections above name
    // their own reason first.
    if user_id == admin.id && disabled && !current.disabled.0 {
        return Err(ApiError::validation("you cannot lock your own account")
            .with_field("disabled")
            .because("users.lock_self"));
    }

    let mut fields = Vec::new();
    if let Some(name) = &name {
        sqlx::query("UPDATE users SET name = $1 WHERE id = $2").bind(name).bind(&user_id).execute(&mut *tx).await?;
        fields.push("name");
    }
    if is_admin != current.is_server_admin.0 {
        sqlx::query("UPDATE users SET is_server_admin = $1 WHERE id = $2")
            .bind(i64::from(is_admin))
            .bind(&user_id)
            .execute(&mut *tx)
            .await?;
        if is_admin {
            // A server admin's account is out of SCIM's hands for good (docs/api/scim.md).
            crate::scim::release(&mut tx, &user_id, None).await?;
        }
        // The strongest change of rights there is gets an action of its own, so it can be found.
        let action = if is_admin { SERVER_ADMIN_GRANTED } else { SERVER_ADMIN_REVOKED };
        let actor = Actor { user_id: &admin.id, info: &info, at_ms: state.clock.now_ms() };
        audit(&mut tx, &actor, None, action, ("user", &user_id), json!({ "userId": user_id })).await?;
    }
    if req.disabled.is_some() {
        // An admin decided whether the account is locked: a later SCIM reactivation must not undo
        // that, so SCIM's own lock is forgotten.
        sqlx::query("UPDATE scim_users SET locked_account = 0 WHERE user_id = $1")
            .bind(&user_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(technical) = req.technical.filter(|t| *t != current.technical.0) {
        sqlx::query("UPDATE users SET technical = $1 WHERE id = $2")
            .bind(i64::from(technical))
            .bind(&user_id)
            .execute(&mut *tx)
            .await?;
        fields.push("technical");
    }
    if let Some(hash) = &hash {
        sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
            .bind(hash)
            .bind(&user_id)
            .execute(&mut *tx)
            .await?;
        // A password is a sign-in method: no SCIM owns the account any more.
        crate::scim::release(&mut tx, &user_id, None).await?;
        // A new password ends the account's sessions, except the one of the admin setting their
        // own password here.
        let keep = session::read_cookie(&headers, info.https).filter(|_| user_id == admin.id);
        session::delete_for_user(&mut *tx, &user_id, keep.as_deref()).await?;
        fields.push("password");
    }
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: state.clock.now_ms() };
    if !fields.is_empty() {
        let summary = json!({ "userId": user_id, "fields": fields });
        audit(&mut tx, &actor, None, "user.updated", ("user", &user_id), summary).await?;
    }
    if disabled != current.disabled.0 {
        sqlx::query("UPDATE users SET disabled = $1 WHERE id = $2")
            .bind(i64::from(disabled))
            .bind(&user_id)
            .execute(&mut *tx)
            .await?;
        // From now on the admin decides: the directory sync or a directory sign-in no longer
        // enables an account it had disabled (docs/api/sso.md, "Sync").
        sqlx::query("DELETE FROM ldap_deactivations WHERE user_id = $1").bind(&user_id).execute(&mut *tx).await?;
        let action = if disabled {
            // A disabled account is signed out everywhere at once, not only when its sessions expire.
            session::delete_for_user(&mut *tx, &user_id, None).await?;
            "user.disabled"
        } else {
            "user.enabled"
        };
        audit(&mut tx, &actor, None, action, ("user", &user_id), json!({ "userId": user_id })).await?;
    }
    crate::db::commit(tx).await?;
    let user = load_one(&state, &user_id).await?;
    if is_admin != current.is_server_admin.0 {
        crate::mail::notify_server_admin_change(&state, &admin.id, &user_id, is_admin);
    }
    Ok(Json(user))
}
