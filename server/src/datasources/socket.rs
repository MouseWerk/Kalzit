//! The connection of the kinds that speak their own protocol over TCP without a driver that
//! connects by itself (Redis, ClickHouse's native protocol): Kalzit opens the socket to the
//! checked address (`TargetPolicy::connect`) and, when asked, TLS against the configured name,
//! trusting the platform's certificates and an optional CA in PEM, or any certificate when the
//! source skips the check (`tls::client_config`). With the proxy of the source's network profile
//! the socket is a tunnel through it to the checked address (`network::tunnel`), or to the name
//! when the profile lets the proxy resolve names.

use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncWrite};

use super::{SourceError, targets::TargetPolicy};

/// A plain or TLS stream.
pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send + Sync {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + Sync> Stream for T {}

/// TLS for a socket.
pub struct Tls<'a> {
    /// PEM certificates trusted in addition to the platform's store.
    pub ca_pem: Option<&'a str>,
    /// Accept any certificate (`tlsSkipVerify`, `datasources::tls`).
    pub skip_verify: bool,
    /// Accept exactly this certificate (`tlsPinSha256`, `network::trust`); `skip_verify` wins.
    pub pin: Option<[u8; 32]>,
}

/// An open connection: the stream, and for plain TCP a second handle on the socket, so a pool
/// can see whether the server closed it while it waited (`pool::socket_open`). TLS has none: a
/// server may send TLS records unasked (session tickets), which that look would take for data.
pub struct Opened {
    pub stream: Box<dyn Stream>,
    pub probe: Option<std::net::TcpStream>,
}

/// Connects to the checked address of `host`, with TLS against the name `host` when `tls` is
/// set, through `proxy` unless its exceptions name the host. `reason` names the kind's own TLS
/// failure (`redis.tls`, `clickhouse.tls`); `timeout` covers the TCP connect and the TLS handshake
/// each.
pub async fn open(
    policy: &TargetPolicy,
    proxy: Option<&crate::outbound::OutboundProxy>,
    host: &str,
    port: u16,
    timeout: Duration,
    tls: Option<Tls<'_>>,
    reason: &'static str,
) -> Result<Opened, SourceError> {
    if let Some(proxy) = proxy.filter(|p| !p.bypasses_host(host)) {
        let target = if proxy.resolves_names() && crate::datasources::targets::parse_ip_literal(host).is_none() {
            policy.precheck_host(host)?;
            crate::network::tunnel::Target::Name(host.trim_matches(['[', ']']).to_string(), port)
        } else {
            let addrs = policy.resolve_all(host, port).await?;
            let chosen = addrs.iter().find(|a| a.is_ipv4()).unwrap_or(&addrs[0]);
            crate::network::tunnel::Target::Addr(*chosen)
        };
        let stream = proxy.upstream().open(&target).await.map_err(|e| SourceError::Failed(e.detail()))?;
        // The profile's certificates count for the target too (a proxy that inspects TLS).
        let combined: Option<String> = match (tls.as_ref().and_then(|t| t.ca_pem), proxy.ca_pem()) {
            (Some(own), Some(profile)) => Some(format!("{}\n{}", own.trim(), profile.trim())),
            (None, Some(profile)) => Some(profile.to_string()),
            _ => None,
        };
        let tls = tls.map(|t| Tls { ca_pem: combined.as_deref().or(t.ca_pem), skip_verify: t.skip_verify, pin: t.pin });
        return finish(stream, None, host, port, timeout, tls, reason).await;
    }
    let (_, tcp) = policy.connect(host, port, timeout).await?;
    let io = |e: std::io::Error| SourceError::from_source(e.to_string());
    tcp.set_nodelay(true).map_err(io)?;
    if tls.is_none() {
        let socket = tcp.into_std().map_err(io)?;
        let probe = socket.try_clone().map_err(io)?;
        let tcp = tokio::net::TcpStream::from_std(socket).map_err(io)?;
        return Ok(Opened { stream: Box::new(tcp), probe: Some(probe) });
    }
    finish(Box::new(tcp), None, host, port, timeout, tls, reason).await
}

/// TLS on an open stream, when asked.
async fn finish(
    stream: Box<dyn crate::network::tunnel::Stream>,
    probe: Option<std::net::TcpStream>,
    host: &str,
    port: u16,
    timeout: Duration,
    tls: Option<Tls<'_>>,
    reason: &'static str,
) -> Result<Opened, SourceError> {
    let Some(tls) = tls else {
        return Ok(Opened { stream: Box::new(stream), probe });
    };
    let config = super::tls::client_config_pinned(tls.ca_pem, tls.skip_verify, tls.pin, reason)?;
    let name = rustls::pki_types::ServerName::try_from(host.trim_matches(['[', ']']).to_string()).map_err(|e| {
        SourceError::failed(reason, format!("TLS failed: {host} cannot be checked: {e}")).with("detail", e)
    })?;
    let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
    let stream = tokio::time::timeout(timeout, connector.connect(name, stream))
        .await
        .map_err(|_| {
            let address = super::connect::address(host, port);
            SourceError::Failed(super::connect::timed_out(&address, timeout))
        })?
        .map_err(|e| SourceError::failed(reason, format!("TLS failed: {e}")).with("detail", e))?;
    Ok(Opened { stream: Box::new(stream), probe: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_refused_target_is_refused_before_connecting() {
        let policy = TargetPolicy::new(&std::env::temp_dir().join("kalzit-none"), "sqlite::memory:", &[], &[]);
        let e = open(&policy, None, "169.254.169.254", 6379, Duration::from_secs(1), None, "redis.tls").await;
        assert!(matches!(e, Err(SourceError::Blocked(_))));
    }
}
