//! Zabbix's JSON-RPC API (`api_jsonrpc.php`) over POST, through the one client factory
//! (`crate::http`), which checks every connection target and uses the outbound proxy.
//!
//! Only the methods in `READ_METHODS` are ever sent; any other name is refused before a request
//! leaves the server, so a query can never reach a method that writes. The full Zabbix source
//! (M11: problems, events, hosts, maps) adds its read methods to that list and nothing else.
//!
//! The API token goes in `Authorization: Bearer` (Zabbix 6.4 and later), marked sensitive and
//! scrubbed from every error text. `apiinfo.version` is sent without it, as Zabbix asks. A
//! redirect is never followed: the API's origin holds the writing methods too, and the request
//! body and the token must not reach another place.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue, LOCATION};
use reqwest::{Method, Url};
use serde_json::{Value, json};

use super::super::frame::Charge;
use super::super::http_source::{self, Auth, Scrubber};
use super::super::json_api::parse_base_url;
use super::super::{Connection, Detail, SourceError};
use crate::http::{HttpClient, HttpOptions};

/// The methods Kalzit may call: all of them read. Everything else is refused
/// (`zabbix.method_refused`).
pub const READ_METHODS: &[&str] = &["apiinfo.version", "item.get", "history.get"];
/// Methods Zabbix answers only without a token.
const UNAUTHENTICATED: &[&str] = &["apiinfo.version"];
/// The client's own limit; the query timeout around each call is usually shorter.
const CLIENT_TIMEOUT: Duration = Duration::from_secs(3600);
/// Zabbix's error text in a message is cut to this many characters.
const MAX_ERROR_CHARS: usize = 300;
/// The API's file below the frontend's URL.
const ENDPOINT: &str = "api_jsonrpc.php";

/// The endpoint of a source's URL: the frontend (`https://zabbix.intern/zabbix`) or the API file
/// itself (`.../api_jsonrpc.php`).
pub fn endpoint(raw: &str) -> Result<Url, Detail> {
    let trimmed = raw.trim();
    let base = trimmed.strip_suffix(ENDPOINT).unwrap_or(trimmed);
    parse_base_url(base)?.join(ENDPOINT).map_err(|e| Detail::new("settings.url_invalid", e.to_string()))
}

pub struct Client {
    http: HttpClient,
    endpoint: Url,
    auth: Option<HeaderValue>,
    scrubber: Scrubber,
    next_id: AtomicUsize,
}

impl Client {
    /// The client of one source: its URL, the API token from the secret store and the private CA,
    /// or with `skip_verify` ("Don't verify certificate", `datasources::tls`) any certificate.
    pub fn open(conn: &Connection, url: &str, ca_cert: Option<String>, skip_verify: bool) -> Result<Self, SourceError> {
        let endpoint = endpoint(url).map_err(SourceError::Failed)?;
        let http = conn
            .http(HttpOptions {
                timeout: CLIENT_TIMEOUT,
                extra_root_pem: ca_cert,
                skip_tls_verify: skip_verify,
                policy: Arc::new(conn.policy().clone()),
            })
            .map_err(|e| SourceError::Failed(e.detail()))?;
        let mut scrubber = Scrubber::new(conn);
        let auth = conn
            .secret("apiToken")
            .filter(|t| !t.is_empty())
            .map(|t| Auth::bearer(t).header("zabbix.credentials_invalid", &mut scrubber))
            .transpose()?;
        Ok(Self { http, endpoint, auth, scrubber, next_id: AtomicUsize::new(1) })
    }

    pub fn scrub(&self, text: &str) -> String {
        self.scrubber.scrub(text)
    }

    /// Calls one read method and answers its `result`. At most `max` bytes of the answer are
    /// read, charged to `charge` when given.
    pub async fn call(
        &self,
        method: &str,
        params: Value,
        max: usize,
        charge: Option<&mut Charge>,
    ) -> Result<Value, SourceError> {
        let method = allowed(method)?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let body = json!({ "jsonrpc": "2.0", "method": method, "params": params, "id": id });
        let mut headers = HeaderMap::new();
        if let Some(auth) = self.auth.as_ref().filter(|_| !UNAUTHENTICATED.contains(&method)) {
            headers.insert(AUTHORIZATION, auth.clone());
        }
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json-rpc"));
        let hops = AtomicUsize::new(0);
        let hop = |_: &Method, u: &Url| {
            if hops.fetch_add(1, Ordering::Relaxed) == 0 {
                return Ok(());
            }
            Err(redirect(u.path()))
        };
        let response = self
            .http
            .send_checked(Method::POST, self.endpoint.clone(), headers, Some(body.to_string().into_bytes()), Some(&hop))
            .await
            .map_err(|e| http_source::failed(e, &self.scrubber))?;
        let status = response.status();
        if status.is_redirection() {
            let path = response
                .headers()
                .get(LOCATION)
                .and_then(|l| l.to_str().ok())
                .and_then(|l| self.endpoint.join(l).ok())
                .map(|u| u.path().to_string())
                .unwrap_or_default();
            return Err(SourceError::Rejected(redirect(&self.scrub(&path))));
        }
        let bytes = match charge {
            Some(charge) => crate::http::read_counted(response, max, |n| charge.add(n)).await,
            None => crate::http::read_limited(response, max).await,
        }
        .map_err(|e| http_source::failed(e, &self.scrubber))?;
        if let Some(e) = http_source::unauthorized(status, &bytes, &self.scrubber) {
            return Err(e);
        }
        if !status.is_success() {
            let text = cut(&self.scrub(&String::from_utf8_lossy(&bytes)));
            return Err(SourceError::failed("zabbix.http_error", format!("Zabbix answered {status}: {text}"))
                .with("status", status.as_u16())
                .with("detail", text));
        }
        let mut answer: Value = serde_json::from_slice(&bytes).map_err(|_| not_zabbix())?;
        if let Some(error) = answer.get("error") {
            return Err(rpc_error(error, &self.scrubber));
        }
        match answer.get_mut("result") {
            Some(result) => Ok(result.take()),
            None => Err(not_zabbix()),
        }
    }
}

/// The method when Kalzit may call it.
pub fn allowed(method: &str) -> Result<&str, SourceError> {
    if READ_METHODS.contains(&method) {
        return Ok(method);
    }
    Err(SourceError::rejected(
        "zabbix.method_refused",
        format!("Kalzit calls only the reading Zabbix methods ({}); {method} is refused", READ_METHODS.join(", ")),
    )
    .with("method", method))
}

pub fn not_zabbix() -> SourceError {
    SourceError::failed("zabbix.not_zabbix", "the server answered, but not like the Zabbix API; check the URL")
}

fn redirect(path: &str) -> Detail {
    Detail::new("zabbix.redirect_refused", format!("Zabbix redirected to {path}; Kalzit does not follow it"))
        .with("path", path)
}

fn cut(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_ERROR_CHARS).collect()
}

/// A JSON-RPC error: a refused token as `source.auth_failed`, anything else as `zabbix.error`
/// with Zabbix's message and detail.
fn rpc_error(error: &Value, scrubber: &Scrubber) -> SourceError {
    let message = error["message"].as_str().unwrap_or_default();
    let data = error["data"].as_str().unwrap_or_default();
    let text = cut(&scrubber.scrub(&format!("{message} {data}")));
    let lower = data.to_ascii_lowercase();
    let refused = ["not authorized", "session terminated", "re-login", "token expired", "api token"];
    if refused.iter().any(|r| lower.contains(r)) {
        return super::super::connect::auth_failed(text);
    }
    let code = error["code"].as_i64().unwrap_or_default();
    SourceError::failed("zabbix.error", format!("Zabbix answered an error ({code}): {text}"))
        .with("code", code)
        .with("detail", text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_endpoint_is_the_api_file_below_the_frontend() {
        assert_eq!(endpoint("https://z.intern").unwrap().as_str(), "https://z.intern/api_jsonrpc.php");
        assert_eq!(endpoint("https://z.intern/zabbix/").unwrap().as_str(), "https://z.intern/zabbix/api_jsonrpc.php");
        assert_eq!(
            endpoint(" http://z.intern/zabbix/api_jsonrpc.php ").unwrap().as_str(),
            "http://z.intern/zabbix/api_jsonrpc.php"
        );
        assert_eq!(endpoint("ftp://z").unwrap_err().reason, "settings.url_scheme");
        assert_eq!(endpoint("http://u:p@z").unwrap_err().reason, "settings.url_credentials");
    }

    #[test]
    fn only_reading_methods_are_allowed() {
        for m in READ_METHODS {
            assert!(allowed(m).is_ok(), "{m}");
        }
        for m in ["item.create", "item.delete", "host.update", "user.login", "script.execute", "history.clear", ""] {
            let e = allowed(m).unwrap_err();
            assert!(matches!(&e, SourceError::Rejected(d) if d.reason == "zabbix.method_refused"), "{m}");
        }
    }

    #[test]
    fn rpc_errors_name_a_refused_token_and_hide_secrets() {
        let mut s = Scrubber::default();
        s.add("TOKEN-1");
        let e = rpc_error(&json!({ "code": -32602, "message": "Invalid params.", "data": "Not authorized." }), &s);
        assert_eq!(e.detail().reason, "source.auth_failed");
        for data in ["API token expired.", "API token is disabled.", "Session terminated, re-login, please."] {
            let e = rpc_error(&json!({ "code": -32500, "message": "Application error.", "data": data }), &s);
            assert_eq!(e.detail().reason, "source.auth_failed", "{data}");
        }
        let e = rpc_error(
            &json!({ "code": -32500, "message": "Application error.", "data": "No permissions TOKEN-1" }),
            &s,
        );
        let d = e.detail();
        assert_eq!((d.reason, d.params["code"].as_str()), ("zabbix.error", "-32500"));
        assert!(!d.message.contains("TOKEN-1") && !d.params["detail"].contains("TOKEN-1"), "{d:?}");
    }
}
