//! TLS trust of data source connections, in one place: the platform's certificates plus an
//! optional CA in PEM (`caCert`, the recommended way for a private CA), or, when the source's owner
//! turned the check off (`tlsSkipVerify`), any certificate. Without the check the connection is
//! still encrypted, but the server is not verified: anyone who can take over its address can read
//! the credentials sent to it. The option is off by default, a target field (changing it needs
//! every stored secret again, as changing the host does), audited when it changes, and shown as a
//! warning on the form and in the source list.
//!
//! HTTP sources pass it to `crate::http::client` (`HttpOptions::skip_tls_verify`); the kinds that
//! open their own TLS (`socket`, Bolt, Gremlin) take `client_config` from here; drivers with their
//! own TLS stack (SQL Server, MongoDB, Oracle, PostgreSQL and MySQL) get their own switch for it.

use std::sync::Arc;

use serde_json::Value;

use super::{DefaultValue, FieldError, SettingField, SettingType, SourceError};

/// The settings field that turns the certificate check off.
pub const SKIP_VERIFY: &str = "tlsSkipVerify";

/// The fields that turn the certificate check off: `tlsSkipVerify`, and `trustServerCertificate`,
/// the name SQL Server, Neo4j and Memgraph had for it before every kind got one (kept, so stored
/// sources and provisioning files keep working).
pub const SKIP_VERIFY_FIELDS: [&str; 2] = [SKIP_VERIFY, "trustServerCertificate"];

/// The setting that trusts exactly one certificate (`network::trust`, D12): its SHA-256 in hex.
/// A target field like `tlsSkipVerify`, audited when it changes; "don't verify" wins over it.
pub const PIN: &str = "tlsPinSha256";

/// The pin `settings` hold, if any (a stored pin is always valid; a broken one counts as none).
pub fn pin_of(settings: &Value) -> Option<[u8; 32]> {
    crate::network::trust::parse(settings.get(PIN).and_then(Value::as_str)).ok().flatten()
}

/// `tlsSkipVerify` for a kind's settings form, right after its `caCert`.
pub const SKIP_VERIFY_FIELD: SettingField =
    SettingField::new(SKIP_VERIFY, "datasources.settings.tlsSkipVerify", SettingType::Bool)
        .target()
        .default(DefaultValue::Bool(false));

/// Whether `settings` turn the certificate check off.
pub fn skips_verify(settings: &Value) -> bool {
    SKIP_VERIFY_FIELDS.iter().any(|f| settings.get(*f).and_then(Value::as_bool) == Some(true))
}

/// Whether two values of setting `name` are the same; the certificate switches compare as on/off,
/// so a stored `false` and no value agree (no target change, no audit entry).
pub fn same_setting(name: &str, a: Option<&Value>, b: Option<&Value>) -> bool {
    if SKIP_VERIFY_FIELDS.contains(&name) {
        let on = |v: Option<&Value>| v.and_then(Value::as_bool) == Some(true);
        return on(a) == on(b);
    }
    a == b
}

/// The switch only where something is encrypted: not with an `http://` or `ws://` address
/// (`url`, `restppUrl`), nor with `encrypt` off (SQL Server, Neo4j, Memgraph; `encrypt_default` is
/// the kind's default when the setting is left out). The error names the switch that is on.
pub fn check_encrypted(
    settings: &serde_json::Map<String, Value>,
    encrypt_default: Option<bool>,
) -> Result<(), FieldError> {
    let Some(field) = SKIP_VERIFY_FIELDS.iter().find(|f| settings.get(**f).and_then(Value::as_bool) == Some(true))
    else {
        return Ok(());
    };
    let plain = ["url", "restppUrl"].iter().any(|k| {
        settings.get(*k).and_then(Value::as_str).is_some_and(|u| {
            let u = u.trim_start().to_ascii_lowercase();
            u.starts_with("http://") || u.starts_with("ws://")
        })
    });
    let unencrypted = encrypt_default.is_some_and(|d| !settings.get("encrypt").and_then(Value::as_bool).unwrap_or(d));
    if plain || unencrypted {
        return Err(FieldError::new(
            field,
            "settings.tls_skip_needs_tls",
            "the certificate check can only be turned off for a connection with TLS",
        ));
    }
    Ok(())
}

/// For kinds where TLS can be off: the check can only be skipped on a connection that uses TLS.
pub fn check_needs_tls(skip_verify: Option<bool>, tls: bool) -> Result<(), FieldError> {
    if skip_verify == Some(true) && !tls {
        return Err(FieldError::new(
            SKIP_VERIFY,
            "settings.tls_skip_needs_tls",
            "the certificate check can only be turned off for a connection with TLS",
        ));
    }
    Ok(())
}

/// The rustls client configuration of a data source connection, with ring: the platform's
/// certificates plus `ca_pem`, or with `skip_verify` any certificate (the handshake's signatures
/// are still checked). `reason` names the kind's own TLS failure (`redis.tls`, `bolt.tls`).
pub fn client_config(
    ca_pem: Option<&str>,
    skip_verify: bool,
    reason: &'static str,
) -> Result<rustls::ClientConfig, SourceError> {
    client_config_pinned(ca_pem, skip_verify, None, reason)
}

/// `client_config` with a pin (`PIN`): exactly that certificate, unless the check is off.
pub fn client_config_pinned(
    ca_pem: Option<&str>,
    skip_verify: bool,
    pin: Option<[u8; 32]>,
    reason: &'static str,
) -> Result<rustls::ClientConfig, SourceError> {
    if let Some(pin) = pin.filter(|_| !skip_verify) {
        return Ok(crate::network::trust::pinned_config(pin, &[]));
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| SourceError::failed(reason, format!("TLS failed: {e}")).with("detail", e))?;
    if skip_verify {
        return Ok(builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AnyCertificate(provider)))
            .with_no_client_auth());
    }
    let mut roots = rustls::RootCertStore::empty();
    let native = rustls_native_certs::load_native_certs();
    for e in &native.errors {
        tracing::warn!("reading the platform's certificates: {e}");
    }
    roots.add_parsable_certificates(native.certs);
    if let Some(pem) = ca_pem.filter(|p| !p.trim().is_empty()) {
        use rustls::pki_types::pem::PemObject;
        for cert in rustls::pki_types::CertificateDer::pem_slice_iter(pem.as_bytes()) {
            let cert = cert.map_err(|e| {
                SourceError::failed(reason, format!("TLS failed: the CA certificate is not valid PEM: {e}"))
                    .with("detail", e)
            })?;
            roots.add(cert).map_err(|e| {
                SourceError::failed(reason, format!("TLS failed: the CA certificate cannot be used: {e}"))
                    .with("detail", e)
            })?;
        }
    }
    Ok(builder.with_root_certificates(roots).with_no_client_auth())
}

/// Accepts every certificate, but still checks the handshake signatures.
#[derive(Debug)]
struct AnyCertificate(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for AnyCertificate {
    fn verify_server_cert(
        &self,
        _end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn both_names_turn_the_check_off() {
        assert!(!skips_verify(&json!({})));
        assert!(!skips_verify(&json!({ "tlsSkipVerify": false })));
        assert!(skips_verify(&json!({ "tlsSkipVerify": true })));
        assert!(skips_verify(&json!({ "trustServerCertificate": true })));
    }

    #[test]
    fn the_field_is_an_opt_in_target() {
        const { assert!(SKIP_VERIFY_FIELD.target) };
        assert_eq!(SKIP_VERIFY_FIELD.default, Some(DefaultValue::Bool(false)));
    }

    #[test]
    fn skipping_needs_tls() {
        assert_eq!(check_needs_tls(Some(true), false).unwrap_err().detail.reason, "settings.tls_skip_needs_tls");
        assert!(check_needs_tls(Some(true), true).is_ok());
        assert!(check_needs_tls(Some(false), false).is_ok());
        assert!(check_needs_tls(None, false).is_ok());
    }

    #[test]
    fn a_ca_that_is_not_pem_is_named() {
        let bad = "-----BEGIN CERTIFICATE-----\nnot base64\n-----END CERTIFICATE-----\n";
        assert_eq!(client_config(Some(bad), false, "redis.tls").unwrap_err().detail().reason, "redis.tls");
        assert!(client_config(None, false, "redis.tls").is_ok());
        assert!(client_config(None, true, "redis.tls").is_ok());
    }
}
