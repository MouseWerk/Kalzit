//! The organization itself, as its members see it: its view, its deletion by an owner and its
//! quotas (docs/api/access.md, "Deleting an organization" and "Quotas").

use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::admin_orgs::{QUOTA_MAX, Quotas, QuotasRequest, quota_kind};
use super::support::{Actor, audit};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::authz::{Access, AccessVia, OrgCtx, Permission};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;

pub fn routes() -> Vec<RouteDef> {
    vec![
        route(Method::GET, "/orgs/{orgId}", Access::OrgMember, current),
        route(Method::DELETE, "/orgs/{orgId}", Access::Org(Permission::OrgDelete), delete_org)
            .people_only()
            .changes_rights(),
        route(Method::GET, "/orgs/{orgId}/deletion", Access::Org(Permission::OrgDelete), deletion).people_only(),
        route(Method::GET, "/orgs/{orgId}/quotas", Access::Org(Permission::SettingsRead), quotas),
        route(Method::PUT, "/orgs/{orgId}/quotas", Access::Org(Permission::SettingsWrite), set_quotas),
    ]
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgView {
    id: String,
    name: String,
    role: String,
    /// What the caller may do here, so the UI can hide what would be refused anyway. The server
    /// checks every request regardless.
    permissions: Vec<&'static str>,
    /// How the caller reached the organization: `member`, or `serverAdmin` (their server-admin
    /// flag, with every permission; docs/api/access.md, "Server admins in every organization").
    via: AccessVia,
    /// Whether the caller is a member here; a server admin working through their reach may not be.
    member: bool,
}

async fn current(State(state): State<AppState>, Extension(ctx): Extension<OrgCtx>) -> ApiResult<Json<OrgView>> {
    let (name,): (String,) =
        sqlx::query_as("SELECT name FROM orgs WHERE id = $1").bind(&ctx.org_id).fetch_one(&state.db).await?;
    Ok(Json(OrgView {
        id: ctx.org_id,
        name,
        role: ctx.role,
        permissions: ctx.permissions.iter().map(|p| p.as_str()).collect(),
        via: ctx.via,
        member: ctx.member,
    }))
}

/// What deleting the organization takes, counted now (board Access084, frame 4).
async fn deletion(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
) -> ApiResult<Json<crate::orgs::Deletion>> {
    let mut deletion = crate::orgs::deletion(&state, &ctx.org_id).await?;
    deletion.confirm_with = confirm_with(&state, &ctx).await?;
    if deletion.confirm_with == "provider" {
        let token = crate::auth::session::read_cookie(&headers, info.https).ok_or_else(ApiError::unauthenticated)?;
        let hash = crate::auth::session::hash_token(&token);
        let now = state.clock.now_ms();
        deletion.signed_in_again =
            super::security::provider_confirmed_until(&state, &ctx.user.id, &hash, now).await?.is_some();
    }
    Ok(Json(deletion))
}

/// How the caller confirms deleting the organization (`Deletion::confirm_with`).
async fn confirm_with(state: &AppState, ctx: &OrgCtx) -> ApiResult<&'static str> {
    if ctx.via_server_admin() {
        return Ok("serverAdmin");
    }
    if crate::auth::second_factor::methods(&state.db, &ctx.user.id).await?.any() {
        return Ok("secondFactor");
    }
    let (password,): (Option<String>,) =
        sqlx::query_as("SELECT password_hash FROM users WHERE id = $1").bind(&ctx.user.id).fetch_one(&state.db).await?;
    // A stored password counts only where the sign-in rules let the person use it (the server's
    // rule and those of their organizations); otherwise they sign in at their provider again.
    let usable = password.is_some()
        && crate::sso::password_sign_in(state, &ctx.user.id, false).await? == crate::sso::PasswordSignIn::Allowed;
    Ok(if usable { "password" } else { "provider" })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteRequest {
    /// The organization's name as typed to confirm; case and spaces at the ends do not count.
    name: String,
    /// The owner's password, when they have no second factor (`confirmWith: "password"`).
    #[serde(default)]
    password: Option<String>,
}

/// An owner (or a server admin) moves the organization into the trash after typing its name. Who
/// has a second factor confirms it within the last minutes first, a server admin always does; an
/// owner without one types their password (a wrong one counts in the account's password budget),
/// or, without a password, signs in at their provider again (owner decision 2026-12-05).
async fn delete_org(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    JsonBody(req): JsonBody<DeleteRequest>,
) -> ApiResult<StatusCode> {
    use crate::auth::second_factor as sf;
    let now = state.clock.now_ms();
    let token = crate::auth::session::read_cookie(&headers, info.https).ok_or_else(ApiError::unauthenticated)?;
    let hash = crate::auth::session::hash_token(&token);
    // The name first, so a slip there costs no password attempt.
    let (name,): (String,) = sqlx::query_as("SELECT name FROM orgs WHERE id = $1")
        .bind(&ctx.org_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(ApiError::not_found)?;
    if !crate::orgs::name_matches(&name, &req.name) {
        return Err(super::admin_orgs::name_mismatch());
    }
    let method = confirm_with(&state, &ctx).await?;
    match method {
        "serverAdmin" => crate::auth::server_admin::require_fresh(&state, &ctx.user.id, &hash, now).await?,
        "secondFactor" => sf::require_fresh(&state.db, &hash, now).await?,
        "password" => {
            let Some(password) = req.password else {
                return Err(ApiError::validation("confirm with your password")
                    .with_field("password")
                    .because("orgs.password_required"));
            };
            super::me::check_own_password(&state, &ctx.user, &info, Some(&hash), password, "password").await?;
        }
        _ => {
            if super::security::provider_confirmed_until(&state, &ctx.user.id, &hash, now).await?.is_none() {
                return Err(sf::confirmation_required());
            }
        }
    }
    super::admin_orgs::trash(&state, &ctx.user.id, &info, &ctx.org_id, &req.name, method).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn quotas(State(state): State<AppState>, Extension(ctx): Extension<OrgCtx>) -> ApiResult<Json<Quotas>> {
    let mut conn = state.db.acquire().await?;
    Ok(Json(Quotas { quotas: crate::orgs::quotas(&state, &mut conn, &ctx.org_id).await? }))
}

/// Lowers the organization's own quotas (`max` from 1, `null`: not lowered). Never above what the
/// server allows the organization: `orgs.quota_above_server` names that limit.
async fn set_quotas(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(req): JsonBody<QuotasRequest>,
) -> ApiResult<Json<Quotas>> {
    let mut changes = Vec::new();
    for change in &req.quotas {
        let quota = quota_kind(change)?;
        if change.max.is_some_and(|m| !(1..=QUOTA_MAX).contains(&m)) {
            return Err(ApiError::validation(format!("a quota is 1 to {QUOTA_MAX}")).with_field(quota.key()));
        }
        changes.push((quota, change.max));
    }
    let mut tx = crate::db::begin(&state.db).await?;
    crate::authz::lock_org(&mut tx, &ctx.org_id).await?;
    for (quota, max) in &changes {
        if let (Some(max), Some(ceiling)) = (max, crate::orgs::ceiling(&state, &mut tx, &ctx.org_id, *quota).await?)
            && *max > ceiling
        {
            return Err(ApiError::validation("an organization can only lower its quotas")
                .with_field(quota.key())
                .because("orgs.quota_above_server")
                .param("limit", ceiling));
        }
        crate::orgs::set_quota(&mut tx, &ctx.org_id, *quota, None, Some(*max)).await?;
    }
    let actor = Actor { user_id: &ctx.user.id, info: &info, at_ms: ctx.at_ms };
    let summary = json!({
        "orgId": ctx.org_id,
        "quotas": changes.iter().map(|(q, max)| json!({ "kind": q.key(), "max": max })).collect::<Vec<_>>(),
    });
    audit(&mut tx, &actor, Some(&ctx.org_id), "org.quotas_lowered", ("org", &ctx.org_id), summary).await?;
    let quotas = crate::orgs::quotas(&state, &mut tx, &ctx.org_id).await?;
    crate::db::commit(tx).await?;
    Ok(Json(Quotas { quotas }))
}
