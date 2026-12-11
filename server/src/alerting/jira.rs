//! The Jira contact point (board Jira, frames 8 to 10, D13 to D22): a firing alert opens an issue,
//! later changes and escalations comment on it, and a resolve comments (the default), moves the
//! issue to a chosen status and comments, or does nothing.
//!
//! Its own client, apart from the read-only data source: it can only search an issue by its
//! label, read one issue and its transitions, create an issue, comment, run a transition, and read
//! what the form needs (projects, issue types, priorities, statuses, required fields, the
//! account's permissions). It goes through the target rules of data sources and the outbound proxy
//! like webhooks, never reaches Kalzit itself, follows no redirect and reads at most
//! [`MAX_RESPONSE`] bytes of an answer. The token lives in the encrypted secret store as the
//! contact point's own secret (field [`TOKEN_FIELD`]); it is never logged, returned or shown.
//!
//! One alert, one issue: every group (or direct rule) has a fingerprint ([`fingerprint`]). Kalzit
//! keeps the issue for it in `alert_jira_issues` and sets the label `kalzit-<fingerprint>` on
//! the issue; before it opens an issue for a fingerprint it does not know, it searches that label,
//! so an interrupted delivery or a restored backup does not open a second one. While the issue is
//! open, the same fingerprint comments on it; once it is closed, the next firing opens a new issue
//! that names the old one (D16). A repetition without change sends nothing (D17).

use std::collections::BTreeMap;
use std::time::Duration;

use base64::Engine;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use zeroize::Zeroizing;

use super::contact_points::secret_owner;
use super::eval::{Event, State};
use super::group_message::{Digest, Kind, Payload};
use super::message::{TEST_EVENT, event_word};
use super::outbox::{Attempt, Outgoing};
use crate::app::AppState;
use crate::error::{ApiError, ApiResult};
use crate::http::{HttpClient, HttpError, HttpOptions};
use crate::mail::templates::{Lang, moment};
use crate::secrets::Blob;

/// The secret field of the contact point's API token (Cloud) or personal access token (Data
/// Center).
pub const TOKEN_FIELD: &str = "token";
/// Jira cuts nothing itself: a longer summary is refused, so Kalzit cuts it.
pub const MAX_SUMMARY_CHARS: usize = 255;
pub const MAX_INTRO_CHARS: usize = 2_000;
pub const MAX_LABELS: usize = 10;
pub const MAX_PRIORITIES: usize = 10;
pub const MAX_FIXED_FIELDS: usize = 20;
pub const MAX_FIELD_VALUE_CHARS: usize = 2_000;
pub const MAX_CA_CERT_BYTES: usize = 64 * 1024;
/// Instances written out in an issue or a comment; more are counted ("und 3 weitere").
pub const MAX_LISTED: usize = 10;
/// The label of a test issue.
pub const TEST_LABEL: &str = "kalzit-test";
/// The prefix of the fingerprint label; reserved, a configured label may not start with it.
pub const LABEL_PREFIX: &str = "kalzit-";
/// Time per request; one delivery makes up to four.
pub const TIMEOUT: Duration = Duration::from_secs(10);
/// The most of one answer Kalzit reads.
pub const MAX_RESPONSE: usize = 4 * 1024 * 1024;
/// One line of an issue or comment (an instance, a link text) is cut to this many characters.
pub const MAX_LINE_CHARS: usize = 500;
/// A whole description or comment is cut to this many characters: Jira refuses more than 32,767
/// with a `400`, on every retry.
pub const MAX_TEXT_CHARS: usize = 30_000;
/// Hex digits of the fingerprint in the label `kalzit-<fingerprint>`.
pub const FINGERPRINT_HEX: usize = 12;
/// After a create whose answer was lost (a timeout, a `5xx`), the next attempt waits at least
/// this long, so Jira's search can find the issue that may have been made.
pub const CREATE_SETTLE_SECS: u64 = 30;
/// A retry that finds no issue by its label searches once more after this pause before it
/// creates one: Jira Cloud's search is eventually consistent.
pub const SEARCH_AGAIN_AFTER: Duration = Duration::from_secs(5);
/// Projects the form lists at most.
const MAX_PROJECTS: usize = 500;
/// The placeholders of the summary and the introduction (D18): a fixed list, no logic.
pub const PLACEHOLDERS: &[&str] = &["state", "group", "rule", "count", "org"];

/// What a Jira contact point stores besides its token.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraSettings {
    /// `cloud` or `datacenter`.
    pub deployment: String,
    /// The site's address, `https://host[/context]/`.
    pub url: String,
    /// Cloud: the email of the Jira account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    /// PEM certificates trusted in addition to the system's (a private CA).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ca_cert: Option<String>,
    /// The project's key.
    #[serde(default)]
    pub project: String,
    /// The issue type's id, and its name as the form last showed it.
    #[serde(default)]
    pub issue_type: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub issue_type_name: String,
    /// The summary template, with placeholders.
    #[serde(default)]
    pub summary: String,
    /// An optional introduction above Kalzit's fixed description.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub intro: String,
    /// Labels set on every issue, besides the fingerprint label.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub labels: Vec<String>,
    /// The alert label whose value picks the priority.
    #[serde(default = "default_priority_label")]
    pub priority_label: String,
    /// Label value to priority, highest first; a value not listed uses the project's default.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub priorities: Vec<PriorityMap>,
    #[serde(default)]
    pub on_resolve: OnResolve,
    /// The status a resolve moves the issue to (`onResolve: transition`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolve_status: Option<NamedRef>,
    /// Fixed values for fields the project requires (D20).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<FixedField>,
}

pub fn default_priority_label() -> String {
    "severity".into()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PriorityMap {
    /// The label's value (`critical`).
    pub value: String,
    /// The priority's id and name in Jira.
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NamedRef {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnResolve {
    #[default]
    Comment,
    Transition,
    Nothing,
}

/// The kinds of fields Kalzit can fill with a fixed value.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldKind {
    Text,
    /// A multi-line text field: on Cloud a document, like the description.
    Textarea,
    Number,
    Option,
    Labels,
    Components,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FixedField {
    /// `customfield_10010`, `components`.
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub kind: FieldKind,
    /// The value; for labels and components a comma-separated list.
    pub value: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Deployment {
    Cloud,
    DataCenter,
}

impl Deployment {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "cloud" => Some(Deployment::Cloud),
            "datacenter" => Some(Deployment::DataCenter),
            _ => None,
        }
    }

    /// Cloud speaks REST v3 (documents in rich text fields), Data Center REST v2 (wiki text).
    fn rest(self) -> &'static str {
        match self {
            Deployment::Cloud => "3",
            Deployment::DataCenter => "2",
        }
    }
}

/// What a delivery to Jira did, beyond ok or not: the issue, and whether to remember it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    pub issue_id: String,
    pub issue_key: String,
    pub issue_url: String,
    /// The fingerprint to keep this issue for (a new issue, or one found by its label).
    pub remember: Option<String>,
    /// What the delivery notes besides its result (`jira.transition_failed`).
    pub note: Option<String>,
}

/// Why a request failed: the history's result (`401`, `timeout`, `blocked`), the receiver's
/// `Retry-After` of a `429`, and for the form a reason with Jira's own words (scrubbed).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub result: String,
    pub retry_after_secs: Option<u64>,
    pub reason: String,
    pub message: String,
    pub status: Option<u16>,
}

impl Failure {
    fn new(result: &str, reason: &str, message: impl Into<String>) -> Self {
        Self {
            result: result.into(),
            retry_after_secs: None,
            reason: reason.into(),
            message: message.into(),
            status: None,
        }
    }

    fn attempt(self) -> Attempt {
        Attempt {
            ok: false,
            result: self.result,
            sent_to: Vec::new(),
            retry_after_secs: self.retry_after_secs,
            jira: None,
        }
    }
}

/// Whether a failed request may still have been carried out: no answer in time, or a `5xx`.
fn lost_answer(f: &Failure) -> bool {
    f.result == "timeout" || f.status.is_some_and(|s| s >= 500)
}

/// The [`FINGERPRINT_HEX`] hex digits that name a group (by its key) or a direct rule (by its id) in the label
/// `kalzit-<fingerprint>`. `None` for a test message.
pub fn fingerprint(message: &Payload) -> Option<String> {
    let source = match message {
        Payload::Group(m) => format!("group\n{}", m.group.key),
        Payload::Rule(m) if !m.rule.id.is_empty() && m.event != TEST_EVENT => format!("rule\n{}", m.rule.id),
        Payload::Rule(_) => return None,
    };
    let hash = Sha256::digest(source.as_bytes());
    Some(hex::encode(&hash[..FINGERPRINT_HEX / 2]))
}

/// The label that marks an issue as the one of a fingerprint.
pub fn fingerprint_label(fingerprint: &str) -> String {
    format!("{LABEL_PREFIX}{fingerprint}")
}

/// The token of a contact point.
pub async fn token(state: &AppState, contact_point_id: &str) -> ApiResult<Zeroizing<String>> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT key_id, nonce, ciphertext FROM alert_contact_point_secrets WHERE contact_point_id = $1 AND field = $2",
    )
    .bind(contact_point_id)
    .bind(TOKEN_FIELD)
    .fetch_optional(&state.db)
    .await?;
    let Some((key_id, nonce, ciphertext)) = row else {
        return Err(ApiError::internal("jira contact point", format!("{contact_point_id} has no token")));
    };
    state
        .secrets
        .decrypt(&secret_owner(contact_point_id), TOKEN_FIELD, &Blob { key_id, nonce, ciphertext })
        .map_err(|e| ApiError::internal("decrypting a contact point's token", e))
}

/// The site's address as stored: `http(s)://host[/context]/`, without credentials, query or
/// fragment.
pub fn site_url(raw: &str) -> Option<Url> {
    let mut url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    Some(url)
}

/// The contact point's client.
pub struct Jira {
    http: HttpClient,
    site: Url,
    deployment: Deployment,
    auth: HeaderValue,
    /// Texts that never leave this module: the token and its basic-auth form.
    secrets: Vec<String>,
}

/// One issue as Kalzit needs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Issue {
    pub id: String,
    pub key: String,
    /// Not in the status category "done".
    pub open: bool,
}

impl Jira {
    /// A client for `settings` with `token`; refuses an address that is Kalzit itself or that the
    /// target rules refuse when it connects. It goes the contact point's `way` (network profile,
    /// "Don't verify certificate").
    pub async fn connect(
        state: &AppState,
        settings: &JiraSettings,
        token: &str,
        way: super::webhook::Way<'_>,
    ) -> Result<Self, Failure> {
        let site = site_url(&settings.url)
            .ok_or_else(|| Failure::new("failed", "jira.url_invalid", "the address is invalid"))?;
        let deployment = Deployment::parse(&settings.deployment)
            .ok_or_else(|| Failure::new("failed", "jira.deployment_invalid", "the deployment is invalid"))?;
        if crate::routes::ai::is_kalzit_itself(state, &site) {
            return Err(Failure::new(
                "blocked",
                "alerts.webhook_url_kalzit",
                "the address points at this Kalzit server",
            ));
        }
        let policy = state.datasources.policy(state).await.map_err(|e| {
            tracing::warn!("jira delivery: the target rules cannot be read: {}", e.message);
            Failure::new("failed", "internal", "the target rules cannot be read")
        })?;
        // Fails closed: when the network profile cannot be used, nothing goes out directly instead.
        let proxy = way.proxy(state).await.map_err(|e| {
            tracing::warn!("jira delivery: {}", e.message);
            Failure::new("failed", "network.profile_unavailable", e.message)
        })?;
        let http = crate::http::client_pinned(
            HttpOptions {
                timeout: TIMEOUT,
                extra_root_pem: settings.ca_cert.clone(),
                skip_tls_verify: way.skip_verify,
                policy,
            },
            super::webhook::local_guard(state, &site),
            proxy,
            way.pin,
        )
        .map(|c| c.labelled("alerting", way.item))
        .map_err(|e| {
            let d = e.detail();
            Failure::new("failed", d.reason, d.message)
        })?;
        let (auth, secrets) = match deployment {
            Deployment::Cloud => {
                let email = settings.email.as_deref().unwrap_or_default();
                let basic = base64::engine::general_purpose::STANDARD.encode(format!("{email}:{token}"));
                (format!("Basic {basic}"), vec![token.to_string(), basic])
            }
            Deployment::DataCenter => (format!("Bearer {token}"), vec![token.to_string()]),
        };
        let mut auth = HeaderValue::from_str(&auth)
            .map_err(|_| Failure::new("failed", "jira.credentials_invalid", "the token cannot be sent"))?;
        auth.set_sensitive(true);
        let secrets = secrets.into_iter().filter(|s| s.len() >= 4).collect();
        Ok(Self { http, site, deployment, auth, secrets })
    }

    pub fn deployment(&self) -> Deployment {
        self.deployment
    }

    /// The address of an issue in Jira.
    pub fn browse(&self, key: &str) -> String {
        let mut url = self.site.clone();
        if let Ok(mut segments) = url.path_segments_mut() {
            segments.pop_if_empty().push("browse").push(key);
        }
        url.to_string()
    }

    fn scrub(&self, text: &str) -> String {
        let mut out = text.to_string();
        for s in &self.secrets {
            out = out.replace(s.as_str(), "[secret]");
        }
        out
    }

    /// `rest/api/<v>/<path…>`, each segment escaped in its place.
    fn url(&self, path: &[&str], query: &[(&str, &str)]) -> Url {
        let mut url = self.site.clone();
        if let Ok(mut segments) = url.path_segments_mut() {
            segments.pop_if_empty().push("rest").push("api").push(self.deployment.rest());
            for s in path {
                segments.push(s);
            }
        }
        if !query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (k, v) in query {
                pairs.append_pair(k, v);
            }
        }
        url
    }

    /// One request; answers Jira's JSON (`null` for an empty answer).
    async fn call(
        &self,
        method: Method,
        path: &[&str],
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<Value, Failure> {
        let url = self.url(path, query);
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, self.auth.clone());
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        // Jira refuses some writes without it (XSRF check).
        headers.insert("X-Atlassian-Token", HeaderValue::from_static("no-check"));
        let bytes = body.map(|b| b.to_string().into_bytes());
        if bytes.is_some() {
            headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        }
        let response = self.http.send_once(method, url, headers, bytes).await.map_err(|e| {
            let d = e.detail();
            tracing::info!("jira request failed: {}", self.scrub(&d.message));
            let result = match e {
                HttpError::Timeout => "timeout",
                HttpError::Blocked(_) | HttpError::Refused(_) => "blocked",
                HttpError::Connection(_) => "connection",
                HttpError::TooLarge(_) | HttpError::Other(_) => "failed",
            };
            Failure::new(result, d.reason, self.scrub(&d.message))
        })?;
        let status = response.status();
        let captcha = response
            .headers()
            .get("X-Seraph-LoginReason")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("AUTHENTICATION_DENIED"));
        let retry_after = (status == StatusCode::TOO_MANY_REQUESTS)
            .then(|| super::webhook::retry_after(response.headers()))
            .flatten();
        if status.is_redirection() {
            return Err(Failure {
                status: Some(status.as_u16()),
                ..Failure::new(
                    status.as_str(),
                    "jira.redirect",
                    "Jira answered with a redirect, which Kalzit does not follow; check the address",
                )
            });
        }
        let body = crate::http::read_limited(response, MAX_RESPONSE).await.map_err(|e| {
            let d = e.detail();
            Failure::new("failed", d.reason, self.scrub(&d.message))
        })?;
        if status.is_success() {
            if body.iter().all(u8::is_ascii_whitespace) {
                return Ok(Value::Null);
            }
            return serde_json::from_slice(&body)
                .map_err(|_| Failure::new("failed", "jira.not_jira", "the answer is not Jira's"));
        }
        let text = self.error_text(&body);
        tracing::info!("jira answered {status}: {text}");
        let (reason, message) = match status {
            _ if captcha => (
                "jira.captcha",
                "Jira asks this account to sign in in the browser first (CAPTCHA after failed sign-ins)".to_string(),
            ),
            StatusCode::UNAUTHORIZED => {
                ("jira.auth_failed", "Jira refuses the sign-in; check the email and token".into())
            }
            StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                ("jira.not_visible", format!("Jira does not show this to the account: {text}"))
            }
            StatusCode::TOO_MANY_REQUESTS => ("jira.rate_limited", "Jira slows Kalzit down".into()),
            StatusCode::BAD_REQUEST => ("jira.rejected", format!("Jira refused the request: {text}")),
            _ => ("jira.http_error", format!("Jira answered {status}: {text}")),
        };
        Err(Failure {
            retry_after_secs: retry_after,
            status: Some(status.as_u16()),
            ..Failure::new(if captcha { "jira.captcha" } else { status.as_str() }, reason, message)
        })
    }

    /// Jira's own error text, scrubbed and cut to 300 characters.
    fn error_text(&self, body: &[u8]) -> String {
        let text = match serde_json::from_slice::<Value>(body) {
            Ok(v) => {
                let mut parts: Vec<String> = v["errorMessages"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|m| m.as_str().map(String::from))
                    .collect();
                if let Some(map) = v["errors"].as_object() {
                    parts.extend(map.iter().map(|(k, m)| format!("{k}: {}", m.as_str().unwrap_or_default())));
                }
                parts.join(" ")
            }
            Err(_) => String::from_utf8_lossy(body).into_owned(),
        };
        let text = self.scrub(&text);
        let mut cut: String = text.chars().take(300).collect();
        if cut.len() < text.len() {
            cut.push('…');
        }
        cut
    }

    /// The account the token signs in as (checks the token).
    pub async fn myself(&self) -> Result<Value, Failure> {
        self.call(Method::GET, &["myself"], &[], None).await
    }

    /// One issue by id or key; `None` when Jira no longer shows it.
    pub async fn issue(&self, id: &str) -> Result<Option<Issue>, Failure> {
        match self.call(Method::GET, &["issue", id], &[("fields", "status")], None).await {
            Ok(v) => Ok(issue_of(&v)),
            Err(f) if f.status == Some(404) => Ok(None),
            Err(f) => Err(f),
        }
    }

    /// The newest issue of the project with the label.
    /// The issue with the label: the newest open one, else the newest of all.
    pub async fn find_by_label(&self, project: &str, label: &str) -> Result<Option<Issue>, Failure> {
        let jql =
            format!("project = \"{}\" AND labels = \"{}\" ORDER BY created DESC", jql_text(project), jql_text(label));
        let body = json!({ "jql": jql, "fields": ["status"], "maxResults": 20 });
        // Cloud's search with tokens; Data Center's classic search.
        let path: &[&str] = match self.deployment {
            Deployment::Cloud => &["search", "jql"],
            Deployment::DataCenter => &["search"],
        };
        let v = self.call(Method::POST, path, &[], Some(&body)).await?;
        let issues: Vec<Issue> = v["issues"].as_array().into_iter().flatten().filter_map(issue_of).collect();
        Ok(issues.iter().find(|i| i.open).or(issues.first()).cloned())
    }

    /// Creates an issue; answers its id and key.
    pub async fn create(&self, fields: Value) -> Result<(String, String), Failure> {
        let v =
            self.call(Method::POST, &["issue"], &[], Some(&json!({ "fields": fields }))).await.map_err(|mut f| {
                // The issue may exist although the answer was lost: the next attempt waits until
                // Jira's search can find it by its label before it creates one.
                if lost_answer(&f) {
                    f.retry_after_secs = Some(f.retry_after_secs.unwrap_or(0).max(CREATE_SETTLE_SECS));
                }
                f
            })?;
        match (v["id"].as_str(), v["key"].as_str()) {
            (Some(id), Some(key)) => Ok((id.to_string(), key.to_string())),
            _ => Err(Failure::new("failed", "jira.not_jira", "Jira did not name the new issue")),
        }
    }

    pub async fn comment(&self, issue: &str, text: &Text) -> Result<(), Failure> {
        let body = match self.deployment {
            Deployment::Cloud => json!({ "body": text.adf() }),
            Deployment::DataCenter => json!({ "body": text.wiki() }),
        };
        self.call(Method::POST, &["issue", issue, "comment"], &[], Some(&body)).await.map(|_| ())
    }

    /// Runs the issue's transition into `status`; `Ok(false)` when there is none from its current
    /// status.
    pub async fn transition_to(&self, issue: &str, status: &NamedRef) -> Result<bool, Failure> {
        let v = self.call(Method::GET, &["issue", issue, "transitions"], &[], None).await?;
        let found = v["transitions"].as_array().into_iter().flatten().find(|t| {
            t["to"]["id"].as_str() == Some(status.id.as_str())
                || (!status.name.is_empty()
                    && t["to"]["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(&status.name)))
        });
        let Some(id) = found.and_then(|t| t["id"].as_str()) else { return Ok(false) };
        let body = json!({ "transition": { "id": id } });
        self.call(Method::POST, &["issue", issue, "transitions"], &[], Some(&body)).await.map(|_| true)
    }

    /// The projects the account sees, by name.
    pub async fn projects(&self) -> Result<Vec<Choice>, Failure> {
        let mut out = Vec::new();
        match self.deployment {
            Deployment::Cloud => {
                let mut start = 0usize;
                loop {
                    let at = start.to_string();
                    let v = self
                        .call(Method::GET, &["project", "search"], &[("startAt", &at), ("maxResults", "50")], None)
                        .await?;
                    let page = v["values"].as_array().cloned().unwrap_or_default();
                    out.extend(page.iter().filter_map(project_of));
                    start += page.len();
                    if page.is_empty() || v["isLast"].as_bool().unwrap_or(true) || out.len() >= MAX_PROJECTS {
                        break;
                    }
                }
            }
            Deployment::DataCenter => {
                let v = self.call(Method::GET, &["project"], &[], None).await?;
                out.extend(v.as_array().into_iter().flatten().filter_map(project_of));
            }
        }
        out.truncate(MAX_PROJECTS);
        out.sort_by(|a, b| crate::collation::compare(&a.name, &b.name));
        Ok(out)
    }

    /// The issue types one may create in the project.
    pub async fn issue_types(&self, project: &str) -> Result<Vec<Choice>, Failure> {
        let v = self
            .call(Method::GET, &["issue", "createmeta", project, "issuetypes"], &[("maxResults", "200")], None)
            .await?;
        // Cloud names the list `issueTypes`, Data Center `values`.
        let list = v["issueTypes"].as_array().or_else(|| v["values"].as_array());
        Ok(list.into_iter().flatten().filter_map(|t| choice(&t["id"], &t["name"])).collect())
    }

    /// The fields of creating an issue of this type in the project.
    pub async fn create_fields(&self, project: &str, issue_type: &str) -> Result<Vec<Value>, Failure> {
        let v = self
            .call(
                Method::GET,
                &["issue", "createmeta", project, "issuetypes", issue_type],
                &[("maxResults", "200")],
                None,
            )
            .await?;
        // Cloud names the list `fields`, Data Center `values`; some Cloud answers page as `results`.
        let list = v["fields"].as_array().or_else(|| v["values"].as_array()).or_else(|| v["results"].as_array());
        Ok(list.cloned().unwrap_or_default())
    }

    pub async fn priorities(&self) -> Result<Vec<Choice>, Failure> {
        let v = match self.deployment {
            Deployment::Cloud => {
                self.call(Method::GET, &["priority", "search"], &[("maxResults", "100")], None).await?
            }
            Deployment::DataCenter => self.call(Method::GET, &["priority"], &[], None).await?,
        };
        let list = v.as_array().or_else(|| v["values"].as_array());
        Ok(list.into_iter().flatten().filter_map(|p| choice(&p["id"], &p["name"])).collect())
    }

    /// The statuses of the project's issue type.
    pub async fn statuses(&self, project: &str, issue_type: &str) -> Result<Vec<Choice>, Failure> {
        let v = self.call(Method::GET, &["project", project, "statuses"], &[], None).await?;
        let of_type = v.as_array().into_iter().flatten().find(|t| t["id"].as_str() == Some(issue_type));
        Ok(of_type
            .and_then(|t| t["statuses"].as_array())
            .into_iter()
            .flatten()
            .filter_map(|s| choice(&s["id"], &s["name"]))
            .collect())
    }

    /// Which of `permissions` the account has in the project.
    pub async fn permissions(&self, project: &str, permissions: &[&str]) -> Result<BTreeMap<String, bool>, Failure> {
        let wanted = permissions.join(",");
        let v = self
            .call(Method::GET, &["mypermissions"], &[("projectKey", project), ("permissions", &wanted)], None)
            .await?;
        Ok(permissions
            .iter()
            .map(|p| (p.to_string(), v["permissions"][p]["havePermission"].as_bool().unwrap_or(false)))
            .collect())
    }
}

/// A value of a list in the form: id (or key) and name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Choice {
    pub id: String,
    pub name: String,
}

fn choice(id: &Value, name: &Value) -> Option<Choice> {
    let id = id.as_str().map(String::from).or_else(|| id.as_u64().map(|n| n.to_string()))?;
    Some(Choice { name: name.as_str().unwrap_or(&id).to_string(), id })
}

fn project_of(p: &Value) -> Option<Choice> {
    choice(&p["key"], &p["name"])
}

fn issue_of(v: &Value) -> Option<Issue> {
    let id = v["id"].as_str()?.to_string();
    let key = v["key"].as_str()?.to_string();
    let open = v["fields"]["status"]["statusCategory"]["key"].as_str() != Some("done");
    Some(Issue { id, key, open })
}

/// Text inside a JQL string in double quotes.
fn jql_text(text: &str) -> String {
    text.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Rich text as Kalzit writes it: paragraphs, a numbered list, links. Cloud gets it as a document
/// (Atlassian Document Format), Data Center as wiki text; both with the same parts.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Text {
    pub blocks: Vec<Block>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Block {
    Paragraph(String),
    List(Vec<String>),
    /// Links in one line: text and address.
    Links(Vec<(String, String)>),
}

impl Text {
    /// The blocks within Jira's limits: each line at most [`MAX_LINE_CHARS`] (a paragraph, such as
    /// the introduction, [`MAX_INTRO_CHARS`]), and all of it at most [`MAX_TEXT_CHARS`]; what
    /// does not fit is left out.
    pub fn capped(&self) -> Text {
        self.capped_by(|_| 1)
    }

    /// [`Text::capped`] for wiki text: an escaped character counts twice, as it is sent as two.
    pub fn capped_for_wiki(&self) -> Text {
        self.capped_by(|c| if wiki_markup(c) { 2 } else { 1 })
    }

    /// [`Text::capped`] with the length of a character as `width` gives it.
    fn capped_by(&self, width: fn(char) -> usize) -> Text {
        let take = |left: &mut usize, text: &str, max: usize| -> Option<String> {
            if *left == 0 {
                return None;
            }
            let cut = cut_width(text, max.min(*left), width);
            *left = left.saturating_sub(cut.chars().map(width).sum());
            Some(cut)
        };
        let mut left = MAX_TEXT_CHARS;
        let mut blocks = Vec::new();
        for b in &self.blocks {
            let block = match b {
                Block::Paragraph(t) => take(&mut left, t, MAX_INTRO_CHARS).map(Block::Paragraph),
                Block::List(items) => {
                    let items: Vec<String> = items.iter().filter_map(|i| take(&mut left, i, MAX_LINE_CHARS)).collect();
                    (!items.is_empty()).then_some(Block::List(items))
                }
                Block::Links(links) => {
                    let links: Vec<(String, String)> = links
                        .iter()
                        .filter_map(|(l, h)| take(&mut left, l, MAX_LINE_CHARS).map(|l| (l, h.clone())))
                        .collect();
                    (!links.is_empty()).then_some(Block::Links(links))
                }
            };
            match block {
                Some(block) => blocks.push(block),
                None if left == 0 => break,
                None => {}
            }
        }
        Text { blocks }
    }

    pub fn adf(&self) -> Value {
        let capped = self.capped();
        let this = &capped;
        let text = |t: &str| json!({ "type": "text", "text": t });
        let paragraph = |t: &str| json!({ "type": "paragraph", "content": [text(t)] });
        let content: Vec<Value> = this
            .blocks
            .iter()
            .filter_map(|b| match b {
                Block::Paragraph(t) if t.is_empty() => None,
                Block::Paragraph(t) => Some(paragraph(t)),
                Block::List(items) if items.is_empty() => None,
                Block::List(items) => Some(json!({
                    "type": "orderedList",
                    "content": items.iter().map(|i| json!({ "type": "listItem", "content": [paragraph(i)] })).collect::<Vec<_>>(),
                })),
                Block::Links(links) if links.is_empty() => None,
                Block::Links(links) => {
                    let mut parts = Vec::new();
                    for (i, (label, href)) in links.iter().enumerate() {
                        if i > 0 {
                            parts.push(text(" · "));
                        }
                        parts.push(json!({
                            "type": "text",
                            "text": label,
                            "marks": [{ "type": "link", "attrs": { "href": href } }],
                        }));
                    }
                    Some(json!({ "type": "paragraph", "content": parts }))
                }
            })
            .collect();
        json!({ "type": "doc", "version": 1, "content": content })
    }

    pub fn wiki(&self) -> String {
        let capped = self.capped_for_wiki();
        let mut out: Vec<String> = Vec::new();
        for b in &capped.blocks {
            match b {
                Block::Paragraph(t) if t.is_empty() => {}
                Block::Paragraph(t) => out.push(wiki_escape(t)),
                Block::List(items) if items.is_empty() => {}
                Block::List(items) => {
                    out.push(items.iter().map(|i| format!("# {}", wiki_escape(i))).collect::<Vec<_>>().join("\n"))
                }
                Block::Links(links) if links.is_empty() => {}
                Block::Links(links) => out.push(
                    links
                        .iter()
                        .map(|(label, href)| format!("[{}|{}]", wiki_escape(label), href.replace(['|', ']'], "")))
                        .collect::<Vec<_>>()
                        .join(" · "),
                ),
            }
        }
        out.join("\n\n")
    }
}

/// At most `max` of `text`, measured by `width`, the last character an ellipsis when it was cut.
fn cut_width(text: &str, max: usize, width: fn(char) -> usize) -> String {
    if text.chars().map(width).sum::<usize>() <= max {
        return text.to_string();
    }
    let mut out = String::new();
    let mut used = 1;
    for c in text.chars() {
        used += width(c);
        if used > max {
            break;
        }
        out.push(c);
    }
    out.push('…');
    out
}

/// Whether wiki markup escapes `c` with a backslash.
fn wiki_markup(c: char) -> bool {
    matches!(c, '\\' | '[' | ']' | '{' | '}' | '|' | '*' | '_' | '+' | '^' | '~' | '?' | '!' | '#' | '-')
}

/// Wiki text that stays text: markup characters escaped, control characters as spaces.
fn wiki_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        // A line break would start a list, a heading or a table in wiki markup.
        if c.is_control() {
            out.push(' ');
            continue;
        }
        if wiki_markup(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// What a message asks of Jira.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// A test send: one test issue.
    Test,
    /// New, changed or still firing instances: open an issue, or comment on the open one.
    Change,
    /// An escalation step: comment, or open an issue when none is open.
    Escalation(u32),
    /// Instances resolved; `whole` when nothing of the group or rule fires any more.
    Resolve { whole: bool },
    /// A repetition without change: nothing (D17).
    Nothing,
}

/// The step of a message. `rule_active` says whether a direct rule still has an active instance
/// (asked only for a rule's resolve).
pub fn step(message: &Payload, rule_active: bool) -> Step {
    match message {
        Payload::Rule(m) if m.event == TEST_EVENT => Step::Test,
        Payload::Rule(m) => {
            if !m.instances.is_empty() && m.instances.iter().all(|i| i.event == Event::Resolved) {
                Step::Resolve { whole: !rule_active }
            } else if !m.instances.is_empty() && m.instances.iter().all(|i| i.event == Event::Reminder) {
                Step::Nothing
            } else {
                Step::Change
            }
        }
        Payload::Group(m) => match m.group.kind {
            Kind::Repeat => Step::Nothing,
            Kind::Escalation => Step::Escalation(m.group.level),
            Kind::Change => {
                let changed: Vec<_> = m.alerts.iter().filter(|a| a.changed).collect();
                if !changed.is_empty() && changed.iter().all(|a| a.instance.event == Event::Resolved) {
                    Step::Resolve { whole: m.group.firing_since.is_none() }
                } else {
                    Step::Change
                }
            }
        },
    }
}

/// Firing instances of the message.
fn firing_count(message: &Payload) -> usize {
    match message {
        Payload::Rule(m) => m.instances.iter().filter(|i| i.state == State::Firing).count(),
        Payload::Group(m) => m.alerts.iter().filter(|a| a.instance.state == State::Firing).count(),
    }
}

/// The labels placeholders and the priority read: the group's or rule's, then each instance's.
fn label_sets(message: &Payload) -> Vec<&BTreeMap<String, String>> {
    match message {
        Payload::Rule(m) => std::iter::once(&m.rule.labels).chain(m.instances.iter().map(|i| &i.labels)).collect(),
        Payload::Group(m) => std::iter::once(&m.group.labels)
            .chain(m.alerts.iter().flat_map(|a| [&a.rule.labels, &a.instance.labels]))
            .collect(),
    }
}

/// Fills a template's placeholders (`{group}`, `{label.team}`); unknown ones stay as typed.
pub fn fill(template: &str, message: &Payload, lang: Lang) -> String {
    let (group, rule, org) = match message {
        Payload::Rule(m) => (m.rule.name.clone(), m.rule.name.clone(), m.organization.name.clone()),
        Payload::Group(m) => (
            m.group_name(),
            m.alerts.first().map(|a| a.rule.name.clone()).unwrap_or_default(),
            m.organization.name.clone(),
        ),
    };
    let sets = label_sets(message);
    let mut out = String::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let Some(close) = after.find('}') else {
            out.push_str(&rest[open..]);
            return out;
        };
        let name = &after[..close];
        let value = match name {
            "state" => Some(event_word(message.event(), lang).to_string()),
            "group" => Some(group.clone()),
            "rule" => Some(rule.clone()),
            "count" => Some(firing_count(message).to_string()),
            "org" => Some(org.clone()),
            _ => name
                .strip_prefix("label.")
                .map(|label| sets.iter().find_map(|s| s.get(label).cloned()).unwrap_or_default()),
        };
        match value {
            Some(v) => out.push_str(&v),
            None => out.push_str(&rest[open..open + close + 2]),
        }
        rest = &after[close + 1..];
    }
    out.push_str(rest);
    out
}

/// The placeholders of a template no one knows (`{grop}`), for a field error.
pub fn unknown_placeholders(template: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        let after = &rest[open + 1..];
        let Some(close) = after.find('}') else { break };
        let name = &after[..close];
        let known = PLACEHOLDERS.contains(&name) || name.strip_prefix("label.").is_some_and(super::rule::is_label_name);
        if !known && !out.iter().any(|o| o == name) {
            out.push(name.to_string());
        }
        rest = &after[close + 1..];
    }
    out
}

/// Cuts a summary to [`MAX_SUMMARY_CHARS`] characters, ending in `…`, on one line.
pub fn cut_summary(text: &str) -> String {
    let line: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let line = line.trim();
    if line.chars().count() <= MAX_SUMMARY_CHARS {
        return line.to_string();
    }
    let mut cut: String = line.chars().take(MAX_SUMMARY_CHARS - 1).collect();
    cut.push('…');
    cut
}

/// The priority for the message: the first of the map (highest first) whose value one of the
/// message's labels carries.
pub fn priority<'a>(settings: &'a JiraSettings, message: &Payload) -> Option<&'a PriorityMap> {
    let values: Vec<&str> =
        label_sets(message).iter().filter_map(|s| s.get(&settings.priority_label).map(String::as_str)).collect();
    settings.priorities.iter().find(|p| values.contains(&p.value.as_str()))
}

/// The digest's instances as list lines: "Regel · labels · Text [neu]".
fn lines(digest: &Digest) -> Vec<String> {
    digest
        .entries
        .iter()
        .take(MAX_LISTED)
        .map(|e| {
            let mut parts = vec![e.heading.clone()];
            if !e.labels.is_empty() {
                parts.push(e.labels.clone());
            }
            parts.push(e.text.clone());
            let line = parts.join(" · ");
            match &e.tag {
                Some(tag) => format!("{line} ({tag})"),
                None => line,
            }
        })
        .collect()
}

fn more(digest: &Digest) -> Option<String> {
    let extra = digest.more + digest.entries.len().saturating_sub(MAX_LISTED);
    (extra > 0).then(|| match digest.lang {
        Lang::De => format!("und {extra} weitere"),
        Lang::En => format!("and {extra} more"),
    })
}

/// The description of a new issue: the introduction, the context, the instances, the links and,
/// for a group that fired before, the issue before.
pub fn description(settings: &JiraSettings, message: &Payload, digest: &Digest, previous: Option<&str>) -> Text {
    let mut blocks = Vec::new();
    let intro = fill(&settings.intro, message, digest.lang);
    if !intro.trim().is_empty() {
        blocks.push(Block::Paragraph(intro.trim().to_string()));
    }
    blocks.push(Block::Paragraph(digest.subtitle.clone()));
    blocks.push(Block::List(lines(digest)));
    if let Some(more) = more(digest) {
        blocks.push(Block::Paragraph(more));
    }
    blocks.push(Block::Links(digest.buttons.clone()));
    if let Some(previous) = previous {
        blocks.push(Block::Paragraph(match digest.lang {
            Lang::De => format!("Vorheriger Vorgang: {previous}"),
            Lang::En => format!("Before: {previous}"),
        }));
    }
    Text { blocks }
}

/// A comment: one sentence, then the instances it is about.
fn comment(head: String, digest: &Digest, listed: bool) -> Text {
    let mut blocks = vec![Block::Paragraph(head)];
    if listed {
        blocks.push(Block::List(lines(digest)));
        if let Some(more) = more(digest) {
            blocks.push(Block::Paragraph(more));
        }
    }
    Text { blocks }
}

/// "5 h 16 min", "38 min".
pub fn duration_text(ms: i64) -> String {
    let minutes = (ms.max(0) + 30_000) / 60_000;
    match (minutes / 60, minutes % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

/// The fields of a new issue.
pub fn create_fields(
    settings: &JiraSettings,
    deployment: Deployment,
    message: &Payload,
    digest: &Digest,
    labels: Vec<String>,
    previous: Option<&str>,
) -> Value {
    let summary = cut_summary(&fill(&settings.summary, message, digest.lang));
    let text = description(settings, message, digest, previous);
    let mut fields = serde_json::Map::new();
    fields.insert("project".into(), json!({ "key": settings.project }));
    fields.insert("issuetype".into(), json!({ "id": settings.issue_type }));
    fields.insert("summary".into(), json!(summary));
    fields.insert(
        "description".into(),
        match deployment {
            Deployment::Cloud => text.adf(),
            Deployment::DataCenter => json!(text.wiki()),
        },
    );
    let mut all_labels: Vec<String> = settings.labels.clone();
    for l in labels {
        if !all_labels.contains(&l) {
            all_labels.push(l);
        }
    }
    if let Some(p) = priority(settings, message) {
        fields.insert("priority".into(), json!({ "id": p.id }));
    }
    for f in &settings.fields {
        let list = || f.value.split(',').map(str::trim).filter(|v| !v.is_empty()).map(String::from);
        let value = match f.kind {
            FieldKind::Text => json!(f.value),
            FieldKind::Textarea => match deployment {
                Deployment::Cloud => Text { blocks: vec![Block::Paragraph(f.value.clone())] }.adf(),
                Deployment::DataCenter => json!(f.value),
            },
            FieldKind::Number => f.value.trim().parse::<f64>().map(|n| json!(n)).unwrap_or(Value::Null),
            FieldKind::Option => json!({ "value": f.value }),
            FieldKind::Labels => {
                if f.id == "labels" {
                    for l in list() {
                        if !all_labels.contains(&l) {
                            all_labels.push(l);
                        }
                    }
                    continue;
                }
                json!(list().collect::<Vec<_>>())
            }
            FieldKind::Components => json!(list().map(|c| json!({ "name": c })).collect::<Vec<_>>()),
        };
        fields.insert(f.id.clone(), value);
    }
    fields.insert("labels".into(), json!(all_labels));
    Value::Object(fields)
}

/// The issue Kalzit keeps for a fingerprint, and when it opened it.
async fn remembered(state: &AppState, contact_point_id: &str, fingerprint: &str) -> Option<(String, i64)> {
    sqlx::query_as::<_, (String, i64)>(
        "SELECT issue_id, created_at FROM alert_jira_issues WHERE contact_point_id = $1 AND fingerprint = $2",
    )
    .bind(contact_point_id)
    .bind(fingerprint)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
}

/// Whether the newest finished delivery of `subject` before `delivery_id` lost its answer (a
/// timeout or a `5xx`), so that it may have made an issue.
async fn last_lost(state: &AppState, contact_point_id: &str, subject: &str, delivery_id: Option<&str>) -> bool {
    sqlx::query_scalar::<_, Option<String>>(
        "SELECT result FROM alert_deliveries WHERE contact_point_id = $1 AND subject = $2 AND done_at IS NOT NULL \
         AND id <> $3 ORDER BY done_at DESC, id DESC LIMIT 1",
    )
    .bind(contact_point_id)
    .bind(subject)
    .bind(delivery_id.unwrap_or(""))
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
    .flatten()
    .is_some_and(|r| r == "timeout" || r.parse::<u16>().is_ok_and(|s| s >= 500))
}

/// Whether a direct rule still has an instance that fires, has no data or fails.
async fn rule_active(state: &AppState, rule_id: &str) -> bool {
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM alert_instances WHERE rule_id = $1 AND state IN ('firing', 'no_data', 'error')",
    )
    .bind(rule_id)
    .fetch_one(&state.db)
    .await
    .map_or(true, |n| n > 0)
}

/// Sends `out` to Jira once.
pub async fn deliver(state: &AppState, out: &Outgoing) -> Attempt {
    let failed = |result: &str| Failure::new(result, "internal", "").attempt();
    let Some(settings) = out.settings.jira.as_ref() else { return failed("failed") };
    let token = match token(state, &out.contact_point_id).await {
        Ok(token) => token,
        Err(e) => {
            tracing::warn!("jira delivery: the token cannot be read: {}", e.message);
            return failed("failed");
        }
    };
    let way = super::webhook::Way::of(&out.org_id, &out.contact_point_id, &out.settings);
    let jira = match Jira::connect(state, settings, &token, way).await {
        Ok(jira) => jira,
        Err(f) => return f.attempt(),
    };
    let lang = Lang::parse(&out.settings.language);
    let zone = crate::mail::time_zone(state, Some(&out.org_id)).await.ok().flatten();
    let digest = out.message.digest(lang, zone.as_deref());
    let active = match &out.message {
        Payload::Rule(m) if !m.rule.id.is_empty() => rule_active(state, &m.rule.id).await,
        _ => true,
    };
    let now = state.clock.now_ms();
    match run(&jira, state, out, settings, &digest, step(&out.message, active), now, zone.as_deref()).await {
        Ok(outcome) => {
            Attempt { ok: true, result: "ok".into(), sent_to: Vec::new(), retry_after_secs: None, jira: outcome }
        }
        Err(f) => f.attempt(),
    }
}

#[allow(clippy::too_many_arguments)]
async fn run(
    jira: &Jira,
    state: &AppState,
    out: &Outgoing,
    settings: &JiraSettings,
    digest: &Digest,
    step: Step,
    now: i64,
    zone: Option<&str>,
) -> Result<Option<Outcome>, Failure> {
    let lang = digest.lang;
    let de = lang == Lang::De;
    let outcome = |issue: &Issue, remember: Option<String>, note: Option<&str>| Outcome {
        issue_id: issue.id.clone(),
        issue_key: issue.key.clone(),
        issue_url: jira.browse(&issue.key),
        remember,
        note: note.map(String::from),
    };
    if step == Step::Test {
        let fields = create_fields(settings, jira.deployment(), &out.message, digest, vec![TEST_LABEL.into()], None);
        let (id, key) = jira.create(fields).await?;
        return Ok(Some(outcome(&Issue { id, key, open: true }, None, None)));
    }
    if step == Step::Nothing {
        return Ok(None);
    }
    let Some(fingerprint) = fingerprint(&out.message) else { return Ok(None) };
    let label = fingerprint_label(&fingerprint);
    // The issue known for the fingerprint, or the newest one with its label.
    let kept = remembered(state, &out.contact_point_id, &fingerprint).await;
    // An issue for this subject may exist without being kept: an earlier attempt of this delivery,
    // or the delivery of the subject before it, lost its answer.
    let may_exist = kept.is_none()
        && (out.attempt > 1 || last_lost(state, &out.contact_point_id, &fingerprint, out.delivery_id.as_deref()).await);
    // The kept issue while it is open (D14). Closed or gone: the newest open issue with the
    // label, else a new one that names the kept or the newest closed one as the previous.
    let kept_issue = match &kept {
        Some((id, _)) => jira.issue(id).await?,
        None => None,
    };
    let (known, found) = match kept_issue {
        Some(issue) if issue.open => (Some(issue), false),
        closed => {
            let mut by_label = jira.find_by_label(&settings.project, &label).await?;
            // A retry may follow a create whose answer was lost: search once more before a
            // second issue is made, as Jira Cloud's search finds new issues only after a while.
            if by_label.as_ref().is_none_or(|i| !i.open) && may_exist && creates(step) {
                tokio::time::sleep(SEARCH_AGAIN_AFTER).await;
                by_label = jira.find_by_label(&settings.project, &label).await?.or(by_label);
            }
            match by_label {
                Some(issue) if issue.open => (Some(issue), true),
                other => (closed.or(other), true),
            }
        }
    };
    let open = known.clone().filter(|i| i.open);
    let firing_since = match &out.message {
        Payload::Group(m) => m.group.firing_since,
        Payload::Rule(_) => None,
    };
    let remember =
        |issue: &Issue| (found || kept.is_none()).then(|| fingerprint.clone()).filter(|_| !issue.id.is_empty());
    match step {
        Step::Resolve { whole } => {
            let Some(issue) = open else { return Ok(None) };
            if settings.on_resolve == OnResolve::Nothing && whole {
                return Ok(Some(outcome(&issue, remember(&issue), None)));
            }
            let head = if whole {
                let since = moment(now, zone, lang);
                let duration = firing_since.or(kept.as_ref().map(|(_, at)| *at)).map(|at| duration_text(now - at));
                match (de, duration) {
                    (true, Some(d)) => format!("Behoben seit {since}, Dauer {d}."),
                    (true, None) => format!("Behoben seit {since}."),
                    (false, Some(d)) => format!("Resolved since {since}, lasted {d}."),
                    (false, None) => format!("Resolved since {since}."),
                }
            } else {
                let n = digest.entries.len() + digest.more;
                match (de, n) {
                    (true, 1) => "1 Instanz behoben:".to_string(),
                    (true, n) => format!("{n} Instanzen behoben:"),
                    (false, 1) => "1 instance resolved:".to_string(),
                    (false, n) => format!("{n} instances resolved:"),
                }
            };
            jira.comment(&issue.id, &comment(head, digest, true)).await?;
            let mut note = None;
            if whole
                && settings.on_resolve == OnResolve::Transition
                && let Some(status) = &settings.resolve_status
            {
                match jira.transition_to(&issue.id, status).await {
                    Ok(true) => {}
                    Ok(false) => note = Some("jira.transition_failed"),
                    Err(f) => {
                        tracing::info!("jira delivery: the transition failed: {}", f.message);
                        note = Some("jira.transition_failed");
                    }
                }
            }
            Ok(Some(outcome(&issue, remember(&issue), note)))
        }
        Step::Change | Step::Escalation(_) => {
            if let Some(issue) = open {
                // The issue an attempt made whose answer was lost: it holds this message already.
                if may_exist && found {
                    return Ok(Some(outcome(&issue, remember(&issue), None)));
                }
                let head = match step {
                    Step::Escalation(level) => {
                        if de {
                            format!("Eskalation, Stufe {level}.")
                        } else {
                            format!("Escalation, step {level}.")
                        }
                    }
                    _ => {
                        let n = digest.entries.len() + digest.more;
                        match (de, n) {
                            (true, 1) => "1 Änderung:".to_string(),
                            (true, n) => format!("{n} Änderungen:"),
                            (false, 1) => "1 change:".to_string(),
                            (false, n) => format!("{n} changes:"),
                        }
                    }
                };
                let listed = !matches!(step, Step::Escalation(_));
                jira.comment(&issue.id, &comment(head, digest, listed)).await?;
                return Ok(Some(outcome(&issue, remember(&issue), None)));
            }
            let previous = known.filter(|i| !i.open).map(|i| i.key);
            let fields =
                create_fields(settings, jira.deployment(), &out.message, digest, vec![label], previous.as_deref());
            let (id, key) = jira.create(fields).await?;
            Ok(Some(outcome(&Issue { id, key, open: true }, Some(fingerprint.clone()), None)))
        }
        Step::Test | Step::Nothing => Ok(None),
    }
}

/// Whether a step may create an issue.
fn creates(step: Step) -> bool {
    matches!(step, Step::Change | Step::Escalation(_))
}

/// Keeps the issue of a fingerprint, in the transaction that records the delivery.
pub async fn remember(
    conn: &mut sqlx::AnyConnection,
    contact_point_id: &str,
    fingerprint: &str,
    outcome: &Outcome,
    now: i64,
) -> ApiResult<()> {
    sqlx::query("DELETE FROM alert_jira_issues WHERE contact_point_id = $1 AND fingerprint = $2")
        .bind(contact_point_id)
        .bind(fingerprint)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "INSERT INTO alert_jira_issues (contact_point_id, fingerprint, issue_id, issue_key, created_at) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(contact_point_id)
    .bind(fingerprint)
    .bind(&outcome.issue_id)
    .bind(&outcome.issue_key)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// One finding of the check, for the catalogs (`alerts.jira.*`).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Problem {
    pub reason: String,
    pub message: String,
    #[serde(skip_serializing_if = "serde_json::Map::is_empty")]
    pub params: serde_json::Map<String, Value>,
}

impl Problem {
    fn new(reason: &str, message: impl Into<String>) -> Self {
        Self { reason: reason.into(), message: message.into(), params: serde_json::Map::new() }
    }

    fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.params.insert(key.into(), value.into());
        self
    }
}

impl From<Failure> for Problem {
    fn from(f: Failure) -> Self {
        let mut p = Problem::new(&f.reason, f.message);
        if let Some(s) = f.status {
            p = p.with("status", s);
        }
        p
    }
}

/// A field the project requires that Kalzit does not fill itself.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequiredField {
    pub id: String,
    pub name: String,
    /// The kind of fixed value it takes; `None` when Kalzit cannot fill it (a person, a date).
    pub kind: Option<FieldKind>,
    /// The values of a selection.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    /// A fixed value is set for it.
    pub filled: bool,
}

/// The fields Kalzit fills itself.
const OWN_FIELDS: &[&str] = &["project", "issuetype", "summary", "description", "labels", "reporter"];

/// The kind of fixed value a field of `createmeta` takes.
pub fn field_kind(field: &Value) -> Option<FieldKind> {
    let schema = &field["schema"];
    let custom = schema["custom"].as_str().unwrap_or_default();
    match (schema["type"].as_str().unwrap_or_default(), schema["items"].as_str().unwrap_or_default()) {
        ("string", _) if custom.ends_with(":textarea") => Some(FieldKind::Textarea),
        ("string", _) => Some(FieldKind::Text),
        ("number", _) => Some(FieldKind::Number),
        ("option", _) => Some(FieldKind::Option),
        ("array", "string") if schema["system"].as_str() == Some("labels") || custom.ends_with(":labels") => {
            Some(FieldKind::Labels)
        }
        ("array", "component") => Some(FieldKind::Components),
        _ => None,
    }
}

/// The required fields without a default among `createmeta`'s, except those Kalzit fills.
pub fn required_fields(meta: &[Value], settings: &JiraSettings) -> Vec<RequiredField> {
    meta.iter()
        .filter(|f| f["required"].as_bool() == Some(true) && f["hasDefaultValue"].as_bool() != Some(true))
        .filter_map(|f| {
            let id = f["fieldId"].as_str().or_else(|| f["key"].as_str())?.to_string();
            if OWN_FIELDS.contains(&id.as_str()) || (id == "priority" && !settings.priorities.is_empty()) {
                return None;
            }
            let options = f["allowedValues"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["value"].as_str().or_else(|| v["name"].as_str()).map(String::from))
                .collect();
            Some(RequiredField {
                name: f["name"].as_str().unwrap_or(&id).to_string(),
                kind: field_kind(f),
                options,
                filled: settings.fields.iter().any(|x| x.id == id && !x.value.trim().is_empty()),
                id,
            })
        })
        .collect()
}

/// What "Check" found, without writing anything (D19).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    pub ok: bool,
    pub problems: Vec<Problem>,
    pub required_fields: Vec<RequiredField>,
}

/// Checks project, issue type, the account's permissions, the status of a transition and the
/// required fields. Reads only.
pub async fn check(state: &AppState, settings: &JiraSettings, token: &str, way: super::webhook::Way<'_>) -> Checked {
    let mut problems = Vec::new();
    let mut required_fields = Vec::new();
    let done = |problems: Vec<Problem>, required_fields| Checked { ok: problems.is_empty(), problems, required_fields };
    let jira = match Jira::connect(state, settings, token, way).await {
        Ok(jira) => jira,
        Err(f) => return done(vec![f.into()], required_fields),
    };
    if let Err(f) = jira.myself().await {
        return done(vec![f.into()], required_fields);
    }
    let type_found = match jira.issue_types(&settings.project).await {
        Ok(types) if !types.iter().any(|t| t.id == settings.issue_type) => {
            problems.push(Problem::new("alerts.jira.issue_type_missing", "the project has no such issue type"));
            false
        }
        Ok(_) => true,
        Err(f) if f.status == Some(404) || f.status == Some(403) => {
            return done(
                vec![
                    Problem::new("alerts.jira.project_missing", "Jira does not show the project to the account")
                        .with("project", settings.project.clone()),
                ],
                required_fields,
            );
        }
        Err(f) => return done(vec![f.into()], required_fields),
    };
    let mut wanted = vec!["CREATE_ISSUES", "ADD_COMMENTS"];
    if settings.on_resolve == OnResolve::Transition {
        wanted.push("TRANSITION_ISSUES");
    }
    match jira.permissions(&settings.project, &wanted).await {
        Ok(have) => {
            for (permission, ok) in have {
                if !ok {
                    problems.push(
                        Problem::new("alerts.jira.permission_missing", "the account lacks a permission in the project")
                            .with("permission", permission),
                    );
                }
            }
        }
        Err(f) => problems.push(f.into()),
    }
    if settings.on_resolve == OnResolve::Transition
        && let Some(status) = &settings.resolve_status
    {
        match jira.statuses(&settings.project, &settings.issue_type).await {
            Ok(list) if !list.iter().any(|s| s.id == status.id) => problems.push(
                Problem::new("alerts.jira.status_missing", "the issue type's workflow has no such status")
                    .with("status", status.name.clone()),
            ),
            Ok(_) => {}
            Err(f) => problems.push(f.into()),
        }
    }
    if type_found {
        match jira.create_fields(&settings.project, &settings.issue_type).await {
            Ok(meta) => {
                required_fields = self::required_fields(&meta, settings);
                for f in required_fields.iter().filter(|f| !f.filled) {
                    let p = match f.kind {
                        Some(_) => Problem::new("alerts.jira.field_missing", "a required field has no value"),
                        None => Problem::new("alerts.jira.field_unsupported", "Kalzit cannot fill this kind of field"),
                    };
                    problems.push(p.with("field", f.name.clone()));
                }
            }
            Err(f) => problems.push(f.into()),
        }
    }
    done(problems, required_fields)
}

/// What the form loads from Jira once the access stands.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    pub projects: Vec<Choice>,
    pub issue_types: Vec<Choice>,
    pub priorities: Vec<Choice>,
    pub statuses: Vec<Choice>,
    pub required_fields: Vec<RequiredField>,
}

/// Projects and priorities, and with a project its issue types, with an issue type too its
/// statuses and required fields. Reads only.
pub async fn lookup(
    state: &AppState,
    settings: &JiraSettings,
    token: &str,
    way: super::webhook::Way<'_>,
) -> Result<Lookup, Problem> {
    let jira = Jira::connect(state, settings, token, way).await?;
    let mut out =
        Lookup { projects: jira.projects().await?, priorities: jira.priorities().await?, ..Lookup::default() };
    if !settings.project.is_empty() {
        out.issue_types = jira.issue_types(&settings.project).await?;
        if !settings.issue_type.is_empty() {
            out.statuses = jira.statuses(&settings.project, &settings.issue_type).await?;
            let meta = jira.create_fields(&settings.project, &settings.issue_type).await?;
            out.required_fields = required_fields(&meta, settings);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests;
