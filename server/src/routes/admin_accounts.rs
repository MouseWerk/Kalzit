//! Deleting an account and changing its address, for server administrators (docs/api/access.md,
//! "Deleting an account" and "Changing an account's address"; RG-7, RG-15, board Access084,
//! frames 8 and 9).
//!
//! Deleting removes the person from the server: sessions, password, second factors, linked
//! sign-ins, AI chats and every membership go with the account row. What the person made in an
//! organization and what runs with their rights there (dashboards, saved analyses, reports, public
//! links and snapshots) goes to one person per organization that the admin picks. Audit entries
//! stay; they keep the actor's id, and lists show "deleted account" for it.
//!
//! A new address waits for the person: a link to it (24 hours, single use) confirms it while they
//! are signed in, and until then the old one stays. The old address gets a notice.

use std::collections::{BTreeMap, BTreeSet};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::admin_users::{email_manager, load_one, load_user};
use super::support::{Actor, audit, conflict};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::auth::SessionUser;
use crate::authz::{Access, lock_orgs_left_without_owner, lock_server_admins};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::mail::{self, links, templates};
use crate::net::RequestInfo;

pub fn routes() -> Vec<RouteDef> {
    vec![
        route(Method::GET, "/admin/users/{userId}/deletion", Access::ServerAdmin, deletion),
        route(Method::DELETE, "/admin/users/{userId}", Access::ServerAdmin, delete).changes_rights(),
        route(Method::POST, "/admin/users/{userId}/email", Access::ServerAdmin, change_email),
        route(Method::DELETE, "/admin/users/{userId}/email", Access::ServerAdmin, cancel_email_change),
    ]
}

/// How many people `Deletion` offers per organization to take over the content.
const CANDIDATES_MAX: i64 = 500;

/// Why an account cannot be deleted now, with the organization it concerns.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Blocked {
    reason: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    org_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    org_name: Option<String>,
}

/// Someone who can take over the content in one organization: an enabled person there, not a
/// technical account.
#[derive(Serialize, sqlx::FromRow, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    user_id: String,
    name: String,
    email: String,
    role: String,
    role_name: String,
}

/// What the account has in one organization (outside the trash) and who may take it over.
#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct OrgContent {
    org_id: String,
    org_name: String,
    /// The account's role there; `None` for content made through server-admin reach.
    role: Option<String>,
    role_name: Option<String>,
    dashboards: i64,
    analyses: i64,
    reports: i64,
    public_links: i64,
    snapshots: i64,
    /// Whether the account owns anything here, counted or not (in the trash, revoked or expired
    /// too) and someone can take it over: then the deletion needs a person for this organization.
    transfer: bool,
    candidates: Vec<Candidate>,
    /// Every row the account owns here, in the trash and revoked ones included.
    #[serde(skip)]
    rows: i64,
}

/// What deleting the account takes, counted now (board Access084, frame 9).
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Deletion {
    name: String,
    email: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked: Option<Blocked>,
    /// Every organization the account is a member of or owns content in, by name.
    orgs: Vec<OrgContent>,
}

/// The content an account owns, per table: the table, the column that names the owner, and the
/// condition for what still counts (outside the trash, not revoked). A handover changes every row,
/// counted or not. Explorations are analyses; their public links and snapshots count with the
/// dashboards' ones.
const OWNED: [(&str, &str, &str); 7] = [
    ("dashboards", "created_by", "t.deleted_at IS NULL"),
    ("analyses", "created_by", "t.deleted_at IS NULL"),
    ("reports", "owner_id", "1 = 1"),
    ("public_links", "created_by", "t.revoked_at IS NULL"),
    ("snapshots", "created_by", "t.revoked_at IS NULL"),
    ("exploration_links", "created_by", "t.revoked_at IS NULL"),
    ("exploration_snapshots", "created_by", "t.revoked_at IS NULL"),
];

/// The account's content per organization outside the trash, and its memberships there.
/// Organizations in the trash are left out: nobody reaches them, the hourly job removes them with
/// what they hold, and what the account made there stays without an owner if one comes back.
async fn org_contents(conn: &mut sqlx::AnyConnection, user_id: &str) -> ApiResult<Vec<OrgContent>> {
    let mut orgs: BTreeMap<String, OrgContent> = BTreeMap::new();
    let members: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT o.id, o.name, m.role, COALESCE(r.name, m.role) FROM org_members m JOIN orgs o ON o.id = m.org_id \
         LEFT JOIN roles r ON r.org_id = m.org_id AND r.id = m.role WHERE m.user_id = $1 AND o.deleted_at IS NULL",
    )
    .bind(user_id)
    .fetch_all(&mut *conn)
    .await?;
    for (org_id, org_name, role, role_name) in members {
        orgs.insert(
            org_id.clone(),
            OrgContent { org_id, org_name, role: Some(role), role_name: Some(role_name), ..Default::default() },
        );
    }
    for (index, (table, column, live)) in OWNED.iter().enumerate() {
        // Built from the constants above only, so nothing from the request reaches the SQL text.
        let sql = format!(
            "SELECT t.org_id, o.name, SUM(CASE WHEN {live} THEN 1 ELSE 0 END), COUNT(*) FROM {table} t \
             JOIN orgs o ON o.id = t.org_id WHERE t.{column} = $1 AND o.deleted_at IS NULL GROUP BY t.org_id, o.name"
        );
        let counts: Vec<(String, String, i64, i64)> =
            sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(user_id).fetch_all(&mut *conn).await?;
        for (org_id, org_name, n, rows) in counts {
            let entry =
                orgs.entry(org_id.clone()).or_insert_with(|| OrgContent { org_id, org_name, ..Default::default() });
            entry.rows += rows;
            match index {
                0 => entry.dashboards += n,
                1 => entry.analyses += n,
                2 => entry.reports += n,
                3 | 5 => entry.public_links += n,
                _ => entry.snapshots += n,
            }
        }
    }
    let mut out: Vec<OrgContent> = orgs.into_values().collect();
    for org in &mut out {
        org.candidates = candidates(&mut *conn, &org.org_id, user_id).await?;
        org.transfer = org.rows > 0 && !org.candidates.is_empty();
    }
    out.sort_by(|a, b| crate::collation::compare(&a.org_name, &b.org_name).then_with(|| a.org_id.cmp(&b.org_id)));
    Ok(out)
}

/// The people of `org_id` who can take over `user_id`'s content: owners and admins first.
async fn candidates(conn: &mut sqlx::AnyConnection, org_id: &str, user_id: &str) -> ApiResult<Vec<Candidate>> {
    Ok(sqlx::query_as(
        "SELECT u.id AS user_id, u.name, u.email, m.role, COALESCE(r.name, m.role) AS role_name \
         FROM org_members m JOIN users u ON u.id = m.user_id \
         LEFT JOIN roles r ON r.org_id = m.org_id AND r.id = m.role \
         WHERE m.org_id = $1 AND m.user_id <> $2 AND u.disabled = 0 AND u.service_account = 0 AND u.technical = 0 \
         ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, LOWER(u.name), u.id LIMIT $3",
    )
    .bind(org_id)
    .bind(user_id)
    .bind(CANDIDATES_MAX)
    .fetch_all(&mut *conn)
    .await?)
}

/// The organizations where the account is the last enabled owner, by name. Organizations in the
/// trash do not count, as in `org_contents`.
async fn last_owner_of(conn: &mut sqlx::AnyConnection, user_id: &str) -> ApiResult<Option<(String, String)>> {
    Ok(sqlx::query_as(
        "SELECT o.id, o.name FROM org_members m JOIN orgs o ON o.id = m.org_id \
         WHERE m.user_id = $1 AND m.role = 'owner' AND o.deleted_at IS NULL AND NOT EXISTS \
         (SELECT 1 FROM org_members x JOIN users u ON u.id = x.user_id \
          WHERE x.org_id = m.org_id AND x.role = 'owner' AND x.user_id <> m.user_id AND u.disabled = 0) \
         ORDER BY o.name, o.id LIMIT 1",
    )
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?)
}

/// The rules that keep an account whatever its organizations, in this order: your own account,
/// the last active server admin (`admins` counts the active ones), the break-glass admin.
fn kept_by_rule(
    admin_id: &str,
    user_id: &str,
    active_admin: bool,
    admins: i64,
    break_glass: Option<&str>,
) -> Option<&'static str> {
    if user_id == admin_id {
        Some("users.delete_self")
    } else if active_admin && admins <= 1 {
        Some("users.last_server_admin")
    } else if break_glass == Some(user_id) {
        Some("sso.break_glass_protected")
    } else {
        None
    }
}

/// The break-glass admin now. Set in the database, it is read on `conn` (inside the deletion's
/// transaction, not from the settings cache); the environment and `kalzit.toml` win over it.
async fn break_glass_user(state: &AppState, conn: &mut sqlx::AnyConnection) -> ApiResult<Option<String>> {
    const KEY: &str = "signin.break_glass_user";
    let effective = crate::settings::effective(state, KEY).await?;
    let id = if matches!(effective.source, crate::settings::Source::Database | crate::settings::Source::Default) {
        let row: Option<(String,)> = sqlx::query_as("SELECT value FROM server_settings WHERE key = $1")
            .bind(KEY)
            .fetch_optional(&mut *conn)
            .await?;
        row.and_then(|(value,)| serde_json::from_str::<String>(&value).ok()).unwrap_or_default()
    } else {
        effective.value.as_str().unwrap_or_default().to_string()
    };
    Ok((!id.is_empty()).then_some(id))
}

/// What keeps the account from being deleted, checked in the same order as `delete` does: the
/// rules of `kept_by_rule`, then the last owner of an organization.
async fn blocked(
    state: &AppState,
    conn: &mut sqlx::AnyConnection,
    admin_id: &str,
    user_id: &str,
    active_admin: bool,
    admins: i64,
) -> ApiResult<Option<Blocked>> {
    let break_glass = break_glass_user(state, conn).await?;
    if let Some(reason) = kept_by_rule(admin_id, user_id, active_admin, admins, break_glass.as_deref()) {
        return Ok(Some(Blocked { reason, org_id: None, org_name: None }));
    }
    if let Some((org_id, org_name)) = last_owner_of(conn, user_id).await? {
        return Ok(Some(Blocked { reason: "users.last_owner", org_id: Some(org_id), org_name: Some(org_name) }));
    }
    Ok(None)
}

fn blocked_error(b: Blocked) -> ApiError {
    let message = match b.reason {
        "users.delete_self" => "you cannot delete your own account here",
        "users.last_server_admin" => "the last server administrator cannot be deleted",
        "sso.break_glass_protected" => "the break-glass admin cannot be deleted",
        _ => "this account is the last enabled owner of an organization; make someone else owner first",
    };
    let error = conflict(message).because(b.reason);
    match (b.org_id, b.org_name) {
        (Some(id), Some(name)) => error.param("orgId", id).param("orgName", name),
        _ => error,
    }
}

async fn deletion(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Path(user_id): Path<String>,
) -> ApiResult<Json<Deletion>> {
    let mut conn = state.db.acquire().await?;
    let user = load_user(&mut *conn, &user_id).await?;
    let (admins,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users WHERE is_server_admin = 1 AND disabled = 0")
        .fetch_one(&mut *conn)
        .await?;
    let blocked = blocked(&state, &mut conn, &admin.id, &user_id, user.is_active_server_admin(), admins).await?;
    let orgs = org_contents(&mut conn, &user_id).await?;
    Ok(Json(Deletion { name: user.name().to_string(), email: user.email().to_string(), blocked, orgs }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DeleteRequest {
    /// The account's address as typed to confirm; case and spaces at the ends do not count.
    email: String,
    /// Per organization (`orgId`), the person who takes over the account's content there.
    #[serde(default)]
    transfer_to: BTreeMap<String, String>,
}

/// Deletes the account for a server admin who confirmed their second factor within the last
/// minutes and typed its address (RG-7).
async fn delete(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    Path(user_id): Path<String>,
    JsonBody(req): JsonBody<DeleteRequest>,
) -> ApiResult<StatusCode> {
    crate::auth::server_admin::require_fresh_for(&state, &admin.id, &headers, &info).await?;
    // Everything of an account refers to it with `ON DELETE CASCADE` or `SET NULL`. SQLite applies
    // those only with foreign keys on for the connection, so this request switches them on for its
    // own connection (outside a transaction, where the switch takes effect) and back before the
    // connection returns to the pool, as the purge of an organization does (`orgs::purge`).
    let mut conn = state.db.acquire().await?;
    let switched = if conn.backend_name() == "SQLite" {
        let (on,): (i64,) = sqlx::query_as("PRAGMA foreign_keys").fetch_one(&mut *conn).await?;
        if on == 0 {
            sqlx::query("PRAGMA foreign_keys = ON").execute(&mut *conn).await?;
        }
        on == 0
    } else {
        false
    };
    let result = delete_rows(&state, &mut conn, &admin, &info, &user_id, &req).await;
    if switched {
        sqlx::query("PRAGMA foreign_keys = OFF").execute(&mut *conn).await?;
    }
    result?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_rows(
    state: &AppState,
    conn: &mut sqlx::AnyConnection,
    admin: &SessionUser,
    info: &RequestInfo,
    user_id: &str,
    req: &DeleteRequest,
) -> ApiResult<()> {
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin_on(conn).await?;
    // The server admins' rows first, then the account's and its organizations' owners (the lock
    // order of `admin_users::update`).
    let admins = lock_server_admins(&mut tx).await?;
    let user = load_user(&mut *tx, user_id).await?;
    if user.email().trim().to_lowercase() != req.email.trim().to_lowercase() {
        return Err(ApiError::validation("type the account's address to confirm")
            .with_field("email")
            .because("users.email_mismatch"));
    }
    lock_orgs_left_without_owner(&mut tx, user_id).await?;
    if let Some(b) = blocked(state, &mut tx, &admin.id, user_id, user.is_active_server_admin(), admins).await? {
        return Err(blocked_error(b));
    }
    let orgs = org_contents(&mut tx, user_id).await?;
    let mut handed: Vec<serde_json::Value> = Vec::new();
    for org in &orgs {
        // Content with nobody to take it over stays without an owner: what runs with its rights
        // (reports, public links) rests, as when its creator lost the rights.
        if !org.transfer {
            continue;
        }
        let Some(to) = req.transfer_to.get(&org.org_id) else {
            return Err(ApiError::validation("pick who takes over the content in each organization")
                .with_field("transferTo")
                .because("users.transfer_needed")
                .param("orgId", &org.org_id));
        };
        if !org.candidates.iter().any(|c| &c.user_id == to) {
            return Err(ApiError::validation("that person cannot take over the content here")
                .with_field("transferTo")
                .because("users.transfer_invalid")
                .param("orgId", &org.org_id));
        }
        for (table, column, _) in OWNED {
            let sql = format!("UPDATE {table} SET {column} = $1 WHERE org_id = $2 AND {column} = $3");
            sqlx::query(sqlx::AssertSqlSafe(sql)).bind(to).bind(&org.org_id).bind(user_id).execute(&mut *tx).await?;
        }
        handed.push(json!({
            "orgId": org.org_id,
            "toUserId": to,
            "dashboards": org.dashboards,
            "analyses": org.analyses,
            "reports": org.reports,
            "publicLinks": org.public_links,
            "snapshots": org.snapshots,
        }));
    }
    let member_of: Vec<(String,)> = sqlx::query_as("SELECT org_id FROM org_members WHERE user_id = $1 ORDER BY org_id")
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;
    // Grants name their subject without a foreign key; the rest goes with the account row.
    sqlx::query("DELETE FROM resource_grants WHERE subject_type = 'user' AND subject_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    let done =
        sqlx::query("DELETE FROM users WHERE id = $1 AND service_account = 0").bind(user_id).execute(&mut *tx).await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    let actor = Actor { user_id: &admin.id, info, at_ms: now };
    let handed_to: BTreeSet<&str> = req.transfer_to.values().map(String::as_str).collect();
    for (org_id,) in &member_of {
        let to = handed.iter().find(|h| h["orgId"] == org_id.as_str()).map(|h| h["toUserId"].clone());
        let summary = json!({ "userId": user_id, "accountDeleted": true, "contentTo": to });
        audit(&mut tx, &actor, Some(org_id), "member.removed", ("user", user_id), summary).await?;
    }
    // No name or address: the entry outlives the person (the right to erasure).
    let summary = json!({
        "userId": user_id,
        "orgIds": member_of.iter().map(|(id,)| id.as_str()).collect::<Vec<_>>(),
        "handedOver": handed,
        "takenOverBy": handed_to,
    });
    audit(&mut tx, &actor, None, "user.deleted", ("user", user_id), summary).await?;
    crate::db::commit(tx).await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmailRequest {
    email: String,
}

/// The answer of a change of address: the address that waits and until when.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EmailChange {
    pending_email: String,
    expires_at: i64,
}

fn mail_unavailable() -> ApiError {
    conflict("this server sends no mail").because("mail.reset_unavailable")
}

/// Sends a link to the new address and a notice to the old one (RG-15). The person confirms the
/// link while signed in (`email_confirmation::confirm`); until then the old address stays.
async fn change_email(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(user_id): Path<String>,
    JsonBody(req): JsonBody<EmailRequest>,
) -> ApiResult<(StatusCode, Json<EmailChange>)> {
    let email = super::normalize_email(&req.email).map_err(|e| e.with_field("email"))?;
    let user = load_user(&state.db, &user_id).await?;
    if let Some(by) = email_manager(&state.db, &user_id).await? {
        return Err(conflict("the address is managed by the identity provider or directory")
            .with_field("email")
            .because("users.email_managed")
            .param("by", by));
    }
    if super::same_email(&email, user.email()) {
        return Err(ApiError::validation("that is the account's address already")
            .with_field("email")
            .because("users.email_same"));
    }
    let Some(public) = mail::public_url(&state) else { return Err(mail_unavailable()) };
    let effective = mail::settings::effective(&state).await?;
    if !effective.configured() {
        return Err(mail_unavailable());
    }
    let now = state.clock.now_ms();
    let expires = now + super::email_confirmation::VALID_MS;
    let token = links::new_token();
    let mut tx = crate::db::begin(&state.db).await?;
    super::lock_email(&mut tx, &email).await?;
    if super::all_accounts_with_email(&mut tx, &email).await?.iter().any(|(id, _)| *id != user_id) {
        return Err(conflict("an account with this email exists already").with_field("email"));
    }
    sqlx::query("DELETE FROM email_changes WHERE user_id = $1 OR expires_at < $2")
        .bind(&user_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO email_changes (token_hash, user_id, new_email, old_email, requested_by, created_at, expires_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(links::hash(&token))
    .bind(&user_id)
    .bind(&email)
    .bind(user.email())
    .bind(&admin.id)
    .bind(now)
    .bind(expires)
    .execute(&mut *tx)
    .await?;
    let actor = Actor { user_id: &admin.id, info: &info, at_ms: now };
    audit(&mut tx, &actor, None, "user.email_change_requested", ("user", &user_id), json!({ "userId": user_id }))
        .await?;
    crate::db::commit(tx).await?;

    let lang = mail::language(&state, Some(&user_id)).await?;
    let zone = mail::time_zone(&state, None).await?;
    let brand = mail::brand(&state).await?;
    let (admin_name,): (String,) =
        sqlx::query_as("SELECT name FROM users WHERE id = $1").bind(&admin.id).fetch_one(&state.db).await?;
    let content = templates::email_change_confirm(
        lang,
        &brand,
        &admin_name,
        &mail::link(&public, "confirm-email", &token),
        &templates::moment(expires, zone.as_deref(), lang),
        &templates::span(super::email_confirmation::VALID_MS, lang),
    );
    mail::send(&state, &effective, &email, &content).await.map_err(|mut e| {
        e.field = None;
        e.into_api()
    })?;
    let notice = templates::email_change_notice(lang, &brand, &admin_name, &email);
    if let Err(e) = mail::send(&state, &effective, user.email(), &notice).await {
        tracing::warn!(user = %user_id, "the notice of an address change was not sent: {}", e.message);
    }
    Ok((StatusCode::ACCEPTED, Json(EmailChange { pending_email: email, expires_at: expires })))
}

/// Withdraws a change of address that waits; the link stops working.
async fn cancel_email_change(
    State(state): State<AppState>,
    Extension(admin): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(user_id): Path<String>,
) -> ApiResult<Json<super::admin_users::AdminUser>> {
    load_user(&state.db, &user_id).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let done = sqlx::query("DELETE FROM email_changes WHERE user_id = $1 AND used_at IS NULL")
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    if done.rows_affected() > 0 {
        let actor = Actor { user_id: &admin.id, info: &info, at_ms: state.clock.now_ms() };
        audit(&mut tx, &actor, None, "user.email_change_cancelled", ("user", &user_id), json!({ "userId": user_id }))
            .await?;
    }
    crate::db::commit(tx).await?;
    Ok(Json(load_one(&state, &user_id).await?))
}

/// Applies a change of address whose link `hash` the signed-in `user_id` followed; `false` when
/// the token names no such change (unknown, used, expired, another account's, or the address
/// changed since). Inside the confirmation's transaction.
pub(super) async fn confirm_change(
    conn: &mut sqlx::AnyConnection,
    user_id: &str,
    hash: &str,
    now: i64,
    address: String,
) -> ApiResult<bool> {
    let found: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT c.new_email, c.requested_by FROM email_changes c JOIN users u ON u.id = c.user_id \
         WHERE c.token_hash = $1 AND c.used_at IS NULL AND c.expires_at > $2 AND c.user_id = $3 \
         AND u.email = c.old_email",
    )
    .bind(hash)
    .bind(now)
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((email, requested_by)) = found else { return Ok(false) };
    super::lock_email(&mut *conn, &email).await?;
    // Taken meanwhile by another account (made, invited or synced since the request).
    if super::all_accounts_with_email(&mut *conn, &email).await?.iter().any(|(id, _)| id != user_id) {
        return Err(conflict("an account with this email exists already").because("users.email_taken"));
    }
    let used = sqlx::query("UPDATE email_changes SET used_at = $1 WHERE token_hash = $2 AND used_at IS NULL")
        .bind(now)
        .bind(hash)
        .execute(&mut *conn)
        .await?
        .rows_affected();
    if used == 0 {
        return Ok(false);
    }
    // Following the link proved the new mailbox, with the account's own session.
    sqlx::query("UPDATE users SET email = $1, email_confirmed = 1 WHERE id = $2")
        .bind(&email)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    // Links bound to the old address stop working.
    for sql in [
        "DELETE FROM email_confirmations WHERE user_id = $1",
        "DELETE FROM password_resets WHERE user_id = $1",
        "DELETE FROM email_changes WHERE user_id = $1 AND used_at IS NULL",
    ] {
        sqlx::query(sql).bind(user_id).execute(&mut *conn).await?;
    }
    let event = crate::audit::AuditEvent {
        org_id: None,
        actor_user_id: Some(user_id),
        actor_address: Some(address),
        action: "user.email_changed",
        resource_type: Some("user"),
        resource_id: Some(user_id),
        summary: json!({ "userId": user_id, "requestedBy": requested_by }),
        at_ms: now,
    };
    crate::audit::record(conn, &event).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::kept_by_rule;

    #[test]
    fn the_rules_keep_the_own_account_the_last_server_admin_and_the_break_glass_admin() {
        // Your own account first, even as the last server admin.
        assert_eq!(kept_by_rule("a", "a", true, 1, None), Some("users.delete_self"));
        // The last active server admin, whoever deletes.
        assert_eq!(kept_by_rule("a", "b", true, 1, None), Some("users.last_server_admin"));
        assert_eq!(kept_by_rule("a", "b", true, 0, None), Some("users.last_server_admin"));
        // With a second active server admin, or not active (locked) themselves, they go.
        assert_eq!(kept_by_rule("a", "b", true, 2, None), None);
        assert_eq!(kept_by_rule("a", "b", false, 1, None), None);
        // The break-glass admin, after the server-admin rule.
        assert_eq!(kept_by_rule("a", "b", true, 2, Some("b")), Some("sso.break_glass_protected"));
        assert_eq!(kept_by_rule("a", "b", true, 1, Some("b")), Some("users.last_server_admin"));
        assert_eq!(kept_by_rule("a", "b", false, 1, Some("c")), None);
    }
}
