//! The webhook channel (docs/PLAN.md section 13, "Webhook" and "Webhook-Signatur"): a `POST` of
//! the message as JSON, signed with the contact point's secret, to a URL that passes the target
//! check of data sources (private networks allowed, metadata addresses never) and never reaches
//! Kalzit itself. Redirects are not followed; the answer's body is not read.
//!
//! With an outbound proxy (`network.proxy_url`) webhooks go through it, except to the hosts
//! `network.no_proxy` names, like the plugin catalog: the URL's host is resolved and every address
//! checked against the target rules before anything is sent; a plain `http://` request goes to the
//! checked address, an `https://` one through `CONNECT` by name (the proxy resolves it again, see
//! `http`). Without a proxy, or past it, the connection itself goes to the checked address.
//!
//! "Kalzit itself" is its public address and, on Kalzit's own listening ports, every address of
//! this computer. A reverse proxy in front of Kalzit on other ports (80, 443) is not known to
//! Kalzit; a webhook through it is refused only when it uses the public address.

use std::time::Duration;

use hmac::{Hmac, KeyInit, Mac};
use reqwest::header::{CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue};
use sha2::Sha256;

use crate::app::AppState;
use crate::http::{HttpError, HttpOptions, LocalGuard};

/// Time per attempt.
pub const TIMEOUT: Duration = Duration::from_secs(10);

pub const SIGNATURE_HEADER: &str = "kalzit-signature";
pub const DELIVERY_HEADER: &str = "kalzit-delivery";
pub const EVENT_HEADER: &str = "kalzit-event";

/// `Kalzit-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]`: HMAC-SHA256 over `<t>.<body>` with
/// each secret, the current one first and, for a day after a rotation, the previous one.
pub fn signature<S: AsRef<str>>(secrets: &[S], t: i64, body: &[u8]) -> String {
    let mut out = format!("t={t}");
    for secret in secrets {
        let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(secret.as_ref().as_bytes())
            .expect("HMAC takes keys of any length");
        mac.update(t.to_string().as_bytes());
        mac.update(b".");
        mac.update(body);
        out.push_str(",v1=");
        out.push_str(&hex::encode(mac.finalize().into_bytes()));
    }
    out
}

/// How an attempt ended: `ok`, the status code of another answer (`503`, `302` for a redirect,
/// which is not followed), or why there was none (`timeout`, `blocked`, `connection`, `failed`).
pub fn result_of(answer: Result<reqwest::StatusCode, HttpError>) -> (bool, String) {
    match answer {
        Ok(status) if status.is_success() => (true, "ok".into()),
        Ok(status) => (false, status.as_u16().to_string()),
        Err(HttpError::Timeout) => (false, "timeout".into()),
        Err(HttpError::Blocked(_)) | Err(HttpError::Refused(_)) => (false, "blocked".into()),
        Err(HttpError::Connection(_)) => (false, "connection".into()),
        Err(HttpError::TooLarge(_)) | Err(HttpError::Other(_)) => (false, "failed".into()),
    }
}

/// Sends `body` to `url` once, signed with `secrets`. Answers how it ended (`result_of`); the
/// cause of a failure goes to the server log only.
pub async fn send(
    state: &AppState,
    url: &str,
    body: Vec<u8>,
    secrets: &[impl AsRef<str>],
    delivery_id: &str,
    event: &str,
    way: Way<'_>,
) -> (bool, String) {
    let t = state.clock.now_ms().div_euclid(1000);
    let mut headers = HeaderMap::new();
    let values = [
        (SIGNATURE_HEADER, signature(secrets, t, &body)),
        (DELIVERY_HEADER, delivery_id.to_string()),
        (EVENT_HEADER, event.to_string()),
    ];
    for (name, value) in values {
        let Ok(value) = HeaderValue::from_str(&value) else {
            tracing::warn!("webhook delivery {delivery_id}: the {name} header cannot be sent");
            return (false, "failed".into());
        };
        headers.insert(HeaderName::from_static(name), value);
    }
    let posted = post(state, url, headers, body, delivery_id, way).await;
    (posted.ok, posted.result)
}

/// How one `POST` of a channel ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Posted {
    pub ok: bool,
    /// As [`result_of`] names it.
    pub result: String,
    /// The receiver's `Retry-After` of a `429`, in seconds.
    pub retry_after_secs: Option<u64>,
}

/// How a contact point's messages leave: its organization and network profile (none: the route
/// of alerting), and whether any certificate of the receiver is accepted ("Don't verify
/// certificate").
#[derive(Clone, Copy, Debug)]
pub struct Way<'a> {
    pub org_id: &'a str,
    /// The contact point, for the log line of each request; `None` for a probe of an unsaved form.
    pub item: Option<&'a str>,
    pub profile: Option<&'a str>,
    pub skip_verify: bool,
    /// The one certificate of the receiver that is trusted (`network::trust`).
    pub pin: Option<[u8; 32]>,
}

impl<'a> Way<'a> {
    /// The way of a contact point's stored settings.
    pub fn of(org_id: &'a str, contact_point_id: &'a str, settings: &'a super::contact_points::Settings) -> Self {
        Self {
            org_id,
            item: Some(contact_point_id),
            profile: settings.network_profile.as_deref(),
            skip_verify: settings.tls_skip_verify,
            pin: crate::network::trust::parse(settings.tls_pin_sha256.as_deref()).ok().flatten(),
        }
    }

    /// The proxy of this way; an error when its profile cannot be used (never a direct request
    /// instead).
    pub async fn proxy(
        &self,
        state: &AppState,
    ) -> crate::error::ApiResult<Option<std::sync::Arc<crate::outbound::OutboundProxy>>> {
        crate::network::proxy_for_item(state, self.org_id, self.profile, Some("alerting")).await
    }
}

/// `POST`s a JSON `body` to `url` once, as webhooks, Slack and Teams send: Kalzit itself is
/// refused, the target rules of data sources and the contact point's network profile apply,
/// redirects are not followed and the answer's body is not read. The cause of a failure goes to
/// the server log only.
pub async fn post(
    state: &AppState,
    url: &str,
    mut headers: HeaderMap,
    body: Vec<u8>,
    delivery_id: &str,
    way: Way<'_>,
) -> Posted {
    let failed = |result: &str| Posted { ok: false, result: result.to_string(), retry_after_secs: None };
    let Ok(url) = url::Url::parse(url) else { return failed("failed") };
    if crate::routes::ai::is_kalzit_itself(state, &url) {
        return failed("blocked");
    }
    let policy = match state.datasources.policy(state).await {
        Ok(policy) => policy,
        Err(e) => {
            tracing::warn!("alert delivery: the target rules cannot be read: {}", e.message);
            return failed("failed");
        }
    };
    // Fails closed: when the network profile cannot be used, nothing goes out directly instead.
    let proxy = match way.proxy(state).await {
        Ok(proxy) => proxy,
        Err(e) => {
            tracing::warn!("alert delivery: {}", e.message);
            return failed("failed");
        }
    };
    let client = crate::http::client_pinned(
        HttpOptions { timeout: TIMEOUT, extra_root_pem: None, skip_tls_verify: way.skip_verify, policy },
        local_guard(state, &url),
        proxy,
        way.pin,
    )
    .map(|c| c.labelled("alerting", way.item));
    let client = match client {
        Ok(client) => client,
        Err(e) => {
            tracing::warn!("alert delivery: {e}");
            return failed("failed");
        }
    };
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    let answer = client.send_once(reqwest::Method::POST, url, headers, Some(body)).await;
    let retry_after_secs = match &answer {
        Ok(r) if r.status() == reqwest::StatusCode::TOO_MANY_REQUESTS => retry_after(r.headers()),
        _ => None,
    };
    let answer = answer.map(|r| r.status());
    if let Err(e) = &answer {
        tracing::info!("alert delivery {delivery_id} failed: {}", e.detail().message);
    }
    let (ok, result) = result_of(answer);
    Posted { ok, result, retry_after_secs }
}

/// `Retry-After` in seconds (an HTTP date is not followed).
pub fn retry_after(headers: &HeaderMap) -> Option<u64> {
    headers.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?.trim().parse().ok()
}

/// When the URL's port is one of Kalzit's own listening ports, every address of this computer is
/// refused, whichever name points there: a webhook never reaches Kalzit itself. Other local and
/// private addresses are allowed, as for data sources.
pub(crate) fn local_guard(state: &AppState, url: &url::Url) -> Option<LocalGuard> {
    let port = url.port_or_known_default()?;
    let own = [state.config.http_addr(), state.config.https_addr()];
    own.iter().flatten().any(|l| l.port() == port).then(|| LocalGuard {
        refused: crate::datasources::Detail::new(
            "alerts.webhook_url_kalzit",
            "the webhook points at this Kalzit server",
        ),
        private: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The test vector of the guide: receivers can check their implementation against it.
    #[test]
    fn signatures_match_the_test_vector() {
        let secret = "4f3c2b1a00112233445566778899aabbccddeeff00112233445566778899aabb";
        let body = br#"{"version":1,"event":"test"}"#;
        let header = signature(&[secret], 1_794_319_332, body);
        assert_eq!(header, "t=1794319332,v1=54c9f745f2d47249ff0e616758f83cf4f52ae832a15b05f97f76203c3a35320d");
    }

    #[test]
    fn a_rotation_signs_with_both_secrets() {
        let body = b"{}";
        let both = signature(&["neu", "alt"], 10, body);
        let parts: Vec<&str> = both.split(',').collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0], "t=10");
        assert_eq!(format!("{},{}", parts[0], parts[1]), signature(&["neu"], 10, body));
        assert_eq!(format!("{},{}", parts[0], parts[2]), signature(&["alt"], 10, body));
        // Recomputed the way a receiver does it.
        let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(b"alt").unwrap();
        mac.update(b"10.{}");
        assert_eq!(parts[2], format!("v1={}", hex::encode(mac.finalize().into_bytes())));
    }

    #[test]
    fn results_name_the_status_or_the_cause() {
        assert_eq!(result_of(Ok(reqwest::StatusCode::NO_CONTENT)), (true, "ok".into()));
        assert_eq!(result_of(Ok(reqwest::StatusCode::SERVICE_UNAVAILABLE)), (false, "503".into()));
        assert_eq!(result_of(Ok(reqwest::StatusCode::FOUND)), (false, "302".into()));
        assert_eq!(result_of(Err(HttpError::Timeout)), (false, "timeout".into()));
    }
}
