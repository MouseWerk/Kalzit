//! Outbound connections (docs/api/network.md; board Network086): network profiles, the routes of
//! Kalzit's services, the release of profiles to organizations, and the proxy test. Server
//! administrators change all of it; organizations see the profiles released to them, by name,
//! never a secret.
//!
//! A profile with a proxy is saved only after a passed test of the same connection values (D13):
//! `POST /admin/network/test` remembers what passed for a while, and a save whose address,
//! sign-in, certificates or timeout differ from what is stored needs such a test. Routes apply
//! at once; the answer carries the previous profile, so the UI can undo.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, Weak};

use axum::extract::{Path, State};
use axum::http::{Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::auth::SessionUser;
use crate::authz::{Access, OrgCtx};
use crate::config::Config;
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::network::{self, DIRECT, Mode, Origin, Profile, STANDARD, Shared, tunnel};
use crate::outbound;

pub fn routes() -> Vec<RouteDef> {
    vec![
        route(Method::GET, "/admin/network", Access::ServerAdmin, overview),
        route(Method::POST, "/admin/network/test", Access::ServerAdmin, test),
        route(Method::POST, "/admin/network/profiles", Access::ServerAdmin, create),
        route(Method::PUT, "/admin/network/profiles/{id}", Access::ServerAdmin, update),
        route(Method::DELETE, "/admin/network/profiles/{id}", Access::ServerAdmin, delete),
        route(Method::PUT, "/admin/network/profiles/{id}/release", Access::ServerAdmin, release),
        route(Method::PUT, "/admin/network/routes/{route}", Access::ServerAdmin, set_route),
        route(Method::DELETE, "/admin/network/routes/{route}", Access::ServerAdmin, reset_route),
        route(Method::GET, "/orgs/{orgId}/network/profiles", Access::OrgMember, org_profiles),
    ]
}

/// What uses a profile: routes, data sources and contact points.
#[derive(Clone, Debug, Default, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkProfileUsage"))]
pub struct Usage {
    pub routes: Vec<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub datasources: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub contact_points: u64,
}

impl Usage {
    fn in_use(&self) -> bool {
        !self.routes.is_empty() || self.datasources > 0 || self.contact_points > 0
    }
}

/// A profile with what uses it.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkProfileView"))]
pub struct ProfileView {
    #[serde(flatten)]
    pub profile: Profile,
    pub usage: Usage,
    /// The connection values need a passed test before a change to them is saved.
    pub host: String,
}

/// A service with its default profile.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkService"))]
pub struct ServiceView {
    pub key: String,
    pub default_profile: String,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkOverview"))]
pub struct Overview {
    pub profiles: Vec<ProfileView>,
    pub routes: Vec<network::Route>,
    pub services: Vec<ServiceView>,
    /// What the environment of this server names for the mode "System", if anything.
    pub system: Option<SystemView>,
    /// The kinds of data sources that can go through a profile.
    pub source_kinds: Vec<String>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkSystemProxy"))]
pub struct SystemView {
    pub proxy_url: String,
    pub no_proxy: Vec<String>,
    /// The variable it came from, or `WinHTTP`.
    pub from: String,
    pub error: Option<String>,
}

/// Counts every data source and contact point that names a profile.
async fn usage(state: &AppState, snap: &network::Snapshot) -> ApiResult<HashMap<String, Usage>> {
    let mut out: HashMap<String, Usage> = HashMap::new();
    for route in snap.all_routes() {
        out.entry(route.profile.clone()).or_default().routes.push(route.route.clone());
    }
    let sources: Vec<(String,)> = sqlx::query_as(
        "SELECT settings FROM datasources WHERE deleted_at IS NULL AND settings LIKE '%\"networkProfile\"%'",
    )
    .fetch_all(&state.db)
    .await?;
    for (settings,) in sources {
        let settings: Value = serde_json::from_str(&settings).unwrap_or_default();
        if let Some(p) = crate::datasources::network_profile_of(&settings) {
            out.entry(p.to_string()).or_default().datasources += 1;
        }
    }
    let points: Vec<(String,)> =
        sqlx::query_as("SELECT settings FROM alert_contact_points WHERE settings LIKE '%\"networkProfile\"%'")
            .fetch_all(&state.db)
            .await?;
    for (settings,) in points {
        let settings: Value = serde_json::from_str(&settings).unwrap_or_default();
        if let Some(p) = settings.get("networkProfile").and_then(Value::as_str) {
            out.entry(p.to_string()).or_default().contact_points += 1;
        }
    }
    Ok(out)
}

async fn overview(State(state): State<AppState>) -> ApiResult<Json<Overview>> {
    let snap = network::snapshot(&state).await?;
    let mut used = usage(&state, &snap).await?;
    let profiles = snap
        .profiles
        .values()
        .map(|p| ProfileView { host: p.host(), usage: used.remove(&p.id).unwrap_or_default(), profile: p.clone() })
        .collect();
    let system = match network::system::detect() {
        Ok(None) => None,
        Ok(Some(found)) => {
            Some(SystemView { proxy_url: found.url, no_proxy: found.no_proxy, from: found.from, error: None })
        }
        Err(e) => {
            Some(SystemView { proxy_url: String::new(), no_proxy: Vec::new(), from: String::new(), error: Some(e) })
        }
    };
    Ok(Json(Overview {
        profiles,
        routes: snap.all_routes(),
        services: network::SERVICES
            .iter()
            .map(|s| ServiceView { key: s.key.to_string(), default_profile: s.default.to_string() })
            .collect(),
        system,
        source_kinds: crate::datasources::NETWORK_PROFILE_KINDS.iter().map(|k| k.to_string()).collect(),
    }))
}

fn default_timeout() -> u64 {
    10
}

/// A profile as the editor sends it.
#[derive(Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, ts(rename = "NetworkProfileBody"))]
pub struct ProfileBody {
    pub name: String,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    pub mode: Mode,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub proxy_url: Option<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub resolve_by_proxy: Option<bool>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub no_proxy: Option<Vec<String>>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub username: Option<String>,
    /// A new password; left out, the stored one stays (for the same proxy address).
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub password: Option<String>,
    /// Removes the stored password.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub clear_password: Option<bool>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub ca_pem: Option<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub proxy_pin_sha256: Option<String>,
    #[serde(default = "default_timeout")]
    #[cfg_attr(test, ts(type = "number"))]
    pub connect_timeout_secs: u64,
}

/// A checked profile body.
struct Checked {
    name: String,
    description: String,
    mode: Mode,
    proxy_url: String,
    resolve_by_proxy: bool,
    no_proxy: Vec<String>,
    username: String,
    password: Option<Zeroizing<String>>,
    clear_password: bool,
    ca_pem: String,
    pin: String,
    timeout: u64,
}

fn invalid(field: &'static str, reason: &'static str, message: impl Into<String>) -> ApiError {
    ApiError::validation(message).with_field(field).because(reason)
}

/// The most exceptions, and the largest certificate bundle, a profile takes.
const MAX_EXCEPTIONS: usize = 500;
const MAX_CA_BYTES: usize = 256 * 1024;

async fn check(state: &AppState, body: &ProfileBody, standard: bool) -> ApiResult<Checked> {
    let name = super::clean_name(&body.name, "name").map_err(|e| e.with_field("name"))?;
    let description = body.description.clone().unwrap_or_default().trim().to_string();
    if description.chars().count() > 500 || description.chars().any(|c| c.is_control() && c != '\n') {
        return Err(invalid("description", "network.description_invalid", "the description has up to 500 characters"));
    }
    let proxy_url = body.proxy_url.clone().unwrap_or_default().trim().trim_end_matches('/').to_string();
    match body.mode {
        Mode::Manual if proxy_url.is_empty() && !standard => {
            return Err(invalid("proxyUrl", "network.proxy_url_missing", "a manual profile names its proxy"));
        }
        Mode::Direct | Mode::System if !proxy_url.is_empty() => {
            return Err(invalid("proxyUrl", "network.proxy_url_unused", "only a manual profile names a proxy"));
        }
        _ => {}
    }
    outbound::check_url(&proxy_url).map_err(|e| invalid("proxyUrl", "network.proxy_url_invalid", e))?;
    outbound::check_not_own_resolved(&proxy_url, &outbound::OwnAddresses::of(&state.config))
        .await
        .map_err(|e| invalid("proxyUrl", "network.proxy_url_own", e))?;
    let no_proxy: Vec<String> = body
        .no_proxy
        .clone()
        .unwrap_or_default()
        .iter()
        .map(|e| e.trim().to_string())
        .filter(|e| !e.is_empty())
        .collect();
    if no_proxy.len() > MAX_EXCEPTIONS {
        return Err(invalid("noProxy", "network.exceptions_too_many", format!("at most {MAX_EXCEPTIONS} exceptions")));
    }
    for entry in &no_proxy {
        outbound::check_bypass(entry).map_err(|e| invalid("noProxy", "network.exception_invalid", e))?;
    }
    let username = body.username.clone().unwrap_or_default().trim().to_string();
    if username.chars().count() > 256 || username.chars().any(char::is_control) {
        return Err(invalid("username", "network.username_invalid", "the user name has up to 256 characters"));
    }
    let password = body.password.clone().filter(|p| !p.is_empty()).map(Zeroizing::new);
    if let Some(p) = &password {
        if p.chars().count() > outbound::MAX_PASSWORD_CHARS || p.chars().any(char::is_control) {
            return Err(invalid(
                "password",
                "network.password_invalid",
                "the password is too long or has control characters",
            ));
        }
        if proxy_url.is_empty() && body.mode == Mode::Manual {
            return Err(invalid("password", "network.proxy_url_missing", "set the proxy address first"));
        }
    }
    let ca_pem = body.ca_pem.clone().unwrap_or_default().trim().to_string();
    if ca_pem.len() > MAX_CA_BYTES {
        return Err(invalid("caPem", "network.ca_invalid", "the certificates are too large"));
    }
    if !ca_pem.is_empty() {
        let certs = reqwest::Certificate::from_pem_bundle(ca_pem.as_bytes())
            .map_err(|e| invalid("caPem", "network.ca_invalid", format!("not valid PEM: {e}")))?;
        if certs.is_empty() {
            return Err(invalid("caPem", "network.ca_invalid", "no certificate in the text"));
        }
    }
    let pin = body.proxy_pin_sha256.clone().unwrap_or_default().trim().to_string();
    let pin = if pin.is_empty() {
        pin
    } else {
        let parsed = tunnel::parse_pin(&pin)
            .ok_or_else(|| invalid("proxyPinSha256", "network.pin_invalid", "a SHA-256 in hex (64 digits)"))?;
        if !proxy_url.starts_with("https://") {
            return Err(invalid(
                "proxyPinSha256",
                "network.pin_needs_https",
                "only an https:// proxy has a certificate",
            ));
        }
        tunnel::hex_lower(&parsed)
    };
    if !network::TIMEOUT_RANGE.contains(&body.connect_timeout_secs) {
        return Err(invalid("connectTimeoutSecs", "network.timeout_invalid", "the connect timeout is 1 to 60 seconds")
            .param("min", 1)
            .param("max", 60));
    }
    let resolve_by_proxy = body.resolve_by_proxy.unwrap_or(false) && body.mode != Mode::Direct;
    Ok(Checked {
        name,
        description,
        mode: body.mode,
        proxy_url,
        resolve_by_proxy,
        no_proxy,
        username,
        password,
        clear_password: body.clear_password.unwrap_or(false),
        ca_pem,
        pin,
        timeout: body.connect_timeout_secs,
    })
}

/// What a test proves: the values that decide whether the proxy is reached and accepts Kalzit.
fn connection_fingerprint(c: &Checked, password: &str) -> String {
    let text = json!({
        "mode": c.mode,
        "proxyUrl": c.proxy_url,
        "resolveByProxy": c.resolve_by_proxy,
        "username": c.username,
        "password": password,
        "caPem": c.ca_pem,
        "pin": c.pin,
        "timeout": c.timeout,
    })
    .to_string();
    tunnel::hex_lower(&tunnel::sha256(text.as_bytes()))
}

/// The password part of a fingerprint: a new one by its hash, else whether one is stored.
fn password_mark(c: &Checked, stored: bool) -> String {
    match (&c.password, c.clear_password || !stored) {
        (Some(p), _) => tunnel::hex_lower(&tunnel::sha256(p.as_bytes())),
        (None, true) => "none".into(),
        (None, false) => "stored".into(),
    }
}

/// Tests that passed, by fingerprint, per `AppState` (as `settings::cache`).
type Passed = Arc<Mutex<HashMap<String, std::time::Instant>>>;
/// One `Passed` map per running config; entries of dropped states are cleared on use.
type PassedByState = Vec<(Weak<Config>, Passed)>;
static PASSED: LazyLock<Mutex<PassedByState>> = LazyLock::new(Mutex::default);
/// How long a passed test lets the same values be saved.
const PASSED_TTL: std::time::Duration = std::time::Duration::from_secs(30 * 60);

fn passed(state: &AppState) -> Passed {
    let mut all = PASSED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    all.retain(|(c, _)| c.strong_count() > 0);
    let key = Arc::downgrade(&state.config);
    if let Some((_, p)) = all.iter().find(|(c, _)| c.ptr_eq(&key)) {
        return p.clone();
    }
    let p = Passed::default();
    all.push((key, p.clone()));
    p
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TestBody {
    profile: ProfileBody,
    /// The stored profile the form edits: its password is used when none is typed.
    id: Option<String>,
    /// An address to fetch through the profile as the last step, optional.
    target: Option<String>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkTestStep"))]
pub struct TestStep {
    /// `system`, `connect`, `tls`, `sign-in`, `tunnel` or `request`.
    pub step: String,
    pub ok: bool,
    #[cfg_attr(test, ts(type = "number"))]
    pub ms: u64,
    /// What it reached (an address, the system's proxy), never a secret.
    pub detail: Option<String>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkTestResult"))]
pub struct TestResult {
    pub ok: bool,
    pub steps: Vec<TestStep>,
    pub reason: Option<String>,
    pub message: Option<String>,
    /// The proxy passed (connection, TLS, sign-in): the profile may be saved even when the
    /// optional target then failed (D13).
    pub proxy_ok: bool,
    /// SHA-256 of the proxy's certificate, for "trust this certificate" (a pin).
    pub proxy_cert_sha256: Option<String>,
}

fn step(name: &str, ok: bool, took: std::time::Duration, detail: Option<String>) -> TestStep {
    TestStep { step: name.into(), ok, ms: u64::try_from(took.as_millis()).unwrap_or(u64::MAX), detail }
}

async fn stored_password(state: &AppState, id: Option<&str>, url: &str) -> ApiResult<Option<Zeroizing<String>>> {
    match id {
        Some(id) if !url.is_empty() => outbound::load_password(&state.db, &state.secrets, id, url).await,
        _ => Ok(None),
    }
}

async fn test(State(state): State<AppState>, JsonBody(body): JsonBody<TestBody>) -> ApiResult<Json<TestResult>> {
    let standard = body.id.as_deref() == Some(STANDARD);
    let c = check(&state, &body.profile, standard).await?;
    let stored =
        if c.clear_password { None } else { stored_password(&state, body.id.as_deref(), &c.proxy_url).await? };
    let password = c.password.clone().or(stored.clone());
    let mut result = TestResult {
        ok: false,
        steps: Vec::new(),
        reason: None,
        message: None,
        proxy_ok: false,
        proxy_cert_sha256: None,
    };
    let started = std::time::Instant::now();
    let (url, username, password, no_proxy, resolve) = match c.mode {
        Mode::Direct => (String::new(), String::new(), None, Vec::new(), false),
        Mode::Manual => {
            (c.proxy_url.clone(), c.username.clone(), password.clone(), c.no_proxy.clone(), c.resolve_by_proxy)
        }
        Mode::System => match network::system::detect() {
            Ok(Some(found)) => {
                result.steps.push(step(
                    "system",
                    true,
                    started.elapsed(),
                    Some(format!("{} ({})", found.url, found.from)),
                ));
                let mut no_proxy = found.no_proxy;
                no_proxy.extend(c.no_proxy.iter().cloned());
                (
                    found.url,
                    found.username.unwrap_or_default(),
                    found.password,
                    no_proxy,
                    found.resolve_by_proxy || c.resolve_by_proxy,
                )
            }
            Ok(None) => {
                result.steps.push(step("system", true, started.elapsed(), Some("direct".into())));
                (String::new(), String::new(), None, Vec::new(), false)
            }
            Err(e) => {
                result.steps.push(step("system", false, started.elapsed(), None));
                result.reason = Some("network.system_unreadable".into());
                result.message = Some(e);
                return Ok(Json(result));
            }
        },
    };
    let proxy = if url.is_empty() {
        None
    } else {
        let extras = outbound::ProfileExtras {
            profile: body.id.clone().unwrap_or_else(|| "test".into()),
            resolve_by_proxy: resolve,
            ca_pem: Some(c.ca_pem.clone()),
            pin_sha256: tunnel::parse_pin(&c.pin),
            connect_timeout: Some(std::time::Duration::from_secs(c.timeout)),
        };
        let username = Some(username).filter(|u| !u.is_empty());
        outbound::OutboundProxy::new(&url, &no_proxy, username, password)
            .map_err(|e| invalid("proxyUrl", "network.proxy_url_invalid", e))?
            .map(|p| Arc::new(p.with_profile(extras)))
    };
    if let Some(proxy) = &proxy {
        let mut trace = tunnel::Trace::default();
        let checked = proxy.upstream().check(&mut trace).await;
        result.proxy_cert_sha256 = trace.proxy_cert_sha256.clone();
        for (name, took) in &trace.steps {
            let (key, detail) = match name.split_once(' ') {
                Some((key, rest)) => (key, Some(rest.to_string())),
                None => (name.as_str(), None),
            };
            result.steps.push(step(key, true, *took, detail));
        }
        if let Err(e) = checked {
            if e.code == "proxy.tls" && result.proxy_cert_sha256.is_none() {
                result.proxy_cert_sha256 = proxy.upstream().peek_certificate().await;
            }
            let failed_step = match e.code {
                "proxy.tls" => "tls",
                "proxy.auth_refused" | "proxy.not_socks" | "proxy.not_http" | "proxy.bad_answer" => "sign-in",
                _ => "connect",
            };
            result.steps.push(step(failed_step, false, std::time::Duration::ZERO, None));
            result.reason = Some(e.code.to_string());
            result.message = Some(e.message);
            return Ok(Json(result));
        }
    }
    // The proxy passed: these values may be saved, whatever the optional target answers.
    result.proxy_ok = true;
    {
        let mark = password_mark(&c, stored.is_some());
        let fingerprint = connection_fingerprint(&c, &mark);
        let store = passed(&state);
        let mut guard = store.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.retain(|_, at| at.elapsed() < PASSED_TTL);
        guard.insert(fingerprint, std::time::Instant::now());
    }
    if let Some(target) = body.target.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        let target_url = url::Url::parse(target)
            .map_err(|e| invalid("target", "network.target_invalid", format!("not an address: {e}")))?;
        let policy = state.datasources.policy(&state).await?;
        let client = crate::http::client_proxied(
            crate::http::HttpOptions {
                timeout: std::time::Duration::from_secs(c.timeout.max(5) * 2),
                extra_root_pem: None,
                skip_tls_verify: false,
                policy,
            },
            None,
            proxy.clone(),
        )
        .map_err(|e| ApiError::internal("network test", e))?;
        let begun = std::time::Instant::now();
        let answer = client.send_once(Method::GET, target_url.clone(), Default::default(), None).await;
        let detail = target_url.host_str().map(String::from);
        match answer {
            Ok(response) => {
                let reached = format!("{} {}", detail.unwrap_or_default(), response.status().as_u16());
                result.steps.push(step("request", true, begun.elapsed(), Some(reached)));
            }
            Err(e) => {
                result.steps.push(step("request", false, begun.elapsed(), detail));
                let d = e.detail();
                result.reason = Some(d.reason.to_string());
                result.message = Some(d.message);
                return Ok(Json(result));
            }
        }
    }
    result.ok = true;
    Ok(Json(result))
}

/// Refuses a save whose connection values changed without a passed test of exactly them.
fn require_test(state: &AppState, c: &Checked, stored_password: bool, before: Option<&Profile>) -> ApiResult<()> {
    if c.mode == Mode::Direct || (c.mode == Mode::Manual && c.proxy_url.is_empty()) {
        return Ok(());
    }
    let mark = password_mark(c, stored_password);
    let fingerprint = connection_fingerprint(c, &mark);
    if let Some(before) = before {
        let unchanged = Checked {
            name: String::new(),
            description: String::new(),
            mode: before.mode,
            proxy_url: before.proxy_url.clone(),
            resolve_by_proxy: before.resolve_by_proxy,
            no_proxy: Vec::new(),
            username: before.username.clone(),
            password: None,
            clear_password: false,
            ca_pem: before.ca_pem.clone(),
            pin: before.proxy_pin_sha256.clone(),
            timeout: before.connect_timeout_secs,
        };
        let before_mark = if before.has_password { "stored" } else { "none" };
        if connection_fingerprint(&unchanged, before_mark) == fingerprint {
            return Ok(());
        }
    }
    let store = passed(state);
    let guard = store.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if guard.get(&fingerprint).is_some_and(|at| at.elapsed() < PASSED_TTL) {
        return Ok(());
    }
    Err(ApiError::new(StatusCode::CONFLICT, "conflict", "test the connection with these values before saving")
        .because("network.test_required"))
}

/// The audit summary of a profile: never a password, the proxy by scheme, host and port only.
fn summary(id: &str, c: &Checked, extra: Value) -> Value {
    let mut s = json!({
        "profileId": id,
        "name": c.name,
        "mode": c.mode,
        "proxy": c.proxy_url,
        "resolveByProxy": c.resolve_by_proxy,
        "connectTimeoutSecs": c.timeout,
        "pinned": !c.pin.is_empty(),
        "extraCertificates": !c.ca_pem.is_empty(),
    });
    if let (Value::Object(s), Value::Object(extra)) = (&mut s, extra) {
        s.extend(extra);
    }
    s
}

async fn audit(
    conn: &mut sqlx::AnyConnection,
    user: &SessionUser,
    info: &RequestInfo,
    action: &'static str,
    id: &str,
    summary: Value,
    now: i64,
) -> ApiResult<()> {
    let event = crate::audit::AuditEvent {
        org_id: None,
        actor_user_id: Some(&user.id),
        actor_address: Some(info.client_ip.to_string()),
        action,
        resource_type: Some("network_profile"),
        resource_id: Some(id),
        summary,
        at_ms: now,
    };
    crate::audit::record(conn, &event).await?;
    Ok(())
}

fn profile_of<'a>(snap: &'a network::Snapshot, id: &str) -> ApiResult<&'a Profile> {
    snap.profiles.get(id).ok_or_else(ApiError::not_found)
}

fn locked(p: &Profile) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "conflict", format!("the profile {} is set outside the UI", p.id))
        .because("network.profile_locked")
        .param("by", p.locked_by.clone().unwrap_or_default())
}

async fn view_of(state: &AppState, id: &str) -> ApiResult<ProfileView> {
    network::changed(state);
    let snap = network::snapshot(state).await?;
    let mut used = usage(state, &snap).await?;
    let p = profile_of(&snap, id)?;
    Ok(ProfileView { host: p.host(), usage: used.remove(id).unwrap_or_default(), profile: p.clone() })
}

async fn create(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(body): JsonBody<ProfileBody>,
) -> ApiResult<(StatusCode, Json<ProfileView>)> {
    let c = check(&state, &body, false).await?;
    require_test(&state, &c, false, None)?;
    let snap = network::snapshot(&state).await?;
    if snap.profiles.values().any(|p| crate::collation::compare(&p.name, &c.name).is_eq()) {
        return Err(name_taken());
    }
    let id = uuid::Uuid::now_v7().to_string();
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query(
        "INSERT INTO network_profiles (id, name, description, mode, proxy_url, resolve_by_proxy, no_proxy, username, \
         ca_pem, proxy_pin_sha256, connect_timeout_secs, shared, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'server', $12, $12)",
    )
    .bind(&id)
    .bind(&c.name)
    .bind(&c.description)
    .bind(c.mode.as_str())
    .bind(&c.proxy_url)
    .bind(i64::from(c.resolve_by_proxy))
    .bind(serde_json::to_string(&c.no_proxy).unwrap_or_else(|_| "[]".into()))
    .bind(&c.username)
    .bind(&c.ca_pem)
    .bind(&c.pin)
    .bind(i64::try_from(c.timeout).unwrap_or(10))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if let Some(p) = &c.password {
        outbound::store_password(&mut tx, &state.secrets, &id, Some((c.proxy_url.as_str(), p.as_str()))).await?;
    }
    audit(&mut tx, &user, &info, "network.profile.created", &id, summary(&id, &c, json!({})), now).await?;
    if c.resolve_by_proxy {
        let s = json!({ "profileId": id, "resolveByProxy": true });
        audit(&mut tx, &user, &info, "network.profile.resolve_by_proxy", &id, s, now).await?;
    }
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(view_of(&state, &id).await?)))
}

fn name_taken() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "conflict", "a profile with this name exists")
        .with_field("name")
        .because("network.profile_name_taken")
}

async fn update(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<ProfileBody>,
) -> ApiResult<Json<ProfileView>> {
    let snap = network::snapshot(&state).await?;
    let before = profile_of(&snap, &id)?.clone();
    if id == DIRECT {
        return Err(ApiError::new(StatusCode::CONFLICT, "conflict", "the profile direct is built in")
            .because("network.profile_builtin"));
    }
    if before.locked || before.origin == Origin::File {
        return Err(locked(&before));
    }
    let standard = id == STANDARD;
    let c = check(&state, &body, standard).await?;
    if snap.profiles.values().any(|p| p.id != id && crate::collation::compare(&p.name, &c.name).is_eq()) {
        return Err(name_taken());
    }
    let stored = outbound::load_password(&state.db, &state.secrets, &id, &c.proxy_url).await?.is_some();
    require_test(&state, &c, stored, Some(&before))?;
    let now = state.clock.now_ms().max(before.updated_at + 1);
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query(
        "UPDATE network_profiles SET name = $1, description = $2, mode = $3, proxy_url = $4, resolve_by_proxy = $5, \
         no_proxy = $6, username = $7, ca_pem = $8, proxy_pin_sha256 = $9, connect_timeout_secs = $10, \
         updated_at = $11 WHERE id = $12",
    )
    .bind(&c.name)
    .bind(&c.description)
    .bind(c.mode.as_str())
    .bind(&c.proxy_url)
    .bind(i64::from(c.resolve_by_proxy))
    .bind(serde_json::to_string(&c.no_proxy).unwrap_or_else(|_| "[]".into()))
    .bind(&c.username)
    .bind(&c.ca_pem)
    .bind(&c.pin)
    .bind(i64::try_from(c.timeout).unwrap_or(10))
    .bind(now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    if standard {
        // "Standard" keeps the settings of the proxy of earlier versions.
        let values = [
            (outbound::URL_KEY, json!(if c.mode == Mode::Manual { c.proxy_url.clone() } else { String::new() })),
            (outbound::NO_PROXY_KEY, json!(c.no_proxy)),
            (outbound::USERNAME_KEY, json!(c.username)),
        ];
        for (key, value) in values {
            let current = crate::settings::effective(&state, key).await?;
            if current.value == value {
                continue;
            }
            crate::settings::store(&mut tx, None, key, &value, current.version, &user.id, now)
                .await?
                .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "conflict", "the profile changed meanwhile"))?;
        }
    }
    match (&c.password, c.clear_password) {
        (Some(p), _) => {
            outbound::store_password(&mut tx, &state.secrets, &id, Some((c.proxy_url.as_str(), p.as_str()))).await?;
        }
        (None, true) => outbound::store_password(&mut tx, &state.secrets, &id, None).await?,
        (None, false) => {}
    }
    let extra = json!({ "passwordChanged": c.password.is_some() || c.clear_password });
    audit(&mut tx, &user, &info, "network.profile.updated", &id, summary(&id, &c, extra), now).await?;
    if c.resolve_by_proxy != before.resolve_by_proxy {
        let s = json!({ "profileId": id, "resolveByProxy": c.resolve_by_proxy });
        audit(&mut tx, &user, &info, "network.profile.resolve_by_proxy", &id, s, now).await?;
    }
    crate::db::commit(tx).await?;
    if standard {
        crate::settings::cache(&state).invalidate(None);
    }
    Ok(Json(view_of(&state, &id).await?))
}

async fn delete(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let snap = network::snapshot(&state).await?;
    let p = profile_of(&snap, &id)?.clone();
    if id == DIRECT || id == STANDARD {
        return Err(ApiError::new(StatusCode::CONFLICT, "conflict", "the built-in profiles stay")
            .because("network.profile_builtin"));
    }
    if p.locked || p.origin == Origin::File {
        return Err(locked(&p));
    }
    let used = usage(&state, &snap).await?.remove(&id).unwrap_or_default();
    if used.in_use() {
        return Err(ApiError::new(StatusCode::CONFLICT, "conflict", "the profile is in use")
            .because("network.profile_in_use")
            .param("routes", used.routes.join(", "))
            .param("datasources", used.datasources)
            .param("contactPoints", used.contact_points));
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query("DELETE FROM network_profile_orgs WHERE profile_id = $1").bind(&id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM network_profiles WHERE id = $1").bind(&id).execute(&mut *tx).await?;
    outbound::store_password(&mut tx, &state.secrets, &id, None).await?;
    let s = json!({ "profileId": id, "name": p.name });
    audit(&mut tx, &user, &info, "network.profile.deleted", &id, s, now).await?;
    crate::db::commit(tx).await?;
    network::changed(&state);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, ts(rename = "NetworkReleaseBody"))]
pub struct ReleaseBody {
    shared: Shared,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    orgs: Option<Vec<String>>,
}

async fn release(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<ReleaseBody>,
) -> ApiResult<Json<ProfileView>> {
    let snap = network::snapshot(&state).await?;
    let p = profile_of(&snap, &id)?.clone();
    if id == DIRECT {
        return Err(ApiError::new(StatusCode::CONFLICT, "conflict", "the profile direct is open to everyone")
            .because("network.profile_builtin"));
    }
    if p.locked || p.origin == Origin::File {
        return Err(locked(&p));
    }
    let mut orgs: Vec<String> = body.orgs.unwrap_or_default();
    orgs.sort();
    orgs.dedup();
    if body.shared != Shared::Some {
        orgs.clear();
    } else if orgs.is_empty() {
        return Err(invalid("orgs", "network.orgs_missing", "name the organizations"));
    }
    let known: Vec<(String,)> = sqlx::query_as("SELECT id FROM orgs").fetch_all(&state.db).await?;
    if let Some(unknown) = orgs.iter().find(|o| !known.iter().any(|(k,)| k == *o)) {
        return Err(invalid("orgs", "network.org_unknown", format!("{unknown} is not an organization")));
    }
    let now = state.clock.now_ms().max(p.updated_at + 1);
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query("UPDATE network_profiles SET shared = $1, updated_at = $2 WHERE id = $3")
        .bind(body.shared.as_str())
        .bind(now)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM network_profile_orgs WHERE profile_id = $1").bind(&id).execute(&mut *tx).await?;
    for org in &orgs {
        sqlx::query("INSERT INTO network_profile_orgs (profile_id, org_id) VALUES ($1, $2)")
            .bind(&id)
            .bind(org)
            .execute(&mut *tx)
            .await?;
    }
    let s = json!({ "profileId": id, "shared": body.shared, "orgs": orgs, "before": { "shared": p.shared, "orgs": p.orgs } });
    audit(&mut tx, &user, &info, "network.profile.released", &id, s, now).await?;
    crate::db::commit(tx).await?;
    Ok(Json(view_of(&state, &id).await?))
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, ts(rename = "NetworkRouteBody"))]
pub struct RouteBody {
    profile: String,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkRouteChange"))]
pub struct RouteChange {
    pub route: network::Route,
    /// The profile before, and whether the route had its own (for undo).
    pub previous_profile: String,
    pub previous_stored: bool,
}

async fn change_route(
    state: &AppState,
    user: &SessionUser,
    info: &RequestInfo,
    key: &str,
    profile: Option<&str>,
) -> ApiResult<RouteChange> {
    if !network::is_route_key(key) {
        return Err(ApiError::not_found());
    }
    let snap = network::snapshot(state).await?;
    let before = snap.route(key);
    if before.locked {
        return Err(ApiError::new(StatusCode::CONFLICT, "conflict", format!("the route {key} is set outside the UI"))
            .because("network.route_locked")
            .param("by", before.locked_by.clone().unwrap_or_default()));
    }
    if let Some(p) = profile
        && !snap.profiles.contains_key(p)
    {
        return Err(invalid("profile", "network.profile_unknown", format!("there is no profile {p}")));
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query("DELETE FROM network_routes WHERE route = $1").bind(key).execute(&mut *tx).await?;
    if let Some(p) = profile {
        sqlx::query("INSERT INTO network_routes (route, profile_id, updated_at) VALUES ($1, $2, $3)")
            .bind(key)
            .bind(p)
            .bind(now)
            .execute(&mut *tx)
            .await?;
    }
    let event = crate::audit::AuditEvent {
        org_id: None,
        actor_user_id: Some(&user.id),
        actor_address: Some(info.client_ip.to_string()),
        action: "network.route.changed",
        resource_type: Some("network_route"),
        resource_id: Some(key),
        summary: json!({ "route": key, "from": before.profile, "to": profile }),
        at_ms: now,
    };
    crate::audit::record(&mut tx, &event).await?;
    crate::db::commit(tx).await?;
    network::changed(state);
    let snap = network::snapshot(state).await?;
    Ok(RouteChange {
        route: snap.route(key),
        previous_profile: before.profile,
        previous_stored: before.origin == Origin::Stored,
    })
}

async fn set_route(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(key): Path<String>,
    JsonBody(body): JsonBody<RouteBody>,
) -> ApiResult<Json<RouteChange>> {
    Ok(Json(change_route(&state, &user, &info, &key, Some(&body.profile)).await?))
}

async fn reset_route(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    Path(key): Path<String>,
) -> ApiResult<Json<RouteChange>> {
    Ok(Json(change_route(&state, &user, &info, &key, None).await?))
}

/// A profile as an organization sees it.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "OrgNetworkProfile"))]
pub struct OrgProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub mode: Mode,
    /// The proxy's host and port; empty without a proxy.
    pub host: String,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "OrgNetworkProfiles"))]
pub struct OrgProfiles {
    pub profiles: Vec<OrgProfile>,
    /// The profile of alerting, which contact points without their own take (its name only).
    pub alerting_default: String,
    /// The kinds of data sources that can go through a profile.
    pub source_kinds: Vec<String>,
}

async fn org_profiles(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
) -> ApiResult<Json<OrgProfiles>> {
    let snap = network::snapshot(&state).await?;
    let profiles: Vec<OrgProfile> = snap
        .profiles
        .values()
        .filter(|p| p.shared_with(&ctx.org_id))
        .map(|p| OrgProfile {
            id: p.id.clone(),
            name: p.name.clone(),
            description: p.description.clone(),
            mode: p.mode,
            host: p.host(),
        })
        .collect();
    let alerting = snap.route("alerting").profile;
    let alerting_default = snap.profiles.get(&alerting).map(|p| p.name.clone()).unwrap_or(alerting);
    Ok(Json(OrgProfiles {
        profiles,
        alerting_default,
        source_kinds: crate::datasources::NETWORK_PROFILE_KINDS.iter().map(|k| k.to_string()).collect(),
    }))
}
