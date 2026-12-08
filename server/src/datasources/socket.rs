//! The connection of the kinds that speak their own protocol over TCP without a driver that
//! connects by itself (Redis, ClickHouse's native protocol): Kalzit opens the socket to the
//! checked address (`TargetPolicy::connect`) and, when asked, TLS against the configured name,
//! trusting the platform's certificates and an optional CA in PEM, or any certificate when the
//! source skips the check (`tls::client_config`).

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
}

/// An open connection: the stream, and for plain TCP a second handle on the socket, so a pool
/// can see whether the server closed it while it waited (`pool::socket_open`). TLS has none: a
/// server may send TLS records unasked (session tickets), which that look would take for data.
pub struct Opened {
    pub stream: Box<dyn Stream>,
    pub probe: Option<std::net::TcpStream>,
}

/// Connects to the checked address of `host`, with TLS against the name `host` when `tls` is
/// set. `reason` names the kind's own TLS failure (`redis.tls`, `clickhouse.tls`); `timeout`
/// covers the TCP connect and the TLS handshake each.
pub async fn open(
    policy: &TargetPolicy,
    host: &str,
    port: u16,
    timeout: Duration,
    tls: Option<Tls<'_>>,
    reason: &'static str,
) -> Result<Opened, SourceError> {
    let (_, tcp) = policy.connect(host, port, timeout).await?;
    let io = |e: std::io::Error| SourceError::from_source(e.to_string());
    tcp.set_nodelay(true).map_err(io)?;
    let Some(tls) = tls else {
        let socket = tcp.into_std().map_err(io)?;
        let probe = socket.try_clone().map_err(io)?;
        let tcp = tokio::net::TcpStream::from_std(socket).map_err(io)?;
        return Ok(Opened { stream: Box::new(tcp), probe: Some(probe) });
    };
    let config = super::tls::client_config(tls.ca_pem, tls.skip_verify, reason)?;
    let name = rustls::pki_types::ServerName::try_from(host.trim_matches(['[', ']']).to_string()).map_err(|e| {
        SourceError::failed(reason, format!("TLS failed: {host} cannot be checked: {e}")).with("detail", e)
    })?;
    let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
    let stream = tokio::time::timeout(timeout, connector.connect(name, tcp))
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
        let e = open(&policy, "169.254.169.254", 6379, Duration::from_secs(1), None, "redis.tls").await;
        assert!(matches!(e, Err(SourceError::Blocked(_))));
    }
}
