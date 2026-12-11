//! AI configuration and status (docs/api/ai.md): whether AI is usable for the signed-in user,
//! the server's providers (server administrators) and an organization's own (`settings:write`),
//! a connection test with a tiny prompt, usage counters, and the per data source opt-in. Keys are
//! write-only: answers say only whether one is set.

use std::time::Instant;

use axum::extract::{Path, State};
use axum::http::{Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

use super::clean_name;
use super::support::QueryParams;
use super::table::{RouteDef, route};
use crate::ai::service::{self, AiStatus};
use crate::ai::store::{self, ProviderRow};
use crate::ai::{ChatRequest, Message, ProviderKind, TokenLimitField};
use crate::app::AppState;
use crate::audit::{AuditEvent, record};
use crate::auth::SessionUser;
use crate::authz::{Access, DatasourceAccess, OrgCtx, Permission, Resource, check_resource};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::shapes::Page;

pub fn routes() -> Vec<RouteDef> {
    vec![
        route(Method::GET, "/orgs/{orgId}/ai/status", Access::OrgMember, status),
        route(Method::GET, "/admin/ai/providers", Access::ServerAdmin, list_server),
        route(Method::POST, "/admin/ai/providers", Access::ServerAdmin, create_server),
        route(Method::PATCH, "/admin/ai/providers/{providerId}", Access::ServerAdmin, update_server),
        route(Method::DELETE, "/admin/ai/providers/{providerId}", Access::ServerAdmin, delete_server),
        route(Method::POST, "/admin/ai/providers/{providerId}/test", Access::ServerAdmin, test_server).long_running(),
        route(Method::POST, "/admin/ai/provider-test", Access::ServerAdmin, draft_server).long_running(),
        route(Method::GET, "/admin/ai/overview", Access::ServerAdmin, overview),
        route(Method::GET, "/admin/ai/usage", Access::ServerAdmin, usage_server),
        route(Method::GET, "/orgs/{orgId}/ai/providers", Access::Org(Permission::SettingsRead), list_org),
        route(Method::POST, "/orgs/{orgId}/ai/providers", Access::Org(Permission::SettingsWrite), create_org),
        route(
            Method::PATCH,
            "/orgs/{orgId}/ai/providers/{providerId}",
            Access::Org(Permission::SettingsWrite),
            update_org,
        ),
        route(
            Method::DELETE,
            "/orgs/{orgId}/ai/providers/{providerId}",
            Access::Org(Permission::SettingsWrite),
            delete_org,
        ),
        route(
            Method::POST,
            "/orgs/{orgId}/ai/providers/{providerId}/test",
            Access::Org(Permission::SettingsWrite),
            test_org,
        ),
        route(Method::POST, "/orgs/{orgId}/ai/provider-test", Access::Org(Permission::SettingsWrite), draft_org)
            .long_running(),
        route(Method::GET, "/orgs/{orgId}/ai/usage", Access::Org(Permission::SettingsRead), usage_org),
        route(Method::GET, "/orgs/{orgId}/ai/datasources", Access::OrgMember, readable_datasources),
        // Rights on one data source may come from a grant, so the handler checks the source.
        route(Method::PUT, "/orgs/{orgId}/datasources/{datasourceId}/ai-access", Access::OrgMember, set_datasource)
            .changes_rights(),
        route(Method::GET, "/orgs/{orgId}/datasources/{datasourceId}/ai-access", Access::OrgMember, get_datasource),
        route(Method::POST, "/orgs/{orgId}/ai/notice", Access::OrgMember, acknowledge_notice),
    ]
}

async fn status(State(state): State<AppState>, Extension(ctx): Extension<OrgCtx>) -> ApiResult<Json<AiStatus>> {
    Ok(Json(service::status(&state, &ctx.org_id, &ctx.user.id).await?))
}

/// Who changes a scope's providers: the scope (`None`: server-wide), the user and their address.
struct Actor<'a> {
    org_id: Option<&'a str>,
    user: &'a SessionUser,
    info: &'a RequestInfo,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    id: String,
    /// `server` or `org`.
    scope: &'static str,
    name: String,
    kind: String,
    base_url: String,
    model: String,
    is_default: bool,
    /// `auto`, `max_tokens` or `max_completion_tokens` (OpenAI-compatible providers).
    token_limit_field: &'static str,
    /// Whether a key is stored; the key itself is never sent.
    api_key_set: bool,
    /// Whether data leaves the own network: `yes` or `no` as the administrators say, `auto` to
    /// judge it from the address.
    leaves_network: &'static str,
    /// Whether data leaves the own network: the administrators' word, else judged from the
    /// address (`leavesOwnNetworkEstimated`).
    leaves_own_network: bool,
    leaves_own_network_estimated: bool,
    created_at: i64,
    updated_at: i64,
    /// The last connection test, if one ran.
    #[serde(skip_serializing_if = "Option::is_none")]
    last_test: Option<LastTest>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastTest {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    at: i64,
}

async fn view<'e, E: sqlx::Executor<'e, Database = sqlx::Any>>(db: E, row: ProviderRow) -> ApiResult<ProviderView> {
    let api_key_set = store::key_set(db, &row.id).await?;
    let last_test = match (row.last_test_ok, row.last_tested_at) {
        (Some(ok), Some(at)) => Some(LastTest { ok: ok != 0, reason: row.last_test_reason, at }),
        _ => None,
    };
    let (leaves_own_network, leaves_own_network_estimated) = match row.leaves_network.as_deref() {
        Some("yes") => (true, false),
        Some("no") => (false, false),
        _ => (!service::stays_in_network(&row.base_url), true),
    };
    Ok(ProviderView {
        leaves_own_network,
        leaves_own_network_estimated,
        scope: if row.org_id.is_some() { "org" } else { "server" },
        api_key_set,
        last_test,
        leaves_network: match row.leaves_network.as_deref() {
            Some("yes") => "yes",
            Some("no") => "no",
            _ => "auto",
        },
        token_limit_field: row
            .token_limit_field
            .as_deref()
            .and_then(TokenLimitField::parse)
            .unwrap_or_default()
            .as_str(),
        id: row.id,
        name: row.name,
        kind: row.kind,
        base_url: row.base_url,
        model: row.model,
        is_default: row.is_default != 0,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

async fn list(state: &AppState, org_id: Option<&str>) -> ApiResult<Json<Page<ProviderView>>> {
    let mut items = Vec::new();
    for row in store::list(&state.db, org_id).await? {
        items.push(view(&state.db, row).await?);
    }
    Ok(Json(Page { items, next_cursor: None }))
}

async fn list_server(State(state): State<AppState>) -> ApiResult<Json<Page<ProviderView>>> {
    list(&state, None).await
}

async fn list_org(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
) -> ApiResult<Json<Page<ProviderView>>> {
    list(&state, Some(&ctx.org_id)).await
}

/// `apiKey`: absent = keep, `null` = remove, text = set.
fn patch_value<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<Zeroizing<String>>>, D::Error> {
    Option::<Zeroizing<String>>::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateBody {
    name: String,
    kind: String,
    base_url: String,
    model: String,
    api_key: Option<Zeroizing<String>>,
    #[serde(default)]
    is_default: bool,
    token_limit_field: Option<String>,
    /// `yes`, `no` or `auto` (default).
    leaves_network: Option<String>,
    /// The connection is tested first and the provider stored only when the test passes
    /// (`ai_provider_error`); `false` stores it untested, for provisioning before the model runs.
    verify: Option<bool>,
}

/// `leavesNetwork`: `yes` or `no` as stored, `auto` as nothing.
fn leaves_network(raw: &str) -> ApiResult<Option<&'static str>> {
    match raw {
        "yes" => Ok(Some("yes")),
        "no" => Ok(Some("no")),
        "auto" => Ok(None),
        _ => Err(ApiError::validation("leavesNetwork must be yes, no or auto")
            .with_field("leavesNetwork")
            .because("ai.leaves_network_invalid")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PatchBody {
    name: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
    #[serde(default, deserialize_with = "patch_value")]
    api_key: Option<Option<Zeroizing<String>>>,
    is_default: Option<bool>,
    token_limit_field: Option<String>,
    leaves_network: Option<String>,
    /// The `updatedAt` the client last read; a newer stored provider answers `version_conflict`.
    expected_updated_at: i64,
    /// A change of the connection (address, model, key, token field) is tested first and stored
    /// only when the test passes; `false` stores it untested, `true` tests also without one.
    verify: Option<bool>,
}

const MAX_URL_CHARS: usize = 2048;
const MAX_MODEL_CHARS: usize = 200;
const MAX_KEY_CHARS: usize = 4096;

fn kind_of(raw: &str) -> ApiResult<ProviderKind> {
    ProviderKind::parse(raw).ok_or_else(|| {
        ApiError::validation(format!("{raw} is not an AI provider kind (openai, anthropic)"))
            .with_field("kind")
            .because("ai.kind_unknown")
            .param("kind", raw)
    })
}

fn check_model(raw: &str) -> ApiResult<String> {
    let model = raw.trim();
    if model.is_empty() || model.chars().count() > MAX_MODEL_CHARS || model.chars().any(char::is_control) {
        return Err(ApiError::validation(format!("model needs 1 to {MAX_MODEL_CHARS} characters"))
            .with_field("model")
            .because("ai.model_invalid")
            .param("max", MAX_MODEL_CHARS));
    }
    Ok(model.to_string())
}

fn check_key(key: &str) -> ApiResult<()> {
    let ok = !key.trim().is_empty() && key.chars().count() <= MAX_KEY_CHARS && !key.chars().any(char::is_control);
    if ok {
        Ok(())
    } else {
        Err(ApiError::validation(format!("apiKey needs 1 to {MAX_KEY_CHARS} characters without control characters"))
            .with_field("apiKey")
            .because("ai.key_invalid")
            .param("max", MAX_KEY_CHARS))
    }
}

fn key_required(kind: ProviderKind) -> ApiError {
    ApiError::validation(format!("{} providers need an API key", kind.as_str()))
        .with_field("apiKey")
        .because("ai.key_required")
        .param("kind", kind.as_str())
}

fn bad_url(message: impl Into<String>) -> ApiError {
    ApiError::validation(message).with_field("baseUrl").because("ai.base_url_invalid")
}

fn target_blocked(detail: crate::datasources::Detail) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "datasource_target_blocked", detail.message)
        .with_field("baseUrl")
        .with_reason(detail.reason, detail.params)
}

/// Whether `url` points at this Kalzit itself: its public address, or a loopback or listening
/// address on one of its ports.
pub(crate) fn is_kalzit_itself(state: &AppState, url: &url::Url) -> bool {
    let config = &state.config;
    if let Some(public) = config.server.public_url.as_deref().and_then(|p| url::Url::parse(p).ok())
        && public.origin() == url.origin()
    {
        return true;
    }
    let Some(port) = url.port_or_known_default() else { return false };
    let listeners: Vec<std::net::SocketAddr> =
        [config.http_addr(), config.https_addr()].into_iter().flatten().collect();
    if !listeners.iter().any(|l| l.port() == port) {
        return false;
    }
    let host = url.host_str().unwrap_or_default().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(ip) => {
            // `[::ffff:127.0.0.1]` is 127.0.0.1.
            let ip = ip.to_canonical();
            ip.is_loopback() || ip.is_unspecified() || listeners.iter().any(|l| l.ip().to_canonical() == ip)
        }
        Err(_) => false,
    }
}

/// A base URL providers may be configured with: http or https, no credentials, query or
/// fragment, not Kalzit itself, and allowed by the data source target policy (checked again on
/// every connection).
async fn check_base_url(state: &AppState, raw: &str) -> ApiResult<url::Url> {
    let raw = raw.trim();
    if raw.is_empty() || raw.chars().count() > MAX_URL_CHARS {
        return Err(bad_url(format!("baseUrl needs 1 to {MAX_URL_CHARS} characters")));
    }
    let url = url::Url::parse(raw).map_err(|e| bad_url(format!("baseUrl is not a URL: {e}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(bad_url("baseUrl must start with http:// or https://"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(bad_url("baseUrl must not contain credentials; use apiKey"));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(bad_url("baseUrl must not have a query or fragment"));
    }
    let Some(host) = url.host_str() else { return Err(bad_url("baseUrl has no host")) };
    if is_kalzit_itself(state, &url) {
        return Err(target_blocked(crate::datasources::Detail::new(
            "ai.base_url_kalzit",
            "baseUrl points at this Kalzit server",
        )));
    }
    let policy = state.datasources.policy(state).await?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    policy.precheck_host(host).map_err(|b| target_blocked(b.0))?;
    Ok(url)
}

fn event<'a>(actor: &'a Actor<'a>, action: &'a str, id: &'a str, summary: Value, now: i64) -> AuditEvent<'a> {
    AuditEvent {
        org_id: actor.org_id,
        actor_user_id: Some(&actor.user.id),
        actor_address: Some(actor.info.client_ip.to_string()),
        action,
        resource_type: Some("ai_provider"),
        resource_id: Some(id),
        summary,
        at_ms: now,
    }
}

/// Makes `id` the default of its scope, or, when the scope has no default, the first provider.
async fn settle_default(
    conn: &mut sqlx::AnyConnection,
    org_id: Option<&str>,
    make_default: Option<&str>,
) -> Result<(), sqlx::Error> {
    let rows = store::list(&mut *conn, org_id).await?;
    let target = match make_default {
        Some(id) => Some(id.to_string()),
        None if rows.iter().any(|r| r.is_default != 0) => None,
        None => rows.iter().min_by_key(|r| (r.created_at, r.id.clone())).map(|r| r.id.clone()),
    };
    if let Some(target) = target {
        for row in rows {
            let want = i64::from(row.id == target);
            if row.is_default != want {
                sqlx::query("UPDATE ai_providers SET is_default = $1 WHERE id = $2")
                    .bind(want)
                    .bind(&row.id)
                    .execute(&mut *conn)
                    .await?;
            }
        }
    }
    Ok(())
}

/// An organization's own providers may be created, changed and tested only while the server
/// allows them (`ai.allow_org_providers`); they can always be deleted.
async fn org_providers_allowed(state: &AppState, actor: &Actor<'_>) -> ApiResult<()> {
    if actor.org_id.is_some() && !service::org_providers_allowed(state).await? {
        return Err(ApiError::forbidden("the server does not allow organizations their own AI provider")
            .because("ai.org_providers_not_allowed"));
    }
    Ok(())
}

/// `tokenLimitField`: `auto` (stored as nothing), `max_tokens` or `max_completion_tokens`.
fn token_field(raw: &str) -> ApiResult<Option<&'static str>> {
    match TokenLimitField::parse(raw) {
        Some(TokenLimitField::Auto) => Ok(None),
        Some(field) => Ok(Some(field.as_str())),
        None => {
            Err(ApiError::validation(format!("tokenLimitField must be one of {}", TokenLimitField::NAMES.join(", ")))
                .with_field("tokenLimitField")
                .because("ai.token_limit_field_unknown"))
        }
    }
}

async fn create(state: &AppState, actor: Actor<'_>, body: CreateBody) -> ApiResult<(StatusCode, Json<ProviderView>)> {
    org_providers_allowed(state, &actor).await?;
    let name = clean_name(&body.name, "name").map_err(|e| e.with_field("name"))?;
    let kind = kind_of(&body.kind)?;
    let token_field = body.token_limit_field.as_deref().map(token_field).transpose()?.flatten();
    let leaves = body.leaves_network.as_deref().map(leaves_network).transpose()?.flatten();
    let model = check_model(&body.model)?;
    let url = check_base_url(state, &body.base_url).await?;
    match body.api_key.as_deref() {
        Some(key) => check_key(key)?,
        None if kind.key_required() => return Err(key_required(kind)),
        None => {}
    }
    let tested = if body.verify != Some(false) {
        let key = body.api_key.as_ref().map(|key| std::sync::Arc::new(key.clone()));
        let field = token_field.and_then(TokenLimitField::parse).unwrap_or_default();
        let provider = service::build_from(state, None, kind, url.clone(), model.clone(), key, field).await?;
        let answer = probe(state, &actor, provider.as_ref()).await?;
        if !answer.ok {
            let now = state.clock.now_ms();
            let mut tx = crate::db::begin(&state.db).await?;
            record_probe(&mut tx, &actor, None, kind.as_str(), &model, &answer, now).await?;
            crate::db::commit(tx).await?;
            return Err(test_failed(&answer));
        }
        Some(answer)
    } else {
        None
    };
    let id = super::new_id();
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query(
        "INSERT INTO ai_providers (id, org_id, name, kind, base_url, model, is_default, created_at, updated_at, \
         updated_by, token_limit_field, leaves_network) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $7, $8, $9, $10)",
    )
    .bind(&id)
    .bind(actor.org_id)
    .bind(&name)
    .bind(kind.as_str())
    .bind(url.as_str())
    .bind(&model)
    .bind(now)
    .bind(&actor.user.id)
    .bind(token_field)
    .bind(leaves)
    .execute(&mut *tx)
    .await?;
    if let Some(key) = body.api_key.as_deref() {
        store::set_key(&mut tx, &state.secrets, &id, Some(key)).await?;
    }
    settle_default(&mut tx, actor.org_id, body.is_default.then_some(id.as_str())).await?;
    let summary = json!({ "kind": kind.as_str(), "model": &model, "apiKeySet": body.api_key.is_some() });
    record(&mut tx, &event(&actor, "ai.provider_created", &id, summary, now)).await?;
    if let Some(answer) = &tested {
        store::record_test(&mut tx, &id, true, None, now).await?;
        record_probe(&mut tx, &actor, Some(&id), kind.as_str(), &model, answer, now).await?;
    }
    let row = store::find(&mut *tx, actor.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    let answer = view(&mut *tx, row).await?;
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(answer)))
}

async fn found(state: &AppState, org_id: Option<&str>, id: &str) -> ApiResult<ProviderRow> {
    store::find(&state.db, org_id, id).await?.ok_or_else(ApiError::not_found)
}

async fn update(state: &AppState, actor: Actor<'_>, id: &str, body: PatchBody) -> ApiResult<Json<ProviderView>> {
    org_providers_allowed(state, &actor).await?;
    let row = found(state, actor.org_id, id).await?;
    if body.expected_updated_at != row.updated_at {
        return Err(ApiError::version_conflict(json!(view(&state.db, row).await?)));
    }
    let kind = kind_of(&row.kind)?;
    let mut changed: Vec<&str> = Vec::new();
    let name = match &body.name {
        Some(raw) => clean_name(raw, "name").map_err(|e| e.with_field("name"))?,
        None => row.name.clone(),
    };
    if name != row.name {
        changed.push("name");
    }
    let model = match &body.model {
        Some(raw) => check_model(raw)?,
        None => row.model.clone(),
    };
    if model != row.model {
        changed.push("model");
    }
    let base_url = match &body.base_url {
        Some(raw) => check_base_url(state, raw).await?.to_string(),
        None => row.base_url.clone(),
    };
    let had_key = store::key_set(&state.db, id).await?;
    if base_url != row.base_url {
        changed.push("baseUrl");
        // The key stored for the old address is not sent to a new one unless it is sent again.
        if had_key && body.api_key.is_none() {
            return Err(ApiError::validation("apiKey must be sent again (or removed) when baseUrl changes")
                .with_field("apiKey")
                .because("ai.key_resend_on_target_change"));
        }
    }
    match &body.api_key {
        Some(Some(key)) => {
            check_key(key)?;
            changed.push("apiKey");
        }
        Some(None) if kind.key_required() => return Err(key_required(kind)),
        Some(None) if had_key => changed.push("apiKey"),
        Some(None) | None => {}
    }
    let token_limit_field = match &body.token_limit_field {
        Some(raw) => token_field(raw)?.map(str::to_string),
        None => row.token_limit_field.clone(),
    };
    if token_limit_field != row.token_limit_field {
        changed.push("tokenLimitField");
    }
    let leaves = match &body.leaves_network {
        Some(raw) => leaves_network(raw)?.map(str::to_string),
        None => row.leaves_network.clone(),
    };
    if leaves != row.leaves_network {
        changed.push("leavesNetwork");
    }
    let make_default = body.is_default == Some(true) && row.is_default == 0;
    if make_default {
        changed.push("isDefault");
    }
    let connection = changed.iter().any(|c| matches!(*c, "baseUrl" | "model" | "apiKey" | "tokenLimitField"));
    let tested = if body.verify == Some(true) || (connection && body.verify != Some(false)) {
        let key = key_for(state, id, body.api_key.as_ref()).await?;
        let field = token_limit_field.as_deref().and_then(TokenLimitField::parse).unwrap_or_default();
        let url = url::Url::parse(&base_url).map_err(|e| bad_url(format!("baseUrl is not a URL: {e}")))?;
        let provider = service::build_from(state, Some(id), kind, url, model.clone(), key, field).await?;
        let answer = probe(state, &actor, provider.as_ref()).await?;
        if !answer.ok {
            let now = state.clock.now_ms();
            let mut tx = crate::db::begin(&state.db).await?;
            record_probe(&mut tx, &actor, Some(id), kind.as_str(), &model, &answer, now).await?;
            crate::db::commit(tx).await?;
            return Err(test_failed(&answer));
        }
        Some(answer)
    } else {
        None
    };
    if changed.is_empty() && tested.is_none() {
        return Ok(Json(view(&state.db, row).await?));
    }
    if changed.is_empty() {
        // Nothing to change, but the pass of the stored settings is kept.
        let now = state.clock.now_ms();
        let mut tx = crate::db::begin(&state.db).await?;
        if let Some(answer) = &tested {
            store::record_test(&mut tx, id, true, None, now).await?;
            record_probe(&mut tx, &actor, Some(id), kind.as_str(), &model, answer, now).await?;
        }
        let saved = store::find(&mut *tx, actor.org_id, id).await?.ok_or_else(ApiError::not_found)?;
        let answer = view(&mut *tx, saved).await?;
        crate::db::commit(tx).await?;
        return Ok(Json(answer));
    }
    let now = state.clock.now_ms().max(row.updated_at + 1);
    let mut tx = crate::db::begin(&state.db).await?;
    let updated = sqlx::query(
        "UPDATE ai_providers SET name = $1, model = $2, base_url = $3, updated_at = $4, updated_by = $5, \
         token_limit_field = $6, leaves_network = $9 WHERE id = $7 AND updated_at = $8",
    )
    .bind(&name)
    .bind(&model)
    .bind(&base_url)
    .bind(now)
    .bind(&actor.user.id)
    .bind(token_limit_field.as_deref())
    .bind(id)
    .bind(row.updated_at)
    .bind(leaves.as_deref())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if updated == 0 {
        tx.rollback().await?;
        return Err(ApiError::version_conflict(json!(view(&state.db, found(state, actor.org_id, id).await?).await?)));
    }
    if let Some(key) = &body.api_key {
        store::set_key(&mut tx, &state.secrets, id, key.as_deref().map(String::as_str)).await?;
    }
    // A pass belongs to the address, model, key and request form it was made with.
    if connection {
        store::clear_test(&mut tx, id).await?;
    }
    // Saved after a passing test: the pass belongs to what was stored.
    if let Some(answer) = &tested {
        store::record_test(&mut tx, id, true, None, now).await?;
        record_probe(&mut tx, &actor, Some(id), kind.as_str(), &model, answer, now).await?;
    }
    // The notice named the old destination: everyone is asked again.
    if changed.contains(&"baseUrl") {
        store::forget_notices(&mut tx, id).await?;
    }
    if make_default {
        settle_default(&mut tx, actor.org_id, Some(id)).await?;
    }
    record(&mut tx, &event(&actor, "ai.provider_updated", id, json!({ "changed": changed }), now)).await?;
    let saved = store::find(&mut *tx, actor.org_id, id).await?.ok_or_else(ApiError::not_found)?;
    let answer = view(&mut *tx, saved).await?;
    crate::db::commit(tx).await?;
    Ok(Json(answer))
}

async fn delete(state: &AppState, actor: Actor<'_>, id: &str) -> ApiResult<StatusCode> {
    let row = found(state, actor.org_id, id).await?;
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query("DELETE FROM ai_providers WHERE id = $1").bind(&row.id).execute(&mut *tx).await?;
    settle_default(&mut tx, actor.org_id, None).await?;
    let summary = json!({ "kind": row.kind, "model": row.model });
    record(&mut tx, &event(&actor, "ai.provider_deleted", id, summary, now)).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The test of a stored provider.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestAnswer {
    ok: bool,
    latency_ms: u64,
    /// The start of the provider's reply, when it answered.
    #[serde(skip_serializing_if = "Option::is_none")]
    reply: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<crate::ai::Usage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    params: Option<std::collections::BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

/// The prompt of a connection test: tiny, so a test costs next to nothing.
pub const TEST_PROMPT: &str = "Reply with the single word OK.";
/// Room for reasoning models, which spend tokens before they answer; still cheap.
const TEST_MAX_TOKENS: u32 = 512;
const REPLY_CHARS: usize = 200;

/// The field a failed connection test is about, by its reason: the key, the address or (a 404,
/// which providers answer for an unknown model) the model. None: the test as a whole.
fn test_field(reason: &str, params: Option<&std::collections::BTreeMap<String, String>>) -> Option<&'static str> {
    match reason {
        "ai.provider_unauthorized" | "ai.key_unreadable" => Some("apiKey"),
        "ai.provider_unreachable" | "ai.provider_timeout" => Some("baseUrl"),
        r if r.starts_with("target.") || r.starts_with("ai.base_url_") => Some("baseUrl"),
        "ai.provider_status" if params.and_then(|p| p.get("status")).is_some_and(|s| s == "404") => Some("model"),
        _ => None,
    }
}

/// The refusal of a save whose connection test failed: nothing is stored, and the reason lands
/// at its field.
fn test_failed(answer: &TestAnswer) -> ApiError {
    let reason = answer.reason.unwrap_or("ai.provider_protocol");
    let message = answer.message.clone().unwrap_or_else(|| "the connection test failed".to_string());
    let params = answer.params.clone().unwrap_or_default();
    let field = test_field(reason, Some(&params));
    let error =
        ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "ai_provider_error", message).with_reason(reason, params);
    match field {
        Some(field) => error.with_field(field),
        None => error,
    }
}

/// The audit entry of a connection test: never the key, the prompt or the reply.
async fn record_probe(
    conn: &mut sqlx::AnyConnection,
    actor: &Actor<'_>,
    id: Option<&str>,
    kind: &str,
    model: &str,
    answer: &TestAnswer,
    now: i64,
) -> Result<(), sqlx::Error> {
    let mut summary = json!({ "ok": answer.ok, "kind": kind, "model": model });
    if id.is_none() {
        summary["unsaved"] = json!(true);
    }
    if let Some(reason) = answer.reason {
        summary["reason"] = json!(reason);
    }
    if let Some(usage) = answer.usage {
        summary["inputTokens"] = json!(usage.input_tokens);
        summary["outputTokens"] = json!(usage.output_tokens);
    }
    let event = AuditEvent {
        org_id: actor.org_id,
        actor_user_id: Some(&actor.user.id),
        actor_address: Some(actor.info.client_ip.to_string()),
        action: "ai.provider_tested",
        resource_type: Some("ai_provider"),
        resource_id: id,
        summary,
        at_ms: now,
    };
    record(conn, &event).await
}

/// Sends the tiny test prompt through `provider`, within the caller's test rate limit.
async fn probe(state: &AppState, actor: &Actor<'_>, provider: &dyn crate::ai::Provider) -> ApiResult<TestAnswer> {
    let user_key = format!("ai-test:user:{}", actor.user.id);
    if let Err(wait) = state.probe_limiter.try_acquire(&user_key, &user_key, state.clock.monotonic_ms()) {
        return Err(ApiError::rate_limited("too many provider tests; wait a minute", wait)
            .because("ai.test_rate_limited")
            .param("max", super::datasources::PROBE_MAX));
    }
    let request = ChatRequest {
        messages: vec![Message::user(TEST_PROMPT)],
        max_tokens: Some(TEST_MAX_TOKENS),
        ..Default::default()
    };
    let started = Instant::now();
    let result = crate::ai::complete(provider, &request, &CancellationToken::new()).await;
    let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    Ok(match &result {
        Ok(r) => TestAnswer {
            ok: true,
            latency_ms,
            reply: Some(r.text.chars().take(REPLY_CHARS).collect()),
            usage: Some(r.usage),
            reason: None,
            params: None,
            message: None,
        },
        Err(e) => {
            let d = e.detail();
            TestAnswer {
                ok: false,
                latency_ms,
                reply: None,
                usage: None,
                reason: Some(d.reason),
                params: (!d.params.is_empty()).then_some(d.params),
                message: Some(d.message),
            }
        }
    })
}

/// The key a provider would be called with: the one sent (`Some(Some)`), none (`Some(None)`), or
/// the stored one (`None`).
async fn key_for(
    state: &AppState,
    id: &str,
    sent: Option<&Option<Zeroizing<String>>>,
) -> ApiResult<Option<std::sync::Arc<Zeroizing<String>>>> {
    match sent {
        Some(Some(key)) => Ok(Some(std::sync::Arc::new(key.clone()))),
        Some(None) => Ok(None),
        None => store::load_key(&state.db, &state.secrets, id).await.map_err(|e| match e {
            crate::secrets::LoadError::Database(e) => ApiError::from(e),
            crate::secrets::LoadError::Secret { .. } => {
                ApiError::validation("the stored key cannot be read; enter it again")
                    .with_field("apiKey")
                    .because("ai.key_unreadable")
            }
        }),
    }
}

/// A connection test of settings not saved yet (board frame 3, "Verbindung testen"): a new
/// provider, or the changes to a stored one, whose stored key is used unless another is sent.
/// Nothing is stored but the audit entry.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DraftBody {
    /// The stored provider the changes are for; absent for a new one.
    provider_id: Option<String>,
    /// Needed for a new provider; a stored one keeps its kind.
    kind: Option<String>,
    base_url: String,
    model: String,
    /// absent = the stored key, `null` = none, text = this key.
    #[serde(default, deserialize_with = "patch_value")]
    api_key: Option<Option<Zeroizing<String>>>,
    token_limit_field: Option<String>,
}

async fn test_draft(state: &AppState, actor: Actor<'_>, body: DraftBody) -> ApiResult<Json<TestAnswer>> {
    org_providers_allowed(state, &actor).await?;
    let url = check_base_url(state, &body.base_url).await?;
    let model = check_model(&body.model)?;
    let token_field = body.token_limit_field.as_deref().map(token_field).transpose()?.flatten();
    let token_field = token_field.and_then(TokenLimitField::parse).unwrap_or_default();
    if let Some(Some(key)) = &body.api_key {
        check_key(key)?;
    }
    let (kind, key) = match body.provider_id.as_deref() {
        Some(id) => {
            let row = found(state, actor.org_id, id).await?;
            let kind = kind_of(&row.kind)?;
            // The key stored for one address is not sent to another unless it is sent again.
            if body.api_key.is_none() && url.as_str() != row.base_url && store::key_set(&state.db, id).await? {
                return Err(ApiError::validation("apiKey must be sent again (or removed) when baseUrl changes")
                    .with_field("apiKey")
                    .because("ai.key_resend_on_target_change"));
            }
            (kind, key_for(state, id, body.api_key.as_ref()).await?)
        }
        None => {
            let kind = kind_of(body.kind.as_deref().unwrap_or_default())?;
            let key = match body.api_key {
                Some(Some(key)) => Some(std::sync::Arc::new(key)),
                _ => None,
            };
            (kind, key)
        }
    };
    if key.is_none() && kind.key_required() {
        return Err(key_required(kind));
    }
    let provider =
        service::build_from(state, body.provider_id.as_deref(), kind, url, model.clone(), key, token_field).await?;
    let answer = probe(state, &actor, provider.as_ref()).await?;
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    record_probe(&mut tx, &actor, body.provider_id.as_deref(), kind.as_str(), &model, &answer, now).await?;
    crate::db::commit(tx).await?;
    Ok(Json(answer))
}

/// Sends a tiny prompt to the provider. Works while AI is off, so a provider can be checked
/// before it is turned on; not counted against the limits, but audited.
async fn test(state: &AppState, actor: Actor<'_>, id: &str) -> ApiResult<Json<TestAnswer>> {
    org_providers_allowed(state, &actor).await?;
    let row = found(state, actor.org_id, id).await?;
    let provider = service::build(state, &row).await?;
    let answer = probe(state, &actor, provider.as_ref()).await?;
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    store::record_test(&mut tx, id, answer.ok, answer.reason, now).await?;
    record_probe(&mut tx, &actor, Some(id), &row.kind, &row.model, &answer, now).await?;
    crate::db::commit(tx).await?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProviderPath {
    provider_id: String,
}

async fn create_server(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(body): JsonBody<CreateBody>,
) -> ApiResult<(StatusCode, Json<ProviderView>)> {
    create(&state, Actor { org_id: None, user: &user, info: &info }, body).await
}

async fn create_org(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(body): JsonBody<CreateBody>,
) -> ApiResult<(StatusCode, Json<ProviderView>)> {
    create(&state, Actor { org_id: Some(&ctx.org_id), user: &ctx.user, info: &info }, body).await
}

async fn update_server(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(path): Path<ProviderPath>,
    JsonBody(body): JsonBody<PatchBody>,
) -> ApiResult<Json<ProviderView>> {
    update(&state, Actor { org_id: None, user: &user, info: &info }, &path.provider_id, body).await
}

async fn update_org(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, path)): Path<(String, String)>,
    JsonBody(body): JsonBody<PatchBody>,
) -> ApiResult<Json<ProviderView>> {
    update(&state, Actor { org_id: Some(&ctx.org_id), user: &ctx.user, info: &info }, &path, body).await
}

async fn delete_server(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(path): Path<ProviderPath>,
) -> ApiResult<StatusCode> {
    delete(&state, Actor { org_id: None, user: &user, info: &info }, &path.provider_id).await
}

async fn delete_org(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, path)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    delete(&state, Actor { org_id: Some(&ctx.org_id), user: &ctx.user, info: &info }, &path).await
}

async fn test_server(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(path): Path<ProviderPath>,
) -> ApiResult<Json<TestAnswer>> {
    test(&state, Actor { org_id: None, user: &user, info: &info }, &path.provider_id).await
}

async fn test_org(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, path)): Path<(String, String)>,
) -> ApiResult<Json<TestAnswer>> {
    test(&state, Actor { org_id: Some(&ctx.org_id), user: &ctx.user, info: &info }, &path).await
}

async fn draft_server(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(body): JsonBody<DraftBody>,
) -> ApiResult<Json<TestAnswer>> {
    test_draft(&state, Actor { org_id: None, user: &user, info: &info }, body).await
}

async fn draft_org(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(body): JsonBody<DraftBody>,
) -> ApiResult<Json<TestAnswer>> {
    test_draft(&state, Actor { org_id: Some(&ctx.org_id), user: &ctx.user, info: &info }, body).await
}

/// The server's AI page at a glance (board frame 2): since when and by whom the switch is as it
/// is, and each organization with whether AI is on there and its own provider.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// When `ai.enabled` was last changed on the page; absent while it never was.
    #[serde(skip_serializing_if = "Option::is_none")]
    switched_at: Option<i64>,
    /// The name of the person who changed it.
    #[serde(skip_serializing_if = "Option::is_none")]
    switched_by: Option<String>,
    orgs: Vec<OrgOverview>,
    /// More organizations than listed.
    more_orgs: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgOverview {
    id: String,
    name: String,
    /// `ai.org_enabled` of the organization.
    enabled: bool,
    /// The organization's own default provider, when it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<OrgProvider>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgProvider {
    name: String,
    kind: String,
    model: String,
}

/// The most organizations the overview lists.
const MAX_OVERVIEW_ORGS: i64 = 200;

async fn overview(State(state): State<AppState>) -> ApiResult<Json<Overview>> {
    let switch = crate::settings::effective(&state, "ai.enabled").await?;
    let switched_by = match switch.updated_by.as_deref() {
        Some(id) => sqlx::query_scalar::<_, String>("SELECT name FROM users WHERE id = $1")
            .bind(id)
            .fetch_optional(&state.db)
            .await?
            .filter(|name| !name.trim().is_empty()),
        None => None,
    };
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT id, name FROM orgs ORDER BY name, id LIMIT $1")
        .bind(MAX_OVERVIEW_ORGS + 1)
        .fetch_all(&state.db)
        .await?;
    let more_orgs = rows.len() > usize::try_from(MAX_OVERVIEW_ORGS).unwrap_or(usize::MAX);
    // Two queries for all organizations: the stored switches (absent: the default, on) and the
    // organizations' own default providers.
    let switches: std::collections::HashMap<String, bool> =
        sqlx::query_as::<_, (String, String)>("SELECT org_id, value FROM org_settings WHERE key = 'ai.org_enabled'")
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .map(|(org, value)| {
                (org, serde_json::from_str::<Value>(&value).ok().and_then(|v| v.as_bool()).unwrap_or(true))
            })
            .collect();
    let mut defaults: std::collections::HashMap<String, OrgProvider> =
        sqlx::query_as::<_, (String, String, String, String)>(
            "SELECT org_id, name, kind, model FROM ai_providers WHERE org_id IS NOT NULL AND is_default <> 0",
        )
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .map(|(org, name, kind, model)| (org, OrgProvider { name, kind, model }))
        .collect();
    let orgs = rows
        .into_iter()
        .take(usize::try_from(MAX_OVERVIEW_ORGS).unwrap_or(usize::MAX))
        .map(|(id, name)| OrgOverview {
            enabled: switches.get(&id).copied().unwrap_or(true),
            provider: defaults.remove(&id),
            id,
            name,
        })
        .collect();
    Ok(Json(Overview { switched_at: switch.updated_at, switched_by, orgs, more_orgs }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UsageQuery {
    days: Option<u32>,
}

const DEFAULT_USAGE_DAYS: u32 = 7;
const MAX_USAGE_DAYS: u32 = 90;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRow {
    day: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    org_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    user_id: Option<String>,
    requests: i64,
    input_tokens: i64,
    output_tokens: i64,
}

/// The first day (UTC) of the last `days` days, today included.
fn first_day(state: &AppState, query: &UsageQuery) -> ApiResult<String> {
    let days = query.days.unwrap_or(DEFAULT_USAGE_DAYS);
    if !(1..=MAX_USAGE_DAYS).contains(&days) {
        return Err(ApiError::validation(format!("days must be from 1 to {MAX_USAGE_DAYS}"))
            .with_field("days")
            .because("request.limit")
            .param("max", MAX_USAGE_DAYS));
    }
    let start = state.clock.now_ms() - i64::from(days - 1) * 24 * 60 * 60 * 1000;
    Ok(service::day_of(start))
}

/// Per day and organization, newest day first.
async fn usage_server(
    State(state): State<AppState>,
    QueryParams(query): QueryParams<UsageQuery>,
) -> ApiResult<Json<Page<UsageRow>>> {
    let from = first_day(&state, &query)?;
    let rows: Vec<(String, String, i64, i64, i64)> = sqlx::query_as(
        "SELECT day, org_id, CAST(SUM(requests) AS BIGINT), CAST(SUM(input_tokens) AS BIGINT), \
         CAST(SUM(output_tokens) AS BIGINT) FROM ai_usage \
         WHERE day >= $1 GROUP BY day, org_id ORDER BY day DESC, org_id",
    )
    .bind(&from)
    .fetch_all(&state.db)
    .await?;
    let items = rows
        .into_iter()
        .map(|(day, org, requests, input_tokens, output_tokens)| UsageRow {
            day,
            org_id: Some(org),
            user_id: None,
            requests,
            input_tokens,
            output_tokens,
        })
        .collect();
    Ok(Json(Page { items, next_cursor: None }))
}

/// Per day and member of the organization, newest day first.
async fn usage_org(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(query): QueryParams<UsageQuery>,
) -> ApiResult<Json<Page<UsageRow>>> {
    let from = first_day(&state, &query)?;
    let rows: Vec<(String, String, i64, i64, i64)> = sqlx::query_as(
        "SELECT day, user_id, requests, input_tokens, output_tokens FROM ai_usage \
         WHERE org_id = $1 AND day >= $2 ORDER BY day DESC, user_id",
    )
    .bind(&ctx.org_id)
    .bind(&from)
    .fetch_all(&state.db)
    .await?;
    let items = rows
        .into_iter()
        .map(|(day, user, requests, input_tokens, output_tokens)| UsageRow {
            day,
            org_id: None,
            user_id: Some(user),
            requests,
            input_tokens,
            output_tokens,
        })
        .collect();
    Ok(Json(Page { items, next_cursor: None }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadableItem {
    datasource_id: String,
}

/// The data sources AI may read, among those the caller may see.
async fn readable_datasources(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
) -> ApiResult<Json<Page<ReadableItem>>> {
    let access = DatasourceAccess::load(&state.db, &ctx).await?;
    let items = store::readable_datasources(&state.db, &ctx.org_id)
        .await?
        .into_iter()
        .filter(|id| access.allows(Permission::DatasourcesRead, id))
        .map(|datasource_id| ReadableItem { datasource_id })
        .collect();
    Ok(Json(Page { items, next_cursor: None }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AccessBody {
    readable: bool,
    /// Replaces the list when present; absent keeps it.
    excluded_fields: Option<Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessAnswer {
    datasource_id: String,
    readable: bool,
    excluded_fields: Vec<String>,
    /// The source sends requests outward on a query's say (HTTP JSON, plugin kinds): the chat
    /// runs only stored panel queries on it (`ai::tools::outward_facing`).
    outward_facing: bool,
}

/// What AI may read of a data source, for everyone who may read the source.
async fn get_datasource(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, datasource_id)): Path<(String, String)>,
) -> ApiResult<Json<AccessAnswer>> {
    let ds = crate::datasources::find_in_org(&state.db, &ctx.org_id, &datasource_id, false).await?;
    check_resource(&state.db, &ctx, Permission::DatasourcesRead, Resource::Datasource(&ds.id)).await?;
    let access = store::datasource_access(&state.db, &ds.id).await?;
    Ok(Json(AccessAnswer {
        outward_facing: crate::ai::tools::outward_facing(&state, &ds.kind),
        datasource_id: ds.id,
        readable: access.readable,
        excluded_fields: access.excluded_fields,
    }))
}

/// Opens or closes a data source to AI and sets the fields AI never receives. Whoever may edit
/// the source decides (`datasources:write`, org-wide or by a grant on it); every change is
/// audited, as its results would leave the server.
async fn set_datasource(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, datasource_id)): Path<(String, String)>,
    JsonBody(body): JsonBody<AccessBody>,
) -> ApiResult<Json<AccessAnswer>> {
    let ds = crate::datasources::find_in_org(&state.db, &ctx.org_id, &datasource_id, false).await?;
    check_resource(&state.db, &ctx, Permission::DatasourcesWrite, Resource::Datasource(&ds.id)).await?;
    let before = store::datasource_access(&state.db, &ds.id).await?;
    let excluded_fields = match &body.excluded_fields {
        Some(list) => crate::ai::redact::clean_excluded(list)?,
        None => before.excluded_fields.clone(),
    };
    let after = store::DatasourceAccess { readable: body.readable, excluded_fields };
    if after != before {
        let now = state.clock.now_ms();
        let mut tx = crate::db::begin(&state.db).await?;
        store::set_datasource_access(&mut tx, &ds.id, &after, &ctx.user.id, now).await?;
        // The field names are configuration, not data; the count is enough for the log.
        let summary = json!({ "readable": after.readable, "excludedFields": after.excluded_fields.len() });
        record(
            &mut tx,
            &AuditEvent {
                org_id: Some(&ctx.org_id),
                actor_user_id: Some(&ctx.user.id),
                actor_address: Some(info.client_ip.to_string()),
                action: "datasource.ai_access_changed",
                resource_type: Some("datasource"),
                resource_id: Some(&ds.id),
                summary,
                at_ms: now,
            },
        )
        .await?;
        crate::db::commit(tx).await?;
    }
    Ok(Json(AccessAnswer {
        outward_facing: crate::ai::tools::outward_facing(&state, &ds.kind),
        datasource_id: ds.id,
        readable: after.readable,
        excluded_fields: after.excluded_fields,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NoticeBody {
    /// The provider the notice named (`provider.id` of the status).
    provider_id: String,
    /// The notice of the graph functions was shown too, for this scope (`graphNotice.scope` of
    /// the status; board Graph088, frame 21).
    #[serde(default)]
    graph_scope: Option<u32>,
}

/// The caller read the first-use notice for the provider in effect. Once per person and
/// provider; a new provider asks again. With `graphScope`, the notice of the graph functions too,
/// which asks again when their scope grows.
async fn acknowledge_notice(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(body): JsonBody<NoticeBody>,
) -> ApiResult<StatusCode> {
    // The provider in effect, or the one chosen for a function (explain, summarize, chat).
    let mut current = service::in_effect(&state, &ctx.org_id).await?.filter(|r| r.id == body.provider_id);
    for function in service::FUNCTIONS {
        if current.is_none() {
            current =
                service::in_effect_for(&state, &ctx.org_id, Some(function)).await?.filter(|r| r.id == body.provider_id);
        }
    }
    let Some(row) = current else {
        return Err(ApiError::new(StatusCode::CONFLICT, "conflict", "another AI provider is in effect now")
            .with_field("providerId")
            .because("ai.notice_provider_changed"));
    };
    if let Some(scope) = body.graph_scope
        && !(1..=crate::ai::graph::NOTICE_SCOPE).contains(&scope)
    {
        return Err(ApiError::validation(format!(
            "graphScope is a scope from 1 to {}",
            crate::ai::graph::NOTICE_SCOPE
        ))
        .with_field("graphScope")
        .because("ai.notice_scope_invalid")
        .param("max", crate::ai::graph::NOTICE_SCOPE));
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    if let Some(scope) = body.graph_scope
        && store::acknowledge_graph_notice(&mut tx, &ctx.user.id, &row.id, scope, now).await?
    {
        record(
            &mut tx,
            &AuditEvent {
                org_id: Some(&ctx.org_id),
                actor_user_id: Some(&ctx.user.id),
                actor_address: Some(info.client_ip.to_string()),
                action: "ai.notice_acknowledged",
                resource_type: Some("ai_provider"),
                resource_id: Some(&row.id),
                summary: json!({ "kind": row.kind, "graphScope": scope }),
                at_ms: now,
            },
        )
        .await?;
    }
    if store::acknowledge_notice(&mut tx, &ctx.user.id, &row.id, now).await? {
        record(
            &mut tx,
            &AuditEvent {
                org_id: Some(&ctx.org_id),
                actor_user_id: Some(&ctx.user.id),
                actor_address: Some(info.client_ip.to_string()),
                action: "ai.notice_acknowledged",
                resource_type: Some("ai_provider"),
                resource_id: Some(&row.id),
                summary: json!({ "kind": row.kind }),
                at_ms: now,
            },
        )
        .await?;
    }
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}
