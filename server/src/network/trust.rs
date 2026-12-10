//! Trusted certificates of data sources and contact points (board Network086, D12): a source or a
//! contact point may hold the SHA-256 of exactly one certificate (`tlsPinSha256`); then that
//! certificate is accepted and every other is refused, also one a CA would vouch for. It is the
//! safer way next to "Don't verify certificate", which still wins over it (frame 9).
//!
//! After a failed test Kalzit reads the server's certificate once, through the same way out the
//! item takes, and offers it ("Trust this certificate"), but only when the certificate is what
//! failed: when the platform's certificates and the item's CA accept it, nothing is offered.
//! Reading it trusts nothing; the handshake is broken off as soon as the certificate arrives.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;

use super::tunnel::{self, Pinned, Target};
use crate::datasources::targets::TargetPolicy;
use crate::outbound::OutboundProxy;

/// A certificate a failed test offers to trust.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(rename = "CertificateOffer"))]
pub struct CertificateOffer {
    /// The server the certificate came from, `host:port`.
    pub server: String,
    /// SHA-256 of the certificate, lowercase hex: what a pin holds.
    pub sha256: String,
    pub subject: String,
    pub issuer: String,
    /// The end of its validity, in milliseconds since the epoch.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub not_after_ms: Option<i64>,
}

/// A pin as stored (64 hex digits, colons and spaces allowed), checked; `None` for none.
pub fn parse(text: Option<&str>) -> Result<Option<[u8; 32]>, String> {
    match text.map(str::trim).filter(|t| !t.is_empty()) {
        None => Ok(None),
        Some(t) => tunnel::parse_pin(t).map(Some).ok_or_else(|| "a SHA-256 in hex (64 digits)".to_string()),
    }
}

/// The rustls configuration that accepts exactly the pinned certificate.
pub fn pinned_config(pin: [u8; 32], alpn: &[&[u8]]) -> rustls::ClientConfig {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Pinned { pin, provider }))
        .with_no_client_auth();
    config.alpn_protocols = alpn.iter().map(|p| p.to_vec()).collect();
    config
}

/// Kalzit's own listening ports, which `offer` never reads a certificate from on this computer.
pub fn own_ports(config: &crate::config::Config) -> Vec<u16> {
    [config.http_addr(), config.https_addr()].iter().flatten().map(std::net::SocketAddr::port).collect()
}

/// The certificate of `host:port` when it is what a failed connection stumbled on: read through
/// `proxy` (unless its exceptions name the host) and checked against the platform's certificates,
/// the item's `ca_pem` and the profile's. `None` when it cannot be read or would be accepted, and
/// when `port` is one of `own_ports` and the host is this computer: Kalzit never offers its own
/// certificate (a name that cannot be resolved here is not read then either).
pub async fn offer(
    policy: &TargetPolicy,
    proxy: Option<&OutboundProxy>,
    host: &str,
    port: u16,
    own_ports: &[u16],
    ca_pem: Option<&str>,
    timeout: Duration,
) -> Option<CertificateOffer> {
    let host = host.trim_matches(['[', ']']);
    if own_ports.contains(&port) {
        let addrs = policy.resolve_all(host, port).await.ok()?;
        if addrs.iter().any(|a| crate::http::LocalGuard::is_local(a.ip())) {
            return None;
        }
    }
    let stream: Box<dyn tunnel::Stream> = match proxy.filter(|p| !p.bypasses_host(host)) {
        Some(proxy) => {
            let target = if proxy.resolves_names() && crate::datasources::targets::parse_ip_literal(host).is_none() {
                policy.precheck_host(host).ok()?;
                Target::Name(host.to_string(), port)
            } else {
                let addrs = policy.resolve_all(host, port).await.ok()?;
                Target::Addr(*addrs.iter().find(|a| a.is_ipv4()).or(addrs.first())?)
            };
            tokio::time::timeout(timeout, proxy.upstream().open(&target)).await.ok()?.ok()?
        }
        None => Box::new(policy.connect(host, port, timeout).await.ok()?.1),
    };
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let capture = Arc::new(Capture { seen: Mutex::new(None), provider: provider.clone() });
    let config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .ok()?
        .dangerous()
        .with_custom_certificate_verifier(capture.clone())
        .with_no_client_auth();
    let name = rustls::pki_types::ServerName::try_from(host.to_string()).ok()?;
    let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
    let _ = tokio::time::timeout(timeout, connector.connect(name.clone(), stream)).await;
    let (leaf, intermediates) = capture.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()?;
    let cas = [ca_pem, proxy.and_then(OutboundProxy::ca_pem)];
    if accepted(&leaf, &intermediates, &name, &cas, provider) {
        return None;
    }
    let (_, cert) = x509_parser::parse_x509_certificate(leaf.as_ref()).ok()?;
    Some(CertificateOffer {
        server: crate::datasources::connect::address(host, port),
        sha256: tunnel::hex_lower(&tunnel::sha256(leaf.as_ref())),
        subject: cert.subject().to_string(),
        issuer: cert.issuer().to_string(),
        not_after_ms: Some(cert.validity().not_after.timestamp() * 1000),
    })
}

/// Whether the usual check (the platform's certificates plus `cas`) accepts the chain for `name`.
fn accepted(
    leaf: &rustls::pki_types::CertificateDer<'static>,
    intermediates: &[rustls::pki_types::CertificateDer<'static>],
    name: &rustls::pki_types::ServerName<'static>,
    cas: &[Option<&str>],
    provider: Arc<rustls::crypto::CryptoProvider>,
) -> bool {
    use rustls::client::danger::ServerCertVerifier;
    use rustls::pki_types::pem::PemObject;
    let mut roots = rustls::RootCertStore::empty();
    roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    for pem in cas.iter().flatten().filter(|p| !p.trim().is_empty()) {
        for cert in rustls::pki_types::CertificateDer::pem_slice_iter(pem.as_bytes()).flatten() {
            let _ = roots.add(cert);
        }
    }
    let Ok(verifier) = rustls::client::WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider).build()
    else {
        return false;
    };
    verifier.verify_server_cert(leaf, intermediates, name, &[], rustls::pki_types::UnixTime::now()).is_ok()
}

type Chain = (rustls::pki_types::CertificateDer<'static>, Vec<rustls::pki_types::CertificateDer<'static>>);

/// Notes the certificate chain and refuses it, so the handshake ends there.
#[derive(Debug)]
struct Capture {
    seen: Mutex<Option<Chain>>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl rustls::client::danger::ServerCertVerifier for Capture {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        let chain = (end_entity.clone().into_owned(), intermediates.iter().map(|c| c.clone().into_owned()).collect());
        *self.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(chain);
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

/// The server a URL's TLS goes to, `None` for plain http.
pub fn tls_server_of(url: &str) -> Option<(String, u16)> {
    let url = url::Url::parse(url.trim()).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    Some((url.host_str()?.trim_matches(['[', ']']).to_string(), url.port_or_known_default()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_are_hex_and_empty_is_none() {
        assert_eq!(parse(None).unwrap(), None);
        assert_eq!(parse(Some("  ")).unwrap(), None);
        assert!(parse(Some(&"ab".repeat(32))).unwrap().is_some());
        assert!(parse(Some("zz")).is_err());
    }

    #[test]
    fn only_https_urls_have_a_tls_server() {
        assert_eq!(tls_server_of("https://zbx.labor.intern/api"), Some(("zbx.labor.intern".into(), 443)));
        assert_eq!(tls_server_of("https://[::1]:8443"), Some(("::1".into(), 8443)));
        assert_eq!(tls_server_of("http://zbx.labor.intern"), None);
    }
}
