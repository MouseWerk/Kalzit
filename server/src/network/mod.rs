//! Outbound network profiles (board Network086, approved 2026-12-08; docs/guide/administration.md,
//! "Outbound connections"): named ways out of the server, chosen per Kalzit service and per data
//! source and contact point.
//!
//! A profile is "Direkt" (no proxy), "System" (the proxy the service's environment names,
//! `system`) or "Manuell" (one HTTP, HTTPS or SOCKS5 proxy with exceptions, sign-in, extra root
//! certificates, a pin of the proxy's certificate and a connect timeout). Two profiles always
//! exist: `direct` and `standard`; "Standard" carries the single outbound proxy of earlier
//! versions (the settings `network.proxy_url`, `network.no_proxy`, `network.proxy_username` and
//! the password stored for them), so an update changes no way out.
//!
//! Profiles are server-wide; server administrators share them with all or some organizations,
//! whose editors then pick them for data sources and contact points without seeing secrets.
//! Profiles and routes from `kalzit.toml` (`[[network.profile]]`, `[network.routes]`) and from
//! `KALZIT_NETWORK_ROUTE_<KEY>` win over stored ones and are shown locked.
//!
//! Every request keeps the target checks of `http`: a profile never widens what Kalzit may reach.

pub mod bridge;
pub mod system;
pub mod trust;
pub mod tunnel;

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, LazyLock, Mutex, Weak};

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::app::AppState;
use crate::config::Config;
use crate::error::{ApiError, ApiResult};
use crate::outbound::{OutboundProxy, OwnAddresses, ProfileExtras};

/// The built-in profile without a proxy.
pub const DIRECT: &str = "direct";
/// The built-in profile of Kalzit's own services, with the proxy of earlier versions.
pub const STANDARD: &str = "standard";

/// Connect timeouts a profile may set, in seconds (D17).
pub const TIMEOUT_RANGE: std::ops::RangeInclusive<u64> = 1..=60;

/// How a profile leaves the server.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
#[cfg_attr(test, ts(rename = "NetworkMode"))]
pub enum Mode {
    Direct,
    System,
    Manual,
}

impl Mode {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "direct" => Some(Self::Direct),
            "system" => Some(Self::System),
            "manual" => Some(Self::Manual),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::System => "system",
            Self::Manual => "manual",
        }
    }
}

/// Who may pick a profile besides the server's own services.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
#[cfg_attr(test, ts(rename = "NetworkShared"))]
pub enum Shared {
    /// Only server administrators, for Kalzit's services.
    Server,
    /// Every organization.
    All,
    /// The organizations in `orgs`.
    Some,
}

impl Shared {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "server" => Some(Self::Server),
            "all" => Some(Self::All),
            "some" => Some(Self::Some),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Server => "server",
            Self::All => "all",
            Self::Some => "some",
        }
    }
}

/// Where a profile or route comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
#[cfg_attr(test, ts(rename = "NetworkOrigin"))]
pub enum Origin {
    /// `direct` and `standard`.
    Builtin,
    /// Made in the UI or the API.
    Stored,
    /// `kalzit.toml`.
    File,
    /// An environment variable.
    Env,
    /// The default of a service.
    Default,
}

/// A profile as it is in force.
#[derive(Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkProfile"))]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub mode: Mode,
    /// The proxy address (Manuell), scheme, host and port only.
    pub proxy_url: String,
    pub resolve_by_proxy: bool,
    pub no_proxy: Vec<String>,
    pub username: String,
    /// A password is stored for the current proxy address; the password itself never leaves.
    pub has_password: bool,
    /// A password is stored, but for another proxy address, so it is not sent.
    pub password_stale: bool,
    pub ca_pem: String,
    pub proxy_pin_sha256: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub connect_timeout_secs: u64,
    pub shared: Shared,
    /// Organization ids (`shared` = some).
    pub orgs: Vec<String>,
    pub origin: Origin,
    /// Set in `kalzit.toml` or the environment: not changeable here.
    pub locked: bool,
    /// What locks it, for the UI (`kalzit.toml`, `KALZIT_SETTING_NETWORK_PROXY_URL`).
    pub locked_by: Option<String>,
    /// Why a profile from the file cannot be used, if so.
    pub error: Option<String>,
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    file_password: Option<Zeroizing<String>>,
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub updated_at: i64,
}

impl std::fmt::Debug for Profile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Profile")
            .field("id", &self.id)
            .field("mode", &self.mode)
            .field("proxy_url", &self.proxy_url)
            .field("origin", &self.origin)
            .finish_non_exhaustive()
    }
}

impl Profile {
    /// Whether an organization may pick it.
    pub fn shared_with(&self, org_id: &str) -> bool {
        self.id == DIRECT
            || match self.shared {
                Shared::Server => false,
                Shared::All => true,
                Shared::Some => self.orgs.iter().any(|o| o == org_id),
            }
    }

    /// The proxy host the UI shows next to the name; empty without a proxy.
    pub fn host(&self) -> String {
        url::Url::parse(&self.proxy_url)
            .ok()
            .and_then(|u| Some(format!("{}:{}", u.host_str()?, u.port_or_known_default()?)))
            .unwrap_or_default()
    }
}

/// A Kalzit service that goes out to other systems, with its default profile.
#[derive(Clone, Copy, Debug)]
pub struct Service {
    pub key: &'static str,
    pub default: &'static str,
}

/// Every service a route names, with the default of D6. Mail and LDAP are not here: they speak
/// their own protocols and always go out directly (D18).
pub const SERVICES: &[Service] = &[
    Service { key: "catalog", default: STANDARD },
    Service { key: "updates", default: STANDARD },
    Service { key: "acme", default: STANDARD },
    Service { key: "ai", default: STANDARD },
    Service { key: "alerting", default: STANDARD },
    Service { key: "map", default: STANDARD },
    Service { key: "backups", default: STANDARD },
    Service { key: "oidc", default: DIRECT },
];

/// Whether `key` names a route: a service, or an AI provider (`ai:<provider id>`).
pub fn is_route_key(key: &str) -> bool {
    SERVICES.iter().any(|s| s.key == key)
        || key
            .strip_prefix("ai:")
            .is_some_and(|id| !id.is_empty() && id.len() <= 200 && !id.contains(char::is_whitespace))
}

/// A route as it is in force.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "NetworkRoute"))]
pub struct Route {
    pub route: String,
    pub profile: String,
    pub origin: Origin,
    pub locked: bool,
    /// Who sets it when locked (`kalzit.toml`, `KALZIT_NETWORK_ROUTE_AI`).
    pub locked_by: Option<String>,
}

/// Profiles and routes, read at most every few seconds; a change here drops it at once, other
/// servers of a cluster see it within `TTL`.
pub struct Snapshot {
    /// The settings "Standard" and the catalog read, as they were when it was loaded: a change to
    /// them (through the settings API) loads it anew at once.
    stamp: String,
    pub profiles: BTreeMap<String, Profile>,
    /// Stored, file and environment routes; services without one take their default.
    pub routes: BTreeMap<String, Route>,
    /// `plugins.catalog_use_proxy` was turned off before profiles existed: the catalog goes out
    /// directly unless a route says otherwise.
    catalog_direct: bool,
    at_ms: i64,
    generation: u64,
    /// The proxies built from the profiles, so every client of a profile shares one bridge.
    built: Mutex<HashMap<String, Arc<OutboundProxy>>>,
}

impl Snapshot {
    /// The route in force for `key`: its own, an AI provider's falls back to `ai`, then the
    /// service's default.
    pub fn route(&self, key: &str) -> Route {
        if let Some(route) = self.routes.get(key) {
            return route.clone();
        }
        if key.starts_with("ai:") {
            let mut ai = self.route("ai");
            ai.route = key.to_string();
            ai.origin = Origin::Default;
            ai.locked = false;
            ai.locked_by = None;
            return ai;
        }
        let default = if key == "catalog" && self.catalog_direct {
            DIRECT
        } else {
            SERVICES.iter().find(|s| s.key == key).map_or(DIRECT, |s| s.default)
        };
        Route {
            route: key.to_string(),
            profile: default.to_string(),
            origin: Origin::Default,
            locked: false,
            locked_by: None,
        }
    }

    /// Every service route, then the stored AI provider routes.
    pub fn all_routes(&self) -> Vec<Route> {
        let mut out: Vec<Route> = SERVICES.iter().map(|s| self.route(s.key)).collect();
        out.extend(self.routes.values().filter(|r| r.route.starts_with("ai:")).cloned());
        out
    }
}

const TTL_MS: i64 = 5_000;

#[derive(Default)]
struct Cache {
    generation: u64,
    snapshot: Option<Arc<Snapshot>>,
}

/// One cache per `AppState`, found through its configuration `Arc`, as `settings::cache`.
type CacheEntry = (Weak<Config>, Arc<Mutex<Cache>>);
static CACHES: LazyLock<Mutex<Vec<CacheEntry>>> = LazyLock::new(Mutex::default);

fn cache(state: &AppState) -> Arc<Mutex<Cache>> {
    let mut caches = CACHES.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    caches.retain(|(config, _)| config.strong_count() > 0);
    let key = Arc::downgrade(&state.config);
    if let Some((_, cache)) = caches.iter().find(|(config, _)| config.ptr_eq(&key)) {
        return cache.clone();
    }
    let cache = Arc::new(Mutex::new(Cache::default()));
    caches.push((key, cache.clone()));
    cache
}

/// Drops the snapshot after a change, so the next request reads the new state.
pub fn changed(state: &AppState) {
    let cache = cache(state);
    let mut guard = cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    guard.generation += 1;
    guard.snapshot = None;
}

/// The settings a snapshot depends on, from the settings cache.
async fn settings_stamp(state: &AppState) -> ApiResult<String> {
    let mut stamp = String::new();
    for key in [
        crate::outbound::URL_KEY,
        crate::outbound::NO_PROXY_KEY,
        crate::outbound::USERNAME_KEY,
        "plugins.catalog_use_proxy",
    ] {
        stamp.push_str(&crate::settings::get(state, key).await?.to_string());
        stamp.push(' ');
    }
    Ok(stamp)
}

/// The profiles and routes in force.
pub async fn snapshot(state: &AppState) -> ApiResult<Arc<Snapshot>> {
    let cache = cache(state);
    let now = state.clock.now_ms();
    let stamp = settings_stamp(state).await?;
    let generation = {
        let guard = cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(snap) = guard
            .snapshot
            .as_ref()
            .filter(|s| now - s.at_ms < TTL_MS && s.generation == guard.generation && s.stamp == stamp)
        {
            return Ok(snap.clone());
        }
        guard.generation
    };
    let snap = Arc::new(load(state, now, generation, stamp).await?);
    let mut guard = cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if guard.generation == generation {
        guard.snapshot = Some(snap.clone());
    }
    Ok(snap)
}

#[derive(sqlx::FromRow)]
struct ProfileRow {
    id: String,
    name: String,
    description: String,
    mode: String,
    proxy_url: String,
    resolve_by_proxy: i64,
    no_proxy: String,
    username: String,
    ca_pem: String,
    proxy_pin_sha256: String,
    connect_timeout_secs: i64,
    shared: String,
    updated_at: i64,
}

async fn load(state: &AppState, now: i64, generation: u64, stamp: String) -> ApiResult<Snapshot> {
    let rows: Vec<ProfileRow> = sqlx::query_as(
        "SELECT id, name, description, mode, proxy_url, resolve_by_proxy, no_proxy, username, ca_pem, \
         proxy_pin_sha256, connect_timeout_secs, shared, updated_at FROM network_profiles",
    )
    .fetch_all(&state.db)
    .await?;
    let shares: Vec<(String, String)> =
        sqlx::query_as("SELECT profile_id, org_id FROM network_profile_orgs").fetch_all(&state.db).await?;
    let mut profiles = BTreeMap::new();
    for row in rows {
        let orgs: Vec<String> = shares.iter().filter(|(p, _)| *p == row.id).map(|(_, o)| o.clone()).collect();
        let builtin = row.id == DIRECT || row.id == STANDARD;
        let profile = Profile {
            mode: Mode::parse(&row.mode).unwrap_or(Mode::Direct),
            name: row.name,
            description: row.description,
            proxy_url: row.proxy_url,
            resolve_by_proxy: row.resolve_by_proxy != 0,
            no_proxy: serde_json::from_str(&row.no_proxy).unwrap_or_default(),
            username: row.username,
            has_password: false,
            password_stale: false,
            ca_pem: row.ca_pem,
            proxy_pin_sha256: row.proxy_pin_sha256,
            connect_timeout_secs: u64::try_from(row.connect_timeout_secs).unwrap_or(10),
            shared: Shared::parse(&row.shared).unwrap_or(Shared::Server),
            orgs,
            origin: if builtin { Origin::Builtin } else { Origin::Stored },
            locked: false,
            locked_by: None,
            error: None,
            file_password: None,
            updated_at: row.updated_at,
            id: row.id,
        };
        profiles.insert(profile.id.clone(), profile);
    }
    // The two built-in profiles exist even before their rows (a database the migration filled
    // differently is still served).
    profiles.entry(DIRECT.to_string()).or_insert_with(|| builtin_profile(DIRECT, "Direkt", Mode::Direct));
    profiles.entry(STANDARD.to_string()).or_insert_with(|| builtin_profile(STANDARD, "Standard", Mode::Manual));
    if let Some(direct) = profiles.get_mut(DIRECT) {
        // Fixed: no proxy, open to every organization.
        direct.mode = Mode::Direct;
        direct.proxy_url.clear();
        direct.shared = Shared::All;
        direct.locked = true;
    }
    standard_from_settings(state, profiles.get_mut(STANDARD).expect("inserted above")).await?;
    file_profiles(state, &mut profiles).await?;
    for profile in profiles.values_mut().filter(|p| p.mode == Mode::Manual && p.file_password.is_none()) {
        if let Some((url, _)) = crate::outbound::stored_password(&state.db, &state.secrets, &profile.id).await? {
            profile.has_password = url == profile.proxy_url;
            profile.password_stale = !profile.has_password;
        }
    }
    let mut routes = BTreeMap::new();
    let stored: Vec<(String, String)> =
        sqlx::query_as("SELECT route, profile_id FROM network_routes").fetch_all(&state.db).await?;
    for (route, profile) in stored {
        routes.insert(route.clone(), Route { route, profile, origin: Origin::Stored, locked: false, locked_by: None });
    }
    for (key, profile) in &state.config.network.routes {
        let env = state.config.env_keys.contains(&format!("network.routes.{key}"));
        let locked_by = if env {
            format!("KALZIT_NETWORK_ROUTE_{}", key.to_ascii_uppercase().replace(':', "__"))
        } else {
            "kalzit.toml".to_string()
        };
        routes.insert(
            key.clone(),
            Route {
                route: key.clone(),
                profile: profile.clone(),
                origin: if env { Origin::Env } else { Origin::File },
                locked: true,
                locked_by: Some(locked_by),
            },
        );
    }
    let catalog_direct = !crate::settings::get(state, "plugins.catalog_use_proxy").await?.as_bool().unwrap_or(true);
    Ok(Snapshot { stamp, profiles, routes, catalog_direct, at_ms: now, generation, built: Mutex::new(HashMap::new()) })
}

fn builtin_profile(id: &str, name: &str, mode: Mode) -> Profile {
    Profile {
        id: id.to_string(),
        name: name.to_string(),
        description: String::new(),
        mode,
        proxy_url: String::new(),
        resolve_by_proxy: false,
        no_proxy: Vec::new(),
        username: String::new(),
        has_password: false,
        password_stale: false,
        ca_pem: String::new(),
        proxy_pin_sha256: String::new(),
        connect_timeout_secs: 10,
        shared: if id == DIRECT { Shared::All } else { Shared::Server },
        orgs: Vec::new(),
        origin: Origin::Builtin,
        locked: false,
        locked_by: None,
        error: None,
        file_password: None,
        updated_at: 0,
    }
}

/// "Standard" keeps the proxy of earlier versions in its settings, so `KALZIT_SETTING_NETWORK_PROXY_*`
/// and `kalzit.toml` still set it, and lock it.
async fn standard_from_settings(state: &AppState, standard: &mut Profile) -> ApiResult<()> {
    let url = crate::settings::effective(state, crate::outbound::URL_KEY).await?;
    let no_proxy = crate::settings::effective(state, crate::outbound::NO_PROXY_KEY).await?;
    let username = crate::settings::effective(state, crate::outbound::USERNAME_KEY).await?;
    standard.proxy_url = url.value.as_str().unwrap_or_default().to_string();
    standard.no_proxy = no_proxy
        .value
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default();
    standard.username = username.value.as_str().unwrap_or_default().to_string();
    let lock = [
        (crate::outbound::URL_KEY, &url),
        (crate::outbound::NO_PROXY_KEY, &no_proxy),
        (crate::outbound::USERNAME_KEY, &username),
    ]
    .into_iter()
    .find_map(|(key, e)| match e.source {
        crate::settings::Source::Env => Some(format!("KALZIT_SETTING_{}", key.to_ascii_uppercase().replace('.', "_"))),
        crate::settings::Source::File => Some("kalzit.toml".to_string()),
        _ => None,
    });
    if let Some(by) = lock {
        standard.locked = true;
        standard.locked_by = Some(by);
        standard.mode = Mode::Manual;
    }
    Ok(())
}

/// The profiles of `kalzit.toml`, which win over stored ones of the same id.
async fn file_profiles(state: &AppState, profiles: &mut BTreeMap<String, Profile>) -> ApiResult<()> {
    if state.config.network.profile.is_empty() {
        return Ok(());
    }
    let orgs: Vec<(String, String)> = sqlx::query_as("SELECT id, name FROM orgs").fetch_all(&state.db).await?;
    for file in &state.config.network.profile {
        let mut profile =
            builtin_profile(&file.id, if file.name.is_empty() { &file.id } else { &file.name }, Mode::Direct);
        profile.origin = Origin::File;
        profile.locked = true;
        profile.locked_by = Some("kalzit.toml".to_string());
        profile.description = file.description.clone();
        profile.resolve_by_proxy = file.resolve_by_proxy;
        profile.no_proxy = file.no_proxy.clone();
        profile.username = file.username.clone();
        profile.proxy_pin_sha256 = file.proxy_pin_sha256.clone();
        profile.shared = Shared::Server;
        for org in &file.orgs {
            if org == "*" {
                profile.shared = Shared::All;
            } else if let Some((id, _)) = orgs.iter().find(|(id, name)| id == org || name == org) {
                profile.shared = if profile.shared == Shared::All { Shared::All } else { Shared::Some };
                profile.orgs.push(id.clone());
            }
        }
        match file_details_cached(state, file) {
            Ok((mode, url, ca, timeout, password)) => {
                profile.mode = mode;
                profile.proxy_url = url;
                profile.ca_pem = ca;
                profile.connect_timeout_secs = timeout;
                profile.has_password = password.is_some();
                profile.file_password = password;
            }
            Err(e) => profile.error = Some(e),
        }
        profiles.insert(profile.id.clone(), profile);
    }
    Ok(())
}

type FileDetails = (Mode, String, String, u64, Option<Zeroizing<String>>);

/// What `file_details` found for a profile of `kalzit.toml`, kept while its inputs stay the same:
/// the snapshot is read every few seconds, but the password and certificate files are read, and a
/// broken profile is logged, only when the profile, a file's size or time, or the password
/// variable changed.
struct FileSeen {
    stamp: String,
    result: Result<FileDetails, String>,
}

static FILE_SEEN: LazyLock<Mutex<HashMap<String, FileSeen>>> = LazyLock::new(Mutex::default);

/// What decides whether a file profile must be read again; no secret, only a hash of the variable.
fn file_stamp(file: &crate::config::NetworkProfileConfig) -> String {
    let meta = |path: &std::path::Path| match std::fs::metadata(path) {
        Ok(m) => format!("{}:{:?}", m.len(), m.modified().ok()),
        Err(e) => format!("missing:{}", e.kind()),
    };
    let mut stamp = format!("{file:?}");
    for path in file.ca_files.iter().chain(file.password_file.iter()) {
        stamp.push(' ');
        stamp.push_str(&meta(path));
    }
    if !file.password_env.is_empty() {
        let value = Zeroizing::new(std::env::var(&file.password_env).unwrap_or_default());
        stamp.push(' ');
        stamp.push_str(&tunnel::hex_lower(&tunnel::sha256(value.as_bytes())));
    }
    stamp
}

fn file_details_cached(state: &AppState, file: &crate::config::NetworkProfileConfig) -> Result<FileDetails, String> {
    let key = format!("{:p} {}", Arc::as_ptr(&state.config), file.id);
    let stamp = file_stamp(file);
    let mut seen = FILE_SEEN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(found) = seen.get(&key).filter(|f| f.stamp == stamp) {
        return found.result.clone();
    }
    let result = file_details(file);
    if let Err(e) = &result {
        tracing::error!("network profile {} in kalzit.toml cannot be used: {e}", file.id);
    }
    seen.insert(key, FileSeen { stamp, result: result.clone() });
    result
}

fn file_details(file: &crate::config::NetworkProfileConfig) -> Result<FileDetails, String> {
    if file.id == DIRECT {
        return Err("the profile direct is built in".into());
    }
    let mode = Mode::parse(if file.mode.is_empty() { "manual" } else { &file.mode })
        .ok_or_else(|| format!("mode {} is not direct, system or manual", file.mode))?;
    if mode == Mode::Manual && file.proxy.is_empty() {
        return Err("a manual profile names its proxy".into());
    }
    crate::outbound::check_url(&file.proxy)?;
    for entry in &file.no_proxy {
        crate::outbound::check_bypass(entry)?;
    }
    if !file.proxy_pin_sha256.is_empty() && tunnel::parse_pin(&file.proxy_pin_sha256).is_none() {
        return Err("proxy_pin_sha256 is not a SHA-256 in hex".into());
    }
    let mut ca = String::new();
    for path in &file.ca_files {
        let text = std::fs::read_to_string(path).map_err(|e| format!("reading {}: {e}", path.display()))?;
        ca.push_str(text.trim());
        ca.push('\n');
    }
    if !ca.is_empty() {
        reqwest::Certificate::from_pem_bundle(ca.as_bytes()).map_err(|e| format!("ca_files: not valid PEM: {e}"))?;
    }
    let timeout = parse_timeout(&file.connect_timeout)?;
    let password = if !file.password_env.is_empty() {
        Some(Zeroizing::new(
            std::env::var(&file.password_env).map_err(|_| format!("{} is not set", file.password_env))?,
        ))
    } else if let Some(path) = &file.password_file {
        let text = std::fs::read_to_string(path).map_err(|e| format!("reading {}: {e}", path.display()))?;
        Some(Zeroizing::new(text.trim_end_matches(['\r', '\n']).to_string()))
    } else {
        None
    };
    Ok((mode, file.proxy.clone(), ca, timeout, password))
}

/// `"10s"`, `"10"` or empty (10); 1 to 60 seconds.
fn parse_timeout(text: &str) -> Result<u64, String> {
    let t = text.trim();
    if t.is_empty() {
        return Ok(10);
    }
    let secs: u64 =
        t.strip_suffix('s').unwrap_or(t).trim().parse().map_err(|_| format!("connect_timeout {t} is not seconds"))?;
    if !TIMEOUT_RANGE.contains(&secs) {
        return Err(format!("connect_timeout is 1 to 60 seconds, not {secs}"));
    }
    Ok(secs)
}

fn unavailable(profile: &str, message: impl std::fmt::Display) -> ApiError {
    tracing::error!(target: "kalzit::net", "profile {profile} cannot be used: {message}");
    ApiError::new(
        StatusCode::BAD_GATEWAY,
        "network_profile_unavailable",
        format!("the network profile {profile} cannot be used: {message}"),
    )
}

/// The proxy of a profile; `None` for direct ways out. A profile that cannot be used (an unknown
/// id, a proxy address of Kalzit itself, an error in the file) is an error, never a direct request.
pub async fn proxy_of(state: &AppState, snap: &Snapshot, profile_id: &str) -> ApiResult<Option<Arc<OutboundProxy>>> {
    if let Some(built) = snap.built.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(profile_id) {
        return Ok(Some(built.clone()));
    }
    let Some(profile) = snap.profiles.get(profile_id) else {
        return Err(unavailable(profile_id, "there is no such profile"));
    };
    if let Some(e) = &profile.error {
        return Err(unavailable(profile_id, e));
    }
    let (url, no_proxy, username, password, resolve_by_proxy) = match profile.mode {
        Mode::Direct => return Ok(None),
        Mode::Manual if profile.proxy_url.is_empty() => return Ok(None),
        Mode::Manual => {
            let username = Some(profile.username.clone()).filter(|u| !u.is_empty());
            let password = match (&profile.file_password, &username) {
                (Some(p), _) => Some(p.clone()),
                (None, Some(_)) => {
                    crate::outbound::load_password(&state.db, &state.secrets, &profile.id, &profile.proxy_url).await?
                }
                (None, None) => None,
            };
            (profile.proxy_url.clone(), profile.no_proxy.clone(), username, password, profile.resolve_by_proxy)
        }
        Mode::System => match system::detect().map_err(|e| unavailable(profile_id, e))? {
            None => return Ok(None),
            Some(found) => {
                let mut no_proxy = found.no_proxy;
                no_proxy.extend(profile.no_proxy.iter().cloned());
                (
                    found.url,
                    no_proxy,
                    found.username,
                    found.password,
                    found.resolve_by_proxy || profile.resolve_by_proxy,
                )
            }
        },
    };
    // A proxy stored before this check existed, or set through the environment, is refused too.
    crate::outbound::check_not_own_cached(&url, &OwnAddresses::of(&state.config))
        .await
        .map_err(|e| unavailable(profile_id, e))?;
    let pin = Some(profile.proxy_pin_sha256.as_str()).filter(|p| !p.is_empty()).and_then(tunnel::parse_pin);
    let proxy =
        OutboundProxy::new(&url, &no_proxy, username, password).map_err(|e| unavailable(profile_id, e))?.map(|p| {
            Arc::new(p.with_profile(ProfileExtras {
                profile: profile.id.clone(),
                resolve_by_proxy,
                ca_pem: Some(profile.ca_pem.clone()),
                pin_sha256: pin,
                connect_timeout: Some(std::time::Duration::from_secs(profile.connect_timeout_secs)),
            }))
        });
    if let Some(proxy) = &proxy {
        snap.built
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(profile_id.to_string(), proxy.clone());
    }
    Ok(proxy)
}

/// The proxy a Kalzit service (`catalog`, `ai:<provider>`) goes out through; `None`: directly.
pub async fn proxy_for(state: &AppState, route: &str) -> ApiResult<Option<Arc<OutboundProxy>>> {
    let snap = snapshot(state).await?;
    let chosen = snap.route(route);
    tracing::debug!(target: "kalzit::net", "route {route} takes profile {}", chosen.profile);
    proxy_of(state, &snap, &chosen.profile).await
}

/// `proxy_for` for work that runs on its own (update checks and downloads, ACME). It fails closed:
/// when the profile cannot be read, nothing goes out directly instead. The error is logged, and
/// the caller records the message where operations see it (the update check, the certificate
/// status).
pub async fn proxy_or_refuse(
    state: &AppState,
    route: &str,
    purpose: &str,
) -> Result<Option<Arc<OutboundProxy>>, String> {
    proxy_for(state, route).await.map_err(|e| {
        tracing::error!(
            "the network profile of {route} cannot be used, so {purpose} does not go out until it is fixed: {}",
            e.message
        );
        format!("the network profile cannot be used: {}", e.message)
    })
}

/// The proxy of an item of an organization (a data source, a contact point) that names
/// `profile`; without one it takes `fallback` (a service route), or goes out directly. A
/// profile no longer shared with the organization is refused, never replaced by another way.
pub async fn proxy_for_item(
    state: &AppState,
    org_id: &str,
    profile: Option<&str>,
    fallback: Option<&str>,
) -> ApiResult<Option<Arc<OutboundProxy>>> {
    let snap = snapshot(state).await?;
    let id = match (profile.filter(|p| !p.is_empty()), fallback) {
        (Some(id), _) => {
            let shared = snap.profiles.get(id).is_some_and(|p| p.shared_with(org_id));
            if !shared {
                return Err(unavailable(id, "it is not released for this organization"));
            }
            id.to_string()
        }
        (None, Some(route)) => snap.route(route).profile,
        (None, None) => return Ok(None),
    };
    proxy_of(state, &snap, &id).await
}

/// Checks the profile an item names when it is saved: known and released for the organization.
pub async fn check_item_profile(state: &AppState, org_id: &str, profile: &str, field: &'static str) -> ApiResult<()> {
    if profile.is_empty() {
        return Ok(());
    }
    let snap = snapshot(state).await?;
    if snap.profiles.get(profile).is_some_and(|p| p.shared_with(org_id)) {
        return Ok(());
    }
    Err(ApiError::validation(format!("{field}: the network profile {profile} is not released for this organization"))
        .with_field(field)
        .because("network.profile_not_shared")
        .param("profile", profile))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_keys_are_services_and_ai_providers() {
        for good in ["catalog", "updates", "acme", "ai", "alerting", "map", "backups", "oidc", "ai:local-ollama"] {
            assert!(is_route_key(good), "{good}");
        }
        for bad in ["mail", "ldap", "ai:", "ai:a b", "source:x", ""] {
            assert!(!is_route_key(bad), "{bad}");
        }
    }

    #[test]
    fn timeouts_are_one_to_sixty_seconds() {
        assert_eq!(parse_timeout("").unwrap(), 10);
        assert_eq!(parse_timeout("25s").unwrap(), 25);
        assert_eq!(parse_timeout("60").unwrap(), 60);
        assert!(parse_timeout("0s").is_err());
        assert!(parse_timeout("61s").is_err());
        assert!(parse_timeout("ten").is_err());
    }

    #[test]
    fn routes_fall_back_to_the_service_default() {
        let mut snap = Snapshot {
            stamp: String::new(),
            profiles: BTreeMap::new(),
            routes: BTreeMap::new(),
            catalog_direct: false,
            at_ms: 0,
            generation: 0,
            built: Mutex::new(HashMap::new()),
        };
        assert_eq!(snap.route("catalog").profile, STANDARD);
        assert_eq!(snap.route("oidc").profile, DIRECT);
        assert_eq!(snap.route("ai:p1").profile, STANDARD);
        snap.routes.insert(
            "ai".into(),
            Route {
                route: "ai".into(),
                profile: "corp".into(),
                origin: Origin::Stored,
                locked: false,
                locked_by: None,
            },
        );
        assert_eq!(snap.route("ai:p1").profile, "corp");
        snap.catalog_direct = true;
        assert_eq!(snap.route("catalog").profile, DIRECT);
        assert_eq!(snap.all_routes().len(), SERVICES.len());
    }

    #[test]
    fn sharing_decides_who_may_pick_a_profile() {
        let mut p = builtin_profile("corp", "Corp", Mode::Manual);
        assert!(!p.shared_with("o1"));
        p.shared = Shared::Some;
        p.orgs = vec!["o1".into()];
        assert!(p.shared_with("o1") && !p.shared_with("o2"));
        p.shared = Shared::All;
        assert!(p.shared_with("o2"));
        assert!(builtin_profile(DIRECT, "Direkt", Mode::Direct).shared_with("o3"));
    }
}
