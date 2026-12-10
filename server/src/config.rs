//! Server configuration: defaults, then `kalzit.toml`, then `KALZIT_<SECTION>_<KEY>` environment
//! variables. Network and TLS settings are only configurable here, never in the UI, so a wrong
//! value cannot lock the admin out of the settings page.

use std::collections::BTreeSet;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use ipnet::IpNet;
use serde::{Deserialize, Serialize};

const ENV_PREFIX: &str = "KALZIT_";
const SECTIONS: &[&str] = &["server", "tls", "security", "sessions", "database", "paths", "log", "smtp", "metrics"];
/// `KALZIT_NETWORK_ROUTE_<KEY>`: the route of a service or item (`AI__OPENAI` is `ai:openai`).
const NETWORK_ROUTE_PREFIX: &str = "NETWORK_ROUTE_";
/// `KALZIT_*` variables that are not settings. Any other `KALZIT_*` name is a typo and an error.
const OTHER_VARIABLES: &[&str] = &[
    "CONFIG",
    "DATABASE_URL_FILE",
    "SETUP_TOKEN",
    "SECRETS_KEY",
    "SECRETS_NEW_KEY",
    "SECRETS_OLD_KEY",
    "TEST_POSTGRES_URL",
    "TEST_MYSQL_URL",
    "TEST_MARIADB_URL",
    "TEST_REQUIRE_DATABASES",
    "TEST_MSSQL_URL",
    "TEST_PROMETHEUS_URL",
    // `kalzit provision` and `kalzit import`: the server to talk to and the service account token.
    "API_URL",
    "API_TOKEN",
    // `kalzit provision`: the folders `fromFile` references may read.
    "PROVISION_SECRET_DIRS",
    // `kalzit db copy`: the PostgreSQL database to copy into.
    "DB_COPY_TARGET",
];
/// The credential (systemd `LoadCredential=`, a Docker secret under `/run/secrets` with
/// `CREDENTIALS_DIRECTORY` set) that holds the URL of Kalzit's own database, so its password is
/// in no environment variable.
pub const DATABASE_URL_CREDENTIAL: &str = "kalzit-database-url";
/// `KALZIT_SETTING_<KEY>`: runtime settings from `settings::REGISTRY`, not configuration sections.
const SETTING_PREFIX: &str = "SETTING_";
/// Settings without a default value; they do not appear in the serialized defaults.
const OPTIONAL_KEYS: &[&str] = &["public_url", "cert_file", "key_file", "url", "plugins_dir"];
/// Ten years. Longer values would overflow the millisecond arithmetic and make no sense anyway.
const MAX_SESSION_HOURS: u64 = 10 * 365 * 24;

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub server: ServerConfig,
    pub tls: TlsConfig,
    pub security: SecurityConfig,
    pub sessions: SessionConfig,
    pub database: DatabaseConfig,
    pub paths: PathsConfig,
    pub log: LogConfig,
    /// The mail server, when the file or the environment sets it (`mail::settings`); then the
    /// settings page shows it read-only.
    pub smtp: SmtpConfig,
    /// Prometheus metrics (`/metrics`, `metrics`): off unless turned on, and then only for a token
    /// or allowed networks.
    pub metrics: MetricsConfig,
    /// Cross-origin requests (`cors`): a value set here locks that setting in the UI. Not a
    /// `KALZIT_CORS_*` section; the environment sets them as `KALZIT_SETTING_CORS_*`.
    pub cors: CorsConfig,
    /// Outbound network profiles and routes from the file (`network`): shown read-only in
    /// Verwaltung > Ausgehende Verbindungen. `KALZIT_NETWORK_ROUTE_<KEY>` sets a route.
    pub network: NetworkConfig,
    /// The settings `kalzit.toml` sets, as `section.key`, so the settings page can tell a value
    /// from the file from the default even when both are equal.
    #[serde(skip)]
    pub file_keys: BTreeSet<String>,
    /// The settings `KALZIT_*` variables set, as `section.key`; they win over the file.
    #[serde(skip)]
    pub env_keys: BTreeSet<String>,
    /// Problems found while loading that do not stop the start; logged once logging is set up.
    #[serde(skip)]
    pub warnings: Vec<String>,
    /// The configuration file this was read from (absolute), if any. Data sources may never
    /// read it.
    #[serde(skip)]
    pub config_file: Option<PathBuf>,
    /// The file the database URL was read from (`KALZIT_DATABASE_URL_FILE` or the credential
    /// `kalzit-database-url`), if any. Data sources may never read it.
    #[serde(skip)]
    pub database_url_file: Option<PathBuf>,
}

/// The layer a configuration value came from.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Source {
    #[default]
    Default,
    File,
    Environment,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct ServerConfig {
    /// Plain HTTP listener. Empty string disables it.
    pub http_addr: String,
    /// HTTPS listener with `tls.cert_file` and `tls.key_file`, or without them the certificate
    /// ACME orders (`acme`). Empty string disables it.
    pub https_addr: String,
    /// The URL users open, e.g. `https://kalzit.example.com`. Used for the origin check and links.
    pub public_url: Option<String>,
    /// When HTTPS is on, answer plain HTTP with a redirect (health endpoints stay reachable).
    pub redirect_http_to_https: bool,
    /// The path Kalzit is served under behind a reverse proxy, such as `/kalzit` for
    /// `https://example.com/kalzit/`; empty serves it at the root (`base_path`). Read at start.
    pub base_path: String,
}

/// `[network]` of `kalzit.toml`: profiles (`[[network.profile]]`) and routes (`[network.routes]`,
/// service or item key to profile id). Both are locked in the UI (`network`).
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct NetworkConfig {
    pub profile: Vec<NetworkProfileConfig>,
    pub routes: std::collections::BTreeMap<String, String>,
}

/// One `[[network.profile]]`. The password never stands in the file: `password_env` names an
/// environment variable, `password_file` a file (relative to the configuration file).
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct NetworkProfileConfig {
    pub id: String,
    pub name: String,
    pub description: String,
    /// "direct", "system" or "manual".
    pub mode: String,
    pub proxy: String,
    pub resolve_by_proxy: bool,
    pub no_proxy: Vec<String>,
    pub username: String,
    pub password_env: String,
    pub password_file: Option<PathBuf>,
    /// PEM files of extra root certificates (relative to the configuration file).
    pub ca_files: Vec<PathBuf>,
    /// SHA-256 of the proxy's own certificate (hex, colons allowed), for an `https://` proxy.
    pub proxy_pin_sha256: String,
    /// "10s"; 1 to 60 seconds.
    pub connect_timeout: String,
    /// Organization slugs or ids the profile is shared with; `["*"]` for all.
    pub orgs: Vec<String>,
}

/// `[cors]` of `kalzit.toml`: each key set here is the value of the setting `cors.<key>`.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct CorsConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_origins: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_methods: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_headers: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_credentials: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_age_secs: Option<i64>,
}

impl CorsConfig {
    /// The value `kalzit.toml` gives the setting `key`, if any.
    pub fn value(&self, key: &str) -> Option<serde_json::Value> {
        use serde_json::json;
        match key {
            "cors.enabled" => self.enabled.map(|v| json!(v)),
            "cors.allowed_origins" => self.allowed_origins.as_ref().map(|v| json!(v)),
            "cors.allowed_methods" => self.allowed_methods.as_ref().map(|v| json!(v)),
            "cors.allowed_headers" => self.allowed_headers.as_ref().map(|v| json!(v)),
            "cors.allow_credentials" => self.allow_credentials.map(|v| json!(v)),
            "cors.max_age_secs" => self.max_age_secs.map(|v| json!(v)),
            _ => None,
        }
    }
}

/// `/metrics` in the Prometheus text format (`metrics`).
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct MetricsConfig {
    pub enabled: bool,
    /// The bearer token scrapers send (`Authorization: Bearer <token>`); best given in
    /// `KALZIT_METRICS_TOKEN`, since everyone who may read the file sees it there.
    pub token: String,
    /// The client networks that may scrape (`10.0.0.0/8`); behind a proxy, the client address it
    /// forwards. With a token as well, both must match.
    pub allowed_networks: Vec<IpNet>,
}

/// The shortest metrics token: long enough that guessing is hopeless.
pub const MIN_METRICS_TOKEN_CHARS: usize = 16;
/// Different characters a metrics token needs, so `aaaaaaaaaaaaaaaa` is refused.
pub const MIN_METRICS_TOKEN_DISTINCT: usize = 8;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct TlsConfig {
    pub cert_file: Option<PathBuf>,
    pub key_file: Option<PathBuf>,
    /// "1.2" or "1.3".
    pub min_version: String,
    /// How often the certificate files are checked for changes, in seconds (0 = never).
    pub reload_interval_secs: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct SecurityConfig {
    pub hsts: bool,
    pub hsts_max_age_secs: u64,
    /// Reverse proxies whose forwarding header (`forwarded_headers`) is trusted. Everyone else's
    /// are ignored.
    pub trusted_proxies: Vec<IpNet>,
    /// Which header the trusted proxies write and Kalzit reads: `x-forwarded` (`X-Forwarded-For`,
    /// `-Proto`, `-Host`; the default) or `forwarded` (RFC 7239). The other one is ignored
    /// completely, since proxies pass a client's own copy of a header they do not write.
    pub forwarded_headers: String,
    /// Sign-in attempts per client address, per account at one address and per account from all
    /// addresses (except from known devices) before further attempts are refused; an IPv6 /48
    /// has five times as many for all accounts (`app::NETWORK_FAILURES_FACTOR`).
    pub login_max_failures: u32,
    /// The window in which failures are counted, in seconds.
    pub login_window_secs: u64,
    /// Wrong setup codes from all client addresses together in `setup_window_secs`, on top of
    /// the per-address limit (`login_*`). Used up, each address gets only a few more tries, so
    /// many addresses cannot guess the code in parallel; the right code still opens setup.
    pub setup_max_failures: u32,
    /// The window of `setup_max_failures`, in seconds.
    pub setup_window_secs: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct SessionConfig {
    /// A session ends this long after sign-in, however active it is.
    pub lifetime_hours: u64,
    /// A session ends after this long without a request. 0 turns the idle timeout off.
    pub idle_timeout_hours: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct DatabaseConfig {
    /// `sqlite://...` or `postgres://...`. Default: SQLite file in the data directory.
    pub url: Option<String>,
    pub max_connections: u32,
    /// PostgreSQL: after this many idle seconds the database sends TCP keepalive probes on each of
    /// Kalzit's connections (`tcp_keepalives_idle`), so a firewall, NAT or load balancer that
    /// drops idle connections keeps them. 0 leaves the database's own setting. Ignored on SQLite.
    pub keepalive_secs: u64,
    /// PostgreSQL: an unused connection of the pool is closed after this many seconds, below the
    /// idle limit of common firewalls. Ignored on SQLite.
    pub idle_timeout_secs: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct PathsConfig {
    /// Database, setup code and fallback key file. Default: `%ProgramData%\Kalzit\data` on
    /// Windows, `/var/lib/kalzit` elsewhere. A relative path in `kalzit.toml` is relative to the
    /// file; one from the environment is relative to the working directory.
    pub data_dir: PathBuf,
    /// The installed plugins (`Config::plugins_dir`). Default: `plugins` in the data directory.
    /// Resolved like `data_dir`; refused when it is a system path, the data directory itself, a
    /// folder above it, or another folder inside it (`check_plugins_dir`).
    pub plugins_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct LogConfig {
    /// A tracing filter, e.g. "info" or "kalzit=debug,info".
    pub level: String,
    /// "text" or "json".
    pub format: String,
    /// What the Windows service also writes to the Windows event log: "errors" (the default),
    /// "warnings" (warnings and errors) or "off". Ignored on other systems.
    pub event_log: String,
}

/// The mail server from `kalzit.toml` or `KALZIT_SMTP_*`. Empty `host`: not set here, so the
/// settings page decides. The password belongs in `KALZIT_SMTP_PASSWORD` (or the settings page,
/// which stores it encrypted); one in the file is used with a warning.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct SmtpConfig {
    pub host: String,
    /// 0: the usual port of `security` (587 for STARTTLS, 465 for TLS, 25 without).
    pub port: u16,
    /// "starttls", "tls" or "none" (plain SMTP for a trusted relay in the own network).
    pub security: String,
    pub username: String,
    pub password: String,
    pub from_name: String,
    pub from_address: String,
    pub reply_to: String,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            http_addr: "0.0.0.0:3000".into(),
            https_addr: String::new(),
            public_url: None,
            redirect_http_to_https: true,
            base_path: String::new(),
        }
    }
}

impl Default for TlsConfig {
    fn default() -> Self {
        Self { cert_file: None, key_file: None, min_version: "1.2".into(), reload_interval_secs: 60 }
    }
}

impl Default for SecurityConfig {
    fn default() -> Self {
        Self {
            hsts: true,
            // One year, the value browsers' preload lists expect.
            hsts_max_age_secs: 31_536_000,
            trusted_proxies: Vec::new(),
            forwarded_headers: "x-forwarded".into(),
            login_max_failures: 10,
            login_window_secs: 15 * 60,
            setup_max_failures: 100,
            setup_window_secs: 60 * 60,
        }
    }
}

impl Default for SessionConfig {
    fn default() -> Self {
        Self { lifetime_hours: 30 * 24, idle_timeout_hours: 7 * 24 }
    }
}

impl Default for DatabaseConfig {
    fn default() -> Self {
        Self { url: None, max_connections: 10, keepalive_secs: 60, idle_timeout_secs: 180 }
    }
}

impl Default for PathsConfig {
    fn default() -> Self {
        // Empty when there is no default (Windows without `ProgramData`); `validate` says so.
        Self { data_dir: default_data_dir().unwrap_or_default(), plugins_dir: None }
    }
}

/// The system folder for Kalzit's data, used when nothing is configured.
#[cfg(windows)]
pub fn default_data_dir() -> Option<PathBuf> {
    windows_data_dir(std::env::var_os("ProgramData"))
}

/// The system folder for Kalzit's data, used when nothing is configured.
#[cfg(not(windows))]
pub fn default_data_dir() -> Option<PathBuf> {
    Some(PathBuf::from("/var/lib/kalzit"))
}

/// `%ProgramData%\Kalzit`: the system configuration file and the default data directory.
#[cfg(windows)]
pub fn program_data_folder() -> Option<PathBuf> {
    windows_program_data_folder(std::env::var_os("ProgramData"))
}

#[cfg(windows)]
fn windows_program_data_folder(program_data: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let base = PathBuf::from(program_data?);
    base.is_absolute().then(|| base.join("Kalzit"))
}

#[cfg(windows)]
fn windows_data_dir(program_data: Option<std::ffi::OsString>) -> Option<PathBuf> {
    windows_program_data_folder(program_data).map(|folder| folder.join("data"))
}

/// Libraries that write routine details at INFO for every connection or statement: the SOCKS5
/// client of the MongoDB driver (five lines per connection, with the target's address) and the
/// notices PostgreSQL sends with a statement (a data source's query included). With a global
/// level of info, debug or trace they log from WARN on, unless `log.level` names them, or a
/// module above them, itself.
pub const QUIET_BY_DEFAULT: &[&str] = &["fast_socks5", "sqlx::postgres::notice"];

impl LogConfig {
    /// The filter of the server log: `level`, plus WARN for the `QUIET_BY_DEFAULT` targets that
    /// `level` does not name, when its global level is info, debug or trace (`log_directives`).
    /// A global level ("debug") does not count as naming them.
    pub fn filter(&self) -> Result<tracing_subscriber::EnvFilter> {
        tracing_subscriber::EnvFilter::try_new(log_directives(&self.level))
            .with_context(|| format!("log.level \"{}\" is not a filter like \"info\"", self.level))
    }
}

/// `level` with `<target>=warn` added for each quiet target it leaves to the global level.
fn log_directives(level: &str) -> String {
    const LEVELS: [&str; 6] = ["off", "error", "warn", "info", "debug", "trace"];
    // Only a filter that lets these libraries log below WARN needs the cap: an empty one (the
    // libraries' defaults apply) or one whose global level is info, debug or trace. A stricter
    // global level ("error", "off"), or none ("kalzit=debug" alone), already keeps them quieter.
    let global = level.split(',').map(|d| d.trim().to_ascii_lowercase()).rfind(|d| LEVELS.contains(&d.as_str()));
    let louder = match global.as_deref() {
        Some(g) => ["info", "debug", "trace"].contains(&g),
        None => level.trim().is_empty(),
    };
    if !louder {
        return level.trim().to_string();
    }
    let named: Vec<&str> = level
        .split(',')
        .map(str::trim)
        // A directive without `=` is a global level ("debug") or a target alone ("sqlx").
        .filter(|d| d.contains(['=', '[']) || !LEVELS.contains(&d.to_ascii_lowercase().as_str()))
        .map(|d| d.split(['=', '[']).next().unwrap_or_default().trim())
        .filter(|t| !t.is_empty())
        .collect();
    let mut directives = level.trim().to_string();
    for quiet in QUIET_BY_DEFAULT {
        let covered = named.iter().any(|t| quiet == t || quiet.strip_prefix(t).is_some_and(|r| r.starts_with("::")));
        if !covered {
            if !directives.is_empty() {
                directives.push(',');
            }
            directives.push_str(&format!("{quiet}=warn"));
        }
    }
    directives
}

impl Default for LogConfig {
    fn default() -> Self {
        Self { level: "info".into(), format: "text".into(), event_log: "errors".into() }
    }
}

impl Config {
    /// Loads the configuration from `path` (or the first existing default location) and the
    /// process environment.
    pub fn load(path: Option<&Path>) -> Result<Self> {
        let file = match path {
            Some(p) => Some(p.to_path_buf()),
            None => default_config_paths().into_iter().find(|p| p.is_file()),
        };
        let mut env = Vec::new();
        for (name, value) in std::env::vars_os() {
            let Some(name) = name.to_str().filter(|n| n.starts_with(ENV_PREFIX)) else { continue };
            let value = value.into_string().map_err(|_| anyhow::anyhow!("{name} is not valid UTF-8"))?;
            env.push((name.to_string(), value));
        }
        let credentials = std::env::var_os("CREDENTIALS_DIRECTORY").filter(|d| !d.is_empty()).map(PathBuf::from);
        let url_file = database_url_from_file(&mut env, credentials.as_deref())?;
        // The system file decides where the data lives and which certificate is served, so a
        // non-admin must not be able to change it.
        #[cfg(windows)]
        if let (Some(f), Some(folder)) = (&file, program_data_folder())
            && crate::data_dir::is_directly_in(f, &folder)
        {
            crate::data_dir::check_admin_only(&folder)?;
            crate::data_dir::check_admin_only(f)?;
        }
        let mut config = Self::from_file(file.as_deref(), env)?;
        config.database_url_file = url_file;
        Ok(config)
    }

    /// The data directory, read as leniently as possible, for when the configuration as a whole
    /// did not load: the start of a new version that refuses the configuration must still find
    /// the update plan and return (`updates::boot::after_config_error`). Environment first, then
    /// `paths.data_dir` of the file (relative to its folder), then the default.
    pub fn data_dir_hint(path: Option<&Path>) -> Option<PathBuf> {
        if let Some(dir) = std::env::var_os("KALZIT_PATHS_DATA_DIR").filter(|d| !d.is_empty()) {
            return std::path::absolute(PathBuf::from(dir)).ok();
        }
        let file = match path {
            Some(p) => Some(p.to_path_buf()),
            None => default_config_paths().into_iter().find(|p| p.is_file()),
        };
        if let Some(file) = file
            && let Ok(text) = std::fs::read_to_string(&file)
            && let Ok(doc) = toml::from_str::<toml::Table>(&text)
            && let Some(dir) = doc.get("paths").and_then(|p| p.get("data_dir")).and_then(|d| d.as_str())
        {
            let dir = PathBuf::from(dir);
            if dir.is_absolute() {
                return Some(dir);
            }
            let base = std::path::absolute(&file).ok()?.parent()?.to_path_buf();
            return Some(base.join(dir));
        }
        default_data_dir()
    }

    /// Where the value of `section.key` came from.
    /// Reason codes of what in the configuration an administrator should change (Settings,
    /// About, for server administrators; the log at start): `config.database_password_in_file`
    /// when `database.url` in the file carries a password.
    pub fn warning_codes(&self) -> Vec<&'static str> {
        let mut codes = Vec::new();
        if self.source("database.url") == Source::File && self.database.url.as_deref().is_some_and(url_has_password) {
            codes.push(DATABASE_PASSWORD_IN_FILE);
        }
        codes
    }

    pub fn source(&self, key: &str) -> Source {
        if self.env_keys.contains(key) {
            Source::Environment
        } else if self.file_keys.contains(key) {
            Source::File
        } else {
            Source::Default
        }
    }

    /// Reads `file` (if any), merges `env` and resolves relative paths: those from the file
    /// (data directory, certificate and key, a SQLite database URL) against the folder of the
    /// file; a data directory from the environment against the working directory, with a warning.
    pub fn from_file(file: Option<&Path>, env: impl IntoIterator<Item = (String, String)>) -> Result<Self> {
        let text = match file {
            Some(p) => {
                std::fs::read_to_string(p).with_context(|| format!("reading configuration from {}", p.display()))?
            }
            None => String::new(),
        };
        let mut config = Self::from_sources(&text, env).with_context(|| match file {
            Some(p) => format!("in configuration {} or KALZIT_* variables", p.display()),
            None => "in KALZIT_* variables".into(),
        })?;
        let file_dir = match file {
            Some(f) => Some(
                std::path::absolute(f)
                    .context("resolving the configuration path")?
                    .parent()
                    .map(Path::to_path_buf)
                    .unwrap_or_default(),
            ),
            None => None,
        };
        // Only a value that really came from the file is relative to it.
        let from_file = |c: &Config, key: &str| file_dir.as_ref().filter(|_| c.source(key) == Source::File);

        if let Some(base) = from_file(&config, "tls.cert_file") {
            config.tls.cert_file = config.tls.cert_file.as_ref().map(|p| base.join(p));
        }
        if let Some(base) = from_file(&config, "tls.key_file") {
            config.tls.key_file = config.tls.key_file.as_ref().map(|p| base.join(p));
        }
        // Network profiles come only from the file; their files are relative to it.
        if let Some(base) = &file_dir {
            for profile in &mut config.network.profile {
                profile.ca_files = profile.ca_files.iter().map(|p| base.join(p)).collect();
                profile.password_file = profile.password_file.as_ref().map(|p| base.join(p));
            }
        }
        if config.source("smtp.password") == Source::File && !config.smtp.password.is_empty() {
            config.warnings.push(
                "smtp.password in the configuration file is readable by everyone who may read the file; give it in \
                 KALZIT_SMTP_PASSWORD instead (docs/guide/administration.md, \"Mail\")"
                    .into(),
            );
        }
        if config.source("metrics.token") == Source::File && !config.metrics.token.is_empty() {
            config.warnings.push(
                "metrics.token in the configuration file is readable by everyone who may read the file; give it in \
                 KALZIT_METRICS_TOKEN instead (docs/guide/monitoring.md)"
                    .into(),
            );
        }
        if config.warning_codes().contains(&DATABASE_PASSWORD_IN_FILE) {
            config.warnings.push(
                "database.url in the configuration file holds the database password, which everyone who may read the \
                 file sees; give it in KALZIT_DATABASE_URL_FILE or a credential instead (docs/guide/installation.md)"
                    .into(),
            );
        }
        if let Some(base) = from_file(&config, "database.url")
            && let Some(url) = config.database.url.as_deref().and_then(|u| resolve_sqlite_url(u, base))
        {
            config.database.url = Some(url);
        }
        let dir = &config.paths.data_dir;
        if dir.is_relative() {
            let base = match from_file(&config, "paths.data_dir") {
                Some(base) => base.clone(),
                None => std::env::current_dir().context("reading the working directory")?,
            };
            if config.source("paths.data_dir") == Source::Environment {
                config.warnings.push(format!(
                    "KALZIT_PATHS_DATA_DIR \"{}\" is a relative path, so the data directory depends on the \
                     working directory; use an absolute path",
                    dir.display()
                ));
            }
            config.paths.data_dir = base.join(dir);
        }
        // An empty value (`KALZIT_PATHS_PLUGINS_DIR=`) means the default.
        if config.paths.plugins_dir.as_ref().is_some_and(|p| p.as_os_str().is_empty()) {
            config.paths.plugins_dir = None;
        }
        if let Some(dir) = config.paths.plugins_dir.clone().filter(|d| d.is_relative()) {
            let base = match from_file(&config, "paths.plugins_dir") {
                Some(base) => base.clone(),
                None => std::env::current_dir().context("reading the working directory")?,
            };
            if config.source("paths.plugins_dir") == Source::Environment {
                config.warnings.push(format!(
                    "KALZIT_PATHS_PLUGINS_DIR \"{}\" is a relative path, so the plugin folder depends on the \
                     working directory; use an absolute path",
                    dir.display()
                ));
            }
            config.paths.plugins_dir = Some(base.join(dir));
        }
        config.config_file = match file {
            Some(f) => Some(std::path::absolute(f).context("resolving the configuration path")?),
            None => None,
        };
        config.check_plugins_dir()?;
        Ok(config)
    }

    /// Merges a TOML document with `KALZIT_<SECTION>_<KEY>` variables and validates the result.
    pub fn from_sources(toml_text: &str, env: impl IntoIterator<Item = (String, String)>) -> Result<Self> {
        let mut doc: toml::Table = toml::from_str(toml_text).context("parsing TOML")?;
        let file_keys: BTreeSet<String> = doc
            .iter()
            .filter_map(|(section, v)| v.as_table().map(|t| (section, t)))
            .flat_map(|(section, table)| table.keys().map(move |key| format!("{section}.{key}")))
            .collect();
        let defaults = toml::Table::try_from(Config::default()).context("serializing the defaults")?;
        let mut env_keys = BTreeSet::new();
        let mut env_routes = Vec::new();
        for (name, raw) in env {
            let Some(rest) = name.strip_prefix(ENV_PREFIX) else { continue };
            // Runtime settings (`KALZIT_SETTING_<KEY>`) are checked by `settings::check_environment`.
            if OTHER_VARIABLES.contains(&rest) || rest.to_ascii_uppercase().starts_with(SETTING_PREFIX) {
                continue;
            }
            if let Some(key) = rest.to_ascii_uppercase().strip_prefix(NETWORK_ROUTE_PREFIX) {
                let key = key.to_ascii_lowercase().replace("__", ":");
                if key.is_empty() || raw.trim().is_empty() {
                    bail!("{name} needs a service key and a profile id");
                }
                env_routes.push((key, raw.trim().to_string()));
                continue;
            }
            let lower = rest.to_ascii_lowercase();
            let Some(section) = SECTIONS.iter().find(|s| lower.starts_with(&format!("{s}_"))) else {
                bail!(
                    "unknown variable {name}: settings are {ENV_PREFIX}<SECTION>_<KEY> with a section from {SECTIONS:?}"
                );
            };
            let key = &lower[section.len() + 1..];
            let default = defaults.get(*section).and_then(|t| t.get(key));
            let table = doc.entry(section.to_string()).or_insert_with(|| toml::Value::Table(toml::Table::new()));
            let toml::Value::Table(table) = table else { bail!("[{section}] is not a table") };
            // An empty optional setting (`KALZIT_DATABASE_URL=` in docker-compose) means "not set".
            env_keys.insert(format!("{section}.{key}"));
            if default.is_none() && raw.trim().is_empty() {
                table.remove(key);
                continue;
            }
            let value = env_value(&name, &raw, default, key)?;
            table.insert(key.to_string(), value);
        }
        let mut config: Config = toml::Value::Table(doc).try_into().context("reading settings")?;
        config.file_keys = file_keys;
        config.env_keys = env_keys;
        for (key, profile) in env_routes {
            config.env_keys.insert(format!("network.routes.{key}"));
            config.network.routes.insert(key, profile);
        }
        config.server.base_path = normalize_base_path(&config.server.base_path)?;
        config.validate()?;
        config.warnings.extend(metrics_network_warnings(&config));
        Ok(config)
    }

    fn validate(&self) -> Result<()> {
        crate::settings::check_file_values(self).map_err(|e| anyhow::anyhow!("[cors] in the configuration: {e}"))?;
        if self.server.http_addr.is_empty() && self.server.https_addr.is_empty() {
            bail!("server.http_addr and server.https_addr are both empty; nothing to listen on");
        }
        // A route of a service that does not exist would be ignored silently; a typo must not
        // leave a service on another way out than the admin wrote.
        for (key, profile) in &self.network.routes {
            if !crate::network::is_route_key(key) {
                bail!(
                    "network.routes: {key} is not a route; routes are {} or ai:<provider id>",
                    crate::network::SERVICES.iter().map(|s| s.key).collect::<Vec<_>>().join(", ")
                );
            }
            if profile.trim().is_empty() {
                bail!("network.routes: {key} names no profile");
            }
        }
        let mut ids = std::collections::HashSet::new();
        for profile in &self.network.profile {
            if profile.id.trim().is_empty() {
                bail!("[[network.profile]]: every profile has an id");
            }
            if !ids.insert(profile.id.as_str()) {
                bail!("[[network.profile]]: the id {} is used twice", profile.id);
            }
        }
        for (key, addr) in [("http_addr", &self.server.http_addr), ("https_addr", &self.server.https_addr)] {
            if !addr.is_empty() {
                addr.parse::<SocketAddr>()
                    .with_context(|| format!("server.{key} \"{addr}\" is not an address like 0.0.0.0:3000"))?;
            }
        }
        // Without certificate files, HTTPS serves the certificate ACME orders (Settings, Network),
        // and a temporary self-signed one until then; the start refuses it while ACME is off
        // (`server::listen`), which this check cannot see.
        if self.tls.cert_file.is_some() != self.tls.key_file.is_some() {
            bail!("tls.cert_file and tls.key_file are set together, or neither (then ACME provides the certificate)");
        }
        if !matches!(self.tls.min_version.as_str(), "1.2" | "1.3") {
            bail!("tls.min_version must be \"1.2\" or \"1.3\"");
        }
        if !matches!(self.security.forwarded_headers.as_str(), "x-forwarded" | "forwarded") {
            bail!("security.forwarded_headers must be \"x-forwarded\" or \"forwarded\"");
        }
        if !matches!(self.log.format.as_str(), "text" | "json") {
            bail!("log.format must be \"text\" or \"json\"");
        }
        if !matches!(self.log.event_log.as_str(), "errors" | "warnings" | "off") {
            bail!("log.event_log must be \"errors\", \"warnings\" or \"off\"");
        }
        if let Some(url) = &self.server.public_url {
            // The origin check and the HTTPS redirect both rely on this exact shape.
            let host =
                url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")).map(|h| h.trim_end_matches('/'));
            let plain = host.is_some_and(|h| !h.is_empty() && !h.contains(['/', '?', '#']));
            if !plain || crate::net::parse_origin(url).is_none() {
                bail!("server.public_url must be a scheme and host like https://kalzit.example.com, without a path");
            }
        }
        let m = &self.metrics;
        if m.enabled && m.token.trim().is_empty() && m.allowed_networks.is_empty() {
            bail!(
                "metrics.enabled needs metrics.token (KALZIT_METRICS_TOKEN) or metrics.allowed_networks; /metrics is \
                 never open to everyone"
            );
        }
        if !m.token.is_empty() && m.token.trim().chars().count() < MIN_METRICS_TOKEN_CHARS {
            bail!("metrics.token must have at least {MIN_METRICS_TOKEN_CHARS} characters");
        }
        let distinct: BTreeSet<char> = m.token.trim().chars().collect();
        if !m.token.is_empty() && distinct.len() < MIN_METRICS_TOKEN_DISTINCT {
            bail!(
                "metrics.token must have at least {MIN_METRICS_TOKEN_DISTINCT} different characters; make one with \
                 openssl rand -hex 32"
            );
        }
        let s = &self.sessions;
        if s.lifetime_hours == 0 || s.lifetime_hours > MAX_SESSION_HOURS || s.idle_timeout_hours > MAX_SESSION_HOURS {
            bail!(
                "sessions.lifetime_hours must be 1 to {MAX_SESSION_HOURS}, idle_timeout_hours 0 to {MAX_SESSION_HOURS}"
            );
        }
        if self.security.login_max_failures == 0 || self.security.login_window_secs == 0 {
            bail!("security.login_max_failures and security.login_window_secs must be at least 1");
        }
        if self.security.setup_max_failures == 0 || self.security.setup_window_secs == 0 {
            bail!("security.setup_max_failures and security.setup_window_secs must be at least 1");
        }
        if self.database.max_connections == 0 {
            bail!("database.max_connections must be at least 1");
        }
        if self.database.keepalive_secs != 0 && !(10..=7200).contains(&self.database.keepalive_secs) {
            bail!("database.keepalive_secs must be 0 (the database's own setting) or 10 to 7200");
        }
        if !(10..=86_400).contains(&self.database.idle_timeout_secs) {
            bail!("database.idle_timeout_secs must be 10 to 86400");
        }
        // Without `scheme://` there is no host part, the password cannot be told apart, and
        // the value is never echoed here.
        if let Some(url) = &self.database.url
            && !url.starts_with("sqlite:")
            && !url.split_once("://").is_some_and(|(scheme, _)| crate::db::is_scheme(scheme))
        {
            bail!("database.url must look like postgres://user:pass@host/db (or sqlite:path)");
        }
        // Owner decision: no other backend for Kalzit's own data. The value is not echoed.
        if let Some(url) = &self.database.url
            && !url.starts_with("sqlite:")
            && !url
                .split_once("://")
                .is_some_and(|(scheme, _)| ["postgres", "postgresql"].contains(&scheme.to_ascii_lowercase().as_str()))
        {
            bail!("Kalzit's own database must be SQLite or PostgreSQL (database.url)");
        }
        if self.paths.data_dir.to_string_lossy().trim().is_empty() {
            match self.source("paths.data_dir") {
                Source::Default => bail!(
                    "the ProgramData environment variable is not set, so there is no default data directory; \
                     set paths.data_dir or KALZIT_PATHS_DATA_DIR"
                ),
                _ => bail!("paths.data_dir is empty"),
            }
        }
        crate::mail::settings::check_config(&self.smtp)?;
        self.log.filter()?;
        Ok(())
    }

    /// The address links start with: `server.public_url` and the sub-path (`server.base_path`),
    /// without a trailing slash; `None` while no public URL is set.
    pub fn public_base(&self) -> Option<String> {
        let url = self.server.public_url.as_deref()?.trim().trim_end_matches('/');
        (!url.is_empty()).then(|| format!("{url}{}", self.server.base_path))
    }

    pub fn http_addr(&self) -> Option<SocketAddr> {
        self.server.http_addr.parse().ok()
    }

    pub fn https_addr(&self) -> Option<SocketAddr> {
        self.server.https_addr.parse().ok()
    }

    /// The folder of the installed plugins: `paths.plugins_dir`, or `plugins` in the data
    /// directory.
    pub fn plugins_dir(&self) -> PathBuf {
        match &self.paths.plugins_dir {
            Some(dir) if !dir.as_os_str().is_empty() => dir.clone(),
            _ => self.paths.data_dir.join("plugins"),
        }
    }

    /// Whether the plugin folder is another one than `plugins` in the data directory.
    pub fn plugins_dir_moved(&self) -> bool {
        !same_path(&self.plugins_dir(), &self.paths.data_dir.join("plugins"))
    }

    /// The path rules of `paths.plugins_dir`, once it is absolute: never a system path (a
    /// device namespace, `/proc`, `/sys`, `/dev`, the root of a drive or file system, the system
    /// folders of the operating system), never the data directory, a folder above it or another
    /// folder inside it (Kalzit runs, backs up and protects that one as its own), and never the
    /// folder of the configuration file.
    pub fn check_plugins_dir(&self) -> Result<()> {
        let Some(dir) = self.paths.plugins_dir.as_ref().filter(|d| !d.as_os_str().is_empty()) else {
            return Ok(());
        };
        let refused = |why: &str| anyhow::anyhow!("paths.plugins_dir \"{}\" {why}", dir.display());
        if dir.is_relative() {
            return Err(refused("is not an absolute path"));
        }
        let normalized = lexical(dir);
        if is_system_folder(&normalized) {
            return Err(refused("is a system path; choose a folder of its own for the plugins"));
        }
        let data = lexical(&self.paths.data_dir);
        if same_path(&normalized, &data.join("plugins")) {
            return Ok(());
        }
        if within(&self.paths.data_dir, dir) {
            return Err(refused("is the data directory or a folder above it"));
        }
        if within(dir, &self.paths.data_dir) {
            return Err(refused(
                "lies inside the data directory; leave it out to use the plugins folder there, or choose a folder \
                 outside it",
            ));
        }
        if let Some(folder) = self.config_file.as_ref().and_then(|f| f.parent())
            && same_path(&normalized, &lexical(folder))
        {
            return Err(refused("is the folder of the configuration file"));
        }
        Ok(())
    }

    /// The database URL, defaulting to `kalzit.db` in the data directory.
    pub fn database_url(&self) -> String {
        match &self.database.url {
            Some(url) => url.clone(),
            None => sqlite_url(&self.paths.data_dir.join("kalzit.db")),
        }
    }
}

/// `path` with `.` left out and `..` applied to the part before it, without asking the file
/// system (the folder may not exist yet).
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Two paths name the same folder, as written: without regard to case on Windows, whose file
/// names are compared that way.
fn same_path(a: &Path, b: &Path) -> bool {
    let (a, b) = (lexical(a), lexical(b));
    if cfg!(windows) { a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase() } else { a == b }
}

/// Whether `path` is `folder` or lies inside it, as written or with links resolved, in every
/// pairing: a link in either path cannot move it out of view, also when one of them does not exist
/// yet (a new plugin folder under the real target of a linked data directory, or under a link to
/// it). A missing path is resolved through its nearest existing parent.
fn within(path: &Path, folder: &Path) -> bool {
    let forms = |p: &Path| {
        let fold = |p: PathBuf| if cfg!(windows) { PathBuf::from(p.to_string_lossy().to_lowercase()) } else { p };
        let written = lexical(p);
        [Some(fold(written.clone())), resolved(&written).map(|c| fold(without_verbatim(c)))]
    };
    let (paths, folders) = (forms(path), forms(folder));
    paths.iter().flatten().any(|p| folders.iter().flatten().any(|f| p.starts_with(f)))
}

/// `path` (already lexical) with links resolved: canonical where it exists, otherwise its nearest
/// existing parent canonical with the missing rest added as written.
fn resolved(path: &Path) -> Option<PathBuf> {
    let mut rest = Vec::new();
    let mut current = path;
    loop {
        if let Ok(canonical) = std::fs::canonicalize(current) {
            return Some(rest.iter().rev().fold(canonical, |p: PathBuf, part| p.join(part)));
        }
        rest.push(current.file_name()?.to_os_string());
        current = current.parent()?;
    }
}

/// A canonical Windows path without its `\\?\` prefix (`\\?\C:\x` is `C:\x`, `\\?\UNC\s\x` is
/// `\\s\x`), so it compares with a path as written; other paths stay as they are.
fn without_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy().into_owned();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path,
    }
}

/// System paths no folder of Kalzit's may be: views of the system (`/proc`, `/sys`, `/dev`,
/// device namespaces), the root of a file system or drive, and the folders of the operating
/// system and its programs (`/etc`, `/usr`, `/bin`, `C:\Windows`, `C:\Program Files`, ...).
fn is_system_folder(path: &Path) -> bool {
    if path.parent().is_none() {
        return true;
    }
    if cfg!(windows) {
        let text = path.to_string_lossy().to_lowercase().replace('/', "\\");
        if text.starts_with(r"\\.\") || text.starts_with(r"\\?\globalroot") {
            return true;
        }
        let rest = text.split_once(":\\").map_or("", |(_, rest)| rest);
        let mut parts = rest.split('\\').filter(|p| !p.is_empty());
        let (top, second) = (parts.next().unwrap_or_default(), parts.next());
        return match top {
            "windows" | "program files" | "program files (x86)" => true,
            // `%ProgramData%` itself and Microsoft's folders in it; `%ProgramData%\Kalzit` is fine.
            "programdata" => second.is_none_or(|s| s == "microsoft"),
            _ => false,
        };
    }
    const SYSTEM: &[&str] = &[
        "/proc", "/sys", "/dev", "/run", "/boot", "/etc", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/usr", "/root",
    ];
    SYSTEM.iter().any(|system| path.starts_with(system))
}

/// A SQLite URL for a file path. No `//` after the scheme: sqlx parses the URL, and with `//` a
/// Windows drive letter (`C:`) would be read as a host name. Characters that end the path in a URL
/// are percent-encoded; sqlx decodes them again.
pub fn sqlite_url(path: &Path) -> String {
    format!("sqlite:{}?mode=rwc", sqlite_path(path))
}

fn sqlite_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").replace('%', "%25").replace('?', "%3F").replace('#', "%23")
}

/// A `sqlite:` URL with a relative file path, rebased onto `base`. `None` for every other URL:
/// other engines, absolute paths and in-memory databases.
fn resolve_sqlite_url(url: &str, base: &Path) -> Option<String> {
    let rest = url.strip_prefix("sqlite:")?;
    let rest = rest.strip_prefix("//").unwrap_or(rest);
    let (path, query) = match rest.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (rest, None),
    };
    if path.is_empty() || path.starts_with([':', '/', '\\']) || Path::new(path).is_absolute() {
        return None;
    }
    let joined = format!("sqlite:{}/{path}", sqlite_path(base).trim_end_matches('/'));
    Some(match query {
        Some(query) => format!("{joined}?{query}"),
        None => joined,
    })
}

/// Allowed metrics networks that let more in than meant: loopback (a proxy on the same machine
/// that is not trusted makes every client look local) and a trusted proxy's addresses (its
/// requests count as the proxy's own when it forwards no client address).
fn metrics_network_warnings(config: &Config) -> Vec<String> {
    let m = &config.metrics;
    if !m.enabled {
        return Vec::new();
    }
    let overlaps = |a: &IpNet, b: &IpNet| a.contains(&b.network()) || b.contains(&a.network());
    let loopback: [IpNet; 2] = ["127.0.0.0/8".parse().expect("valid"), "::1/128".parse().expect("valid")];
    let mut warnings = Vec::new();
    for net in &m.allowed_networks {
        if loopback.iter().any(|l| overlaps(net, l)) {
            warnings.push(format!(
                "metrics.allowed_networks contains {net}, which covers this machine: a reverse proxy here that is not \
                 in security.trusted_proxies passes every client in as local (docs/guide/monitoring.md)"
            ));
        }
        if let Some(proxy) = config.security.trusted_proxies.iter().find(|p| overlaps(net, p)) {
            warnings.push(format!(
                "metrics.allowed_networks {net} covers the trusted proxy {proxy}: requests it forwards count with the \
                 client address it names, its own requests with its address (docs/guide/monitoring.md)"
            ));
        }
    }
    warnings
}

/// `server.base_path` as the server uses it: empty, or `/` and segments without a trailing
/// slash (`/kalzit`, `/tools/kalzit`). `/` alone is the root. Only unreserved URL characters, so
/// the path needs no escaping in links, cookies or HTML, and no `.` or `..` segments.
fn normalize_base_path(raw: &str) -> Result<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let valid = trimmed.strip_prefix('/').is_some_and(|rest| {
        rest.split('/').all(|segment| {
            !segment.is_empty()
                && segment != "."
                && segment != ".."
                && segment.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '~'))
        })
    });
    if !valid {
        bail!(
            "server.base_path must be a path like /kalzit: a slash, then letters, digits, - _ . or ~, segments \
             separated by slashes"
        );
    }
    Ok(trimmed.to_string())
}

/// Converts an environment value to the type the setting has, so `KALZIT_TLS_MIN_VERSION=1.3`
/// stays the string "1.3" and `KALZIT_SERVER_REDIRECT_HTTP_TO_HTTPS=off` becomes a bool.
fn env_value(name: &str, raw: &str, default: Option<&toml::Value>, key: &str) -> Result<toml::Value> {
    let trimmed = raw.trim();
    Ok(match default {
        None if !OPTIONAL_KEYS.contains(&key) => bail!("unknown variable {name}: there is no such setting"),
        // Strings, and optional settings without a default (paths, URLs), are taken verbatim.
        None | Some(toml::Value::String(_)) => toml::Value::String(raw.to_string()),
        Some(toml::Value::Integer(_)) => toml::Value::Integer(
            trimmed.parse().with_context(|| format!("{name} must be a whole number, not \"{raw}\""))?,
        ),
        Some(toml::Value::Boolean(_)) => toml::Value::Boolean(match trimmed.to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" | "on" => true,
            "false" | "0" | "no" | "off" => false,
            _ => bail!("{name} must be true or false, not \"{raw}\""),
        }),
        // Lists: a TOML array (`["10.0.0.0/8"]`) or comma-separated values.
        Some(toml::Value::Array(_)) => match toml::from_str::<toml::Table>(&format!("v = {trimmed}")) {
            Ok(mut t) if matches!(t.get("v"), Some(toml::Value::Array(_))) => {
                t.remove("v").unwrap_or(toml::Value::Array(Vec::new()))
            }
            _ => toml::Value::Array(
                raw.split(',')
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(|v| toml::Value::String(v.to_string()))
                    .collect(),
            ),
        },
        Some(other) => bail!("{name}: a setting of type {} cannot come from the environment", other.type_str()),
    })
}

/// Takes the database URL from a file when `KALZIT_DATABASE_URL` does not set one: the file
/// `KALZIT_DATABASE_URL_FILE` names, else the credential `kalzit-database-url` in
/// `credentials_dir`. The URL is added to `env` as `KALZIT_DATABASE_URL` (so it wins over
/// `kalzit.toml` and shows as set by the environment); the file it came from is returned.
/// Errors name the file, never its content.
fn database_url_from_file(env: &mut Vec<(String, String)>, credentials_dir: Option<&Path>) -> Result<Option<PathBuf>> {
    let get = |env: &[(String, String)], name: &str| {
        env.iter().find(|(n, _)| n == name).map(|(_, v)| v.trim().to_string()).filter(|v| !v.is_empty())
    };
    if get(env, "KALZIT_DATABASE_URL").is_some() {
        return Ok(None);
    }
    let path = match get(env, "KALZIT_DATABASE_URL_FILE") {
        Some(p) => PathBuf::from(p),
        None => match credentials_dir.map(|d| d.join(DATABASE_URL_CREDENTIAL)).filter(|p| p.is_file()) {
            Some(p) => p,
            None => return Ok(None),
        },
    };
    let text =
        std::fs::read_to_string(&path).with_context(|| format!("reading the database URL from {}", path.display()))?;
    let url = text.trim();
    if url.is_empty() {
        bail!("the database URL file {} is empty", path.display());
    }
    env.retain(|(n, _)| n != "KALZIT_DATABASE_URL");
    env.push(("KALZIT_DATABASE_URL".into(), url.to_string()));
    Ok(Some(path))
}

pub const DATABASE_PASSWORD_IN_FILE: &str = "config.database_password_in_file";

/// Whether a database URL carries a password (`postgres://user:secret@host`, or `password=` in
/// its query).
fn url_has_password(text: &str) -> bool {
    url::Url::parse(text).is_ok_and(|u| {
        u.password().is_some_and(|p| !p.is_empty())
            || u.query_pairs().any(|(k, v)| k.eq_ignore_ascii_case("password") && !v.is_empty())
    })
}

fn default_config_paths() -> Vec<PathBuf> {
    let mut paths = vec![PathBuf::from("kalzit.toml")];
    #[cfg(windows)]
    if let Some(folder) = program_data_folder() {
        paths.push(folder.join("kalzit.toml"));
    }
    #[cfg(unix)]
    paths.push(PathBuf::from("/etc/kalzit/kalzit.toml"));
    paths
}

/// A configuration error as it may go where other users can read it (the Windows event log):
/// the context and, for a TOML error, only its position. The TOML error quotes the offending
/// line of the file, and a type error the value, either of which may be a password or a
/// database URL; `kalzit check-config` and the console show the full text.
pub fn error_for_shared_log(e: &anyhow::Error) -> String {
    e.chain()
        .map(|cause| match cause.downcast_ref::<toml::de::Error>() {
            Some(toml) => {
                let text = toml.to_string();
                let first = text.lines().next().unwrap_or_default().trim();
                if first.starts_with("TOML parse error at line") {
                    first.to_string()
                } else {
                    "a setting has a value of the wrong type".to_string()
                }
            }
            None => cause.to_string(),
        })
        .collect::<Vec<_>>()
        .join(": ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_configuration_error_for_the_event_log_keeps_the_position_but_not_the_line() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("kalzit.toml");
        std::fs::write(&file, "[database]\nurl = \"postgres://kalzit:s3cr3t-pass@db/kalzit\n").unwrap();
        let e = Config::from_file(Some(&file), env(&[])).unwrap_err();
        assert!(format!("{e:#}").contains("s3cr3t-pass"), "the full text quotes the line: {e:#}");
        let shared = error_for_shared_log(&e);
        assert!(!shared.contains("s3cr3t-pass") && !shared.contains("postgres://"), "{shared}");
        assert!(shared.contains("parsing TOML: TOML parse error at line 2, column"), "{shared}");
        assert!(shared.starts_with("in configuration "), "{shared}");

        // A value of the wrong type is named without the value.
        std::fs::write(&file, "[smtp]\npassword = 424242424242\n").unwrap();
        let e = Config::from_file(Some(&file), env(&[])).unwrap_err();
        let shared = error_for_shared_log(&e);
        assert!(!shared.contains("424242424242"), "{shared}");
    }

    #[test]
    fn the_data_directory_is_found_in_a_configuration_that_does_not_load() {
        if std::env::var_os("KALZIT_PATHS_DATA_DIR").is_some() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("kalzit.toml");
        std::fs::write(&file, "[paths]\ndata_dir = \"daten\"\n\n[unknown]\nkey = 1\n").unwrap();
        assert!(Config::load(Some(&file)).is_err());
        assert_eq!(Config::data_dir_hint(Some(&file)), Some(std::path::absolute(dir.path()).unwrap().join("daten")));
        std::fs::write(&file, "not toml at all").unwrap();
        assert_eq!(Config::data_dir_hint(Some(&file)), default_data_dir());
    }

    fn env(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn the_database_url_comes_from_a_file_or_credential_unless_the_variable_sets_it() {
        let dir = tempfile::tempdir().unwrap();
        let creds = dir.path().join("creds");
        std::fs::create_dir(&creds).unwrap();
        std::fs::write(creds.join(DATABASE_URL_CREDENTIAL), "postgres://k:cred@db/k\n").unwrap();
        let file = dir.path().join("url");
        std::fs::write(&file, "postgres://k:p%2Fw@db/k\n").unwrap();
        let file_var = ("KALZIT_DATABASE_URL_FILE".to_string(), file.display().to_string());
        let url_of =
            |env: &[(String, String)]| env.iter().find(|(n, _)| n == "KALZIT_DATABASE_URL").map(|(_, v)| v.clone());

        // The variable wins over the file and the credential.
        let mut e = env(&[("KALZIT_DATABASE_URL", "postgres://k:env@db/k")]);
        e.push(file_var.clone());
        assert_eq!(database_url_from_file(&mut e, Some(&creds)).unwrap(), None);
        assert_eq!(url_of(&e).as_deref(), Some("postgres://k:env@db/k"));

        // The file wins over the credential; an empty variable counts as unset.
        let mut e = env(&[("KALZIT_DATABASE_URL", "")]);
        e.push(file_var);
        assert_eq!(database_url_from_file(&mut e, Some(&creds)).unwrap(), Some(file.clone()));
        assert_eq!(url_of(&e).as_deref(), Some("postgres://k:p%2Fw@db/k"));
        assert_eq!(e.iter().filter(|(n, _)| n == "KALZIT_DATABASE_URL").count(), 1);

        // Then the credential, which wins over kalzit.toml and counts as set by the environment.
        let mut e = env(&[]);
        assert!(database_url_from_file(&mut e, Some(&creds)).unwrap().is_some());
        let c = Config::from_sources("[database]\nurl = 'sqlite:x.db'\n", e).unwrap();
        assert_eq!(c.database.url.as_deref(), Some("postgres://k:cred@db/k"));
        assert_eq!(c.source("database.url"), Source::Environment);

        // Nothing configured: the environment stays as it is.
        let mut e = env(&[]);
        assert_eq!(database_url_from_file(&mut e, Some(dir.path())).unwrap(), None);
        assert_eq!(database_url_from_file(&mut e, None).unwrap(), None);
        assert!(e.is_empty());
    }

    #[test]
    fn a_database_url_file_never_shows_its_content_in_errors() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing");
        let mut e = env(&[("KALZIT_DATABASE_URL_FILE", missing.to_str().unwrap())]);
        let err = format!("{:#}", database_url_from_file(&mut e, None).unwrap_err());
        assert!(err.contains("missing"), "{err}");
        let blank = dir.path().join("blank");
        std::fs::write(&blank, " \n").unwrap();
        let mut e = env(&[("KALZIT_DATABASE_URL_FILE", blank.to_str().unwrap())]);
        assert!(database_url_from_file(&mut e, None).is_err());
        // A URL that is not valid is refused without repeating it.
        let bad = dir.path().join("bad");
        std::fs::write(&bad, "mysql://k:secret-pw@db/k").unwrap();
        let mut e = env(&[("KALZIT_DATABASE_URL_FILE", bad.to_str().unwrap())]);
        database_url_from_file(&mut e, None).unwrap();
        let err = format!("{:#}", Config::from_sources("", e).unwrap_err());
        assert!(!err.contains("secret-pw"), "{err}");
    }

    #[test]
    fn defaults_listen_on_http_only() {
        let c = Config::from_sources("", env(&[])).unwrap();
        assert_eq!(c.http_addr().unwrap().port(), 3000);
        assert!(c.https_addr().is_none());
    }

    #[test]
    fn network_route_keys_are_checked_when_the_configuration_loads() {
        let ok = Config::from_sources(
            "[network.routes]\ncatalog = \"direct\"\n\"ai:openai\" = \"standard\"\n",
            env(&[("KALZIT_NETWORK_ROUTE_MAP", "direct")]),
        )
        .unwrap();
        assert_eq!(ok.network.routes.get("map").map(String::as_str), Some("direct"));
        assert!(ok.env_keys.contains("network.routes.map"));
        // A typo in the file or in a variable is an error, never a route that is ignored.
        let e = Config::from_sources("[network.routes]\ncatlog = \"direct\"\n", env(&[])).unwrap_err();
        assert!(format!("{e:#}").contains("catlog is not a route"), "{e:#}");
        let e = Config::from_sources("", env(&[("KALZIT_NETWORK_ROUTE_MAPS", "direct")])).unwrap_err();
        assert!(format!("{e:#}").contains("maps is not a route"), "{e:#}");
        let e = Config::from_sources("[network.routes]\nmap = \" \"\n", env(&[])).unwrap_err();
        assert!(format!("{e:#}").contains("map names no profile"), "{e:#}");
        let twice = "[[network.profile]]\nid = \"p\"\nname = \"P\"\n[[network.profile]]\nid = \"p\"\nname = \"Q\"\n";
        let e = Config::from_sources(twice, env(&[])).unwrap_err();
        assert!(format!("{e:#}").contains("the id p is used twice"), "{e:#}");
    }

    #[test]
    fn environment_wins_over_file() {
        let c = Config::from_sources(
            "[server]\nhttp_addr = \"127.0.0.1:4000\"\n",
            env(&[("KALZIT_SERVER_HTTP_ADDR", "127.0.0.1:5000"), ("KALZIT_SESSIONS_LIFETIME_HOURS", "12")]),
        )
        .unwrap();
        assert_eq!(c.server.http_addr, "127.0.0.1:5000");
        assert_eq!(c.sessions.lifetime_hours, 12);
    }

    #[test]
    fn environment_reads_lists_and_bools() {
        let c = Config::from_sources(
            "",
            env(&[
                ("KALZIT_SECURITY_TRUSTED_PROXIES", "[\"10.0.0.0/8\", \"::1/128\"]"),
                ("KALZIT_SECURITY_HSTS", "false"),
            ]),
        )
        .unwrap();
        assert_eq!(c.security.trusted_proxies.len(), 2);
        assert!(!c.security.hsts);
    }

    #[test]
    fn the_forwarding_header_is_one_of_two() {
        assert_eq!(Config::from_sources("", env(&[])).unwrap().security.forwarded_headers, "x-forwarded");
        let c = Config::from_sources("[security]\nforwarded_headers = \"forwarded\"\n", env(&[])).unwrap();
        assert_eq!(c.security.forwarded_headers, "forwarded");
        assert_eq!(c.source("security.forwarded_headers"), Source::File);
        let c = Config::from_sources(
            "[security]\nforwarded_headers = \"forwarded\"\n",
            env(&[("KALZIT_SECURITY_FORWARDED_HEADERS", "x-forwarded")]),
        )
        .unwrap();
        assert_eq!(c.security.forwarded_headers, "x-forwarded");
        assert_eq!(c.source("security.forwarded_headers"), Source::Environment);
        let e = Config::from_sources("", env(&[("KALZIT_SECURITY_FORWARDED_HEADERS", "both")])).unwrap_err();
        assert!(format!("{e:#}").contains("security.forwarded_headers"), "{e:#}");
    }

    #[test]
    fn the_base_path_is_normalized_and_checked() {
        let base =
            |raw: &str| Config::from_sources("", env(&[("KALZIT_SERVER_BASE_PATH", raw)])).map(|c| c.server.base_path);
        assert_eq!(Config::from_sources("", env(&[])).unwrap().server.base_path, "");
        assert_eq!(base("/kalzit").unwrap(), "/kalzit");
        assert_eq!(base(" /kalzit/ ").unwrap(), "/kalzit");
        assert_eq!(base("/tools/kalzit.v2~x").unwrap(), "/tools/kalzit.v2~x");
        assert_eq!(base("/").unwrap(), "");
        assert_eq!(base("").unwrap(), "");
        for wrong in ["kalzit", "/a//b", "/a/../b", "/./a", "/kal zit", "/k\"", "/a?b", "/a%20b", "//host/x"] {
            let e = base(wrong).unwrap_err();
            assert!(format!("{e:#}").contains("server.base_path"), "{wrong}: {e:#}");
        }
        let c =
            Config::from_sources("[server]\nbase_path = \"/kalzit/\"\npublic_url = \"https://x.example/\"\n", env(&[]))
                .unwrap();
        assert_eq!(c.public_base().as_deref(), Some("https://x.example/kalzit"));
    }

    #[test]
    fn metrics_are_never_open_to_everyone() {
        assert!(!Config::from_sources("", env(&[])).unwrap().metrics.enabled);
        let e = Config::from_sources("[metrics]\nenabled = true\n", env(&[])).unwrap_err();
        assert!(format!("{e:#}").contains("metrics.token"), "{e:#}");
        let e = Config::from_sources("", env(&[("KALZIT_METRICS_ENABLED", "true"), ("KALZIT_METRICS_TOKEN", "short")]))
            .unwrap_err();
        assert!(format!("{e:#}").contains("at least 16"), "{e:#}");
        let e = Config::from_sources(
            "",
            env(&[("KALZIT_METRICS_ENABLED", "true"), ("KALZIT_METRICS_TOKEN", "abababababababababab")]),
        )
        .unwrap_err();
        assert!(format!("{e:#}").contains("different characters"), "{e:#}");
        let c = Config::from_sources(
            "[metrics]\nenabled = true\nallowed_networks = [\"127.0.0.1/32\", \"10.1.0.0/16\", \"192.168.0.0/24\"]\n\
             [security]\ntrusted_proxies = [\"10.1.2.3/32\"]\n",
            env(&[]),
        )
        .unwrap();
        assert_eq!(c.warnings.len(), 2, "{:?}", c.warnings);
        assert!(c.warnings[0].contains("127.0.0.1/32") && c.warnings[1].contains("10.1.2.3/32"), "{:?}", c.warnings);
        let c = Config::from_sources(
            "[metrics]\nenabled = true\n",
            env(&[("KALZIT_METRICS_TOKEN", "0123456789abcdef"), ("KALZIT_METRICS_ALLOWED_NETWORKS", "10.0.0.0/8")]),
        )
        .unwrap();
        assert_eq!(c.metrics.allowed_networks, vec!["10.0.0.0/8".parse::<IpNet>().unwrap()]);
        assert!(c.warnings.is_empty());
        // A token in the file works, with a warning at start.
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("kalzit.toml");
        std::fs::write(&file, "[metrics]\nenabled = true\ntoken = \"0123456789abcdef\"\n").unwrap();
        let c = Config::from_file(Some(&file), env(&[("KALZIT_PATHS_DATA_DIR", "/data")])).unwrap();
        assert!(c.warnings.iter().any(|w| w.contains("KALZIT_METRICS_TOKEN")), "{:?}", c.warnings);
    }

    #[test]
    fn file_keys_record_what_the_file_sets() {
        let c = Config::from_sources(
            "[sessions]\nlifetime_hours = 720\n",
            env(&[("KALZIT_SESSIONS_IDLE_TIMEOUT_HOURS", "3")]),
        )
        .unwrap();
        // The file names the default value; the environment is not the file.
        assert_eq!(c.file_keys.iter().collect::<Vec<_>>(), ["sessions.lifetime_hours"]);
        assert!(Config::from_sources("", env(&[])).unwrap().file_keys.is_empty());
    }

    #[test]
    fn runtime_setting_variables_pass_through() {
        for name in ["KALZIT_SETTING_AUDIT_RETENTION_DAYS", "KALZIT_setting_audit_retention_days"] {
            let c = Config::from_sources("", env(&[(name, "30")]));
            assert!(c.is_ok(), "{name}: {:?}", c.err());
        }
    }

    #[test]
    fn unrelated_environment_is_ignored() {
        assert!(Config::from_sources("", env(&[("KALZIT_CONFIG", "x"), ("PATH", "y")])).is_ok());
        // The secrets key and the test database URLs are read elsewhere, not settings.
        assert!(Config::from_sources("", env(&[("KALZIT_SECRETS_KEY", "x"), ("KALZIT_TEST_MYSQL_URL", "y")])).is_ok());
    }

    #[test]
    fn environment_values_take_the_setting_type() {
        let c = Config::from_sources(
            "",
            env(&[
                ("KALZIT_TLS_MIN_VERSION", "1.3"),
                ("KALZIT_PATHS_DATA_DIR", "2024"),
                ("KALZIT_SERVER_REDIRECT_HTTP_TO_HTTPS", "off"),
                ("KALZIT_SECURITY_TRUSTED_PROXIES", "10.0.0.0/8, 192.168.0.0/16"),
                ("KALZIT_SERVER_PUBLIC_URL", "https://kalzit.example.com"),
            ]),
        )
        .unwrap();
        assert_eq!(c.tls.min_version, "1.3");
        assert_eq!(c.paths.data_dir, PathBuf::from("2024"));
        assert!(!c.server.redirect_http_to_https);
        assert_eq!(c.security.trusted_proxies.len(), 2);
        assert_eq!(c.server.public_url.as_deref(), Some("https://kalzit.example.com"));
    }

    #[test]
    fn misspelled_variables_are_rejected() {
        for name in ["KALZIT_SERVR_HTTP_ADDR", "KALZIT_SERVER_HTTP_PORT"] {
            let err = Config::from_sources("", env(&[(name, "1")])).unwrap_err();
            assert!(format!("{err:#}").contains(name), "{err:#}");
        }
        let err = Config::from_sources("", env(&[("KALZIT_SESSIONS_LIFETIME_HOURS", "viele")])).unwrap_err();
        assert!(format!("{err:#}").contains("whole number"), "{err:#}");
    }

    #[test]
    fn empty_optional_variables_mean_unset() {
        let c = Config::from_sources(
            "[database]\nurl = \"postgres://db/x\"\n",
            env(&[("KALZIT_DATABASE_URL", ""), ("KALZIT_TLS_CERT_FILE", "  ")]),
        )
        .unwrap();
        assert!(c.database.url.is_none() && c.tls.cert_file.is_none());
    }

    #[test]
    fn out_of_range_values_are_rejected() {
        for toml in [
            "[security]\nlogin_max_failures = 0\n",
            "[security]\nlogin_window_secs = 0\n",
            "[security]\nsetup_max_failures = 0\n",
            "[security]\nsetup_window_secs = 0\n",
            "[database]\nmax_connections = 0\n",
            "[server]\npublic_url = \"https://\"\n",
            "[server]\npublic_url = \"https://x.example/sub\"\n",
            "[server]\npublic_url = \"https://user@x.example\"\n",
            "[server]\npublic_url = \"https://x.example:abc\"\n",
            "[server]\npublic_url = \"https://x.example?x=1\"\n",
            "[sessions]\nlifetime_hours = 9999999999\n",
            "[log]\nlevel = \"kalzit=nonsense[\"\n",
            "[log]\nevent_log = \"info\"\n",
            "[database]\nkeepalive_secs = 5\n",
            "[database]\nkeepalive_secs = 7201\n",
            "[database]\nidle_timeout_secs = 0\n",
            "[database]\nidle_timeout_secs = 9\n",
            "[database]\nidle_timeout_secs = 86401\n",
        ] {
            assert!(Config::from_sources(toml, env(&[])).is_err(), "{toml}");
        }
    }

    #[test]
    fn database_keepalive_and_idle_time_are_read() {
        let c = Config::from_sources("", env(&[])).unwrap();
        assert_eq!((c.database.keepalive_secs, c.database.idle_timeout_secs), (60, 180));
        let off = Config::from_sources("[database]\nkeepalive_secs = 0\nidle_timeout_secs = 10\n", env(&[])).unwrap();
        assert_eq!((off.database.keepalive_secs, off.database.idle_timeout_secs), (0, 10));
        let from_env = Config::from_sources(
            "",
            env(&[("KALZIT_DATABASE_KEEPALIVE_SECS", "30"), ("KALZIT_DATABASE_IDLE_TIMEOUT_SECS", "86400")]),
        )
        .unwrap();
        assert_eq!((from_env.database.keepalive_secs, from_env.database.idle_timeout_secs), (30, 86_400));
        let link = crate::db::PgLink::from_config(&off.database);
        assert_eq!(link.keepalive, None);
        assert_eq!(link.keepalive_statement(), None);
        let link = crate::db::PgLink::from_config(&from_env.database);
        let sql = link.keepalive_statement().unwrap();
        assert!(
            sql.contains("'tcp_keepalives_idle', '30'") && sql.contains("'tcp_keepalives_interval', '10'"),
            "{sql}"
        );
    }

    #[test]
    fn the_event_log_takes_errors_unless_set() {
        assert_eq!(Config::from_sources("", env(&[])).unwrap().log.event_log, "errors");
        let warnings = Config::from_sources("[log]\nevent_log = \"warnings\"\n", env(&[])).unwrap();
        assert_eq!(warnings.log.event_log, "warnings");
        let off = Config::from_sources("[log]\nevent_log = \"warnings\"\n", env(&[("KALZIT_LOG_EVENT_LOG", "off")]));
        assert_eq!(off.unwrap().log.event_log, "off");
    }

    #[test]
    fn unknown_keys_are_rejected() {
        let err = Config::from_sources("[server]\nhttp_port = 3000\n", env(&[])).unwrap_err();
        assert!(format!("{err:#}").contains("http_port"), "{err:#}");
    }

    #[test]
    fn https_takes_both_certificate_files_or_none() {
        let half = "[server]\nhttps_addr = \"0.0.0.0:3443\"\n[tls]\ncert_file = \"cert.pem\"\n";
        let err = Config::from_sources(half, env(&[])).unwrap_err();
        assert!(format!("{err:#}").contains("tls.key_file"), "{err:#}");
        let err = Config::from_sources("[tls]\nkey_file = \"key.pem\"\n", env(&[])).unwrap_err();
        assert!(format!("{err:#}").contains("tls.cert_file"), "{err:#}");
        // Without files, ACME provides the certificate.
        let c = Config::from_sources("[server]\nhttps_addr = \"0.0.0.0:3443\"\n", env(&[])).unwrap();
        assert!(c.https_addr().is_some() && c.tls.cert_file.is_none());
    }

    #[test]
    fn no_listener_is_rejected() {
        assert!(Config::from_sources("[server]\nhttp_addr = \"\"\n", env(&[])).is_err());
    }

    #[test]
    fn sqlite_url_uses_forward_slashes() {
        let c = Config::from_sources("[paths]\ndata_dir = 'C:\\ProgramData\\Kalzit'\n", env(&[])).unwrap();
        assert_eq!(c.database_url(), "sqlite:C:/ProgramData/Kalzit/kalzit.db?mode=rwc");
        assert_eq!(sqlite_url(Path::new("/srv/a?b#c%d.db")), "sqlite:/srv/a%3Fb%23c%25d.db?mode=rwc");
    }

    #[cfg(windows)]
    #[test]
    fn default_data_dir_is_under_program_data() {
        assert_eq!(
            windows_data_dir(Some(r"C:\ProgramData".into())),
            Some(PathBuf::from(r"C:\ProgramData\Kalzit\data"))
        );
        assert_eq!(windows_data_dir(None), None);
        assert_eq!(windows_data_dir(Some("relative".into())), None);
        let c = Config::from_sources("", env(&[])).unwrap();
        assert!(c.paths.data_dir.ends_with(r"Kalzit\data"), "{}", c.paths.data_dir.display());
        assert!(c.database_url().ends_with("/Kalzit/data/kalzit.db?mode=rwc"), "{}", c.database_url());
    }

    #[cfg(not(windows))]
    #[test]
    fn default_data_dir_is_var_lib() {
        assert_eq!(default_data_dir(), Some(PathBuf::from("/var/lib/kalzit")));
        let c = Config::from_sources("", env(&[])).unwrap();
        assert_eq!(c.paths.data_dir, PathBuf::from("/var/lib/kalzit"));
        assert_eq!(c.database_url(), "sqlite:/var/lib/kalzit/kalzit.db?mode=rwc");
    }

    #[test]
    fn a_relative_data_dir_in_the_file_is_relative_to_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("kalzit.toml");
        std::fs::write(&file, "[paths]\ndata_dir = \"store\"\n").unwrap();
        let c = Config::from_file(Some(&file), env(&[])).unwrap();
        assert_eq!(c.source("paths.data_dir"), Source::File);
        assert_eq!(c.paths.data_dir, dir.path().join("store"));
        assert!(c.warnings.is_empty());

        let absolute = dir.path().join("elsewhere");
        let toml = format!("[paths]\ndata_dir = '{}'\n", absolute.display());
        std::fs::write(&file, toml).unwrap();
        assert_eq!(Config::from_file(Some(&file), env(&[])).unwrap().paths.data_dir, absolute);
    }

    #[test]
    fn a_database_password_in_the_file_is_flagged() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("kalzit.toml");
        for (url, flagged) in [
            ("postgres://kalzit:secret@db:5432/kalzit", true),
            ("postgres://kalzit@db/kalzit?password=secret", true),
            ("postgres://kalzit@db/kalzit", false),
            ("sqlite:kalzit.db", false),
        ] {
            std::fs::write(&file, format!("[database]\nurl = \"{url}\"\n")).unwrap();
            let c = Config::from_file(Some(&file), env(&[])).unwrap();
            assert_eq!(c.warning_codes().contains(&DATABASE_PASSWORD_IN_FILE), flagged, "{url}");
            assert_eq!(c.warnings.iter().any(|w| w.contains("database password")), flagged, "{url}");
        }
        // From the environment it is not in the file.
        std::fs::write(&file, "").unwrap();
        let c = Config::from_file(Some(&file), env(&[("KALZIT_DATABASE_URL", "postgres://k:s@db/k")])).unwrap();
        assert!(c.warning_codes().is_empty());
    }

    #[test]
    fn the_environment_overrides_the_data_dir() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("kalzit.toml");
        std::fs::write(&file, "[paths]\ndata_dir = \"store\"\n").unwrap();
        let absolute = dir.path().join("from-env");
        let c = Config::from_file(Some(&file), env(&[("KALZIT_PATHS_DATA_DIR", &absolute.to_string_lossy())])).unwrap();
        assert_eq!(c.source("paths.data_dir"), Source::Environment);
        assert_eq!(c.paths.data_dir, absolute);
        assert!(c.warnings.is_empty());

        // A relative path from the environment stays relative to the working directory, with a warning.
        let c = Config::from_file(Some(&file), env(&[("KALZIT_PATHS_DATA_DIR", "rel")])).unwrap();
        assert_eq!(c.paths.data_dir, std::env::current_dir().unwrap().join("rel"));
        assert_eq!(c.warnings.len(), 1);
        assert!(c.warnings[0].contains("working directory"), "{}", c.warnings[0]);

        let err = Config::from_sources("", env(&[("KALZIT_PATHS_DATA_DIR", " ")])).unwrap_err();
        assert!(format!("{err:#}").contains("paths.data_dir"), "{err:#}");
    }

    /// `KALZIT_CONFIG=conf/kalzit.toml`: paths in the file are relative to `conf`, not to the
    /// working directory.
    #[test]
    fn paths_in_a_relatively_named_file_are_relative_to_its_folder() {
        let dir = tempfile::Builder::new().prefix("config-test").tempdir_in(".").unwrap();
        let relative = PathBuf::from(dir.path().file_name().unwrap());
        let file = relative.join("kalzit.toml");
        std::fs::write(
            &file,
            "[paths]\ndata_dir = \"store\"\n[tls]\ncert_file = \"certs/cert.pem\"\nkey_file = \"certs/key.pem\"\n\
             [database]\nurl = \"sqlite:db/kalzit.db?mode=rwc\"\n",
        )
        .unwrap();
        let folder = std::path::absolute(&relative).unwrap();
        let c = Config::from_file(Some(&file), env(&[])).unwrap();
        assert_eq!(c.paths.data_dir, folder.join("store"));
        assert_eq!(c.tls.cert_file, Some(folder.join("certs/cert.pem")));
        assert_eq!(c.tls.key_file, Some(folder.join("certs/key.pem")));
        assert_eq!(c.database_url(), format!("sqlite:{}/db/kalzit.db?mode=rwc", sqlite_path(&folder)));

        // Values from the environment are not rebased onto the file's folder.
        let c = Config::from_file(
            Some(&file),
            env(&[("KALZIT_TLS_CERT_FILE", "env.pem"), ("KALZIT_DATABASE_URL", "sqlite:env.db")]),
        )
        .unwrap();
        assert_eq!(c.tls.cert_file, Some(PathBuf::from("env.pem")));
        assert_eq!(c.database_url(), "sqlite:env.db");
    }

    #[test]
    fn a_database_url_without_scheme_slashes_is_refused_without_echo() {
        for url in [
            "postgres:/u:secret@db/k",
            "postgres:u:secret@db/k",
            "mysql:/u:secret@h:3306/db",
            "postgres:x://u:secret@db",
        ] {
            let err = Config::from_sources("", env(&[("KALZIT_DATABASE_URL", url)])).unwrap_err();
            let text = format!("{err:#}");
            assert!(text.contains("postgres://user:pass@host/db"), "{text}");
            assert!(!text.contains("secret"), "the value is echoed: {text}");
            let toml = format!("[database]\nurl = \"{url}\"\n");
            let text = format!("{:#}", Config::from_sources(&toml, env(&[])).unwrap_err());
            assert!(!text.contains("secret"), "the value is echoed: {text}");
        }
        for url in ["postgres://u:p@db/k", "postgresql://h/db", "sqlite:data/k.db", "sqlite::memory:"] {
            assert!(Config::from_sources("", env(&[("KALZIT_DATABASE_URL", url)])).is_ok(), "{url}");
        }
    }

    #[test]
    fn only_sqlite_and_postgres_hold_kalzits_own_data() {
        for url in ["mysql://u:secret@h/db", "mariadb://u:secret@h/db", "mssql://u:secret@h/db", "redis://:secret@h"] {
            for (toml, vars) in [
                (format!("[database]\nurl = \"{url}\"\n"), env(&[])),
                (String::new(), env(&[("KALZIT_DATABASE_URL", url)])),
            ] {
                let text = format!("{:#}", Config::from_sources(&toml, vars).unwrap_err());
                assert!(text.contains("Kalzit's own database must be SQLite or PostgreSQL"), "{text}");
                assert!(!text.contains("secret"), "the value is echoed: {text}");
            }
        }
        for url in ["postgres://h/db", "PostgreSQL://h/db", "sqlite:k.db"] {
            assert!(Config::from_sources("", env(&[("KALZIT_DATABASE_URL", url)])).is_ok(), "{url}");
        }
    }

    #[test]
    fn only_relative_sqlite_urls_are_rebased() {
        let base = Path::new("/etc/kalzit");
        assert_eq!(resolve_sqlite_url("sqlite:k.db", base).as_deref(), Some("sqlite:/etc/kalzit/k.db"));
        assert_eq!(
            resolve_sqlite_url("sqlite://k.db?mode=rwc", base).as_deref(),
            Some("sqlite:/etc/kalzit/k.db?mode=rwc")
        );
        for url in ["sqlite::memory:", "sqlite:/var/k.db", "sqlite:", "postgres://h/db", "postgresql://h/db"] {
            assert_eq!(resolve_sqlite_url(url, base), None, "{url}");
        }
    }

    #[test]
    fn the_plugin_folder_follows_the_path_rules() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("conf").join("kalzit.toml");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let write = |paths: &str| std::fs::write(&file, format!("[paths]\ndata_dir = \"data\"\n{paths}")).unwrap();

        // Not set: `plugins` in the data directory.
        write("");
        let c = Config::from_file(Some(&file), env(&[])).unwrap();
        assert_eq!(c.plugins_dir(), dir.path().join("conf").join("data").join("plugins"));
        assert!(!c.plugins_dir_moved());

        // Relative in the file: against the file's folder.
        write("plugins_dir = \"../plugin-store\"\n");
        let c = Config::from_file(Some(&file), env(&[])).unwrap();
        assert_eq!(c.source("paths.plugins_dir"), Source::File);
        assert_eq!(c.plugins_dir(), dir.path().join("conf").join("../plugin-store"));
        assert!(c.plugins_dir_moved());
        assert!(c.warnings.is_empty());

        // `plugins` in the data directory, spelled out, is the default place.
        write("plugins_dir = \"data/./plugins\"\n");
        assert!(!Config::from_file(Some(&file), env(&[])).unwrap().plugins_dir_moved());

        // From the environment: against the working directory, with a warning; empty is the default.
        write("");
        let c = Config::from_file(Some(&file), env(&[("KALZIT_PATHS_PLUGINS_DIR", "rel-plugins")])).unwrap();
        assert_eq!(c.plugins_dir(), std::env::current_dir().unwrap().join("rel-plugins"));
        assert!(c.warnings.iter().any(|w| w.contains("KALZIT_PATHS_PLUGINS_DIR")), "{:?}", c.warnings);
        let c = Config::from_file(Some(&file), env(&[("KALZIT_PATHS_PLUGINS_DIR", "")])).unwrap();
        assert!(!c.plugins_dir_moved());

        // Refused: the data directory, a folder above it, another folder inside it, the
        // configuration's folder.
        for refused in ["data", ".", "..", "data/updates", "data/plugins/sub"] {
            write(&format!("plugins_dir = \"{refused}\"\n"));
            let err = Config::from_file(Some(&file), env(&[])).unwrap_err();
            assert!(format!("{err:#}").contains("paths.plugins_dir"), "{refused}: {err:#}");
        }
    }

    #[test]
    fn system_paths_are_no_plugin_folder() {
        let system: &[&str] = if cfg!(windows) {
            &[r"C:\", r"C:\Windows\plugins", r"c:\program files\Kalzit", r"C:\ProgramData", r"\\.\pipe\x"]
        } else {
            &["/", "/proc/kalzit", "/sys", "/dev/shm/plugins", "/etc/kalzit/plugins", "/usr/lib/kalzit"]
        };
        for path in system {
            assert!(is_system_folder(&lexical(Path::new(path))), "{path}");
        }
        let fine: &[&str] = if cfg!(windows) {
            &[r"D:\Kalzit\plugins", r"C:\ProgramData\Kalzit\plugins"]
        } else {
            &["/srv/kalzit/plugins", "/var/lib/kalzit-plugins", "/opt/kalzit/plugins"]
        };
        for path in fine {
            assert!(!is_system_folder(&lexical(Path::new(path))), "{path}");
        }
        let mut c = Config::default();
        c.paths.data_dir = PathBuf::from(if cfg!(windows) { r"D:\data" } else { "/var/lib/kalzit" });
        c.paths.plugins_dir = Some(PathBuf::from(system[1]));
        assert!(c.check_plugins_dir().is_err());
    }

    /// A data directory reached through a link: a plugin folder that does not exist yet under its
    /// real target is still inside it.
    #[cfg(unix)]
    #[test]
    fn a_linked_data_directory_does_not_hide_a_new_plugin_folder_inside_it() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real-data");
        std::fs::create_dir(&real).unwrap();
        let link = root.path().join("data-link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let mut c = Config::default();
        c.paths.data_dir = link.clone();
        c.paths.plugins_dir = Some(real.join("other-plugins"));
        let err = c.check_plugins_dir().unwrap_err().to_string();
        assert!(err.contains("inside the data directory"), "{err}");
        // The other way round: the link's own path, the folder missing.
        c.paths.data_dir = real.clone();
        c.paths.plugins_dir = Some(link.join("other-plugins"));
        assert!(c.check_plugins_dir().is_err());
        // A folder beside the data directory stays fine.
        c.paths.plugins_dir = Some(root.path().join("plugins"));
        c.check_plugins_dir().unwrap();
    }

    #[test]
    fn canonical_windows_paths_compare_as_written() {
        if cfg!(windows) {
            assert_eq!(without_verbatim(PathBuf::from(r"\\?\C:\data")), PathBuf::from(r"C:\data"));
            assert_eq!(without_verbatim(PathBuf::from(r"\\?\UNC\server\share\x")), PathBuf::from(r"\\server\share\x"));
            assert_eq!(without_verbatim(PathBuf::from(r"\\?\Volume{1}\x")), PathBuf::from(r"\\?\Volume{1}\x"));
        }
        assert_eq!(without_verbatim(PathBuf::from("/var/lib/kalzit")), PathBuf::from("/var/lib/kalzit"));
    }

    #[test]
    fn quiet_libraries_log_from_warn_unless_named() {
        assert_eq!(log_directives("info"), "info,fast_socks5=warn,sqlx::postgres::notice=warn");
        assert_eq!(log_directives("debug"), "debug,fast_socks5=warn,sqlx::postgres::notice=warn");
        // Named itself, or a module above it: the person's directive counts.
        assert_eq!(log_directives("info,fast_socks5=info"), "info,fast_socks5=info,sqlx::postgres::notice=warn");
        assert_eq!(log_directives("info,sqlx=debug"), "info,sqlx=debug,fast_socks5=warn");
        assert_eq!(log_directives("trace,sqlx,fast_socks5[x]=debug"), "trace,sqlx,fast_socks5[x]=debug");
        // Not a module above it: `sqlx::post` is not `sqlx::postgres`.
        assert_eq!(
            log_directives("info,sqlx::post=info"),
            "info,sqlx::post=info,fast_socks5=warn,sqlx::postgres::notice=warn"
        );
        // A stricter global level, or none, stays as it is: the cap would only let more through.
        assert_eq!(log_directives("error"), "error");
        assert_eq!(log_directives("off"), "off");
        assert_eq!(log_directives("warn"), "warn");
        assert_eq!(log_directives("kalzit=debug"), "kalzit=debug");
        assert_eq!(log_directives("info,error"), "info,error");
        assert_eq!(log_directives(""), "fast_socks5=warn,sqlx::postgres::notice=warn");
        let c = Config::from_sources(
            "[log]
level = \"kalzit=debug,info\"
",
            env(&[]),
        )
        .unwrap();
        assert!(c.log.filter().is_ok());
    }

    /// What the server log writes with the default level: the SOCKS5 client's lines per
    /// connection and PostgreSQL's notices are gone, their warnings and Kalzit's own lines stay.
    #[test]
    fn the_default_log_leaves_out_routine_library_lines() {
        #[derive(Clone, Default)]
        struct Capture(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
        impl std::io::Write for Capture {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let logged = |level: &str| {
            let capture = Capture::default();
            let writer = capture.clone();
            let config = LogConfig { level: level.into(), ..LogConfig::default() };
            let subscriber = tracing_subscriber::fmt()
                .with_env_filter(config.filter().unwrap())
                .with_ansi(false)
                .with_writer(move || writer.clone())
                .finish();
            tracing::subscriber::with_default(subscriber, || {
                tracing::info!(target: "fast_socks5::client", "Connected @ 192.0.2.1:27017");
                tracing::info!(target: "sqlx::postgres::notice", "relation already exists, skipping");
                tracing::warn!(target: "fast_socks5::client", "socks warning stays");
                tracing::info!(target: "kalzit::server", "kalzit line stays");
            });
            String::from_utf8(capture.0.lock().unwrap().clone()).unwrap()
        };
        let text = logged(&LogConfig::default().level);
        assert!(!text.contains("192.0.2.1") && !text.contains("already exists"), "{text}");
        assert!(text.contains("socks warning stays") && text.contains("kalzit line stays"), "{text}");
        // A stricter level is not made louder by the cap.
        for level in ["error", "off", "kalzit=debug"] {
            let text = logged(level);
            assert!(!text.contains("socks warning stays") && !text.contains("192.0.2.1"), "{level}: {text}");
        }
    }
}
