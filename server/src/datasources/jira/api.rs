//! Jira's REST API as the data source reads it, through the one client factory (`crate::http`),
//! which checks every connection target. Like every data source it connects directly, without
//! the outbound proxy.
//!
//! Read-only by construction: a request can only be made from an `Endpoint`, a fixed list of
//! reading endpoints (search, fields, projects, versions, boards, sprints, worklogs and the
//! account's own details). Search and counting are `POST`s that read; nothing else is sent with a
//! body. Cloud uses REST v3, Data Center and Server REST v2; both use Agile 1.0 for boards and
//! sprints. The source's token is used for nothing else, and a redirect is never followed.
//!
//! Sign-in: Jira Cloud takes the account's email and an API token as basic auth, Data Center a
//! personal access token as a bearer token. An API token with scopes works only through
//! `api.atlassian.com/ex/jira/{cloudId}`; with `scopedToken` on, the client reads the site's
//! cloud ID once (`/_edge/tenant_info`, no sign-in) and sends every request there. Headers are
//! marked sensitive and the token is scrubbed from every error text.
//!
//! Every request to a source passes its gate (`Gate`): at most `GATE_SLOTS` requests in flight
//! for all queries of the source together. When Jira slows Kalzit down (`429`), the gate holds
//! back every query of the source until `Retry-After` (seconds or an HTTP date) has passed, within
//! each query's time, and the request is tried again.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue, LOCATION, RETRY_AFTER};
use reqwest::{Method, StatusCode, Url};
use serde_json::{Value, json};
use tokio::sync::{OnceCell, Semaphore, SemaphorePermit};

use super::super::frame::Charge;
use super::super::http_source::{self, Auth, Scrubber};
use super::super::json_api::parse_base_url;
use super::super::{Connection, Detail, SourceError};
use crate::http::{HttpClient, HttpOptions};
use crate::locks::MutexExt;

/// The client's own limit; the query timeout around each request is usually shorter.
const CLIENT_TIMEOUT: Duration = Duration::from_secs(3600);
/// Small answers (account, server info, fields, boards); a search page has its own budget.
pub const MAX_SMALL_RESPONSE: usize = 16 * 1024 * 1024;
/// Jira's text in a message is cut to this many characters.
const MAX_ERROR_CHARS: usize = 300;
/// Tries after a `429` before the query gives up.
const MAX_RATE_LIMIT_RETRIES: u32 = 5;
/// A `429` without `Retry-After` waits this long.
const DEFAULT_RETRY_AFTER: Duration = Duration::from_secs(5);
/// Requests to one source in flight at the same time, from all its queries together.
pub const GATE_SLOTS: usize = 4;
/// Where API tokens with scopes are sent (Atlassian's API gateway).
const GATEWAY: &str = "https://api.atlassian.com/ex/jira/";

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

    /// The REST version of the platform API.
    fn rest(self) -> &'static str {
        match self {
            Deployment::Cloud => "3",
            Deployment::DataCenter => "2",
        }
    }

    pub fn product(self) -> &'static str {
        match self {
            Deployment::Cloud => "Jira Cloud",
            Deployment::DataCenter => "Jira Data Center",
        }
    }
}

/// Every request the data source can make. Each one reads.
#[derive(Clone, Debug, PartialEq)]
pub enum Endpoint {
    /// The server's product, version and deployment; answers without sign-in on most sites.
    ServerInfo,
    /// The signed-in account: name and time zone.
    Myself,
    /// Projects the account sees (Cloud: one page with the total; Data Center: all).
    Projects,
    /// One page of the projects the account sees, by name (Data Center answers all at once).
    ProjectPage { start_at: usize },
    /// All fields with their ids, names and types.
    Fields,
    /// Whether the account may create issues anywhere (for the warning of the test).
    CanCreate,
    /// One page of a JQL search (`POST`, reads).
    Search,
    /// An approximate count of a JQL search (Cloud, `POST`, reads).
    Count,
    /// The versions of a project.
    Versions { project: String },
    /// One page of boards.
    Boards { start_at: usize },
    /// One page of a board's sprints in the given states.
    Sprints { board: u64, state: String, start_at: usize },
    /// The issues of a sprint matching an optional JQL, only to read their number.
    SprintCount { sprint: u64, jql: String },
    /// One page of an issue's worklogs started in a range (Unix milliseconds).
    Worklogs { issue: String, start_at: usize, after_ms: i64, before_ms: i64 },
}

impl Endpoint {
    /// The method, path below the base and query of the request.
    fn request(&self, d: Deployment) -> (Method, Vec<String>, Vec<(&'static str, String)>) {
        let rest = |tail: &[&str]| {
            let mut p = vec!["rest".to_string(), "api".to_string(), d.rest().to_string()];
            p.extend(tail.iter().map(|s| s.to_string()));
            p
        };
        let agile = |tail: &[String]| {
            let mut p = vec!["rest".to_string(), "agile".to_string(), "1.0".to_string()];
            p.extend(tail.iter().cloned());
            p
        };
        match self {
            // Version 2 on both: Cloud answers it too, so a source set up as the wrong deployment
            // is told so before its sign-in is tried on paths that deployment does not have.
            Endpoint::ServerInfo => {
                (Method::GET, vec!["rest".into(), "api".into(), "2".into(), "serverInfo".into()], vec![])
            }
            Endpoint::Myself => (Method::GET, rest(&["myself"]), vec![]),
            Endpoint::Projects => match d {
                Deployment::Cloud => (Method::GET, rest(&["project", "search"]), vec![("maxResults", "1".into())]),
                Deployment::DataCenter => (Method::GET, rest(&["project"]), vec![]),
            },
            Endpoint::ProjectPage { start_at } => match d {
                Deployment::Cloud => (
                    Method::GET,
                    rest(&["project", "search"]),
                    vec![("startAt", start_at.to_string()), ("maxResults", "100".into()), ("orderBy", "name".into())],
                ),
                Deployment::DataCenter => (Method::GET, rest(&["project"]), vec![]),
            },
            Endpoint::Fields => (Method::GET, rest(&["field"]), vec![]),
            Endpoint::CanCreate => {
                (Method::GET, rest(&["mypermissions"]), vec![("permissions", "CREATE_ISSUES".into())])
            }
            Endpoint::Search => match d {
                Deployment::Cloud => (Method::POST, rest(&["search", "jql"]), vec![]),
                Deployment::DataCenter => (Method::POST, rest(&["search"]), vec![]),
            },
            Endpoint::Count => (Method::POST, rest(&["search", "approximate-count"]), vec![]),
            Endpoint::Versions { project } => (Method::GET, rest(&["project", project, "versions"]), vec![]),
            Endpoint::Boards { start_at } => (
                Method::GET,
                agile(&["board".into()]),
                vec![("startAt", start_at.to_string()), ("maxResults", "50".into())],
            ),
            Endpoint::Sprints { board, state, start_at } => (
                Method::GET,
                agile(&["board".into(), board.to_string(), "sprint".into()]),
                vec![("state", state.clone()), ("startAt", start_at.to_string()), ("maxResults", "50".into())],
            ),
            Endpoint::SprintCount { sprint, jql } => {
                let mut q = vec![("maxResults", "0".to_string()), ("fields", "status".to_string())];
                if !jql.is_empty() {
                    q.push(("jql", jql.clone()));
                }
                (Method::GET, agile(&["sprint".into(), sprint.to_string(), "issue".into()]), q)
            }
            Endpoint::Worklogs { issue, start_at, after_ms, before_ms } => (
                Method::GET,
                rest(&["issue", issue, "worklog"]),
                vec![
                    ("startAt", start_at.to_string()),
                    ("maxResults", "5000".into()),
                    ("startedAfter", after_ms.to_string()),
                    ("startedBefore", before_ms.to_string()),
                ],
            ),
        }
    }
}

/// What one query keeps while it runs: its response budget, the requests as "Show request"
/// lists them, and how long Jira made it wait. Shared by the requests of the query that run at
/// the same time (pages, worklogs), so it counts through `&self`.
pub struct Run<'a> {
    charge: Mutex<Charge>,
    pub deadline: Instant,
    executed: Mutex<Vec<String>>,
    requests: AtomicUsize,
    waited: Mutex<Duration>,
    pub budget: &'a super::super::frame::ResponseBudget,
}

impl<'a> Run<'a> {
    pub fn new(budget: &'a super::super::frame::ResponseBudget, timeout: Duration) -> Self {
        Self {
            charge: Mutex::new(budget.charge()),
            deadline: Instant::now() + timeout,
            executed: Mutex::new(Vec::new()),
            requests: AtomicUsize::new(0),
            waited: Mutex::new(Duration::ZERO),
            budget,
        }
    }

    /// The requests as "Show request" lists them, in the order they were made.
    pub fn executed(&self) -> Vec<String> {
        self.executed.lock_or_recover().clone()
    }

    /// Requests sent to Jira, tries after a `429` included.
    pub fn requests(&self) -> usize {
        self.requests.load(Ordering::Relaxed)
    }

    /// How long the query waited for Jira's rate limit.
    pub fn waited(&self) -> Duration {
        *self.waited.lock_or_recover()
    }

    fn add_waited(&self, d: Duration) {
        *self.waited.lock_or_recover() += d;
    }
}

/// One per source: at most `GATE_SLOTS` requests in flight, and one "not before" instant that a
/// `429` moves forward, so every query on the source waits out Jira's limit together instead of
/// each running into it on its own (PERF-J3).
pub struct Gate {
    slots: Semaphore,
    not_before: Mutex<Option<Instant>>,
}

impl Gate {
    pub fn new(slots: usize) -> Self {
        Self { slots: Semaphore::new(slots.max(1)), not_before: Mutex::new(None) }
    }

    /// When requests may go out again, if that is still ahead.
    fn resume_at(&self) -> Option<Instant> {
        self.not_before.lock_or_recover().filter(|at| *at > Instant::now())
    }

    /// Holds back every request of the source until `until`; never moves an earlier hold back.
    pub fn back_off(&self, until: Instant) {
        let mut at = self.not_before.lock_or_recover();
        if at.is_none_or(|a| a < until) {
            *at = Some(until);
        }
    }

    /// Waits for the hold to end and for a free place. Answers the place and how long the hold
    /// kept it waiting; `Err` with the hold's end, at once, when that lies past `deadline`.
    pub async fn enter(&self, deadline: Instant) -> Result<(SemaphorePermit<'_>, Duration), Instant> {
        let mut waited = Duration::ZERO;
        loop {
            if let Some(at) = self.resume_at() {
                if at >= deadline {
                    return Err(at);
                }
                let from = Instant::now();
                tokio::time::sleep_until(at.into()).await;
                waited += from.elapsed();
            }
            // The semaphore is never closed.
            let Ok(permit) = self.slots.acquire().await else { return Err(Instant::now()) };
            // A `429` may have come in while this request waited for its place.
            if self.resume_at().is_none() {
                return Ok((permit, waited));
            }
        }
    }
}

pub struct Client {
    http: HttpClient,
    site: Url,
    deployment: Deployment,
    scoped: bool,
    auth: Option<HeaderValue>,
    scrubber: Scrubber,
    /// The base requests go to: the site, or the gateway with the site's cloud ID.
    base: OnceCell<Url>,
    /// Atlassian's API gateway for tokens with scopes; tests point it at a fake.
    gateway: Url,
    /// Requests in flight and the shared back-off of the source.
    gate: Gate,
}

/// What the settings say about where and how to connect.
pub struct Target<'a> {
    pub url: &'a str,
    pub deployment: Deployment,
    pub email: Option<&'a str>,
    pub scoped: bool,
    pub ca_cert: Option<String>,
    /// "Don't verify certificate" (`datasources::tls`).
    pub skip_verify: bool,
}

/// The site's base URL as stored: `https://host[/context]/`.
pub fn site_url(raw: &str) -> Result<Url, Detail> {
    parse_base_url(raw)
}

impl Client {
    pub fn open(conn: &Connection, t: Target<'_>) -> Result<Self, SourceError> {
        let site = site_url(t.url).map_err(|d| SourceError::Failed(d.with("field", "url")))?;
        let http = conn
            .http(HttpOptions {
                timeout: CLIENT_TIMEOUT,
                extra_root_pem: t.ca_cert,
                skip_tls_verify: t.skip_verify,
                policy: Arc::new(conn.policy().clone()),
            })
            .map_err(|e| SourceError::Failed(e.detail()))?;
        let mut scrubber = Scrubber::new(conn);
        let auth = match t.deployment {
            Deployment::Cloud => match (t.email.map(str::trim).filter(|e| !e.is_empty()), conn.secret("apiToken")) {
                (Some(user), Some(token)) if !token.is_empty() => {
                    Some(Auth::Basic { user, password: token }.header("jira.credentials_invalid", &mut scrubber)?)
                }
                _ => None,
            },
            Deployment::DataCenter => conn
                .secret("personalAccessToken")
                .filter(|t| !t.is_empty())
                .map(|t| Auth::bearer(t).header("jira.credentials_invalid", &mut scrubber))
                .transpose()?,
        };
        Ok(Self {
            http,
            site,
            deployment: t.deployment,
            scoped: t.scoped && t.deployment == Deployment::Cloud,
            auth,
            scrubber,
            base: OnceCell::new(),
            gateway: Url::parse(GATEWAY).map_err(|e| SourceError::failed("internal", e.to_string()))?,
            gate: Gate::new(GATE_SLOTS),
        })
    }

    /// The same client with another gateway, for tests against a fake.
    #[cfg(test)]
    pub fn with_gateway(mut self, gateway: Url) -> Self {
        self.gateway = gateway;
        self
    }

    pub fn deployment(&self) -> Deployment {
        self.deployment
    }

    pub fn has_auth(&self) -> bool {
        self.auth.is_some()
    }

    pub fn scrub(&self, text: &str) -> String {
        self.scrubber.scrub(text)
    }

    /// The site's address, for links to issues (`browse/KEY`).
    pub fn site(&self) -> &Url {
        &self.site
    }

    async fn base(&self, run: &Run<'_>) -> Result<Url, SourceError> {
        if !self.scoped {
            return Ok(self.site.clone());
        }
        if let Some(base) = self.base.get() {
            return Ok(base.clone());
        }
        let url = self.site.join("_edge/tenant_info").map_err(|e| SourceError::failed("internal", e.to_string()))?;
        let a = self.send(Method::GET, url, None, false, MAX_SMALL_RESPONSE, run).await?;
        let id = serde_json::from_slice::<Value>(&a.body)
            .ok()
            .and_then(|v| v["cloudId"].as_str().map(String::from))
            .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
            .ok_or_else(|| {
                SourceError::failed(
                    "jira.cloud_id_unknown",
                    "the site did not name its cloud ID; tokens with scopes need it, check the address",
                )
                .with("field", "url")
            })?;
        let base = self.gateway.join(&format!("{id}/")).map_err(|e| SourceError::failed("internal", e.to_string()))?;
        let _ = self.base.set(base.clone());
        Ok(base)
    }

    /// The URL of an endpoint, for "Show request" (no token, no body).
    pub async fn url_of(&self, e: &Endpoint, run: &Run<'_>) -> Result<Url, SourceError> {
        let (_, path, query) = e.request(self.deployment);
        let mut url = self.base(run).await?;
        {
            let mut segments =
                url.path_segments_mut().map_err(|_| SourceError::failed("internal", "the URL cannot take a path"))?;
            segments.pop_if_empty();
            for s in &path {
                segments.push(s);
            }
        }
        if !query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (k, v) in &query {
                pairs.append_pair(k, v);
            }
        }
        Ok(url)
    }

    /// Reads one endpoint and answers its JSON. At most `max` bytes of the answer are read and
    /// charged to the run's budget. Errors name what Jira said, scrubbed of every secret.
    pub async fn get(
        &self,
        e: &Endpoint,
        body: Option<&Value>,
        max: usize,
        run: &Run<'_>,
    ) -> Result<Value, SourceError> {
        let (method, _, _) = e.request(self.deployment);
        if (method == Method::POST) != body.is_some() {
            return Err(SourceError::failed("internal", "a Jira search takes a body, other requests none"));
        }
        let url = self.url_of(e, run).await?;
        let shown = match body {
            Some(b) => format!("{method} {url}\n{}", serde_json::to_string_pretty(b).unwrap_or_default()),
            None => format!("{method} {url}"),
        };
        run.executed.lock_or_recover().push(self.scrub(&shown));
        let a = self.send(method, url, body, true, max, run).await?;
        self.answer(e, a)
    }

    fn answer(&self, e: &Endpoint, a: Answer) -> Result<Value, SourceError> {
        let status = a.status;
        if status == StatusCode::UNAUTHORIZED || (status == StatusCode::FORBIDDEN && a.captcha) {
            if a.captcha {
                return Err(SourceError::failed(
                    "jira.captcha",
                    "Jira asks this account to sign in in the browser first (CAPTCHA after failed sign-ins)",
                ));
            }
            if let Some(err) = http_source::unauthorized(status, &a.body, &self.scrubber) {
                return Err(err);
            }
        }
        if status.is_success() {
            return serde_json::from_slice(&a.body).map_err(|_| not_jira());
        }
        let text = self.error_text(&a.body);
        match status {
            StatusCode::BAD_REQUEST
                if matches!(e, Endpoint::Search | Endpoint::Count | Endpoint::SprintCount { .. }) =>
            {
                Err(SourceError::Rejected(
                    Detail::new("jira.jql_invalid", format!("Jira refused the JQL: {text}")).with("detail", text),
                ))
            }
            StatusCode::NOT_FOUND if matches!(e, Endpoint::ServerInfo) => Err(not_jira()),
            StatusCode::NOT_FOUND if matches!(e, Endpoint::Boards { .. }) => Err(no_software()),
            StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => Err(SourceError::failed(
                "jira.not_visible",
                format!("Jira does not show this to the source's account: {text}"),
            )
            .with("detail", text)),
            StatusCode::TOO_MANY_REQUESTS => {
                Err(SourceError::failed("jira.rate_limited", "Jira kept slowing Kalzit down; try again later"))
            }
            _ => Err(SourceError::failed("jira.http_error", format!("Jira answered {status}: {text}"))
                .with("status", status.as_u16())
                .with("detail", text)),
        }
    }

    /// Jira's own error text: `errorMessages` and `errors`, else the start of the body.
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
                if let Some(m) = v["message"].as_str() {
                    parts.push(m.to_string());
                }
                parts.join(" ")
            }
            Err(_) => String::from_utf8_lossy(body).into_owned(),
        };
        cut(&self.scrub(&text))
    }

    /// One request through the source's gate; a `429` holds back the whole source and the request
    /// tries again while the run has time.
    async fn send(
        &self,
        method: Method,
        url: Url,
        body: Option<&Value>,
        signed: bool,
        max: usize,
        run: &Run<'_>,
    ) -> Result<Answer, SourceError> {
        let mut tries = 0;
        loop {
            let mut headers = HeaderMap::new();
            if signed && let Some(a) = &self.auth {
                headers.insert(AUTHORIZATION, a.clone());
            }
            headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
            // Jira refuses some requests without it (XSRF check on POST).
            headers.insert("X-Atlassian-Token", HeaderValue::from_static("no-check"));
            let bytes = body.map(|b| b.to_string().into_bytes());
            if bytes.is_some() {
                headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
            }
            let hops = AtomicUsize::new(0);
            let hop = |_: &Method, u: &Url| {
                if hops.fetch_add(1, Ordering::Relaxed) == 0 {
                    return Ok(());
                }
                Err(redirect(u.path()))
            };
            let (permit, held) = self
                .gate
                .enter(run.deadline)
                .await
                .map_err(|at| rate_limited_past_deadline(at.saturating_duration_since(Instant::now())))?;
            run.add_waited(held);
            run.requests.fetch_add(1, Ordering::Relaxed);
            let response = self
                .http
                .send_checked(method.clone(), url.clone(), headers, bytes, Some(&hop))
                .await
                .map_err(|e| http_source::failed(e, &self.scrubber))?;
            let status = response.status();
            if status.is_redirection() {
                let path = response
                    .headers()
                    .get(LOCATION)
                    .and_then(|l| l.to_str().ok())
                    .and_then(|l| url.join(l).ok())
                    .map(|u| u.path().to_string())
                    .unwrap_or_default();
                return Err(SourceError::Rejected(redirect(&self.scrub(&path))));
            }
            let captcha = response
                .headers()
                .get("X-Seraph-LoginReason")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.contains("AUTHENTICATION_DENIED"));
            if status == StatusCode::TOO_MANY_REQUESTS && tries < MAX_RATE_LIMIT_RETRIES {
                let wait = retry_after(response.headers(), SystemTime::now()).unwrap_or(DEFAULT_RETRY_AFTER);
                // Every query of the source waits from now on, not only this one; the wait itself
                // happens in the gate, which counts it.
                self.gate.back_off(Instant::now() + wait);
                drop(permit);
                let left = run.deadline.saturating_duration_since(Instant::now());
                if wait >= left {
                    return Err(rate_limited_past_deadline(wait));
                }
                tries += 1;
                continue;
            }
            let bytes = crate::http::read_counted(response, max, |n| run.charge.lock_or_recover().add(n))
                .await
                .map_err(|e| http_source::failed(e, &self.scrubber))?;
            drop(permit);
            return Ok(Answer { status, body: bytes, captcha });
        }
    }
}

struct Answer {
    status: StatusCode,
    body: Vec<u8>,
    captcha: bool,
}

fn rate_limited_past_deadline(wait: Duration) -> SourceError {
    let secs = wait.as_secs_f64().ceil() as u64;
    SourceError::failed(
        "jira.rate_limited",
        format!("Jira asks Kalzit to wait {secs} s, longer than the query may take"),
    )
    .with("seconds", secs)
}

/// The longest `Retry-After` Kalzit takes; a longer one counts as this.
const MAX_RETRY_AFTER: Duration = Duration::from_secs(3600);

/// `Retry-After` as whole seconds or as an HTTP date (RFC 9110: IMF-fixdate, and the obsolete
/// RFC 850 and asctime forms), as the time left from `now`; a date in the past is no wait.
fn retry_after(headers: &HeaderMap, now: SystemTime) -> Option<Duration> {
    let text = headers.get(RETRY_AFTER)?.to_str().ok()?.trim();
    if let Ok(secs) = text.parse::<u64>() {
        return Some(Duration::from_secs(secs).min(MAX_RETRY_AFTER));
    }
    let at = http_date(text)?;
    Some(at.duration_since(now).unwrap_or(Duration::ZERO).min(MAX_RETRY_AFTER))
}

/// An HTTP date, always in GMT.
fn http_date(text: &str) -> Option<SystemTime> {
    use chrono::{NaiveDateTime, TimeZone, Utc};
    let naive = match text.strip_suffix(" GMT") {
        // IMF-fixdate `Sun, 06 Nov 1994 08:49:37 GMT`, RFC 850 `Sunday, 06-Nov-94 08:49:37 GMT`.
        Some(t) => NaiveDateTime::parse_from_str(t, "%a, %d %b %Y %H:%M:%S")
            .or_else(|_| NaiveDateTime::parse_from_str(t, "%A, %d-%b-%y %H:%M:%S"))
            .ok()?,
        // asctime `Sun Nov  6 08:49:37 1994`.
        None => {
            let t = text.split_whitespace().collect::<Vec<_>>().join(" ");
            NaiveDateTime::parse_from_str(&t, "%a %b %e %H:%M:%S %Y").ok()?
        }
    };
    Some(Utc.from_utc_datetime(&naive).into())
}

pub fn not_jira() -> SourceError {
    SourceError::failed("jira.not_jira", "a server answers here, but not Jira; enter the address you open Jira at")
        .with("field", "url")
}

pub fn no_software() -> SourceError {
    SourceError::failed(
        "jira.no_software",
        "this Jira has no boards: sprints need Jira Software, or the source's account sees no board",
    )
}

fn redirect(path: &str) -> Detail {
    Detail::new("jira.redirect_refused", format!("Jira redirected to {path}; Kalzit does not follow it"))
        .with("path", path)
}

fn cut(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_ERROR_CHARS).collect()
}

/// The body of a search page.
pub fn search_body(d: Deployment, jql: &str, fields: &[String], page: usize, cursor: &Cursor) -> Value {
    match (d, cursor) {
        (Deployment::Cloud, Cursor::Token(token)) => {
            let mut b = json!({ "jql": jql, "fields": fields, "maxResults": page });
            if let Some(t) = token {
                b["nextPageToken"] = json!(t);
            }
            b
        }
        (_, Cursor::StartAt(at)) => json!({ "jql": jql, "fields": fields, "maxResults": page, "startAt": at }),
        (Deployment::DataCenter, Cursor::Token(_)) => {
            json!({ "jql": jql, "fields": fields, "maxResults": page, "startAt": 0 })
        }
    }
}

/// Where the next search page starts: Cloud pages by token, Data Center by offset.
#[derive(Clone, Debug, PartialEq)]
pub enum Cursor {
    Token(Option<String>),
    StartAt(usize),
}

impl Cursor {
    pub fn first(d: Deployment) -> Self {
        match d {
            Deployment::Cloud => Cursor::Token(None),
            Deployment::DataCenter => Cursor::StartAt(0),
        }
    }

    /// The cursor after a page, or `None` at the end. `got` is the number of issues the page
    /// held.
    pub fn next(&self, page: &Value, got: usize) -> Option<Self> {
        match self {
            Cursor::Token(current) => {
                // An empty page, or a token that comes back, would ask for the same page again.
                if page["isLast"].as_bool() == Some(true) || got == 0 {
                    return None;
                }
                page["nextPageToken"]
                    .as_str()
                    .filter(|t| !t.is_empty() && current.as_deref() != Some(*t))
                    .map(|t| Cursor::Token(Some(t.to_string())))
            }
            Cursor::StartAt(at) => {
                let total = page["total"].as_u64().unwrap_or(0) as usize;
                let next = at + got;
                (got > 0 && next < total).then_some(Cursor::StartAt(next))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_endpoint_reads() {
        for d in [Deployment::Cloud, Deployment::DataCenter] {
            let all = [
                Endpoint::ServerInfo,
                Endpoint::Myself,
                Endpoint::Projects,
                Endpoint::ProjectPage { start_at: 0 },
                Endpoint::Fields,
                Endpoint::CanCreate,
                Endpoint::Search,
                Endpoint::Count,
                Endpoint::Versions { project: "SHOP".into() },
                Endpoint::Boards { start_at: 0 },
                Endpoint::Sprints { board: 1, state: "active".into(), start_at: 0 },
                Endpoint::SprintCount { sprint: 1, jql: String::new() },
                Endpoint::Worklogs { issue: "SHOP-1".into(), start_at: 0, after_ms: 0, before_ms: 1 },
            ];
            for e in all {
                let (method, path, _) = e.request(d);
                assert!(method == Method::GET || method == Method::POST, "{e:?}");
                if method == Method::POST {
                    assert!(path.contains(&"search".to_string()), "only searches are POSTs: {e:?}");
                }
                assert_eq!(path[0], "rest");
            }
        }
        assert_eq!(Endpoint::Search.request(Deployment::Cloud).1.join("/"), "rest/api/3/search/jql");
        assert_eq!(Endpoint::Search.request(Deployment::DataCenter).1.join("/"), "rest/api/2/search");
    }

    #[test]
    fn a_token_page_ends_when_it_is_empty_or_its_token_repeats() {
        let first = Cursor::first(Deployment::Cloud);
        let page = json!({ "issues": [{}], "nextPageToken": "t2" });
        let second = first.next(&page, 1).unwrap();
        assert_eq!(second, Cursor::Token(Some("t2".into())));
        // Empty, yet with a token: the end, not a loop until the timeout.
        assert_eq!(first.next(&json!({ "issues": [], "nextPageToken": "t2" }), 0), None);
        // The same token again: the end.
        assert_eq!(second.next(&json!({ "issues": [{}], "nextPageToken": "t2" }), 1), None);
        assert_eq!(
            second.next(&json!({ "issues": [{}], "nextPageToken": "t3" }), 1),
            Some(Cursor::Token(Some("t3".into())))
        );
        assert_eq!(second.next(&json!({ "issues": [{}], "isLast": true, "nextPageToken": "t3" }), 1), None);
    }

    #[test]
    fn a_path_segment_cannot_leave_its_place() {
        let (_, path, _) = Endpoint::Versions { project: "../../issue/X".into() }.request(Deployment::Cloud);
        // `url_of` pushes each part as one encoded segment.
        let mut url = Url::parse("https://j.example/").unwrap();
        url.path_segments_mut().unwrap().pop_if_empty().extend(path.iter());
        assert_eq!(url.path(), "/rest/api/3/project/..%2F..%2Fissue%2FX/versions");
    }

    #[test]
    fn cursors_follow_tokens_and_offsets() {
        let c = Cursor::first(Deployment::Cloud);
        assert_eq!(c.next(&json!({ "nextPageToken": "t2" }), 100), Some(Cursor::Token(Some("t2".into()))));
        assert_eq!(c.next(&json!({ "nextPageToken": "t2", "isLast": true }), 100), None);
        assert_eq!(c.next(&json!({}), 100), None);
        let c = Cursor::first(Deployment::DataCenter);
        assert_eq!(c.next(&json!({ "total": 250 }), 100), Some(Cursor::StartAt(100)));
        assert_eq!(Cursor::StartAt(200).next(&json!({ "total": 250 }), 50), None);
        assert_eq!(Cursor::StartAt(0).next(&json!({ "total": 250 }), 0), None);
        let b = search_body(Deployment::Cloud, "a = 1", &["summary".into()], 100, &Cursor::Token(Some("t".into())));
        assert_eq!(b, json!({ "jql": "a = 1", "fields": ["summary"], "maxResults": 100, "nextPageToken": "t" }));
        let b = search_body(Deployment::DataCenter, "a = 1", &[], 100, &Cursor::StartAt(100));
        assert_eq!(b["startAt"], 100);
    }

    /// 2026-10-21 07:27:30 UTC.
    fn now() -> SystemTime {
        SystemTime::UNIX_EPOCH + Duration::from_secs(1_792_567_650)
    }

    fn header(v: &'static str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(RETRY_AFTER, HeaderValue::from_static(v));
        h
    }

    #[test]
    fn retry_after_is_read_in_seconds() {
        assert_eq!(retry_after(&HeaderMap::new(), now()), None);
        assert_eq!(retry_after(&header("12"), now()), Some(Duration::from_secs(12)));
        assert_eq!(retry_after(&header(" 0 "), now()), Some(Duration::ZERO));
        assert_eq!(retry_after(&header("999999"), now()), Some(MAX_RETRY_AFTER), "capped");
        assert_eq!(retry_after(&header("soon"), now()), None);
        assert_eq!(retry_after(&header("-3"), now()), None);
    }

    #[test]
    fn retry_after_is_read_as_an_http_date() {
        assert_eq!(retry_after(&header("Wed, 21 Oct 2026 07:28:00 GMT"), now()), Some(Duration::from_secs(30)));
        // The obsolete forms HTTP still allows.
        assert_eq!(retry_after(&header("Wednesday, 21-Oct-26 07:28:00 GMT"), now()), Some(Duration::from_secs(30)));
        assert_eq!(retry_after(&header("Wed Oct 21 07:28:00 2026"), now()), Some(Duration::from_secs(30)));
        // A date in the past means: now.
        assert_eq!(retry_after(&header("Thu Oct  1 07:28:00 2026"), now()), Some(Duration::ZERO));
        assert_eq!(retry_after(&header("Wed, 21 Oct 2026 07:00:00 GMT"), now()), Some(Duration::ZERO));
        assert_eq!(retry_after(&header("Thu, 21 Oct 2027 07:28:00 GMT"), now()), Some(MAX_RETRY_AFTER), "capped");
        // Not GMT, or no date at all.
        assert_eq!(retry_after(&header("Wed, 21 Oct 2026 07:28:00 +0200"), now()), None);
        assert_eq!(retry_after(&header("Sat, 32 Oct 2026 07:28:00 GMT"), now()), None);
    }

    #[tokio::test]
    async fn the_gate_lets_at_most_its_slots_through() {
        let gate = Arc::new(Gate::new(2));
        let inside = Arc::new(AtomicUsize::new(0));
        let most = Arc::new(AtomicUsize::new(0));
        let runs = (0..6).map(|_| {
            let (gate, inside, most) = (gate.clone(), inside.clone(), most.clone());
            tokio::spawn(async move {
                let (_permit, held) = gate.enter(Instant::now() + Duration::from_secs(10)).await.unwrap();
                assert_eq!(held, Duration::ZERO, "no hold, no wait for it");
                let now = inside.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(30)).await;
                inside.fetch_sub(1, Ordering::SeqCst);
            })
        });
        for r in futures_util::future::join_all(runs).await {
            r.unwrap();
        }
        assert_eq!(most.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_back_off_holds_every_request_of_the_source() {
        let gate = Arc::new(Gate::new(4));
        let started = Instant::now();
        gate.back_off(started + Duration::from_millis(200));
        // A later, shorter hold does not shorten it.
        gate.back_off(started + Duration::from_millis(50));
        let runs = (0..3).map(|_| {
            let gate = gate.clone();
            tokio::spawn(async move {
                let (_permit, held) = gate.enter(Instant::now() + Duration::from_secs(10)).await.unwrap();
                (Instant::now(), held)
            })
        });
        for r in futures_util::future::join_all(runs).await {
            let (at, held) = r.unwrap();
            assert!(at >= started + Duration::from_millis(200), "every query waited for the hold");
            assert!(held >= Duration::from_millis(150), "{held:?} counted as waiting for Jira");
        }
        // Once over, nothing waits.
        let (_permit, held) = gate.enter(Instant::now() + Duration::from_secs(1)).await.unwrap();
        assert_eq!(held, Duration::ZERO);
    }

    #[tokio::test]
    async fn a_back_off_past_the_deadline_is_refused_at_once() {
        let gate = Gate::new(4);
        let until = Instant::now() + Duration::from_secs(60);
        gate.back_off(until);
        let asked = Instant::now();
        let refused = gate.enter(asked + Duration::from_secs(5)).await.err();
        assert_eq!(refused, Some(until));
        assert!(asked.elapsed() < Duration::from_secs(1), "refused without waiting");
        let e = rate_limited_past_deadline(Duration::from_millis(59_500));
        assert_eq!(e.detail().reason, "jira.rate_limited");
        assert_eq!(e.detail().params.get("seconds").map(String::as_str), Some("60"));
    }
}
