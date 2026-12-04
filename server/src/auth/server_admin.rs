//! Server-admin reach: a server admin works in every organization with full access, without
//! joining it (docs/api/access.md, "Server admins in every organization").
//!
//! - The reach comes from the account's server-admin flag, read fresh on every request, never
//!   from a membership row: nobody in the organization can take it away, and it shows in no member
//!   list. Only sessions of people reach this way (`routes::table::session_org_ctx`); API tokens
//!   (`routes::table::org_ctx`) and service accounts never do.
//! - It needs a second factor proved in the session (at the sign-in or confirmed since), once per
//!   session; the organization's own sign-in rules do not apply on top. Changes of rights
//!   (`RouteDef::rights`) need a confirmation of at most `FRESH_MS`.
//! - Every audit entry written through it is marked `viaServerAdmin` and goes into the
//!   organization's log; opening an organization is recorded once per session
//!   (`org.server_admin_access`), the activity after that at most every `READ_QUIET_MS`
//!   (`org.server_admin_read`).
//! - Reports, public links and snapshots a server admin made there keep running while the account
//!   is an enabled server admin (`background_ctx`).

use axum::http::StatusCode;
use serde_json::json;

use super::SessionUser;
use crate::app::AppState;
use crate::authz::OrgCtx;
use crate::error::{ApiError, ApiResult};
use crate::net::RequestInfo;

/// How old the session's last confirmation of its second factor may be for a change of rights
/// through server-admin reach, and for the strongest changes of server administration.
pub const FRESH_MS: i64 = 10 * 60_000;
/// At most one `org.server_admin_read` entry per person and organization in this time.
pub const READ_QUIET_MS: i64 = 10 * 60_000;
/// How many organizations `/me` lists as recently opened through server-admin reach.
pub const RECENT_ORGS: i64 = 3;

/// The reach of the server admin `user` into `org_id` for the session `session_hash`. `member`:
/// they are also a member there, whose membership did not suffice. `not_found` when there is no
/// such organization; refused until the session proved a second factor.
pub async fn reach(
    state: &AppState,
    user: SessionUser,
    org_id: String,
    session_hash: &str,
    member: bool,
) -> ApiResult<OrgCtx> {
    if user.is_server_admin == 0 {
        return Err(ApiError::not_found());
    }
    let row: Option<(i64, i64)> = sqlx::query_as(
        "SELECT u.service_account, (SELECT COUNT(*) FROM orgs o WHERE o.id = $2) FROM users u WHERE u.id = $1",
    )
    .bind(&user.id)
    .bind(&org_id)
    .fetch_optional(&state.read_db)
    .await?;
    // Service accounts are never server admins (`api_token`); this holds even if a row says so.
    if !matches!(row, Some((0, n)) if n > 0) {
        return Err(ApiError::not_found());
    }
    if !super::org_gate::session_proved_second_factor(state, session_hash).await? {
        let has_factor = super::second_factor::methods(&state.read_db, &user.id).await?.any();
        return Err(if has_factor { confirm_required(&org_id) } else { set_up_required(&org_id) });
    }
    Ok(OrgCtx::server_admin(user, org_id, state.clock.now_ms(), member))
}

/// The session has a second factor but did not prove it: it confirms it once
/// (`POST /me/security/confirm`) and then reaches every organization.
pub fn confirm_required(org_id: &str) -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "server_admin_confirm_required",
        "server-admin access to an organization needs your second factor confirmed in this session (POST /me/security/confirm)",
    )
    .because("server_admin.confirm_second_factor")
    .param("orgId", org_id)
}

/// The account has no second factor: server-admin reach waits until it has one.
pub fn set_up_required(org_id: &str) -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "server_admin_second_factor_required",
        "server-admin access to an organization needs a second factor; set one up first (/settings/account-security)",
    )
    .because("server_admin.set_up_second_factor")
    .param("orgId", org_id)
    .param("setupPath", "/settings/account-security")
}

/// Whether `e` is one of the refusals of `reach` for a missing second factor.
pub fn is_reach_error(e: &ApiError) -> bool {
    matches!(e.code, "server_admin_confirm_required" | "server_admin_second_factor_required")
}

/// Refuses with `confirmation_required` unless the session confirmed its second factor within
/// `FRESH_MS`; an account without one is refused as for `reach`.
pub async fn require_fresh(state: &AppState, user_id: &str, session_hash: &str, now: i64) -> ApiResult<()> {
    if !super::second_factor::methods(&state.db, user_id).await?.any() {
        return Err(ApiError::forbidden("set up your own second factor first")
            .because("second_factor.admin_needs_factor")
            .param("setupPath", "/settings/account-security"));
    }
    let at: Option<(Option<i64>,)> = sqlx::query_as("SELECT second_factor_at FROM sessions WHERE token_hash = $1")
        .bind(session_hash)
        .fetch_optional(&state.db)
        .await?;
    match at.and_then(|(at,)| at) {
        Some(at) if at + FRESH_MS > now => Ok(()),
        _ => Err(super::second_factor::confirmation_required()
            .because("server_admin.fresh_confirmation")
            .param("maxAgeMinutes", FRESH_MS / 60_000)),
    }
}

/// The strongest changes of server administration (an account made or created a server admin,
/// another person's password): a stolen session must not make a server admin of its own, give it
/// a second factor and reach every organization with it. An admin with a second factor confirms it
/// within `FRESH_MS` (`require_fresh`); one without confirms their password, or signs in again, as
/// for setting up a first factor (`routes::security::require_fresh_to_enroll`).
pub async fn require_fresh_for(
    state: &AppState,
    user_id: &str,
    headers: &axum::http::HeaderMap,
    info: &RequestInfo,
) -> ApiResult<()> {
    let token = super::session::read_cookie(headers, info.https).ok_or_else(ApiError::unauthenticated)?;
    let hash = super::session::hash_token(&token);
    let now = state.clock.now_ms();
    if super::second_factor::methods(&state.db, user_id).await?.any() {
        return require_fresh(state, user_id, &hash, now).await;
    }
    crate::routes::security::require_fresh_to_enroll(state, user_id, &hash, now).await.map(|_| ())
}

/// Records a request through server-admin reach: the first one of a session in the organization as
/// `org.server_admin_access`, later ones at most every `READ_QUIET_MS` as `org.server_admin_read`.
/// Members of the organization with `audit:read` see both. `address`: the client's address.
pub async fn record_visit(
    state: &AppState,
    ctx: &OrgCtx,
    session_hash: &str,
    address: Option<String>,
) -> ApiResult<()> {
    let now = ctx.at_ms;
    let row: Option<(String, i64)> =
        sqlx::query_as("SELECT session_hash, read_at FROM server_admin_visits WHERE user_id = $1 AND org_id = $2")
            .bind(&ctx.user.id)
            .bind(&ctx.org_id)
            .fetch_optional(&state.read_db)
            .await?;
    let opened = row.as_ref().is_none_or(|(hash, _)| hash != session_hash);
    let read_due = row.as_ref().is_some_and(|(_, at)| *at <= now - READ_QUIET_MS);
    if !opened && !read_due {
        return Ok(());
    }
    crate::audit::as_server_admin(async {
        let mut tx = crate::db::begin(&state.db).await?;
        let (done, action) = if opened {
            // Only the request that changes the row writes the entry, also when two arrive at once.
            let done = sqlx::query(
                "INSERT INTO server_admin_visits (user_id, org_id, session_hash, opened_at, read_at) \
                 VALUES ($1, $2, $3, $4, $4) ON CONFLICT (user_id, org_id) DO UPDATE SET \
                 session_hash = excluded.session_hash, opened_at = excluded.opened_at, read_at = excluded.read_at \
                 WHERE server_admin_visits.session_hash <> excluded.session_hash",
            )
            .bind(&ctx.user.id)
            .bind(&ctx.org_id)
            .bind(session_hash)
            .bind(now)
            .execute(&mut *tx)
            .await?;
            (done.rows_affected(), "org.server_admin_access")
        } else {
            let done = sqlx::query(
                "UPDATE server_admin_visits SET read_at = $1 WHERE user_id = $2 AND org_id = $3 AND read_at <= $4",
            )
            .bind(now)
            .bind(&ctx.user.id)
            .bind(&ctx.org_id)
            .bind(now - READ_QUIET_MS)
            .execute(&mut *tx)
            .await?;
            (done.rows_affected(), "org.server_admin_read")
        };
        if done > 0 {
            let event = crate::audit::AuditEvent {
                org_id: Some(&ctx.org_id),
                actor_user_id: Some(&ctx.user.id),
                actor_address: address,
                action,
                resource_type: Some("org"),
                resource_id: Some(&ctx.org_id),
                summary: json!({ "orgId": ctx.org_id, "member": ctx.member }),
                at_ms: now,
            };
            crate::audit::record(&mut tx, &event).await?;
        }
        crate::db::commit(tx).await?;
        Ok(())
    })
    .await
}

/// An organization the server admin opened through their reach, without being a member there.
#[derive(serde::Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct RecentOrg {
    pub id: String,
    pub name: String,
    pub opened_at: i64,
}

/// The organizations `user_id` opened last through server-admin reach and is still no member of,
/// newest first, at most `RECENT_ORGS`: a shortcut for the organization switcher, not an access.
pub async fn recent_orgs(conn: &mut sqlx::AnyConnection, user_id: &str) -> ApiResult<Vec<RecentOrg>> {
    Ok(sqlx::query_as(
        "SELECT o.id, o.name, v.opened_at FROM server_admin_visits v JOIN orgs o ON o.id = v.org_id \
         WHERE v.user_id = $1 AND NOT EXISTS \
         (SELECT 1 FROM org_members m WHERE m.org_id = v.org_id AND m.user_id = v.user_id) \
         ORDER BY v.opened_at DESC, o.id LIMIT $2",
    )
    .bind(user_id)
    .bind(RECENT_ORGS)
    .fetch_all(conn)
    .await?)
}

/// `user_id` as the caller of work that runs without a request (a report run, a public link or
/// snapshot answered for a visitor): their membership in `org_id` with their current rights, or
/// server-admin reach while the account is an enabled server admin and holds no owner membership
/// there. `None` when the
/// account is gone or disabled, or neither applies; the work is then suspended as for lost rights.
pub async fn background_ctx(state: &AppState, org_id: &str, user_id: &str) -> ApiResult<Option<OrgCtx>> {
    let row: Option<(String, String, String, i64, i64)> = sqlx::query_as(
        "SELECT id, email, name, is_server_admin, service_account FROM users WHERE id = $1 AND disabled = 0",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((id, email, name, is_server_admin, service_account)) = row else { return Ok(None) };
    let user = SessionUser { id, email, name, is_server_admin: if service_account != 0 { 0 } else { is_server_admin } };
    let member = crate::routes::table::member_ctx(state, &user, org_id).await?;
    if user.is_server_admin == 0 {
        return Ok(member);
    }
    // A server admin's reach holds every right, so a membership below owner gives them no less
    // (as for a request, `routes::table::session_org_ctx_for`).
    if let Some(ctx) = member {
        if ctx.role == crate::authz::BuiltinRole::Owner.as_str() {
            return Ok(Some(ctx));
        }
        return Ok(Some(OrgCtx::server_admin(user, org_id.to_string(), state.clock.now_ms(), true)));
    }
    let (exists,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM orgs WHERE id = $1").bind(org_id).fetch_one(&state.db).await?;
    Ok((exists > 0).then(|| OrgCtx::server_admin(user, org_id.to_string(), state.clock.now_ms(), false)))
}
