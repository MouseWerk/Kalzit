//! Opening a tunnel through a proxy to a target Kalzit already checked: `CONNECT <address>` to an
//! HTTP or HTTPS proxy, or a SOCKS5 `CONNECT` with the address (board Network086, D5). Only when a
//! profile lets the proxy resolve names (`resolve_by_proxy`) does a name go to the proxy instead.
//!
//! The proxy's own address is resolved here with the rules every address keeps (never a link-local
//! or cloud metadata address); that it is not Kalzit itself or its database was checked when the
//! profile was taken into use (`outbound::current`). An `https://` proxy is verified with the
//! platform's certificates plus the profile's, or only by its pinned certificate; never skipped.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use url::Url;
use zeroize::Zeroizing;

/// A plain or TLS stream.
pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send + Sync {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + Sync> Stream for T {}

/// Where the tunnel leads: an address Kalzit checked, or a name the proxy resolves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Addr(SocketAddr),
    Name(String, u16),
}

impl std::fmt::Display for Target {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Target::Addr(addr) => write!(f, "{addr}"),
            Target::Name(host, port) => write!(f, "{host}:{port}"),
        }
    }
}

/// Why a tunnel failed, by its cause; `code` is the reason the API answers with.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct TunnelError {
    pub code: &'static str,
    pub message: String,
}

impl TunnelError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    pub fn into_io(self) -> std::io::Error {
        std::io::Error::other(self)
    }

    pub fn detail(&self) -> crate::datasources::Detail {
        crate::datasources::Detail::new(self.code, self.message.clone())
    }
}

/// The proxy side of a profile: address, sign-in and how its certificate is checked.
#[derive(Clone)]
pub struct Upstream {
    pub url: Url,
    pub username: Option<String>,
    pub password: Option<Zeroizing<String>>,
    pub ca_pem: Option<String>,
    pub pin_sha256: Option<[u8; 32]>,
    pub connect_timeout: Duration,
}

impl std::fmt::Debug for Upstream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Upstream")
            .field("url", &self.url.as_str())
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "<set>"))
            .finish_non_exhaustive()
    }
}

/// What a test learns on the way (`network::test`): each step with its time.
#[derive(Debug, Default, Clone)]
pub struct Trace {
    pub steps: Vec<(String, Duration)>,
    /// SHA-256 of the proxy's certificate, when it spoke TLS.
    pub proxy_cert_sha256: Option<String>,
}

impl Upstream {
    fn host(&self) -> String {
        self.url.host_str().unwrap_or_default().trim_matches(['[', ']']).to_string()
    }

    fn port(&self) -> u16 {
        self.url.port_or_known_default().unwrap_or(if self.url.scheme() == "socks5" { 1080 } else { 3128 })
    }

    fn is_socks(&self) -> bool {
        self.url.scheme() == "socks5"
    }

    /// The proxy's addresses that may be connected to: never a link-local or metadata address.
    async fn addresses(&self) -> Result<Vec<SocketAddr>, TunnelError> {
        let host = self.host();
        let port = self.port();
        if let Some(ip) = crate::datasources::targets::parse_ip_literal(&host) {
            return check_proxy_ip(&host, ip).map(|()| vec![SocketAddr::new(ip, port)]);
        }
        let lookup = tokio::time::timeout(self.connect_timeout, tokio::net::lookup_host((host.clone(), port)))
            .await
            .map_err(|_| TunnelError::new("proxy.unreachable", format!("the proxy {host} did not resolve in time")))?
            .map_err(|e| TunnelError::new("proxy.unresolvable", format!("the proxy {host} does not resolve: {e}")))?;
        let addrs: Vec<SocketAddr> = lookup.collect();
        for addr in &addrs {
            check_proxy_ip(&host, addr.ip())?;
        }
        if addrs.is_empty() {
            return Err(TunnelError::new("proxy.unresolvable", format!("the proxy {host} has no address")));
        }
        Ok(addrs)
    }

    /// Opens a tunnel to `target` through this proxy.
    pub async fn open(&self, target: &Target) -> Result<Box<dyn Stream>, TunnelError> {
        self.open_traced(target, &mut Trace::default()).await
    }

    /// `open`, noting each step in `trace`.
    pub async fn open_traced(&self, target: &Target, trace: &mut Trace) -> Result<Box<dyn Stream>, TunnelError> {
        let stream = self.connect_proxy(trace).await?;
        let started = std::time::Instant::now();
        let stream = if self.is_socks() {
            let mut stream = stream;
            socks5_connect(&mut stream, target, self.username.as_deref(), self.password.as_deref().map(|p| p.as_str()))
                .await?;
            stream
        } else {
            let mut stream = stream;
            http_connect(&mut stream, target, self.basic_auth().as_ref().map(|s| s.as_str())).await?;
            stream
        };
        trace.steps.push((format!("tunnel {target}"), started.elapsed()));
        Ok(stream)
    }

    /// Reaches the proxy and signs in where the protocol allows it without a target: a SOCKS5
    /// handshake, or a `CONNECT` to the proxy's own address whose `407` would say the sign-in
    /// was refused (any other answer means it was accepted or not asked for).
    pub async fn check(&self, trace: &mut Trace) -> Result<(), TunnelError> {
        let mut stream = self.connect_proxy(trace).await?;
        let started = std::time::Instant::now();
        if self.is_socks() {
            socks5_greet(&mut stream, self.username.as_deref(), self.password.as_deref().map(|p| p.as_str())).await?;
        } else {
            let own = Target::Name(self.host(), self.port());
            match http_connect(&mut stream, &own, self.basic_auth().as_ref().map(|s| s.as_str())).await {
                Ok(()) => {}
                Err(e) if e.code == "proxy.auth_refused" => return Err(e),
                Err(e) if e.code == "proxy.refused" => {}
                Err(e) => return Err(e),
            }
        }
        trace.steps.push(("sign-in".into(), started.elapsed()));
        Ok(())
    }

    fn basic_auth(&self) -> Option<Zeroizing<String>> {
        let user = self.username.as_deref().filter(|u| !u.is_empty())?;
        let password = self.password.as_deref()?;
        let raw = Zeroizing::new(format!("{user}:{}", password.as_str()));
        Some(Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(raw.as_bytes())))
    }

    /// TCP to the proxy, and TLS for an `https://` one.
    async fn connect_proxy(&self, trace: &mut Trace) -> Result<Box<dyn Stream>, TunnelError> {
        let host = self.host();
        let started = std::time::Instant::now();
        let addrs = self.addresses().await?;
        let mut last = None;
        let mut tcp = None;
        for addr in addrs {
            match tokio::time::timeout(self.connect_timeout, tokio::net::TcpStream::connect(addr)).await {
                Ok(Ok(s)) => {
                    tcp = Some((addr, s));
                    break;
                }
                Ok(Err(e)) => last = Some(TunnelError::new("proxy.unreachable", format!("{host}: {e}"))),
                Err(_) => {
                    last = Some(TunnelError::new(
                        "proxy.timeout",
                        format!("no answer from the proxy {host} after {} s", self.connect_timeout.as_secs()),
                    ))
                }
            }
        }
        let Some((addr, tcp)) = tcp else {
            return Err(last.unwrap_or_else(|| TunnelError::new("proxy.unreachable", host)));
        };
        let _ = tcp.set_nodelay(true);
        trace.steps.push((format!("connect {addr}"), started.elapsed()));
        if self.url.scheme() != "https" {
            return Ok(Box::new(tcp));
        }
        let started = std::time::Instant::now();
        let config = proxy_tls_config(self.ca_pem.as_deref(), self.pin_sha256)?;
        let name = rustls::pki_types::ServerName::try_from(host.clone())
            .map_err(|e| TunnelError::new("proxy.tls", format!("{host} cannot be checked: {e}")))?;
        let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
        let tls = tokio::time::timeout(self.connect_timeout, connector.connect(name, tcp))
            .await
            .map_err(|_| TunnelError::new("proxy.timeout", format!("the TLS handshake with {host} timed out")))?
            .map_err(|e| TunnelError::new("proxy.tls", format!("TLS to the proxy {host} failed: {e}")))?;
        if let Some(cert) = tls.get_ref().1.peer_certificates().and_then(|c| c.first()) {
            trace.proxy_cert_sha256 = Some(hex_lower(&sha256(cert.as_ref())));
        }
        trace.steps.push(("tls".into(), started.elapsed()));
        Ok(Box::new(tls))
    }
}

impl Upstream {
    /// The SHA-256 of an `https://` proxy's certificate, read in a handshake that is broken off
    /// as soon as the certificate arrives, before anything is sent: what "Trust this certificate"
    /// pins after a check failed on it. Nothing is trusted by reading it.
    pub async fn peek_certificate(&self) -> Option<String> {
        if self.url.scheme() != "https" {
            return None;
        }
        let host = self.host();
        let mut tcp = None;
        for addr in self.addresses().await.ok()? {
            if let Ok(Ok(stream)) =
                tokio::time::timeout(self.connect_timeout, tokio::net::TcpStream::connect(addr)).await
            {
                tcp = Some(stream);
                break;
            }
        }
        let tcp = tcp?;
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let capture = Arc::new(Capture { seen: std::sync::Mutex::new(None), provider: provider.clone() });
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .ok()?
            .dangerous()
            .with_custom_certificate_verifier(capture.clone())
            .with_no_client_auth();
        let name = rustls::pki_types::ServerName::try_from(host).ok()?;
        let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
        let _ = tokio::time::timeout(self.connect_timeout, connector.connect(name, tcp)).await;
        capture.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()
    }
}

/// Notes the certificate's SHA-256 and refuses it, so the handshake ends there.
#[derive(Debug)]
struct Capture {
    seen: std::sync::Mutex<Option<String>>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl rustls::client::danger::ServerCertVerifier for Capture {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        *self.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner) =
            Some(hex_lower(&sha256(end_entity.as_ref())));
        Err(rustls::Error::General("read only".into()))
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::General("read only".into()))
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::General("read only".into()))
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

/// The rules every proxy address keeps: never a link-local or cloud metadata address.
fn check_proxy_ip(host: &str, ip: IpAddr) -> Result<(), TunnelError> {
    if crate::datasources::targets::is_always_blocked(ip) {
        return Err(TunnelError::new(
            "proxy.metadata",
            format!("the proxy {host} resolves to {ip}, a link-local or cloud metadata address"),
        ));
    }
    Ok(())
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    sha2::Sha256::digest(data).into()
}

pub fn hex_lower(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Reads a pinned SHA-256 (hex, with or without colons or spaces).
pub fn parse_pin(text: &str) -> Option<[u8; 32]> {
    let hex: String = text.chars().filter(|c| !matches!(c, ':' | ' ')).collect();
    if hex.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// TLS towards an `https://` proxy: the platform's certificates plus `ca_pem`, or with a pin
/// exactly that certificate.
fn proxy_tls_config(ca_pem: Option<&str>, pin: Option<[u8; 32]>) -> Result<rustls::ClientConfig, TunnelError> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    if let Some(pin) = pin {
        let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .map_err(|e| TunnelError::new("proxy.tls", e.to_string()))?;
        return Ok(builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Pinned { pin, provider }))
            .with_no_client_auth());
    }
    crate::datasources::tls::client_config(ca_pem, false, "proxy.tls")
        .map_err(|e| TunnelError::new("proxy.tls", e.detail().message))
}

/// Accepts exactly the certificate whose SHA-256 is `pin` (and checks the handshake signatures).
#[derive(Debug)]
pub struct Pinned {
    pub pin: [u8; 32],
    pub provider: Arc<rustls::crypto::CryptoProvider>,
}

impl rustls::client::danger::ServerCertVerifier for Pinned {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        use subtle::ConstantTimeEq;
        if bool::from(sha256(end_entity.as_ref()).ct_eq(&self.pin)) {
            Ok(rustls::client::danger::ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General("the certificate has changed: it is not the pinned one".into()))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

/// Longest proxy answer header read.
const MAX_HEADER: usize = 16 * 1024;

/// `CONNECT target` and its answer; the stream then carries the tunnel. The answer is read byte by
/// byte up to its blank line, so nothing of the tunnel is taken.
pub async fn http_connect<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    target: &Target,
    basic_auth: Option<&str>,
) -> Result<(), TunnelError> {
    let authority = match target {
        Target::Addr(SocketAddr::V6(v6)) => format!("[{}]:{}", v6.ip(), v6.port()),
        Target::Addr(addr) => addr.to_string(),
        Target::Name(host, port) if host.contains(':') => format!("[{host}]:{port}"),
        Target::Name(host, port) => format!("{host}:{port}"),
    };
    let mut request = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nUser-Agent: Kalzit/{}\r\n",
        env!("CARGO_PKG_VERSION")
    );
    if let Some(auth) = basic_auth {
        request.push_str(&format!("Proxy-Authorization: Basic {auth}\r\n"));
    }
    request.push_str("\r\n");
    let request = Zeroizing::new(request);
    stream.write_all(request.as_bytes()).await.map_err(io_failed)?;
    stream.flush().await.map_err(io_failed)?;
    let mut head = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_HEADER {
            return Err(TunnelError::new("proxy.bad_answer", "the proxy's answer to CONNECT is too long"));
        }
        let n = stream.read(&mut byte).await.map_err(io_failed)?;
        if n == 0 {
            return Err(TunnelError::new("proxy.bad_answer", "the proxy closed the connection after CONNECT"));
        }
        head.push(byte[0]);
    }
    let text = String::from_utf8_lossy(&head);
    let status = text
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|c| c.parse::<u16>().ok())
        .ok_or_else(|| TunnelError::new("proxy.not_http", "the proxy does not answer as an HTTP proxy"))?;
    match status {
        200..=299 => Ok(()),
        407 => Err(TunnelError::new("proxy.auth_refused", "the proxy refused the sign-in (407)")),
        code => Err(TunnelError::new("proxy.refused", format!("the proxy refused CONNECT to {authority} ({code})"))),
    }
}

fn io_failed(e: std::io::Error) -> TunnelError {
    TunnelError::new("proxy.connection_lost", format!("the connection to the proxy broke: {e}"))
}

/// The SOCKS5 greeting with its sign-in (RFC 1928, RFC 1929).
async fn socks5_greet<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    user: Option<&str>,
    password: Option<&str>,
) -> Result<(), TunnelError> {
    let auth = user.filter(|u| !u.is_empty()).zip(password);
    let greeting: &[u8] = if auth.is_some() { &[5, 2, 0, 2] } else { &[5, 1, 0] };
    stream.write_all(greeting).await.map_err(io_failed)?;
    let mut answer = [0u8; 2];
    stream.read_exact(&mut answer).await.map_err(|_| not_socks())?;
    if answer[0] != 5 {
        return Err(not_socks());
    }
    match (answer[1], auth) {
        (0, _) => Ok(()),
        (2, Some((user, password))) => {
            if user.len() > 255 || password.len() > 255 {
                return Err(TunnelError::new(
                    "proxy.auth_refused",
                    "SOCKS5 user name and password are 255 bytes at most",
                ));
            }
            let mut msg = Zeroizing::new(vec![1u8, user.len() as u8]);
            msg.extend_from_slice(user.as_bytes());
            msg.push(password.len() as u8);
            msg.extend_from_slice(password.as_bytes());
            stream.write_all(&msg).await.map_err(io_failed)?;
            let mut status = [0u8; 2];
            stream.read_exact(&mut status).await.map_err(io_failed)?;
            if status[1] == 0 {
                Ok(())
            } else {
                Err(TunnelError::new("proxy.auth_refused", "the SOCKS5 proxy refused the sign-in"))
            }
        }
        (0xff, _) | (2, None) => Err(TunnelError::new(
            "proxy.auth_refused",
            "the SOCKS5 proxy wants a sign-in Kalzit cannot give (set user and password)",
        )),
        _ => Err(not_socks()),
    }
}

fn not_socks() -> TunnelError {
    TunnelError::new("proxy.not_socks", "the proxy does not answer as SOCKS5; check the beginning of its address")
}

/// SOCKS5 `CONNECT target`.
pub async fn socks5_connect<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    target: &Target,
    user: Option<&str>,
    password: Option<&str>,
) -> Result<(), TunnelError> {
    socks5_greet(stream, user, password).await?;
    let mut request = vec![5u8, 1, 0];
    let port = match target {
        Target::Addr(SocketAddr::V4(v4)) => {
            request.push(1);
            request.extend_from_slice(&v4.ip().octets());
            v4.port()
        }
        Target::Addr(SocketAddr::V6(v6)) => {
            request.push(4);
            request.extend_from_slice(&v6.ip().octets());
            v6.port()
        }
        Target::Name(host, port) => {
            if host.len() > 255 {
                return Err(TunnelError::new("proxy.refused", "the host name is too long for SOCKS5"));
            }
            request.push(3);
            request.push(host.len() as u8);
            request.extend_from_slice(host.as_bytes());
            *port
        }
    };
    request.extend_from_slice(&port.to_be_bytes());
    stream.write_all(&request).await.map_err(io_failed)?;
    let mut head = [0u8; 4];
    stream.read_exact(&mut head).await.map_err(io_failed)?;
    if head[0] != 5 {
        return Err(not_socks());
    }
    if head[1] != 0 {
        let why = match head[1] {
            2 => "not allowed by its rules",
            3 => "network unreachable",
            4 => "host unreachable",
            5 => "connection refused",
            6 => "TTL expired",
            _ => "failure",
        };
        return Err(TunnelError::new("proxy.refused", format!("the SOCKS5 proxy refused {target}: {why}")));
    }
    let rest = match head[3] {
        1 => 4 + 2,
        4 => 16 + 2,
        3 => {
            let mut len = [0u8; 1];
            stream.read_exact(&mut len).await.map_err(io_failed)?;
            usize::from(len[0]) + 2
        }
        _ => return Err(not_socks()),
    };
    let mut bound = vec![0u8; rest];
    stream.read_exact(&mut bound).await.map_err(io_failed)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_are_read_with_or_without_colons() {
        let hex = "4F1A9CE2".repeat(8);
        assert!(parse_pin(&hex).is_some());
        let colons: Vec<String> = hex.as_bytes().chunks(2).map(|c| String::from_utf8(c.to_vec()).unwrap()).collect();
        assert_eq!(parse_pin(&colons.join(":")), parse_pin(&hex));
        assert!(parse_pin("abc").is_none());
        assert!(parse_pin(&"zz".repeat(32)).is_none());
    }

    #[tokio::test]
    async fn connect_names_the_address_and_signs_in() {
        let (mut client, mut server) = tokio::io::duplex(4096);
        let target = Target::Addr("203.0.113.7:443".parse().unwrap());
        let proxy = tokio::spawn(async move {
            let mut buf = vec![0u8; 1024];
            let n = server.read(&mut buf).await.unwrap();
            let text = String::from_utf8_lossy(&buf[..n]).to_string();
            server.write_all(b"HTTP/1.1 200 Connection established\r\n\r\ntunnel").await.unwrap();
            text
        });
        http_connect(&mut client, &target, Some("dXNlcjpwdw==")).await.unwrap();
        let mut rest = [0u8; 6];
        client.read_exact(&mut rest).await.unwrap();
        assert_eq!(&rest, b"tunnel", "nothing of the tunnel is taken");
        let sent = proxy.await.unwrap();
        assert!(sent.starts_with("CONNECT 203.0.113.7:443 HTTP/1.1\r\n"), "{sent}");
        assert!(sent.contains("Proxy-Authorization: Basic dXNlcjpwdw==\r\n"), "{sent}");
    }

    #[tokio::test]
    async fn a_refused_sign_in_is_named() {
        let (mut client, mut server) = tokio::io::duplex(4096);
        tokio::spawn(async move {
            let mut buf = vec![0u8; 1024];
            let _ = server.read(&mut buf).await.unwrap();
            server.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n").await.unwrap();
        });
        let e = http_connect(&mut client, &Target::Name("example.test".into(), 443), None).await.unwrap_err();
        assert_eq!(e.code, "proxy.auth_refused");
    }

    #[tokio::test]
    async fn socks5_sends_the_address_and_the_sign_in() {
        let (mut client, mut server) = tokio::io::duplex(4096);
        let proxy = tokio::spawn(async move {
            let mut greet = [0u8; 4];
            server.read_exact(&mut greet).await.unwrap();
            assert_eq!(greet, [5, 2, 0, 2]);
            server.write_all(&[5, 2]).await.unwrap();
            let mut auth = [0u8; 2];
            server.read_exact(&mut auth).await.unwrap();
            let mut user = vec![0u8; usize::from(auth[1])];
            server.read_exact(&mut user).await.unwrap();
            let mut plen = [0u8; 1];
            server.read_exact(&mut plen).await.unwrap();
            let mut pw = vec![0u8; usize::from(plen[0])];
            server.read_exact(&mut pw).await.unwrap();
            server.write_all(&[1, 0]).await.unwrap();
            let mut req = [0u8; 10];
            server.read_exact(&mut req).await.unwrap();
            server.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
            (String::from_utf8(user).unwrap(), String::from_utf8(pw).unwrap(), req)
        });
        let target = Target::Addr("198.51.100.24:9000".parse().unwrap());
        socks5_connect(&mut client, &target, Some("kalzit"), Some("p@ss:w%rd")).await.unwrap();
        let (user, pw, req) = proxy.await.unwrap();
        assert_eq!((user.as_str(), pw.as_str()), ("kalzit", "p@ss:w%rd"));
        assert_eq!(req, [5, 1, 0, 1, 198, 51, 100, 24, 0x23, 0x28]);
    }
}
