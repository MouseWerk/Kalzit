//! The proxy of a network profile in force (`network`, docs/guide/administration.md, "Outbound
//! connections"): an HTTP, HTTPS or SOCKS5 proxy with its exceptions, sign-in, extra root
//! certificates, pin and connect timeout. Which profile a request takes is `network`'s matter
//! (a Kalzit service, a data source, a contact point); this module checks proxy addresses and
//! hands the proxy to the HTTP client.
//!
//! The proxy never widens what Kalzit may reach: the HTTP client still resolves and checks every
//! target itself before the request goes to the proxy (`http::client_proxied`), and tunnels go to
//! the checked address through the loopback bridge (`network::bridge`), unless the profile lets
//! the proxy resolve names.
//!
//! The settings `network.proxy_url`, `network.no_proxy` and `network.proxy_username` of earlier
//! versions, with the password stored for them, are read into the profile "Standard"
//! (`network::snapshot`); set through `KALZIT_SETTING_NETWORK_PROXY_*` they lock it.

use std::net::IpAddr;
use std::sync::Arc;

use ipnet::IpNet;
use reqwest::Url;
use zeroize::Zeroizing;

use crate::datasources::targets::{is_always_blocked, is_host_name, parse_ip_literal};
use crate::error::{ApiError, ApiResult};
use crate::secrets::{Blob, Keyring};

pub const URL_KEY: &str = "network.proxy_url";
pub const NO_PROXY_KEY: &str = "network.no_proxy";
pub const USERNAME_KEY: &str = "network.proxy_username";
/// The password's row in `server_secrets`.
pub const SECRET_OWNER: &str = "network";
pub const PASSWORD_FIELD: &str = "proxy_password";
/// Longer passwords are refused before they are stored.
pub const MAX_PASSWORD_CHARS: usize = 1024;

/// One entry of `network.no_proxy`.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Bypass {
    /// `*`: no request uses the proxy.
    All,
    /// A host name, lowercase.
    Host(String),
    /// `.example.com` or `*.example.com`: the domain and every name below it.
    Domain(String),
    /// An address or a network (`10.0.0.0/8`), for address literals in URLs.
    Net(IpNet),
    /// `<local>` (WinHTTP and Windows' own proxy settings): every name without a dot.
    Local,
}

fn normalize(host: &str) -> String {
    host.trim_end_matches('.').to_ascii_lowercase()
}

fn parse_bypass(raw: &str) -> Option<Bypass> {
    let t = raw.trim();
    if t == "*" {
        return Some(Bypass::All);
    }
    if t.eq_ignore_ascii_case("<local>") {
        return Some(Bypass::Local);
    }
    if let Ok(net) = t.parse::<IpNet>() {
        return Some(Bypass::Net(net));
    }
    if let Some(ip) = parse_ip_literal(t) {
        return Some(Bypass::Net(IpNet::from(ip)));
    }
    if let Some(domain) = t.strip_prefix("*.").or_else(|| t.strip_prefix('.')) {
        return is_host_name(domain).then(|| Bypass::Domain(normalize(domain)));
    }
    is_host_name(t).then(|| Bypass::Host(normalize(t)))
}

/// Checks a proxy address: empty, or `http://`, `https://` or `socks5://` with a host, an
/// optional port and nothing else (no user name, password, path, query or fragment; the
/// credentials have their own fields). An address literal must not be a metadata address.
pub fn check_url(text: &str) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    if text.len() > 2048 || text.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("an http://, https:// or socks5:// address without spaces".into());
    }
    let url = Url::parse(text).map_err(|e| format!("not an address: {e}"))?;
    if !matches!(url.scheme(), "http" | "https" | "socks5") {
        return Err("the address starts with http://, https:// or socks5://".into());
    }
    if url.scheme() == "socks5" && url.port().is_none() {
        return Err("a socks5:// address names its port (usually 1080)".into());
    }
    let Some(host) = url.host_str().filter(|h| !h.is_empty()) else {
        return Err("the address has no host".into());
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err("the user name and password have their own fields".into());
    }
    if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
        return Err("the address is only scheme, host and port".into());
    }
    if parse_ip_literal(host).is_some_and(is_always_blocked) {
        return Err(format!("{host} is a link-local or cloud metadata address"));
    }
    Ok(())
}

/// Kalzit's own addresses, which a proxy address must never name: its listeners
/// (`server.http_addr`, `server.https_addr`) and the server of its own database (PostgreSQL).
#[derive(Clone, Debug, Default)]
pub struct OwnAddresses {
    /// The listeners; an unspecified address (`0.0.0.0`, `::`) listens on every address of this
    /// computer, so its loopback names and addresses count.
    pub listeners: Vec<std::net::SocketAddr>,
    /// Every host (lowercase, without brackets) and port Kalzit's own database's connection
    /// string may connect to, in every PostgreSQL form (`pg_location`).
    pub database: Vec<(String, u16)>,
    /// The database's connection string could not be read: the default port counts as the
    /// database's on every host.
    pub database_unknown: bool,
}

impl OwnAddresses {
    pub fn of(config: &crate::config::Config) -> Self {
        let listeners = [&config.server.http_addr, &config.server.https_addr]
            .into_iter()
            .filter_map(|a| a.trim().parse::<std::net::SocketAddr>().ok())
            .collect();
        Self::with_database(listeners, &config.database_url())
    }

    /// The listeners and the database at `url`; numeric IPv4 forms of the database's hosts
    /// (`2130706433`) are read as the address they mean.
    pub fn with_database(listeners: Vec<std::net::SocketAddr>, url: &str) -> Self {
        let location = crate::pg_location::own_database(url);
        let mut database = Vec::new();
        for (host, port) in location.iter().flat_map(|l| &l.tcp) {
            let host = normalize_numeric(&normalize(host));
            if !host.is_empty() && !database.contains(&(host.clone(), *port)) {
                database.push((host, *port));
            }
        }
        Self { listeners, database, database_unknown: location.is_some_and(|l| l.unknown) }
    }
}

/// A host as an `http://` address would name it: numeric IPv4 forms that are not dotted quads
/// (`2130706433`, `0x7f000001`, `0177.1`) become the address they mean. Addresses of other schemes
/// (`postgres://`) keep their host as written, which still reaches the same address.
fn normalize_numeric(host: &str) -> String {
    if host.is_empty()
        || parse_ip_literal(host).is_some()
        || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.')
    {
        return host.to_string();
    }
    match Url::parse(&format!("http://{host}/")).ok().and_then(|u| u.host().map(|h| h.to_owned())) {
        Some(url::Host::Ipv4(ip)) => ip.to_string(),
        _ => host.to_string(),
    }
}

/// Whether `ip` is an address of this computer: a socket can be bound to it. Cheap, needs no list
/// of interfaces, and works the same on Windows and Linux.
fn is_local_address(ip: IpAddr) -> bool {
    let ip = crate::datasources::targets::canonical_ip(ip);
    if ip.is_loopback() {
        return true;
    }
    if ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    std::net::UdpSocket::bind(std::net::SocketAddr::new(ip, 0)).is_ok()
}

/// The addresses `host` resolves to, canonical; empty when it does not resolve within a few
/// seconds (the names were compared already).
async fn resolve(host: &str, port: u16) -> Vec<IpAddr> {
    if let Some(ip) = parse_ip_literal(host) {
        return vec![crate::datasources::targets::canonical_ip(ip)];
    }
    let lookup = tokio::net::lookup_host((host.to_string(), port));
    match tokio::time::timeout(std::time::Duration::from_secs(3), lookup).await {
        Ok(Ok(addrs)) => addrs.map(|a| crate::datasources::targets::canonical_ip(a.ip())).collect(),
        _ => Vec::new(),
    }
}

/// Whether `host` names this computer by its loopback name or address.
fn is_loopback_host(host: &str) -> bool {
    host == "localhost"
        || host.ends_with(".localhost")
        || parse_ip_literal(host).is_some_and(|ip| crate::datasources::targets::canonical_ip(ip).is_loopback())
}

/// Refuses a proxy address (`network.proxy_url`) that names Kalzit itself: one of its listeners or
/// its own database server. Requests sent there would reach Kalzit's own API or database with
/// Kalzit's requests and the proxy's sign-in. Names are compared as written here;
/// `check_not_own_resolved` also compares the addresses they resolve to.
pub fn check_not_own(text: &str, own: &OwnAddresses) -> Result<(), String> {
    let Ok(url) = Url::parse(text) else { return Ok(()) };
    let Some(host) = url.host_str() else { return Ok(()) };
    let host = normalize(host.trim_matches(['[', ']']));
    let Some(port) = url.port_or_known_default() else { return Ok(()) };
    let ip = parse_ip_literal(&host).map(crate::datasources::targets::canonical_ip);
    for listener in &own.listeners {
        if listener.port() != port {
            continue;
        }
        let at = crate::datasources::targets::canonical_ip(listener.ip());
        let same = ip == Some(at)
            || ((at.is_unspecified() || at.is_loopback())
                && (is_loopback_host(&host) || ip.is_some_and(|i| i.is_unspecified())));
        if same {
            return Err(format!("{host}:{port} is Kalzit's own listener"));
        }
    }
    let named = own.database.iter().any(|(db_host, db_port)| {
        *db_port == port && (*db_host == host || (is_loopback_host(db_host) && is_loopback_host(&host)))
    });
    if named || (own.database_unknown && port == crate::pg_location::DEFAULT_PORT) {
        return Err(format!("{host}:{port} is Kalzit's own database server"));
    }
    Ok(())
}

/// `check_not_own`, and then by address: every address the proxy's host resolves to is compared
/// with the loopback addresses and Kalzit's listeners (an unspecified listener, `0.0.0.0` or `::`,
/// with every address of this computer), and with the addresses of its own database server.
///
/// The limit: the proxy's name is resolved here, when the setting is saved and whenever the proxy
/// is taken into use (`current`); a name whose answer changes between this check and the request
/// is not caught. An address of this computer that is no listener's and a database reached through
/// another computer's port forwarding are not either.
pub async fn check_not_own_resolved(text: &str, own: &OwnAddresses) -> Result<(), String> {
    check_not_own(text, own)?;
    let Ok(url) = Url::parse(text) else { return Ok(()) };
    let Some(host) = url.host_str() else { return Ok(()) };
    let host = normalize(host.trim_matches(['[', ']']));
    let Some(port) = url.port_or_known_default() else { return Ok(()) };
    let ips = resolve(&host, port).await;
    let lookups = own.database.iter().filter(|(_, db_port)| *db_port == port).map(|(h, p)| resolve(h, *p));
    let mut db_ips: Vec<IpAddr> = futures_util::future::join_all(lookups).await.into_iter().flatten().collect();
    db_ips.dedup();
    check_addresses(&host, port, &ips, own, &db_ips)
}

/// The comparison of `check_not_own_resolved`: `ips` are the proxy's addresses, `db_ips` those of
/// Kalzit's own database server.
fn check_addresses(host: &str, port: u16, ips: &[IpAddr], own: &OwnAddresses, db_ips: &[IpAddr]) -> Result<(), String> {
    for listener in own.listeners.iter().filter(|l| l.port() == port) {
        let at = crate::datasources::targets::canonical_ip(listener.ip());
        let hit = ips.iter().any(|ip| {
            *ip == at
                || ((at.is_loopback() || at.is_unspecified()) && ip.is_loopback())
                || (at.is_unspecified() && is_local_address(*ip))
        });
        if hit {
            return Err(format!("{host}:{port} resolves to Kalzit's own listener"));
        }
    }
    if own.database.iter().any(|(_, db_port)| *db_port == port) {
        let db_local = db_ips.iter().any(|ip| is_local_address(*ip));
        if ips.iter().any(|ip| db_ips.contains(ip) || (db_local && is_local_address(*ip))) {
            return Err(format!("{host}:{port} resolves to Kalzit's own database server"));
        }
    }
    Ok(())
}

/// How long `current` keeps the result of `check_not_own_resolved` for a proxy address, so a
/// proxy in use is not resolved for every request through it. Saving the setting checks afresh.
const OWN_CHECK_TTL: std::time::Duration = std::time::Duration::from_secs(60);

/// The last results of `check_not_own_resolved` by proxy address and Kalzit's own addresses.
type OwnCheckCache = std::collections::HashMap<String, (std::time::Instant, Result<(), String>)>;
static OWN_CHECKS: std::sync::Mutex<Option<OwnCheckCache>> = std::sync::Mutex::new(None);

/// `check_not_own_resolved`, answered from a result at most `OWN_CHECK_TTL` old.
pub(crate) async fn check_not_own_cached(text: &str, own: &OwnAddresses) -> Result<(), String> {
    let key = format!("{text} {own:?}");
    let now = std::time::Instant::now();
    let fresh = |seen: &OwnCheckCache| {
        seen.get(&key).filter(|(at, _)| now.duration_since(*at) < OWN_CHECK_TTL).map(|(_, r)| r.clone())
    };
    {
        let guard = OWN_CHECKS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(result) = guard.as_ref().and_then(fresh) {
            return result;
        }
    }
    let result = check_not_own_resolved(text, own).await;
    let mut guard = OWN_CHECKS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let seen = guard.get_or_insert_with(std::collections::HashMap::new);
    // Only a few proxy addresses are ever in use; old ones go.
    seen.retain(|_, (at, _)| now.duration_since(*at) < OWN_CHECK_TTL);
    seen.insert(key, (now, result.clone()));
    result
}

/// Checks a `network.no_proxy` entry.
pub fn check_bypass(text: &str) -> Result<(), String> {
    parse_bypass(text).map(|_| ()).ok_or_else(|| {
        format!("{text} is not a host name, .domain, *.domain, address, network (10.0.0.0/8), <local> or *")
    })
}

/// The proxy of a profile in force.
pub struct OutboundProxy {
    url: Url,
    bypass: Vec<Bypass>,
    username: Option<String>,
    password: Option<Zeroizing<String>>,
    /// The profile it belongs to, for logs and errors.
    profile: String,
    /// The proxy resolves target names (networks without their own DNS); otherwise tunnels go
    /// to addresses Kalzit checked.
    resolve_by_proxy: bool,
    /// Extra root certificates of the profile: for an `https://` proxy and for every target
    /// reached through it (a proxy that inspects TLS signs with its own CA).
    ca_pem: Option<String>,
    /// The proxy's own certificate, when the profile pins it.
    pin_sha256: Option<[u8; 32]>,
    connect_timeout: std::time::Duration,
    bridge: std::sync::OnceLock<Result<Arc<crate::network::bridge::Bridge>, String>>,
}

impl Clone for OutboundProxy {
    fn clone(&self) -> Self {
        Self {
            url: self.url.clone(),
            bypass: self.bypass.clone(),
            username: self.username.clone(),
            password: self.password.clone(),
            profile: self.profile.clone(),
            resolve_by_proxy: self.resolve_by_proxy,
            ca_pem: self.ca_pem.clone(),
            pin_sha256: self.pin_sha256,
            connect_timeout: self.connect_timeout,
            bridge: std::sync::OnceLock::new(),
        }
    }
}

/// What a profile adds to a proxy address (`OutboundProxy::with_profile`).
#[derive(Clone, Debug, Default)]
pub struct ProfileExtras {
    pub profile: String,
    pub resolve_by_proxy: bool,
    pub ca_pem: Option<String>,
    pub pin_sha256: Option<[u8; 32]>,
    pub connect_timeout: Option<std::time::Duration>,
}

/// The connect timeout of a profile that sets none.
pub const DEFAULT_CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// A closed loopback port: where requests go when a bridge cannot start, so they fail rather than
/// leave by another way.
const NOWHERE: &str = "socks5://127.0.0.1:9";

impl std::fmt::Debug for OutboundProxy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OutboundProxy")
            .field("url", &self.url.as_str())
            .field("bypass", &self.bypass)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "<set>"))
            .field("profile", &self.profile)
            .field("resolve_by_proxy", &self.resolve_by_proxy)
            .finish_non_exhaustive()
    }
}

impl OutboundProxy {
    /// The proxy of `url` (checked as `check_url`), with the `no_proxy` entries that parse
    /// and the credentials. `None` for an empty URL.
    pub fn new(
        url: &str,
        no_proxy: &[String],
        username: Option<String>,
        password: Option<Zeroizing<String>>,
    ) -> Result<Option<Self>, String> {
        check_url(url)?;
        if url.is_empty() {
            return Ok(None);
        }
        let url = Url::parse(url).map_err(|e| e.to_string())?;
        let bypass = no_proxy.iter().filter_map(|e| parse_bypass(e)).collect();
        let username = username.filter(|u| !u.is_empty());
        Ok(Some(Self {
            url,
            bypass,
            username,
            password,
            profile: String::new(),
            resolve_by_proxy: false,
            ca_pem: None,
            pin_sha256: None,
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            bridge: std::sync::OnceLock::new(),
        }))
    }

    /// This proxy with the rest of its profile.
    pub fn with_profile(mut self, extras: ProfileExtras) -> Self {
        self.profile = extras.profile;
        self.resolve_by_proxy = extras.resolve_by_proxy;
        self.ca_pem = extras.ca_pem.filter(|p| !p.trim().is_empty());
        self.pin_sha256 = extras.pin_sha256;
        self.connect_timeout = extras.connect_timeout.unwrap_or(DEFAULT_CONNECT_TIMEOUT);
        self
    }

    /// The profile's id.
    pub fn profile(&self) -> &str {
        &self.profile
    }

    /// Whether the proxy resolves target names.
    pub fn resolves_names(&self) -> bool {
        self.resolve_by_proxy
    }

    /// The profile's extra root certificates.
    pub fn ca_pem(&self) -> Option<&str> {
        self.ca_pem.as_deref()
    }

    pub fn connect_timeout(&self) -> std::time::Duration {
        self.connect_timeout
    }

    /// The proxy side for tunnels Kalzit opens itself (`network::tunnel`).
    pub fn upstream(&self) -> crate::network::tunnel::Upstream {
        crate::network::tunnel::Upstream {
            url: self.url.clone(),
            username: self.username.clone(),
            password: self.password.clone(),
            ca_pem: self.ca_pem.clone(),
            pin_sha256: self.pin_sha256,
            connect_timeout: self.connect_timeout,
        }
    }

    /// Whether a request to `url` goes through the loopback bridge (a tunnel Kalzit opens)
    /// rather than reqwest's own proxy support: every request through a SOCKS5 or an `https://`
    /// proxy or a pinned one, so the TLS to the proxy is always the bridge's, with the profile's
    /// certificates and pin (also when the proxy resolves names: the bridge then hands it the
    /// name); through a plain `http://` proxy every https request, to the checked address, unless
    /// the proxy resolves names, which reqwest's `CONNECT` by name does.
    pub fn uses_bridge(&self, url: &Url) -> bool {
        if self.bypasses(url) {
            return false;
        }
        if self.url.scheme() == "socks5" || self.url.scheme() == "https" || self.pin_sha256.is_some() {
            return true;
        }
        !self.resolve_by_proxy && url.scheme() == "https"
    }

    /// Whether reqwest opens the TLS connection to this `https://` proxy itself for `url`; then a
    /// client's "don't verify certificate" would reach the proxy too.
    pub fn reqwest_tls_reaches_proxy(&self, url: &Url) -> bool {
        self.url.scheme() == "https" && !self.bypasses(url) && !self.uses_bridge(url)
    }

    /// The bridge identity: two proxies with the same key share one bridge.
    fn bridge_key(&self) -> String {
        let hash = |text: Option<&str>| {
            text.map(|t| crate::network::tunnel::hex_lower(&crate::network::tunnel::sha256(t.as_bytes())))
                .unwrap_or_default()
        };
        format!(
            "{} {} {} {} {} {} {}",
            self.url,
            self.username.as_deref().unwrap_or_default(),
            hash(self.password.as_ref().map(|p| p.as_str())),
            hash(self.ca_pem.as_deref()),
            self.pin_sha256.map(|p| crate::network::tunnel::hex_lower(&p)).unwrap_or_default(),
            self.connect_timeout.as_millis(),
            self.resolve_by_proxy
        )
    }

    /// What identifies this proxy and everything that changes how it is reached, for caches that
    /// must build anew when a profile changes (the data source connections).
    pub fn fingerprint(&self) -> String {
        format!("{} {} {:?}", self.profile, self.bridge_key(), self.bypass)
    }

    /// The running bridge of this proxy.
    pub fn bridge(&self) -> Result<Arc<crate::network::bridge::Bridge>, String> {
        self.bridge
            .get_or_init(|| {
                crate::network::bridge::Bridge::for_upstream(&self.bridge_key(), self.upstream(), self.resolve_by_proxy)
                    .map_err(|e| format!("starting the proxy bridge: {e}"))
            })
            .clone()
    }

    pub fn url(&self) -> &Url {
        &self.url
    }

    /// The proxy's host as reqwest resolves it, lowercase and without brackets.
    pub fn host(&self) -> String {
        normalize(self.url.host_str().unwrap_or_default().trim_matches(['[', ']']))
    }

    /// Whether a request to `url` goes past the proxy (`network.no_proxy`).
    pub fn bypasses(&self, url: &Url) -> bool {
        url.host_str().is_none_or(|host| self.bypasses_host(host))
    }

    /// Whether `network.no_proxy` names `host` (a name or an address literal).
    pub fn bypasses_host(&self, host: &str) -> bool {
        let host = normalize(host.trim_matches(['[', ']']));
        let ip: Option<IpAddr> = parse_ip_literal(&host);
        self.bypass.iter().any(|b| match b {
            Bypass::All => true,
            Bypass::Host(h) => *h == host,
            Bypass::Domain(d) => host == *d || host.strip_suffix(d.as_str()).is_some_and(|rest| rest.ends_with('.')),
            Bypass::Net(net) => ip.is_some_and(|ip| net.contains(&crate::datasources::targets::canonical_ip(ip))),
            Bypass::Local => ip.is_none() && !host.contains('.'),
        })
    }

    /// The proxy as reqwest takes it: every request through it, except those `bypasses` names;
    /// tunnels to checked addresses through the bridge (`uses_bridge`). The sign-in goes only
    /// with a user name and a password stored for this proxy; without the password (none, or one
    /// set for another address) no sign-in is sent at all. A bridge that cannot start refuses the
    /// requests that need it.
    pub fn reqwest_proxy(self: &Arc<Self>) -> reqwest::Proxy {
        let this = self.clone();
        let target = self.url.clone();
        let mut proxy = reqwest::Proxy::custom(move |url| {
            if this.bypasses(url) {
                return None;
            }
            if this.uses_bridge(url) {
                return Some(match this.bridge() {
                    Ok(bridge) => bridge.proxy_url(this.resolve_by_proxy),
                    Err(e) => {
                        tracing::error!(target: "kalzit::net", "profile {}: {e}", this.profile);
                        Url::parse(NOWHERE).expect("a fixed address")
                    }
                });
            }
            Some(target.clone())
        });
        // Only for reqwest's own HTTP proxy requests; the bridge signs in to the proxy itself and
        // carries its own sign-in in the URL it hands out.
        if self.url.scheme() != "socks5"
            && let (Some(user), Some(password)) = (&self.username, &self.password)
        {
            proxy = proxy.basic_auth(user, password.as_str());
        }
        proxy
    }

    /// The bridge's last tunnel failure, for a readable error after a failed request.
    pub fn recent_error(&self) -> Option<crate::network::tunnel::TunnelError> {
        self.bridge.get().and_then(|b| b.as_ref().ok()).and_then(|b| b.recent_error())
    }
}

/// What the secret holds: the password with the proxy address it was set for. A password is only
/// ever sent to that proxy; after the address changes it is not used until it is set again, so
/// changing the address cannot hand it to another host.
#[derive(serde::Serialize, serde::Deserialize)]
struct StoredPassword {
    proxy: String,
    password: String,
}

/// Where the password of a profile is stored: the profile "Standard" keeps the row of the single
/// proxy of earlier versions, every other profile has its own.
pub fn password_slot(profile_id: &str) -> (String, &'static str) {
    if profile_id == crate::network::STANDARD {
        (SECRET_OWNER.to_string(), PASSWORD_FIELD)
    } else {
        (format!("network-profile:{profile_id}"), "password")
    }
}

/// The stored password of a profile and the proxy address it was set for.
pub async fn stored_password(
    db: &sqlx::AnyPool,
    keyring: &Keyring,
    profile_id: &str,
) -> ApiResult<Option<(String, Zeroizing<String>)>> {
    let (owner, field) = password_slot(profile_id);
    let row: Option<(String, String, String)> =
        sqlx::query_as("SELECT key_id, nonce, ciphertext FROM server_secrets WHERE owner = $1 AND field = $2")
            .bind(&owner)
            .bind(field)
            .fetch_optional(db)
            .await?;
    let Some((key_id, nonce, ciphertext)) = row else { return Ok(None) };
    let plain = keyring
        .decrypt(&owner, field, &Blob { key_id, nonce, ciphertext })
        .map_err(|e| ApiError::internal("decrypting the proxy password", e))?;
    let stored: StoredPassword =
        serde_json::from_str(&plain).map_err(|e| ApiError::internal("reading the proxy password", e))?;
    Ok(Some((stored.proxy, Zeroizing::new(stored.password))))
}

/// The stored password of a profile when it was set for the proxy at `url`.
pub async fn load_password(
    db: &sqlx::AnyPool,
    keyring: &Keyring,
    profile_id: &str,
    url: &str,
) -> ApiResult<Option<Zeroizing<String>>> {
    Ok(stored_password(db, keyring, profile_id).await?.filter(|(proxy, _)| proxy == url).map(|(_, password)| password))
}

/// Stores the password of a profile for the proxy at `url` (`Some((url, password))`) or removes
/// it (`None`) inside the caller's transaction.
pub async fn store_password(
    conn: &mut sqlx::AnyConnection,
    keyring: &Keyring,
    profile_id: &str,
    password: Option<(&str, &str)>,
) -> ApiResult<()> {
    let (owner, field) = password_slot(profile_id);
    sqlx::query("DELETE FROM server_secrets WHERE owner = $1 AND field = $2")
        .bind(&owner)
        .bind(field)
        .execute(&mut *conn)
        .await?;
    if let Some((url, plain)) = password.filter(|(_, p)| !p.is_empty()) {
        let text = Zeroizing::new(
            serde_json::to_string(&StoredPassword { proxy: url.to_string(), password: plain.to_string() })
                .map_err(|e| ApiError::internal("storing the proxy password", e))?,
        );
        let blob = keyring.encrypt(&owner, field, &text);
        sqlx::query("INSERT INTO server_secrets (owner, field, key_id, nonce, ciphertext) VALUES ($1, $2, $3, $4, $5)")
            .bind(&owner)
            .bind(field)
            .bind(&blob.key_id)
            .bind(&blob.nonce)
            .bind(&blob.ciphertext)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proxy(no_proxy: &[&str]) -> OutboundProxy {
        let no_proxy: Vec<String> = no_proxy.iter().map(|s| s.to_string()).collect();
        OutboundProxy::new("http://proxy.example.test:3128", &no_proxy, None, None).unwrap().unwrap()
    }

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn local_keeps_names_without_a_dot_direct() {
        let p = proxy(&["<local>"]);
        assert!(p.bypasses(&url("http://intranet/x")));
        assert!(p.bypasses(&url("http://INTRANET.:8080/x")));
        assert!(!p.bypasses(&url("http://intranet.corp.example/x")));
        assert!(!p.bypasses(&url("http://10.0.0.5/x")), "an address is not a name");
        assert!(!p.bypasses(&url("http://[::1]/x")));
        assert!(check_bypass("<LOCAL>").is_ok());
    }

    #[test]
    fn the_own_database_is_read_in_every_postgres_form() {
        let own = OwnAddresses::with_database(
            Vec::new(),
            "postgres://k:p@DB1.example.test:6001,[2001:db8::5]:6002/k?hostaddr=2130706433&port=6003",
        );
        for bad in [
            "http://db1.example.test:6001",
            "http://[2001:db8::5]:6002",
            "http://127.0.0.1:6003",
            "http://localhost:6003",
        ] {
            assert!(check_not_own(bad, &own).is_err(), "{bad}");
        }
        assert!(check_not_own("http://db2.example.test:6001", &own).is_ok());
        let kv = OwnAddresses::with_database(Vec::new(), "host=db3.example.test port=6004 dbname=k");
        assert!(check_not_own("http://db3.example.test:6004", &kv).is_err());
        // Not SQLite and unreadable: the default port is the database's everywhere.
        let unknown = OwnAddresses::with_database(Vec::new(), "host='unterminated");
        assert!(unknown.database_unknown);
        assert!(check_not_own("http://proxy.example.test:5432", &unknown).is_err());
        assert!(check_not_own("http://proxy.example.test:3128", &unknown).is_ok());
        let sqlite = OwnAddresses::with_database(Vec::new(), "sqlite:kalzit.db?mode=rwc");
        assert!(sqlite.database.is_empty() && !sqlite.database_unknown);
    }

    #[test]
    fn a_proxy_never_names_kalzits_own_listener_or_database() {
        let own = OwnAddresses {
            listeners: vec!["0.0.0.0:3000".parse().unwrap(), "10.0.0.7:3443".parse().unwrap()],
            database: vec![("db.example.test".into(), 5432)],
            database_unknown: false,
        };
        for bad in [
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://[::1]:3000",
            "http://0.0.0.0:3000",
            "https://10.0.0.7:3443",
            "http://DB.example.test:5432",
        ] {
            assert!(check_not_own(bad, &own).is_err(), "{bad}");
        }
        for good in ["", "http://localhost:3128", "http://proxy.example.test:5432", "http://db.example.test:3128"] {
            assert!(check_not_own(good, &own).is_ok(), "{good}");
        }
        // A database on this computer: any loopback name of the same port.
        let local =
            OwnAddresses { listeners: Vec::new(), database: vec![("localhost".into(), 5432)], database_unknown: false };
        assert!(check_not_own("http://127.0.0.1:5432", &local).is_err());
    }

    #[test]
    fn a_proxy_is_compared_with_kalzit_by_the_addresses_it_resolves_to() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        let own = OwnAddresses {
            listeners: vec!["0.0.0.0:3000".parse().unwrap(), "10.0.0.7:3443".parse().unwrap()],
            database: vec![("db.example.test".into(), 5432)],
            database_unknown: false,
        };
        // A name that resolves to a loopback address, to the listener's address, or (for an
        // unspecified listener) to any address of this computer.
        assert!(check_addresses("proxy.test", 3000, &[ip("127.0.0.1")], &own, &[]).is_err());
        assert!(check_addresses("proxy.test", 3000, &[ip("::ffff:127.0.0.1")], &own, &[]).is_err());
        assert!(check_addresses("proxy.test", 3443, &[ip("192.0.2.1"), ip("10.0.0.7")], &own, &[]).is_err());
        assert!(check_addresses("proxy.test", 3443, &[ip("10.0.0.8")], &own, &[]).is_ok());
        assert!(check_addresses("proxy.test", 3128, &[ip("127.0.0.1")], &own, &[]).is_ok());
        // The database: the same address, or both on this computer.
        assert!(check_addresses("proxy.test", 5432, &[ip("192.0.2.9")], &own, &[ip("192.0.2.9")]).is_err());
        assert!(check_addresses("proxy.test", 5432, &[ip("192.0.2.9")], &own, &[ip("192.0.2.10")]).is_ok());
        assert!(check_addresses("proxy.test", 5432, &[ip("127.0.0.1")], &own, &[ip("127.0.0.1")]).is_err());
        assert!(check_addresses("proxy.test", 5432, &[ip("127.0.0.2")], &own, &[ip("::1")]).is_err());
        // An address of this computer that is not loopback, where the computer has one.
        if let Some(local) = std::net::UdpSocket::bind("0.0.0.0:0")
            .and_then(|s| s.connect("192.0.2.1:9").map(|()| s))
            .and_then(|s| s.local_addr())
            .ok()
            .map(|a| a.ip())
            .filter(|ip| !ip.is_unspecified() && !ip.is_loopback())
        {
            assert!(is_local_address(local), "{local}");
            assert!(check_addresses("proxy.test", 3000, &[local], &own, &[]).is_err(), "{local}");
        }
        assert!(!is_local_address(ip("192.0.2.200")));
    }

    #[tokio::test]
    async fn a_name_of_this_computer_is_refused_by_address() {
        let own = OwnAddresses {
            listeners: vec!["127.0.0.1:3000".parse().unwrap()],
            database: Vec::new(),
            database_unknown: false,
        };
        assert!(resolve("localhost", 3000).await.iter().all(|ip| ip.is_loopback()));
        assert!(check_not_own_resolved("http://localhost:3000", &own).await.is_err());
        assert!(check_not_own_resolved("http://0x7f.1:3000", &own).await.is_err());
        assert!(check_not_own_resolved("http://localhost:3128", &own).await.is_ok());
    }

    #[tokio::test]
    async fn the_check_of_a_proxy_in_use_is_kept_for_a_minute() {
        let own = OwnAddresses {
            listeners: vec!["127.0.0.1:3999".parse().unwrap()],
            database: Vec::new(),
            database_unknown: false,
        };
        assert!(check_not_own_cached("http://localhost:3999", &own).await.is_err());
        assert!(check_not_own_cached("http://localhost:3998", &own).await.is_ok());
        let key = format!("http://localhost:3999 {own:?}");
        let guard = OWN_CHECKS.lock().unwrap();
        assert!(guard.as_ref().unwrap().get(&key).is_some_and(|(_, r)| r.is_err()), "kept");
    }

    #[test]
    fn numeric_hosts_of_the_database_are_normalized() {
        assert_eq!(normalize_numeric("2130706433"), "127.0.0.1");
        assert_eq!(normalize_numeric("0x7f000001"), "127.0.0.1");
        assert_eq!(normalize_numeric("0177.0.0.1"), "127.0.0.1");
        assert_eq!(normalize_numeric("127.1"), "127.0.0.1");
        assert_eq!(normalize_numeric("db.example.test"), "db.example.test");
        assert_eq!(normalize_numeric("::1"), "::1");
        let mut config = crate::config::Config::default();
        config.database.url = Some("postgres://kalzit@0x7f000001:5432/kalzit".into());
        let own = OwnAddresses::of(&config);
        assert_eq!(own.database, vec![("127.0.0.1".to_string(), 5432)]);
        assert!(check_not_own("http://localhost:5432", &own).is_err());
    }

    #[test]
    fn proxy_urls_are_scheme_host_and_port_only() {
        for good in
            ["", "http://proxy:3128", "https://proxy.example.com", "http://10.0.0.5:8080/", "http://[fd00::1]:3128"]
        {
            assert!(check_url(good).is_ok(), "{good}");
        }
        for good in ["socks5://proxy:1080", "socks5://[fd00::1]:1080"] {
            assert!(check_url(good).is_ok(), "{good}");
        }
        for bad in [
            "proxy:3128",
            "socks5://proxy",
            "socks4://proxy:1080",
            "ftp://proxy",
            "http://user:secret@proxy:3128",
            "http://proxy:3128/path",
            "http://proxy:3128/?a=1",
            "http://169.254.169.254",
            "http://proxy :3128",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
        assert!(OutboundProxy::new("", &[], None, None).unwrap().is_none());
    }

    #[test]
    fn no_proxy_entries_match_hosts_domains_and_networks() {
        let p = proxy(&["localhost", ".corp.example", "*.intern.test", "10.0.0.0/8", "fd00::1"]);
        assert!(p.bypasses(&url("http://localhost:8080/")));
        assert!(p.bypasses(&url("https://CORP.example/")));
        assert!(p.bypasses(&url("https://ca.corp.example/directory")));
        assert!(p.bypasses(&url("https://a.b.intern.test/")));
        assert!(p.bypasses(&url("http://10.1.2.3/")));
        assert!(p.bypasses(&url("http://[fd00::1]/")));
        assert!(!p.bypasses(&url("https://notcorp.example/")));
        assert!(!p.bypasses(&url("https://plugins.kalzit.dev/index.json")));
        assert!(!p.bypasses(&url("http://11.0.0.1/")));
        assert!(proxy(&["*"]).bypasses(&url("https://api.github.com/")));
        for bad in ["", "http://x", "a b", "*.", "10.0.0.0/33"] {
            assert!(check_bypass(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_password_is_never_printed() {
        let p = OutboundProxy::new(
            "http://proxy:3128",
            &[],
            Some("kalzit".into()),
            Some(Zeroizing::new("geheim-4711".to_string())),
        )
        .unwrap()
        .unwrap();
        let printed = format!("{p:?}");
        assert!(!printed.contains("geheim"), "{printed}");
        assert!(printed.contains("kalzit"), "{printed}");
    }
}
