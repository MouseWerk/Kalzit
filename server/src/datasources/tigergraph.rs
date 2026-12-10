//! TigerGraph 3.10+ and 4.x over HTTP, through the one client factory (`crate::http`).
//!
//! - Interpreted queries (`{"gsql": "INTERPRET QUERY ..."}`) go to the GSQL server: 4.x
//!   `POST /gsql/v1/queries/interpret?graph=g`, 3.x `POST /gsqlserver/interpreted_query`, with the
//!   user and password (basic auth).
//! - Installed queries (`{"installed": "name"}`) go to REST++ `GET /query/{graph}/{name}`, with a
//!   token from the user's secret (4.x `POST /gsql/v1/tokens`, 3.x `POST /requesttoken`), kept until
//!   shortly before it expires and fetched again when REST++ refuses it.
//! - Parameters are typed REST++ query parameters from the query's declared parameters, never text
//!   in the GSQL code: `params` in the query, or else the dashboard variable of the same name.
//!
//! TigerGraph has no read transaction, so two things keep it read-only (docs/PLAN.md, section 5):
//!
//! 1. The user must be a reader: only `queryreader` (or a role with no more than
//!    `READ_PRIVILEGES`). Kalzit reads the user's roles and privileges when it sets up the
//!    connection (after every change of the source, and every ten minutes) and in Test connection,
//!    and refuses the source when the user may do more. 4.x: `GET /gsql/v1/users/{name}`; when
//!    that is not allowed, and on 3.x, the fixed command `SHOW USER`.
//! 2. The query text is checked by `gsql.rs`. An installed query runs only when its text is
//!    readable (4.x `GET /gsql/v1/queries/{name}?graph=g`, which needs `READ_QUERY`; 3.x has no
//!    such endpoint) and passes the check, or, when the text cannot be read, when its name is in
//!    the source's `approvedQueries`, which a data source admin keeps. An approved query that
//!    TigerGraph marks as changing data (`graphUpdate` in `GET /gsql/v1/queries/info`) is still
//!    refused; otherwise only the reader user protects the data, which needs REST++
//!    authentication on (a fresh Community Edition has it off).
//!
//! `.github/workflows/tigergraph-nightly.yml` checks these rules against a real 4.2 server.
//!
//! Kalzit never calls REST++ upsert, delete or loading endpoints.
//!
//! Results: vertex sets and edges from `PRINT` become a `graph` (a node id is `Type:id`; edge ids
//! are derived from the type and the ends); other printed values become a `frame`.
//!
//! Analysis (0.8.3): the explorer's neighbours as interpreted GSQL made from the schema
//! (`explore.rs`), counting vertex types of an interpreted query in the database (`pushdown.rs`),
//! algorithm steps in administrator-installed read-only variants of library queries
//! (`algorithms.rs`, `algorithms.gsql`), and the schema for GSQL completion (`schema.rs`).

mod algorithms;
mod explore;
mod pushdown;
mod schema;

/// The version of Kalzit's algorithm query texts (`algorithms.gsql`).
pub const ALGORITHMS_VERSION: u32 = algorithms::VERSION;

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use reqwest::{Method, StatusCode, Url};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::Detail;
use super::frame::{Charge, Column, FrameBuilder};
use super::graph::{GraphBuilder, GraphLimits, float_value, int_value};
use super::gsql::{self, Form, ParamType};
use super::http_source::{self, Auth, Scrubber};
use super::{
    Connection, DataSourcePlugin, FieldError, Health, Kind, QueryParam, SettingField, SettingType, SourceError,
    SourceQuery, SourceSchema,
};
use crate::analysis::algo::library::{Job, Library};
use crate::http::{HttpClient, HttpError, HttpOptions};
use crate::locks::MutexExt;
use crate::shapes::{Edge, FieldType, Node, NoticeSeverity, QueryResult, Shape};

const SETTINGS: &[SettingField] = &[
    SettingField::new("url", "datasources.settings.gsqlUrl", SettingType::String).target().required(),
    SettingField::new("restppUrl", "datasources.settings.restppUrl", SettingType::String).target(),
    SettingField::new("graph", "datasources.settings.graph", SettingType::String).target().required(),
    SettingField::new("user", "datasources.settings.user", SettingType::String).target().required(),
    SettingField::new("password", "datasources.settings.password", SettingType::String).secret(),
    SettingField::new("secret", "datasources.settings.restppSecret", SettingType::String).secret(),
    SettingField::new("caCert", "datasources.settings.caCert", SettingType::Text).target(),
    super::tls::SKIP_VERIFY_FIELD,
    // Which installed queries may run without a readable text decides what runs with the stored
    // secrets, so changing the list needs the admin level, like a target.
    SettingField::new("approvedQueries", "datasources.settings.approvedQueries", SettingType::Text).target(),
    SettingField::new("maxNodes", "datasources.settings.maxNodes", SettingType::Number),
    SettingField::new("maxEdges", "datasources.settings.maxEdges", SettingType::Number),
    // The optional install access that installs Kalzit's own algorithm queries (`algorithms.rs`),
    // behind its switch (off by default): it may write queries, so setting either needs the admin
    // level like a target, and it is used for nothing else than installing, updating, removing
    // and reading the texts of those queries.
    SettingField::new("installAlgorithms", "datasources.settings.installAlgorithms", SettingType::Bool).target(),
    SettingField::new("installUser", "datasources.settings.installUser", SettingType::String).target(),
    SettingField::new("installPassword", "datasources.settings.installPassword", SettingType::String).secret(),
];
const CLIENT_TIMEOUT: Duration = Duration::from_secs(3600);
const MAX_SMALL_RESPONSE: usize = 16 * 1024 * 1024;
/// Tokens Kalzit asks for live this long; one is replaced a minute before it expires.
const TOKEN_LIFETIME_SECS: u64 = 3600;
const TOKEN_MARGIN: Duration = Duration::from_secs(60);
/// How long a checked installed query's text is trusted before it is read again.
const TEXT_CACHE: Duration = Duration::from_secs(60);
const MAX_SCHEMA_NAMES: usize = 10_000;
/// How long an installed algorithm query's verified checksum is trusted before its text is read
/// again (an install, update or removal through Kalzit forgets it at once).
const VERIFIED_FOR: Duration = Duration::from_secs(120);

/// Privileges a reader may hold. The built-in `queryreader` role of 4.2 holds `READ_SCHEMA`,
/// `READ_LOADINGJOB`, `EXECUTE_LOADINGJOB`, `READ_DATA`, `APP_ACCESS_DATA` (reading data in
/// TigerGraph's own apps) and `READ_POLICY` (reading access policies), as the nightly job checks
/// against the real server. `EXECUTE_LOADINGJOB` is the only one that is more than reading;
/// Kalzit never runs loading jobs (the GSQL check refuses `RUN`, and REST++ loading endpoints are
/// never called), but the docs advise a custom role without it.
const READ_PRIVILEGES: &[&str] = &[
    "READ_SCHEMA",
    "READ_LOADINGJOB",
    "EXECUTE_LOADINGJOB",
    "READ_DATA",
    "APP_ACCESS_DATA",
    "READ_POLICY",
    "READ_QUERY",
    "EXECUTE_QUERY",
];

/// Privileges the install access may hold: reading the schema (to compile), reading query texts
/// (the checksum), creating, dropping and installing queries, and reading data, which TigerGraph
/// 4.x asks for to create a query that reads the graph (owner decision D16, 2026-12-06). Nothing
/// else: it never runs a query (no `EXECUTE_QUERY`), never writes data or the schema, and Kalzit
/// replaces a query by dropping and creating it, so `UPDATE_QUERY` is not needed either.
const INSTALL_PRIVILEGES: &[&str] =
    &["READ_SCHEMA", "READ_QUERY", "CREATE_QUERY", "DROP_QUERY", "INSTALL_QUERY", "READ_DATA"];

/// Privileges the install access must hold; without them it cannot install. On TigerGraph 4.x
/// the user who creates a query owns it and may read, install and drop it, so `CREATE_QUERY`
/// on the graph is enough for Kalzit's own queries (4.2.5 lists only it, and `INSTALL` cannot be
/// granted as a default for queries created later). This only says what it needs; what it may
/// hold beyond `INSTALL_PRIVILEGES` is still refused.
const INSTALL_NEEDS: &[&str] = &["CREATE_QUERY"];

/// Built-in roles that grant far more than installing queries; an install access holding one is
/// refused whatever its privileges read.
const BROAD_ROLES: &[&str] = &["superuser", "globaldesigner", "admin", "globaladmin", "designer", "architect"];

/// Why an install access may not be used, from its user record (`GET /gsql/v1/users/{name}`),
/// failing closed: privileges are every string anywhere under `privileges` (both of
/// `rights_from_json`'s readings at once), and an empty or unreadable list, a missing needed
/// privilege, a broad built-in role, superuser or any privilege outside `INSTALL_PRIVILEGES` is
/// a refusal: the reason and the privileges or roles at fault.
fn install_problem(body: &Value, user: &str, graph: &str) -> Option<(&'static str, String)> {
    let unverifiable = || Some(("tigergraph.install_user_unverifiable", String::new()));
    let candidates: Vec<&Value> = match body.get("results") {
        Some(Value::Array(a)) => a.iter().collect(),
        Some(v @ Value::Object(_)) => vec![v],
        _ => vec![body],
    };
    let Some(u) = candidates.into_iter().find(|c| c.get("name").and_then(Value::as_str).is_none_or(|n| n == user))
    else {
        return unverifiable();
    };
    if u.get("isSuperUser").and_then(Value::as_bool) != Some(false) {
        // Missing counts as unknown, not as "no".
        return Some(("tigergraph.install_user_too_much", "superuser".into()));
    }
    let mut roles = Vec::new();
    if let Some(r) = u.get("roles") {
        strings_under(r, "roles", &mut roles, true);
    }
    let broad: Vec<String> =
        roles.iter().filter(|r| BROAD_ROLES.iter().any(|b| r.eq_ignore_ascii_case(b))).cloned().collect();
    if !broad.is_empty() {
        return Some(("tigergraph.install_user_too_much", broad.join(", ")));
    }
    let mut privileges = Vec::new();
    match u.get("privileges") {
        Some(p) => strings_under(&without_own_queries(p, graph), "privileges", &mut privileges, true),
        None => return unverifiable(),
    }
    let upper: Vec<String> = privileges.iter().map(|p| p.to_ascii_uppercase()).collect();
    if upper.is_empty() || INSTALL_NEEDS.iter().any(|n| !upper.iter().any(|p| p == n)) {
        return unverifiable();
    }
    let mut excess: Vec<String> = upper.into_iter().filter(|p| !INSTALL_PRIVILEGES.contains(&p.as_str())).collect();
    excess.sort();
    excess.dedup();
    (!excess.is_empty()).then(|| ("tigergraph.install_user_too_much", excess.join(", ")))
}

/// The privileges of a user record without `OWNER` on Kalzit's own algorithm queries in the
/// source's graph: on TigerGraph 4.x the user who creates a query owns it, so the install access
/// owns the queries it installed (`privileges.<graph>.childPermissions.kalzit_pagerank.privileges:
/// ["OWNER"]`). Only there and only under the exact names; every other privilege stays, as does
/// `OWNER` anywhere else (on the graph, further down, in another graph, under another name). The
/// record lists queries and vertex or edge types alike under `childPermissions`, by name only, so
/// a type named exactly like one of Kalzit's queries would get the same exception for `OWNER`
/// only; TigerGraph's privileges on types are the data ones (`READ_DATA`, `CREATE_DATA`,
/// `UPDATE_DATA`, `DELETE_DATA`), which are checked as before.
fn without_own_queries(privileges: &Value, graph: &str) -> Value {
    use crate::analysis::algo::library::tigergraph_queries as q;
    let mut privileges = privileges.clone();
    if let Some(Value::Object(children)) = privileges.get_mut(graph).and_then(|g| g.get_mut("childPermissions")) {
        for name in q::ALL {
            if let Some(Value::Array(list)) = children.get_mut(*name).and_then(|c| c.get_mut("privileges")) {
                list.retain(|p| p.as_str() != Some("OWNER"));
            }
        }
    }
    privileges
}

pub fn kind() -> Kind {
    Kind {
        name: "TigerGraph",
        hint_key: "datasources.kinds.tigergraph.hint",
        settings: SETTINGS,
        plugin: Arc::new(TigerGraph),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    url: String,
    restpp_url: Option<String>,
    graph: String,
    user: String,
    ca_cert: Option<String>,
    tls_skip_verify: Option<bool>,
    approved_queries: Option<String>,
    max_nodes: Option<u64>,
    max_edges: Option<u64>,
    install_user: Option<String>,
    #[serde(default)]
    install_algorithms: bool,
}

/// `{"gsql": "INTERPRET QUERY ..."}` or `{"installed": "name"}`, each with optional `params`; an
/// explorer form `{"explore": {"op": ...}}` (`explore.rs`); or `{"pattern": {...}}`, a graph
/// pattern compiled into an interpreted query (`pattern::gsql`).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TgQuery {
    gsql: Option<String>,
    installed: Option<String>,
    explore: Option<explore::Explore>,
    #[serde(default)]
    params: Map<String, Value>,
    pattern: Option<super::pattern::Pattern>,
    /// A pattern's query text as a saved search template shows it
    /// (`saved_analyses::PATTERN_SHOWN`); never run.
    #[serde(default)]
    #[allow(dead_code)]
    shown: Option<Value>,
    /// Set by `pushdown.rs` on the query it rewrote: how to read the answer.
    #[serde(rename = "kalzitStep")]
    kalzit_step: Option<String>,
}

pub struct TigerGraph;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Api {
    /// 4.x: `/gsql/v1/...`
    V4,
    /// 3.x: `/gsqlserver/...`
    V3,
}

/// When an installed query's text was checked, and the outcome: its parameters or the refusal.
type CheckedText = (Instant, Result<Vec<gsql::Param>, Detail>);

struct Client {
    http: HttpClient,
    gsql: Url,
    restpp: Url,
    graph: String,
    user: String,
    basic: Option<HeaderValue>,
    /// The install access's basic auth (`installUser`, `installPassword`), when both are set. Only
    /// `install_algorithms`, `remove_algorithms` and `installed_texts` use it.
    install: Option<HeaderValue>,
    install_user: Option<String>,
    /// When the install access's privileges were last found to allow no more than installing.
    install_checked: Mutex<Option<Instant>>,
    /// Kalzit's installed queries whose text was found to match the stored checksum, and when.
    verified: Mutex<HashMap<String, Instant>>,
    /// The secrets and the base64 of `user:password`, to scrub from errors (with the current
    /// REST++ token, which `scrub` adds).
    scrubber: Scrubber,
    secret: Option<String>,
    approved: Vec<String>,
    api: Api,
    token: Mutex<Option<(String, Instant)>>,
    texts: Mutex<HashMap<String, CheckedText>>,
    /// The graph's query names (4.x), which a `TYPEDEF` may not take, with when they were read.
    query_names: Mutex<Option<(Instant, Option<Vec<String>>)>>,
    /// The graph's schema, for the explorer's queries, with when it was read.
    schema: Mutex<Option<(Instant, Arc<schema::TgSchema>)>>,
    /// REST++ answered without a token when the connection was set up (authentication off).
    restpp_open: bool,
}

fn parse_url(raw: &str) -> Result<Url, Detail> {
    let url = Url::parse(raw.trim())
        .map_err(|e| Detail::new("settings.url_invalid", format!("the URL is not valid: {e}")).with("detail", e))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(Detail::new("settings.url_scheme", "the URL must start with http:// or https://"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(Detail::new("settings.url_credentials", "the URL must not contain credentials"));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(Detail::new("settings.url_query", "the URL must not contain a query or fragment"));
    }
    if url.host_str().is_none() {
        return Err(Detail::new("settings.url_no_host", "the URL needs a host"));
    }
    Ok(url)
}

fn with_slash(mut url: Url) -> Url {
    if !url.path().ends_with('/') {
        url.set_path(&format!("{}/", url.path()));
    }
    url
}

fn is_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// Sets the URL's query to `pairs`, with a space as `%20`: REST++ keeps a `+` in a value as a
/// plus sign (`a+b` arrives as `a+b`), so the form encoding of `Url::query_pairs_mut` would change
/// every value with a space. The form encoding writes a `+` in a value as `%2B`, so afterwards
/// every `+` stands for a space.
fn set_query<K: AsRef<str>, V: AsRef<str>>(url: &mut Url, pairs: &[(K, V)]) {
    let mut out = String::new();
    for (k, v) in pairs {
        if !out.is_empty() {
            out.push('&');
        }
        out.extend(url::form_urlencoded::byte_serialize(k.as_ref().as_bytes()));
        out.push('=');
        out.extend(url::form_urlencoded::byte_serialize(v.as_ref().as_bytes()));
    }
    let out = out.replace('+', "%20");
    url.set_query((!out.is_empty()).then_some(out.as_str()));
}

fn approved_list(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or("")
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

/// A request: the first goes where the caller sent it, a redirect is never followed. The GSQL
/// server and REST++ share one origin with every endpoint, including installed queries outside
/// `approvedQueries` and user management, so no redirect target is safe to follow, not even the
/// same URL again (it would resend a body).
fn check_hop(hop: usize, url: &Url) -> Result<(), Detail> {
    if hop == 0 {
        return Ok(());
    }
    Err(Detail::new(
        "tigergraph.redirect_refused",
        format!("TigerGraph redirected to {}; Kalzit does not follow it", url.path()),
    )
    .with("path", url.path()))
}

async fn client(conn: &Connection) -> Result<Arc<Client>, SourceError> {
    conn.shared(|| async {
        let s: Settings = conn.settings_as()?;
        let gsql = with_slash(parse_url(&s.url).map_err(SourceError::Failed)?);
        let restpp = match s.restpp_url.as_deref().filter(|u| !u.trim().is_empty()) {
            Some(u) => with_slash(parse_url(u).map_err(SourceError::Failed)?),
            None => gsql.join("restpp/").map_err(|e| SourceError::failed("internal", e.to_string()))?,
        };
        let http = conn
            .http(HttpOptions {
                timeout: CLIENT_TIMEOUT,
                extra_root_pem: s.ca_cert.clone(),
                skip_tls_verify: s.tls_skip_verify.unwrap_or(false),
                policy: Arc::new(conn.policy().clone()),
            })
            .map_err(|e| SourceError::Failed(e.detail()))?;
        let mut scrubber = Scrubber::new(conn);
        let basic = Auth::Basic { user: &s.user, password: conn.secret("password").unwrap_or("") }
            .header("tigergraph.credentials_invalid", &mut scrubber)?;
        let install = match (s.install_user.as_deref().filter(|u| !u.is_empty()), conn.secret("installPassword")) {
            (Some(user), Some(password)) if s.install_algorithms => {
                Some(Auth::Basic { user, password }.header("tigergraph.credentials_invalid", &mut scrubber)?)
            }
            _ => None,
        };
        let mut c = Client {
            http,
            gsql,
            restpp,
            graph: s.graph.clone(),
            user: s.user.clone(),
            basic: Some(basic),
            install,
            install_user: s.install_user.clone().filter(|u| !u.is_empty()),
            install_checked: Mutex::new(None),
            verified: Mutex::new(HashMap::new()),
            scrubber,
            secret: conn.secret("secret").map(String::from),
            approved: approved_list(s.approved_queries.as_deref()),
            api: Api::V4,
            token: Mutex::new(None),
            texts: Mutex::new(HashMap::new()),
            query_names: Mutex::new(None),
            schema: Mutex::new(None),
            restpp_open: false,
        };
        c.api = c.detect_api().await?;
        c.check_reader().await?;
        c.restpp_open = c.rest_answers_without_token().await;
        Ok(c)
    })
    .await
}

/// An answer of the GSQL server or REST++: the status and the parsed body.
struct Answer {
    status: StatusCode,
    body: Value,
}

impl Client {
    /// The current REST++ token as well: it changes, so it is no part of `scrubber`.
    fn scrubber(&self) -> Scrubber {
        let mut scrubber = self.scrubber.clone();
        if let Some((t, _)) = self.token.lock_or_recover().as_ref() {
            scrubber.add(t.clone());
        }
        scrubber
    }

    fn scrub(&self, text: &str) -> String {
        self.scrubber().scrub(text)
    }

    /// A redirect is refused (`query_rejected`), see `check_hop`.
    fn failed(&self, e: HttpError) -> SourceError {
        http_source::failed(e, &self.scrubber())
    }

    /// Sends a request and reads the body (at most `max` bytes, charged to `charge` when given).
    #[expect(clippy::too_many_arguments, reason = "the parts of one HTTP call, each needed by some caller")]
    async fn call(
        &self,
        method: Method,
        url: Url,
        auth: Option<HeaderValue>,
        body: Option<(Vec<u8>, &'static str)>,
        extra: &[(&'static str, String)],
        max: usize,
        charge: Option<&mut Charge>,
    ) -> Result<(StatusCode, Vec<u8>), SourceError> {
        let mut headers = HeaderMap::new();
        if let Some(a) = auth {
            headers.insert(AUTHORIZATION, a);
        }
        if let Some((_, content_type)) = &body {
            headers.insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
        }
        for (k, v) in extra {
            if let Ok(v) = HeaderValue::from_str(v) {
                headers.insert(*k, v);
            }
        }
        // The request passes the target checks and goes to this URL only: no redirect is
        // followed, so a body never reaches another place and a query never another endpoint.
        let hops = std::sync::atomic::AtomicUsize::new(0);
        let hop = |_: &Method, u: &Url| check_hop(hops.fetch_add(1, std::sync::atomic::Ordering::Relaxed), u);
        let response = self
            .http
            .send_checked(method, url, headers, body.map(|(b, _)| b), Some(&hop))
            .await
            .map_err(|e| self.failed(e))?;
        let status = response.status();
        if status.is_redirection() {
            return Err(SourceError::failed(
                "tigergraph.error",
                format!("TigerGraph answered {status} without a target; Kalzit does not follow redirects"),
            )
            .with("status", status.as_u16())
            .with("detail", "redirect"));
        }
        let bytes = match charge {
            Some(charge) => crate::http::read_counted(response, max, |n| charge.add(n)).await,
            None => crate::http::read_limited(response, max).await,
        }
        .map_err(|e| self.failed(e))?;
        Ok((status, bytes))
    }

    /// A JSON answer of the GSQL server with basic auth.
    async fn gsql_json(&self, method: Method, path: &str, query: &[(&str, &str)]) -> Result<Answer, SourceError> {
        let mut url = self.gsql.join(path).map_err(|e| SourceError::failed("internal", e.to_string()))?;
        if !query.is_empty() {
            set_query(&mut url, query);
        }
        let (status, bytes) = self.call(method, url, self.basic.clone(), None, &[], MAX_SMALL_RESPONSE, None).await?;
        Ok(Answer { status, body: self.parse(status, &bytes)? })
    }

    fn parse(&self, status: StatusCode, bytes: &[u8]) -> Result<Value, SourceError> {
        serde_json::from_slice(bytes).map_err(|_| {
            SourceError::failed(
                "tigergraph.not_an_api_response",
                format!("the server answered {status} without a TigerGraph API response"),
            )
            .with("status", status.as_u16())
        })
    }

    fn api_error(&self, status: StatusCode, body: &Value) -> SourceError {
        let message = body
            .get("message")
            .and_then(Value::as_str)
            .filter(|m| !m.trim().is_empty())
            .unwrap_or("unknown error")
            .trim();
        let message = self.scrub(message);
        SourceError::failed("tigergraph.error", format!("TigerGraph answered {status}: {message}"))
            .with("status", status.as_u16())
            .with("detail", message)
    }

    fn ok_or_error(&self, a: Answer) -> Result<Value, SourceError> {
        if !a.status.is_success() || a.body.get("error").and_then(Value::as_bool) == Some(true) {
            return Err(self.api_error(a.status, &a.body));
        }
        Ok(a.body)
    }

    /// 4.x answers the schema under `/gsql/v1`; 3.x only under `/gsqlserver`.
    async fn detect_api(&self) -> Result<Api, SourceError> {
        let v4 = self.gsql_json(Method::GET, &format!("gsql/v1/schema/graphs/{}", self.graph), &[]).await;
        match v4 {
            Ok(a) if a.status == StatusCode::NOT_FOUND && a.body.get("error").is_none() => Ok(Api::V3),
            Ok(_) => Ok(Api::V4),
            Err(SourceError::Failed(d)) if d.reason == "tigergraph.not_an_api_response" => {
                // A 404 page that is not JSON: no `/gsql/v1`, so 3.x.
                let v3 = self.gsql_json(Method::GET, "gsqlserver/gsql/schema", &[("graph", &self.graph)]).await?;
                self.ok_or_error(v3)?;
                Ok(Api::V3)
            }
            Err(e) => Err(e),
        }
    }

    async fn gsql_command(&self, command: &str) -> Result<String, SourceError> {
        let path = match self.api {
            Api::V4 => "gsql/v1/statements",
            Api::V3 => "gsqlserver/gsql/file",
        };
        let url = self.gsql.join(path).map_err(|e| SourceError::failed("internal", e.to_string()))?;
        let body = Some((command.as_bytes().to_vec(), "text/plain"));
        let (status, bytes) =
            self.call(Method::POST, url, self.basic.clone(), body, &[], MAX_SMALL_RESPONSE, None).await?;
        let text = String::from_utf8_lossy(&bytes).to_string();
        if !status.is_success() {
            let body = serde_json::from_str(&text).unwrap_or(json!({ "message": text }));
            return Err(self.api_error(status, &body));
        }
        Ok(text)
    }

    /// Refuses a user who may do more than read (see the module documentation).
    async fn check_reader(&self) -> Result<(), SourceError> {
        let rights = match self.api {
            Api::V4 => {
                // The name goes in as one encoded path segment.
                let mut url =
                    self.gsql.join("gsql/v1/users/").map_err(|e| SourceError::failed("internal", e.to_string()))?;
                url.path_segments_mut()
                    .map_err(|_| SourceError::failed("internal", "the GSQL URL cannot take a path"))?
                    .pop_if_empty()
                    .push(&self.user);
                let (status, bytes) =
                    self.call(Method::GET, url, self.basic.clone(), None, &[], MAX_SMALL_RESPONSE, None).await?;
                let a = Answer { status, body: self.parse(status, &bytes).unwrap_or(Value::Null) };
                if a.status.is_success() && a.body.get("error").and_then(Value::as_bool) != Some(true) {
                    rights_from_json(&a.body, &self.user)
                } else {
                    None
                }
            }
            Api::V3 => None,
        };
        let rights = match rights {
            Some(r) => r,
            None => rights_from_show_user(&self.gsql_command("SHOW USER").await?, &self.graph).ok_or_else(|| {
                SourceError::failed(
                    "tigergraph.privileges_unverifiable",
                    "cannot read the TigerGraph user's roles and privileges, so Kalzit cannot check that it only reads",
                )
            })?,
        };
        let too_much = rights.excess();
        if too_much.is_empty() {
            Ok(())
        } else {
            let list = too_much.join(", ");
            Err(SourceError::failed(
                "tigergraph.user_can_write",
                format!(
                    "the TigerGraph user may do more than read ({list}); use a user with only the queryreader role"
                ),
            )
            .with("privileges", list))
        }
    }

    /// Whether REST++ answers a request without a token, i.e. runs without authentication (403 in
    /// 4.2 when it is on). `call` follows no redirect, and a redirect or any error counts as a
    /// refusal, so only a direct 2xx answer of `<restppUrl>/version` itself says "open".
    async fn rest_answers_without_token(&self) -> bool {
        match self.restpp.join("version") {
            Ok(url) => self
                .call(Method::GET, url, None, None, &[], MAX_SMALL_RESPONSE, None)
                .await
                .is_ok_and(|(s, _)| s.is_success()),
            Err(_) => false,
        }
    }

    /// A REST++ token, fetched when there is none or it is about to expire. `None` when the user
    /// has no secret and the API cannot issue one from the password (3.x): REST++ then has to run
    /// without authentication.
    async fn token(&self, renew: bool) -> Result<Option<String>, SourceError> {
        if !renew
            && let Some((t, until)) = self.token.lock_or_recover().as_ref()
            && Instant::now() + TOKEN_MARGIN < *until
        {
            return Ok(Some(t.clone()));
        }
        let lifetime = TOKEN_LIFETIME_SECS.to_string();
        let (url, body, auth) = match (self.api, &self.secret) {
            (Api::V4, secret) => {
                let mut body = json!({ "graph": self.graph, "lifetime": lifetime });
                if let Some(s) = secret {
                    body["secret"] = json!(s);
                }
                (self.gsql.join("gsql/v1/tokens"), body, self.basic.clone())
            }
            (Api::V3, Some(s)) => {
                (self.restpp.join("requesttoken"), json!({ "secret": s, "lifetime": lifetime }), None)
            }
            (Api::V3, None) => return Ok(None),
        };
        let url = url.map_err(|e| SourceError::failed("internal", e.to_string()))?;
        // The body carries the secret; `call` sends a body to this URL only, never along a redirect.
        let body = Some((body.to_string().into_bytes(), "application/json"));
        let (status, bytes) = self.call(Method::POST, url, auth, body, &[], MAX_SMALL_RESPONSE, None).await?;
        let parsed = self.parse(status, &bytes)?;
        let value = self.ok_or_error(Answer { status, body: parsed })?;
        let token = value
            .get("token")
            .or_else(|| value.pointer("/results/token"))
            .and_then(Value::as_str)
            .ok_or_else(|| SourceError::failed("tigergraph.no_token", "TigerGraph answered without a token"))?
            .to_string();
        let until = Instant::now() + Duration::from_secs(TOKEN_LIFETIME_SECS);
        *self.token.lock_or_recover() = Some((token.clone(), until));
        Ok(Some(token))
    }

    /// The install access, or why there is none to use.
    fn install_login(&self) -> Result<HeaderValue, SourceError> {
        if self.api == Api::V3 {
            return Err(SourceError::rejected(
                "tigergraph.install_unsupported",
                "Kalzit installs its algorithm queries on TigerGraph 4.x only",
            ));
        }
        self.install.clone().ok_or_else(|| {
            SourceError::rejected(
                "tigergraph.install_credential_missing",
                "the data source has no install access (installUser and installPassword)",
            )
        })
    }

    /// The install access after checking that it may do no more than read and install queries
    /// (`INSTALL_PRIVILEGES`): one that may write data or the schema, or whose privileges cannot
    /// be read, is refused. Checked again after a minute.
    async fn checked_install(&self, fresh: bool) -> Result<HeaderValue, SourceError> {
        let login = self.install_login()?;
        if !fresh && self.install_checked.lock_or_recover().is_some_and(|at| at.elapsed() < TEXT_CACHE) {
            return Ok(login);
        }
        let user = self.install_user.clone().unwrap_or_default();
        let mut url = self.gsql.join("gsql/v1/users/").map_err(|e| SourceError::failed("internal", e.to_string()))?;
        url.path_segments_mut()
            .map_err(|_| SourceError::failed("internal", "the GSQL URL cannot take a path"))?
            .pop_if_empty()
            .push(&user);
        let (status, bytes) =
            self.call(Method::GET, url, Some(login.clone()), None, &[], MAX_SMALL_RESPONSE, None).await?;
        let body = self.parse(status, &bytes).unwrap_or(Value::Null);
        let readable = status.is_success() && body.get("error").and_then(Value::as_bool) != Some(true);
        let problem = if readable {
            install_problem(&body, &user, &self.graph)
        } else {
            Some(("tigergraph.install_user_unverifiable", String::new()))
        };
        match problem {
            None => {}
            Some(("tigergraph.install_user_too_much", list)) => {
                return Err(SourceError::rejected(
                    "tigergraph.install_user_too_much",
                    format!(
                        "the install access may do too much ({list}); give it only CREATE_QUERY and \
                         READ_DATA (at most READ_SCHEMA, READ_QUERY, DROP_QUERY and INSTALL_QUERY besides; \
                         docs/guide/data-sources.md)"
                    ),
                )
                .with("privileges", list));
            }
            Some(_) => {
                return Err(SourceError::rejected(
                    "tigergraph.install_user_unverifiable",
                    "cannot read the install access's privileges, or they lack CREATE_QUERY, so \
                     Kalzit does not use it",
                ));
            }
        }
        *self.install_checked.lock_or_recover() = Some(Instant::now());
        Ok(login)
    }

    /// Whether `name`'s installed text matched its stored checksum within `VERIFIED_FOR`.
    fn verified_recently(&self, name: &str) -> bool {
        self.verified.lock_or_recover().get(name).is_some_and(|at| at.elapsed() < VERIFIED_FOR)
    }

    fn mark_verified(&self, name: &str) {
        self.verified.lock_or_recover().insert(name.to_string(), Instant::now());
    }

    /// The installed text of `name`, read with the install access; `None` when the graph has no
    /// such query.
    async fn installed_text(&self, name: &str) -> Result<Option<String>, SourceError> {
        let login = self.checked_install(false).await?;
        let mut url = self
            .gsql
            .join(&format!("gsql/v1/queries/{name}"))
            .map_err(|e| SourceError::failed("internal", e.to_string()))?;
        set_query(&mut url, &[("graph", self.graph.as_str())]);
        let (status, bytes) = self.call(Method::GET, url, Some(login), None, &[], MAX_SMALL_RESPONSE, None).await?;
        let body = self.parse(status, &bytes)?;
        if status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let body = self.ok_or_error(Answer { status, body })?;
        Ok(find_text(&body, "queryContent").or_else(|| find_text(&body, "code")))
    }

    /// Runs GSQL commands with the install access (4.x `POST /gsql/v1/statements`) and answers
    /// their output. Only `install_algorithms` and `remove_algorithms` call it, with Kalzit's own
    /// fixed scripts.
    async fn install_command(&self, script: &str) -> Result<String, SourceError> {
        let login = self.checked_install(true).await?;
        let url = self.gsql.join("gsql/v1/statements").map_err(|e| SourceError::failed("internal", e.to_string()))?;
        let body = Some((script.as_bytes().to_vec(), "text/plain"));
        let (status, bytes) = self.call(Method::POST, url, Some(login), body, &[], MAX_SMALL_RESPONSE, None).await?;
        let text = String::from_utf8_lossy(&bytes).to_string();
        if !status.is_success() {
            let body = serde_json::from_str(&text).unwrap_or(json!({ "message": text }));
            return Err(self.api_error(status, &body));
        }
        // Lists and texts changed: read and verify them again.
        *self.query_names.lock_or_recover() = None;
        self.texts.lock_or_recover().clear();
        self.verified.lock_or_recover().clear();
        Ok(self.scrub(&text))
    }

    /// The schema endpoint's `results`: 4.x `/gsql/v1/schema/graphs/{g}`, 3.x `/gsqlserver/gsql/schema`.
    async fn schema_json(&self) -> Result<Value, SourceError> {
        let a = match self.api {
            Api::V4 => self.gsql_json(Method::GET, &format!("gsql/v1/schema/graphs/{}", self.graph), &[]).await?,
            Api::V3 => self.gsql_json(Method::GET, "gsqlserver/gsql/schema", &[("graph", &self.graph)]).await?,
        };
        let mut body = self.ok_or_error(a)?;
        Ok(match body.get_mut("results") {
            Some(r) => r.take(),
            None => body,
        })
    }

    /// The graph's schema, kept for a minute like a checked query text.
    async fn graph_schema(&self) -> Result<Arc<schema::TgSchema>, SourceError> {
        if let Some((at, s)) = self.schema.lock_or_recover().as_ref()
            && at.elapsed() < TEXT_CACHE
        {
            return Ok(s.clone());
        }
        let parsed = Arc::new(schema::parse(&self.schema_json().await?));
        *self.schema.lock_or_recover() = Some((Instant::now(), parsed.clone()));
        Ok(parsed)
    }

    /// The names of the graph's queries (4.x; kept for a minute). `None` when they cannot be read
    /// (3.x, or no right to list them): the GSQL check then refuses every `TYPEDEF`.
    async fn query_names(&self) -> Option<Vec<String>> {
        if let Some((at, names)) = self.query_names.lock_or_recover().as_ref()
            && at.elapsed() < TEXT_CACHE
        {
            return names.clone();
        }
        let names = match self.api {
            Api::V4 => self.list_queries().await.map(|qs| qs.into_iter().map(|q| q.name).collect()),
            Api::V3 => None,
        };
        *self.query_names.lock_or_recover() = Some((Instant::now(), names.clone()));
        names
    }

    /// The graph's queries with their info (4.x): `GET /gsql/v1/queries/info?graph=g` answers a
    /// `queryreader` with every query; `GET /gsql/v1/queries?graph=g` answers it with an empty list
    /// (4.2, checked by the nightly job), so it is only asked, for names alone, when the first is
    /// not available.
    async fn list_queries(&self) -> Option<Vec<QueryInfo>> {
        let graph = [("graph", self.graph.as_str())];
        if let Ok(a) = self.gsql_json(Method::GET, "gsql/v1/queries/info", &graph).await
            && a.status.is_success()
            && a.body.get("error").and_then(Value::as_bool) != Some(true)
        {
            return Some(query_infos(a.body.get("results").unwrap_or(&a.body), &self.graph));
        }
        match self.gsql_json(Method::GET, "gsql/v1/queries", &graph).await {
            Ok(a) if a.status.is_success() => Some(
                query_names(a.body.get("results").unwrap_or(&a.body))
                    .into_iter()
                    .map(|name| QueryInfo { name, updates: None, params: None })
                    .collect(),
            ),
            _ => None,
        }
    }

    /// The info of one installed query (4.x), readable for a `queryreader`; `None` when it cannot
    /// be read.
    async fn query_info(&self, name: &str) -> Option<QueryInfo> {
        let a = self
            .gsql_json(Method::GET, "gsql/v1/queries/info", &[("graph", &self.graph), ("query", name)])
            .await
            .ok()?;
        if !a.status.is_success() || a.body.get("error").and_then(Value::as_bool) == Some(true) {
            return None;
        }
        query_infos(a.body.get("results").unwrap_or(&a.body), &self.graph).into_iter().find(|i| i.name == name)
    }

    /// The checked parameters of an installed query, or why it may not run.
    async fn installed_params(&self, name: &str) -> Result<Option<Vec<gsql::Param>>, SourceError> {
        if let Some((at, checked)) = self.texts.lock_or_recover().get(name)
            && at.elapsed() < TEXT_CACHE
        {
            return checked.clone().map(Some).map_err(SourceError::Rejected);
        }
        let text = match self.api {
            Api::V4 => {
                let a =
                    self.gsql_json(Method::GET, &format!("gsql/v1/queries/{name}"), &[("graph", &self.graph)]).await?;
                let ok = a.status.is_success() && a.body.get("error").and_then(Value::as_bool) != Some(true);
                if ok { find_text(&a.body, "queryContent").or_else(|| find_text(&a.body, "code")) } else { None }
            }
            Api::V3 => None,
        };
        let Some(text) = text else {
            if self.approved.iter().any(|a| a == name) {
                // 3.x has no query info: the values go untyped and only the reader user
                // protects the data.
                if self.api == Api::V3 {
                    return Ok(None);
                }
                // 4.x: the info tells whether the query changes data and its parameters with
                // their types. Without it, or without `graphUpdate`, the query is refused (fail
                // closed); one that changes data is refused even when approved (the reader user
                // would refuse it too, but only when REST++ checks tokens).
                let checked = match self.query_info(name).await {
                    Some(QueryInfo { updates: Some(true), .. }) => Err(Detail::new(
                        "tigergraph.query_writes",
                        format!("{name} changes data, so Kalzit does not run it"),
                    )
                    .with("name", name)),
                    Some(QueryInfo { updates: Some(false), params: Some(params), .. }) => Ok(params),
                    _ => Err(Detail::new(
                        "tigergraph.query_info_unreadable",
                        format!(
                            "TigerGraph does not say whether {name} changes data or which parameters it takes,                              so Kalzit does not run it"
                        ),
                    )
                    .with("name", name)),
                };
                // The outcome is kept for a minute like a checked text, except a clean one while
                // REST++ runs without authentication: then the info is the only guard, so it is
                // read again for every run.
                if checked.is_err() || !self.restpp_open {
                    self.texts.lock_or_recover().insert(name.to_string(), (Instant::now(), checked.clone()));
                }
                return checked.map(Some).map_err(SourceError::Rejected);
            }
            return Err(SourceError::rejected(
                "tigergraph.query_text_unreadable",
                format!(
                    "the text of {name} cannot be read to check it; a data source admin can approve the query by name"
                ),
            )
            .with("name", name));
        };
        let names = self.query_names().await;
        let checked = gsql::check_with(&text, Form::Installed, names.as_deref()).and_then(|c| {
            if c.name.as_deref().is_some_and(|n| !n.eq_ignore_ascii_case(name)) {
                return Err(Detail::new("gsql.not_one_query", "the installed text belongs to another query"));
            }
            match c.graph {
                Some(g) if !g.eq_ignore_ascii_case(&self.graph) => Err(other_graph(&g)),
                _ => Ok(c.params),
            }
        });
        self.texts.lock_or_recover().insert(name.to_string(), (Instant::now(), checked.clone()));
        checked.map(Some).map_err(SourceError::Rejected)
    }
}

/// Whether REST++ refused the token itself (not the query): 401, or 403 with `REST-10016`.
/// A 403 for missing privileges (`REST-10018`) is final.
fn token_refused(status: StatusCode, body: &[u8]) -> bool {
    match status {
        StatusCode::UNAUTHORIZED => true,
        StatusCode::FORBIDDEN => serde_json::from_slice::<Value>(body)
            .ok()
            .is_some_and(|v| v.get("code").and_then(Value::as_str) == Some("REST-10016")),
        _ => false,
    }
}

fn other_graph(g: &str) -> Detail {
    Detail::new("gsql.other_graph", format!("the query is for the graph {g}, not the data source's graph"))
        .with("graph", g)
}

fn find_text(v: &Value, key: &str) -> Option<String> {
    match v {
        Value::Object(m) => {
            if let Some(Value::String(s)) = m.get(key) {
                return Some(s.clone());
            }
            m.values().find_map(|v| find_text(v, key))
        }
        Value::Array(a) => a.iter().find_map(|v| find_text(v, key)),
        _ => None,
    }
}

/// A user's rights as TigerGraph reports them.
#[derive(Debug, Default, PartialEq)]
struct Rights {
    superuser: bool,
    roles: Vec<String>,
    /// `None` when only roles are known.
    privileges: Option<Vec<String>>,
}

impl Rights {
    /// What the user may do beyond reading: privileges outside `READ_PRIVILEGES`, or, when only
    /// roles are known, roles other than `queryreader`.
    fn excess(&self) -> Vec<String> {
        if self.superuser {
            return vec!["superuser".into()];
        }
        let mut out: Vec<String> = match &self.privileges {
            Some(p) => {
                p.iter().filter(|p| !READ_PRIVILEGES.contains(&p.to_ascii_uppercase().as_str())).cloned().collect()
            }
            None => self.roles.iter().filter(|r| !r.eq_ignore_ascii_case("queryreader")).cloned().collect(),
        };
        if self.privileges.is_none() && self.roles.is_empty() {
            out.push("unknown roles".into());
        }
        out.sort();
        out.dedup();
        out
    }
}

/// Strings anywhere below `key` in `v`.
fn strings_under(v: &Value, key: &str, out: &mut Vec<String>, inside: bool) {
    match v {
        Value::String(s) if inside => out.push(s.clone()),
        Value::Array(a) => a.iter().for_each(|v| strings_under(v, key, out, inside)),
        Value::Object(m) => {
            for (k, v) in m {
                strings_under(v, key, out, inside || k == key);
            }
        }
        _ => {}
    }
}

/// The user object of `GET /gsql/v1/users/{name}`: `roles` (per graph), `privileges` (per graph,
/// lists under `privileges`), `isSuperUser`.
fn rights_from_json(body: &Value, user: &str) -> Option<Rights> {
    let candidates: Vec<&Value> = match body.get("results") {
        Some(Value::Array(a)) => a.iter().collect(),
        Some(v @ Value::Object(_)) => vec![v],
        _ => vec![body],
    };
    let u = candidates.into_iter().find(|c| c.get("name").and_then(Value::as_str).is_none_or(|n| n == user))?;
    let roles_v = u.get("roles")?;
    let mut roles = Vec::new();
    strings_under(roles_v, "roles", &mut roles, true);
    let privileges = u.get("privileges").map(|p| {
        let mut out = Vec::new();
        strings_under(p, "privileges", &mut out, false);
        if out.is_empty() {
            strings_under(p, "privileges", &mut out, true);
        }
        out
    });
    Some(Rights { superuser: u.get("isSuperUser").and_then(Value::as_bool).unwrap_or(false), roles, privileges })
}

/// The text of `SHOW USER`: lines such as `- Global Roles: queryreader` and
/// `- Graph 'social' Roles: queryreader`.
fn rights_from_show_user(text: &str, graph: &str) -> Option<Rights> {
    let mut roles = Vec::new();
    let mut found = false;
    let mut superuser = false;
    for line in text.lines() {
        let line = line.trim().trim_start_matches('-').trim();
        let Some((label, value)) = line.split_once(':') else { continue };
        let label = label.trim();
        if !label.to_ascii_lowercase().ends_with("roles") {
            continue;
        }
        // Superuser reaches every graph, however the line is labelled.
        superuser |= value.split(',').any(|r| r.trim().eq_ignore_ascii_case("superuser"));
        let global = label.to_ascii_lowercase().starts_with("global");
        let this_graph = label.contains(&format!("'{graph}'")) || label.contains(&format!("\"{graph}\""));
        // Roles on other graphs do not reach this one; global roles do.
        if global || this_graph {
            found = true;
            roles.extend(value.split(',').map(|r| r.trim().to_string()).filter(|r| !r.is_empty()));
        }
    }
    found.then_some(Rights { superuser, roles, privileges: None })
}

// ---- parameters ----

fn param_error(name: &str, expected: &str) -> SourceError {
    SourceError::rejected("tigergraph.param_type", format!("the parameter {name} must be {expected}"))
        .with("name", name)
        .with("type", expected)
}

fn scalar_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// One value as REST++ query pairs, by the declared type.
fn typed_pairs(
    name: &str,
    key: &str,
    ty: &ParamType,
    v: &Value,
    out: &mut Vec<(String, String)>,
) -> Result<(), SourceError> {
    let text = match ty {
        // INT is a 64-bit signed number in TigerGraph, UINT an unsigned one: a value outside the
        // range is refused, never wrapped.
        ParamType::Int => {
            let i = match v {
                Value::Number(n) => n.as_i64().or_else(|| n.as_u64().and_then(|u| i64::try_from(u).ok())),
                Value::String(s) => s.trim().parse::<i64>().ok(),
                _ => None,
            };
            i.ok_or_else(|| param_error(name, "a whole number"))?.to_string()
        }
        ParamType::Uint => {
            let u = match v {
                Value::Number(n) => n.as_u64(),
                Value::String(s) => s.trim().parse::<u64>().ok(),
                _ => None,
            };
            u.ok_or_else(|| param_error(name, "a whole number of at least 0"))?.to_string()
        }
        ParamType::Float => match v {
            Value::Number(n) => n.to_string(),
            Value::String(s) if s.trim().parse::<f64>().is_ok() => s.trim().to_string(),
            _ => return Err(param_error(name, "a number")),
        },
        ParamType::Bool => match v {
            Value::Bool(b) => b.to_string(),
            Value::String(s) if s == "true" || s == "false" => s.clone(),
            _ => return Err(param_error(name, "true or false")),
        },
        ParamType::String => scalar_text(v).ok_or_else(|| param_error(name, "text"))?,
        ParamType::Datetime => match v {
            Value::Number(n) => {
                let ms = n.as_i64().ok_or_else(|| param_error(name, "a time"))?;
                let t = chrono::DateTime::from_timestamp_millis(ms).ok_or_else(|| param_error(name, "a time"))?;
                t.format("%Y-%m-%d %H:%M:%S").to_string()
            }
            Value::String(s) if chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").is_ok() => s.clone(),
            _ => return Err(param_error(name, "a time (YYYY-MM-DD HH:MM:SS or Unix milliseconds)")),
        },
        ParamType::Vertex(Some(_)) => scalar_text(v).ok_or_else(|| param_error(name, "a vertex id"))?,
        ParamType::Vertex(None) => {
            let (Some(t), Some(id)) = (v.get("type").and_then(Value::as_str), v.get("id").and_then(scalar_text)) else {
                return Err(param_error(name, "a vertex as {\"type\": ..., \"id\": ...}"));
            };
            out.push((key.to_string(), id));
            out.push((format!("{key}.type"), t.to_string()));
            return Ok(());
        }
        ParamType::Many(inner) => {
            let items: Vec<&Value> = match v {
                Value::Array(a) => a.iter().collect(),
                other => vec![other],
            };
            for (i, item) in items.into_iter().enumerate() {
                let key =
                    if matches!(**inner, ParamType::Vertex(None)) { format!("{key}[{i}]") } else { key.to_string() };
                typed_pairs(name, &key, inner, item, out)?;
            }
            return Ok(());
        }
    };
    out.push((key.to_string(), text));
    Ok(())
}

/// Query pairs for the declared parameters (typed), or for every given value when the text and
/// so the types are unknown (an approved installed query).
fn query_pairs(
    declared: Option<&[gsql::Param]>,
    given: &Map<String, Value>,
    variables: &BTreeMap<String, Value>,
) -> Result<Vec<(String, String)>, SourceError> {
    let mut out = Vec::new();
    let value = |name: &str| given.get(name).or_else(|| variables.get(name));
    match declared {
        Some(params) => {
            if let Some(unknown) = given.keys().find(|k| !params.iter().any(|p| &p.name == *k)) {
                return Err(SourceError::rejected(
                    "tigergraph.param_unknown",
                    format!("the query has no parameter {unknown}"),
                )
                .with("name", unknown));
            }
            for p in params {
                if let Some(v) = value(&p.name) {
                    typed_pairs(&p.name, &p.name, &p.ty, v, &mut out)?;
                }
            }
        }
        None => {
            for (name, v) in given {
                if !gsql_name(name) {
                    return Err(param_error(name, "named with letters, digits and _"));
                }
                let ty = match v {
                    Value::Array(_) => ParamType::Many(Box::new(ParamType::String)),
                    Value::Object(_) => ParamType::Vertex(None),
                    _ => ParamType::String,
                };
                typed_pairs(name, name, &ty, v, &mut out)?;
            }
        }
    }
    Ok(out)
}

fn gsql_name(s: &str) -> bool {
    is_name(s)
}

// ---- results ----

fn tg_value(v: &Value) -> Value {
    match v {
        Value::Number(n) => match (n.as_i64(), n.as_u64(), n.as_f64()) {
            (Some(i), _, _) => int_value(i),
            (None, Some(u), _) => crate::shapes::typed("int64", u.to_string()),
            (_, _, Some(f)) => float_value(f),
            _ => Value::Null,
        },
        Value::Array(a) => Value::Array(a.iter().map(tg_value).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, v)| (k.clone(), tg_value(v))).collect()),
        other => other.clone(),
    }
}

fn is_vertex(v: &Value) -> bool {
    v.get("v_id").is_some() && v.get("v_type").is_some()
}

fn is_edge(v: &Value) -> bool {
    v.get("e_type").is_some() && v.get("from_id").is_some() && v.get("to_id").is_some()
}

fn is_graph(v: &Value) -> bool {
    is_vertex(v) || is_edge(v) || v.as_array().is_some_and(|a| a.iter().any(is_graph))
}

fn id_text(v: Option<&Value>) -> String {
    v.and_then(scalar_text).unwrap_or_default()
}

/// The composite node id: the vertex type and its primary id.
fn node_id(ty: &str, id: &str) -> String {
    format!("{ty}:{id}")
}

fn attributes(v: &Value) -> BTreeMap<String, Value> {
    v.get("attributes")
        .and_then(Value::as_object)
        .map(|m| m.iter().map(|(k, v)| (k.clone(), tg_value(v))).collect())
        .unwrap_or_default()
}

/// Builds a graph or a frame from the `results` of a query.
struct TgResult {
    graph: GraphBuilder,
    /// Edge ids per derived base, with the attributes of each, so parallel edges (discriminators)
    /// get distinct ids and the same edge printed twice keeps one.
    edge_ids: HashMap<String, Vec<BTreeMap<String, Value>>>,
}

impl TgResult {
    fn add(&mut self, v: &Value) -> bool {
        if is_vertex(v) {
            let ty = v["v_type"].as_str().unwrap_or("").to_string();
            let node = Node { id: node_id(&ty, &id_text(v.get("v_id"))), labels: vec![ty], properties: attributes(v) };
            return self.graph.add_node(node);
        }
        if is_edge(v) {
            let from_type = v.get("from_type").and_then(Value::as_str).unwrap_or("").to_string();
            let to_type = v.get("to_type").and_then(Value::as_str).unwrap_or("").to_string();
            let from = node_id(&from_type, &id_text(v.get("from_id")));
            let to = node_id(&to_type, &id_text(v.get("to_id")));
            let ty = v["e_type"].as_str().unwrap_or("").to_string();
            let directed = v.get("directed").and_then(Value::as_bool).unwrap_or(true);
            let props = attributes(v);
            // An undirected edge is the same edge from either end.
            let (a, b) = if directed || from <= to { (&from, &to) } else { (&to, &from) };
            let sep = if directed { "->" } else { "--" };
            let base = format!("{ty}:{a}{sep}{b}");
            let seen = self.edge_ids.entry(base.clone()).or_default();
            let n = match seen.iter().position(|p| *p == props) {
                Some(n) => n,
                None => {
                    seen.push(props.clone());
                    seen.len() - 1
                }
            };
            let id = if n == 0 { base } else { format!("{base}#{}", n + 1) };
            let edge = Edge { id, edge_type: ty, from, to, properties: props };
            return self.graph.add_edge(edge, &[from_type], &[to_type]);
        }
        match v {
            Value::Array(a) => a.iter().all(|i| !is_graph(i) || self.add(i)),
            _ => true,
        }
    }
}

/// The printed values: one `(key, value)` per key of every object in `results`, in order.
fn printed(results: &Value) -> Vec<(String, &Value)> {
    let mut out = Vec::new();
    for item in results.as_array().map(Vec::as_slice).unwrap_or_default() {
        if let Some(m) = item.as_object() {
            for (k, v) in m {
                out.push((k.clone(), v));
            }
        }
    }
    out
}

fn to_result(results: &Value, req: &SourceQuery, settings: &Value, executed: String) -> QueryResult {
    let values = printed(results);
    if values.iter().any(|(_, v)| is_graph(v)) {
        let limits = GraphLimits::from_settings(settings, req.limits.max_rows, req.limits.budget.clone());
        let mut r = TgResult { graph: GraphBuilder::new(limits), edge_ids: HashMap::new() };
        let mut omitted = Vec::new();
        for (k, v) in &values {
            if is_graph(v) {
                if !r.add(v) {
                    break;
                }
            } else if !omitted.contains(k) {
                omitted.push(k.clone());
            }
        }
        if !omitted.is_empty() {
            let list = omitted.join(", ");
            r.graph.notice(
                NoticeSeverity::Info,
                Detail::new(
                    "graph.columns_omitted",
                    format!("{list} hold no vertices or edges and are not part of the graph; print them in another query for a table"),
                )
                .with("columns", list),
            );
        }
        return QueryResult::Graph { graph: r.graph.finish() };
    }
    // One printed list of objects (tuples, `PRINT x[x.a, x.b]` of non-vertices): one row each.
    // Otherwise one row with every printed value.
    let rows: Vec<Map<String, Value>> = match values.as_slice() {
        [(_, Value::Array(items))] if items.iter().all(Value::is_object) => {
            items.iter().filter_map(|i| i.as_object().cloned()).collect()
        }
        _ => {
            let mut row = Map::new();
            for (k, v) in &values {
                row.insert(k.clone(), (*v).clone());
            }
            vec![row]
        }
    };
    let mut names: Vec<String> = Vec::new();
    for r in &rows {
        for k in r.keys() {
            if !names.contains(k) {
                names.push(k.clone());
            }
        }
    }
    let types: Vec<FieldType> = names.iter().map(|n| column_type(rows.iter().filter_map(|r| r.get(n)))).collect();
    let columns = names.iter().zip(&types).map(|(n, t)| Column::new(n.clone(), Some(*t))).collect();
    let mut frame = FrameBuilder::new(columns, req.limits.max_rows, req.limits.budget.clone());
    frame.executed_query(executed);
    for r in &rows {
        let row = names
            .iter()
            .zip(&types)
            .map(|(n, t)| match (t, r.get(n)) {
                (_, None | Some(Value::Null)) => Value::Null,
                (FieldType::Int64, Some(v)) => json!(v.to_string()),
                (FieldType::Json, Some(v)) => tg_value(v),
                (_, Some(v)) => v.clone(),
            })
            .collect();
        if !frame.push_row(row) {
            break;
        }
    }
    QueryResult::Frame { frame: frame.finish() }
}

fn column_type<'a>(values: impl Iterator<Item = &'a Value>) -> FieldType {
    let mut seen: Option<FieldType> = None;
    for v in values {
        let t = match v {
            Value::Null => continue,
            Value::Bool(_) => FieldType::Bool,
            Value::Number(n) if n.is_i64() || n.is_u64() => FieldType::Int64,
            Value::Number(_) => FieldType::Number,
            Value::String(_) => FieldType::String,
            _ => FieldType::Json,
        };
        seen = Some(match (seen, t) {
            (None, t) => t,
            (Some(a), b) if a == b => a,
            (Some(FieldType::Int64 | FieldType::Number), FieldType::Int64 | FieldType::Number) => FieldType::Number,
            _ => FieldType::Json,
        });
    }
    seen.unwrap_or(FieldType::String)
}

#[async_trait::async_trait]
impl DataSourcePlugin for TigerGraph {
    fn kind(&self) -> &'static str {
        "tigergraph"
    }

    fn shapes(&self) -> &'static [Shape] {
        &[Shape::Graph, Shape::Frame]
    }

    fn capabilities(&self) -> &'static [super::Capability] {
        &[super::Capability::Pushdown]
    }

    fn pushdown(&self, query: &Value, step: &crate::analysis::StepKind, _max_rows: usize) -> Option<Value> {
        pushdown::query(query, step)
    }

    fn algorithm_library(&self) -> Option<Library> {
        Some(Library::TigerGraph)
    }

    /// Runs an algorithm step in Kalzit's installed variant of a library query (`algorithms.rs`):
    /// only on 4.x, only when the variant is installed with the expected parameters and passes the
    /// rules of every installed query, with the parameters as JSON in the body.
    async fn run_algorithm(
        &self,
        conn: &Connection,
        job: &Job,
        timeout: Duration,
    ) -> Result<Vec<Vec<Vec<Value>>>, SourceError> {
        if job.library != Library::TigerGraph {
            return Err(SourceError::rejected("algorithm.no_library", "the job is for another library"));
        }
        let name = job.runs.first().cloned().unwrap_or_default();
        if algorithms::signature(&name).is_none() || job.runs.len() != 1 {
            return Err(algorithms::not_installed(&name, "no such Kalzit query"));
        }
        let c = client(conn).await?;
        if c.api == Api::V3 {
            return Err(algorithms::not_verified(&name, "TigerGraph 3.x does not describe its installed queries"));
        }
        match c.query_names().await {
            Some(names) if !names.contains(&name) => {
                return Err(algorithms::not_installed(&name, "the graph has no query of this name"));
            }
            None => return Err(algorithms::not_verified(&name, "the graph's queries cannot be listed")),
            Some(_) => {}
        }
        // A query Kalzit installed itself: the installed text, read with the install access (the
        // query access may not read texts), must have the checksum Kalzit stored at the install,
        // and that must be the current version's. Admin-installed ones are checked as before.
        // While Kalzit installs, updates or removes the queries of this source, none of them runs.
        let lock = super::tigergraph_lock(conn.datasource_id());
        let _held = match lock.try_read() {
            Ok(held) => held,
            Err(_) => {
                return Err(SourceError::rejected(
                    crate::analysis::algo::library::reason::BUSY,
                    "Kalzit is installing or removing the algorithm queries of this source",
                ));
            }
        };
        let stored: Option<String> = if c.install.is_some() {
            sqlx::query_scalar(
                "SELECT checksum FROM tigergraph_installed_queries WHERE datasource_id = $1 AND name = $2",
            )
            .bind(conn.datasource_id())
            .bind(&name)
            .fetch_optional(conn.own_database().pool())
            .await
            .map_err(|e| SourceError::failed("internal", format!("internal: {e}")))?
        } else {
            None
        };
        // With the install access, only Kalzit's exact current text runs: one Kalzit installed
        // against the checksum it stored, any other (someone else's) against the shipped one.
        let recorded = stored.is_some();
        let expected = match (c.install.is_some(), stored) {
            (true, Some(sum)) => Some(sum),
            (true, None) => Some(
                algorithms::shipped(&c.graph)
                    .into_iter()
                    .find(|(n, _)| *n == name)
                    .map(|(_, t)| algorithms::checksum(&t, &c.graph))
                    .unwrap_or_default(),
            ),
            (false, _) => None,
        };
        let declared = if let Some(stored) = expected {
            let shipped = algorithms::shipped(&c.graph).into_iter().find(|(n, _)| *n == name).map(|(_, t)| t);
            let shipped = shipped.ok_or_else(|| algorithms::not_installed(&name, "no such Kalzit query"))?;
            if stored != algorithms::checksum(&shipped, &c.graph) {
                return Err(algorithms::not_verified(
                    &name,
                    format!(
                        "an older version is installed; an administrator confirms the update to version {}",
                        algorithms::VERSION
                    ),
                ));
            }
            if !c.verified_recently(&name) {
                let text =
                    c.installed_text(&name).await.map_err(|e| algorithms::not_verified(&name, e.detail().message))?;
                match text {
                    None => return Err(algorithms::not_installed(&name, "the graph has no query of this name")),
                    Some(t) if algorithms::checksum(&t, &c.graph) == stored => c.mark_verified(&name),
                    Some(_) if recorded => return Err(algorithms::changed(&name)),
                    Some(_) => {
                        return Err(algorithms::not_verified(
                            &name,
                            "it is not Kalzit's text and Kalzit did not install it",
                        ));
                    }
                }
            }
            // TigerGraph's own mark stays a second check.
            if c.query_info(&name).await.and_then(|i| i.updates) != Some(false) {
                return Err(algorithms::not_verified(&name, "TigerGraph does not say that it does not change data"));
            }
            gsql::check_with(&shipped, Form::Installed, Some(&[])).map_err(SourceError::Rejected)?.params
        } else {
            match c.installed_params(&name).await {
                Ok(Some(params)) => params,
                Ok(None) => return Err(algorithms::not_verified(&name, "its parameters are unknown")),
                Err(e) => return Err(algorithms::not_verified(&name, e.detail().message)),
            }
        };
        algorithms::matches(&name, &declared)?;
        let url = c
            .restpp
            .join(&format!("query/{}/{name}", c.graph))
            .map_err(|e| SourceError::failed("internal", e.to_string()))?;
        let body = algorithms::body(job).to_string().into_bytes();
        let headers = [("gsql-timeout", timeout.as_millis().to_string())];
        let mut renew = false;
        let (status, bytes) = loop {
            let token = c.token(renew).await?;
            let had_token = token.is_some();
            let auth = token
                .and_then(|t| http_source::header_value(&format!("Bearer {t}"), "tigergraph.credentials_invalid").ok());
            let sent = Some((body.clone(), "application/json"));
            let (s, b) = c.call(Method::POST, url.clone(), auth, sent, &headers, MAX_SMALL_RESPONSE, None).await?;
            if token_refused(s, &b) && !renew && had_token {
                renew = true;
                continue;
            }
            break (s, b);
        };
        let parsed = c.parse(status, &bytes)?;
        let answer = c.ok_or_error(Answer { status, body: parsed }).map_err(|e| {
            // A run TigerGraph stopped at its time limit is remembered like a slow library.
            let d = e.detail();
            if d.message.to_ascii_lowercase().contains("timeout") || status == StatusCode::GATEWAY_TIMEOUT {
                SourceError::failed("algorithm.timeout", d.message)
            } else {
                e
            }
        })?;
        algorithms::answers(job, answer.get("results").unwrap_or(&Value::Null))
    }

    fn check_settings(&self, settings: &Value) -> Result<(), FieldError> {
        let s = Settings::deserialize(settings)
            .map_err(|e| FieldError::new("settings", "settings.invalid", e.to_string()).with("detail", e))?;
        parse_url(&s.url).map_err(|d| FieldError { field: "url", detail: d.with("field", "url") })?;
        if let Some(u) = s.restpp_url.as_deref().filter(|u| !u.trim().is_empty()) {
            parse_url(u).map_err(|d| FieldError { field: "restppUrl", detail: d.with("field", "restppUrl") })?;
        }
        if !is_name(&s.graph) {
            return Err(FieldError::new(
                "graph",
                "settings.name_invalid",
                "the graph name has letters, digits and _ only",
            ));
        }
        let user_ok = !s.user.is_empty()
            && s.user.len() <= 128
            && s.user.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'@'));
        if !user_ok {
            return Err(FieldError::new(
                "user",
                "settings.name_invalid",
                "the user name has letters, digits and _ - . @ only",
            ));
        }
        if let Some(install) = s.install_user.as_deref().filter(|u| !u.is_empty()) {
            let ok = install.len() <= 128
                && install.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'@'));
            if !ok {
                return Err(FieldError::new(
                    "installUser",
                    "settings.name_invalid",
                    "the user name has letters, digits and _ - . @ only",
                ));
            }
            // The query login stays a reader; installing needs a login of its own.
            if install == s.user {
                return Err(FieldError::new(
                    "installUser",
                    "settings.install_user_same",
                    "the install access must be another user than the one that runs queries",
                ));
            }
        }
        if let Some(bad) = approved_list(s.approved_queries.as_deref()).into_iter().find(|q| !is_name(q)) {
            return Err(FieldError::new(
                "approvedQueries",
                "settings.name_invalid",
                format!("{bad} is not a query name (letters, digits and _)"),
            ));
        }
        super::check_pem("caCert", s.ca_cert.as_deref())?;
        for (field, value) in [("maxNodes", s.max_nodes), ("maxEdges", s.max_edges)] {
            if value == Some(0) {
                return Err(FieldError::new(field, "settings.out_of_range", format!("{field} must be at least 1"))
                    .with("min", 1));
            }
        }
        Ok(())
    }

    async fn health(&self, conn: &Connection) -> Health {
        let check = async {
            let c = client(conn).await?;
            // The cached client checked the user when it was built; Test connection checks again.
            c.check_reader().await?;
            let token = c.token(false).await?;
            let mut url = c.restpp.join("version").map_err(|e| SourceError::failed("internal", e.to_string()))?;
            url.set_query(None);
            let auth = token
                .and_then(|t| http_source::header_value(&format!("Bearer {t}"), "tigergraph.credentials_invalid").ok());
            let (status, bytes) = c.call(Method::GET, url, auth, None, &[], MAX_SMALL_RESPONSE, None).await?;
            let text = String::from_utf8_lossy(&bytes).to_string();
            let message = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v.get("message").and_then(Value::as_str).map(String::from))
                .unwrap_or(text);
            let version = status.is_success().then(|| version_from(&message)).flatten();
            let fallback = match c.api {
                Api::V4 => "4",
                Api::V3 => "3",
            };
            // The same request without a token: REST++ with authentication refuses it (403 in
            // 4.2). When it answers, anyone who reaches REST++ can run every installed query,
            // writing ones too, and the reader user protects nothing there.
            let open = c.rest_answers_without_token().await;
            Ok::<_, SourceError>((version.unwrap_or_else(|| fallback.to_string()), edition_from(&message), open))
        };
        match check.await {
            Ok((version, edition, open)) => {
                let mut h = Health::connected("TigerGraph", &version, false);
                if let Some(e) = edition {
                    h.detail = h.detail.with("edition", e);
                }
                if open {
                    h = h.with_warning(Detail::new(
                        "tigergraph.auth_disabled",
                        "REST++ answers without a token, so anyone who reaches it can run every installed query, \
                         also ones that write; turn on REST++ authentication (gadmin config set \
                         RESTPP.Factory.EnableAuth true, gadmin config apply -y, gadmin restart restpp -y)",
                    ));
                }
                h
            }
            Err(e) => Health::failed(&e),
        }
    }

    async fn schema(&self, conn: &Connection) -> Result<SourceSchema, SourceError> {
        let c = client(conn).await?;
        let body = c.schema_json().await?;
        let results = &body;
        let parsed = Arc::new(schema::parse(results));
        *c.schema.lock_or_recover() = Some((Instant::now(), parsed.clone()));
        let names = |key: &str| -> Vec<String> {
            results
                .get(key)
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|t| t.get("Name").and_then(Value::as_str).map(String::from))
                        .take(MAX_SCHEMA_NAMES)
                        .collect()
                })
                .unwrap_or_default()
        };
        let mut keys: Vec<String> = ["VertexTypes", "EdgeTypes"]
            .iter()
            .flat_map(|k| results.get(*k).and_then(Value::as_array).cloned().unwrap_or_default())
            .flat_map(|t| t.get("Attributes").and_then(Value::as_array).cloned().unwrap_or_default())
            .filter_map(|a| a.get("AttributeName").and_then(Value::as_str).map(String::from))
            .collect();
        keys.sort();
        keys.dedup();
        keys.truncate(MAX_SCHEMA_NAMES);
        let infos = match c.api {
            Api::V4 => c.list_queries().await.unwrap_or_default(),
            Api::V3 => Vec::new(),
        };
        let query_params: BTreeMap<String, Vec<QueryParam>> = infos
            .iter()
            .filter_map(|q| {
                let params = q.params.as_ref()?;
                let list = params.iter().map(|p| QueryParam { name: p.name.clone(), ty: type_label(&p.ty) }).collect();
                Some((q.name.clone(), list))
            })
            .collect();
        let mut queries: Vec<String> = infos.into_iter().map(|q| q.name).collect();
        for approved in &c.approved {
            if !queries.contains(approved) {
                queries.push(approved.clone());
            }
        }
        queries.sort();
        Ok(SourceSchema::Graph {
            labels: names("VertexTypes"),
            edge_types: names("EdgeTypes"),
            property_keys: keys,
            queries,
            query_params,
            gsql: Some(Box::new(schema::completion(&parsed))),
        })
    }

    /// The catalog as a graph (`graph_schema::from_tigergraph`); TigerGraph keeps no counts there.
    async fn graph_schema(&self, conn: &Connection) -> Result<super::graph_schema::GraphSourceSchema, SourceError> {
        let c = client(conn).await?;
        let a = match c.api {
            Api::V4 => c.gsql_json(Method::GET, &format!("gsql/v1/schema/graphs/{}", c.graph), &[]).await?,
            Api::V3 => c.gsql_json(Method::GET, "gsqlserver/gsql/schema", &[("graph", &c.graph)]).await?,
        };
        let body = c.ok_or_error(a)?;
        let now =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        Ok(super::graph_schema::from_tigergraph(body.get("results").unwrap_or(&body), now))
    }

    async fn query(&self, conn: &Connection, req: SourceQuery) -> Result<QueryResult, SourceError> {
        let mut q: TgQuery = req.parse()?;
        let c = client(conn).await?;
        // A pattern becomes an interpreted query whose values are its typed parameters.
        let mut from_pattern = None;
        if let Some(pattern) = q.pattern.take() {
            if q.gsql.is_some()
                || q.installed.is_some()
                || q.explore.is_some()
                || q.kalzit_step.is_some()
                || !q.params.is_empty()
            {
                return Err(SourceError::rejected("query.invalid_form", "a pattern stands alone in the query")
                    .with("detail", "pattern"));
            }
            let dialect = super::pattern::Dialect::TigerGraph;
            // The tuple that keeps at most `limit` matches needs the installed query names.
            let names = c.query_names().await;
            let mut limits = req.limits.pattern;
            limits.gsql_tuples = names.is_some_and(|n| !n.iter().any(|q| q.eq_ignore_ascii_case("kz_match")));
            let compiled = super::pattern::compile(&pattern, dialect, Some(&c.graph), &req.variables, &limits)
                .map_err(SourceError::Rejected)?;
            q.gsql = Some(compiled.text.clone());
            q.params = compiled.parameters.clone().into_iter().collect();
            from_pattern = Some((pattern, compiled));
        }
        // The raw answer of a stream may hold a graph past the request's own budget
        // (`read_limits`); a table made from it keeps the row limit and its own budget.
        let (_, raw_budget) = super::graph::read_limits(&req.limits);
        let max_bytes = raw_budget.remaining();
        let timeout_ms = req.limits.timeout.as_millis().to_string();
        let mut charge = raw_budget.charge();
        // An explorer form becomes an interpreted query made from the schema; it runs as one.
        let mut generated = None;
        let (gsql_text, installed, params) = match (q.gsql, q.installed, q.explore) {
            (None, None, Some(x)) if q.params.is_empty() && q.kalzit_step.is_none() => {
                let schema = c.graph_schema().await?;
                let mut g = explore::generate(&x, &schema, &c.graph).map_err(SourceError::Rejected)?;
                let text = std::mem::take(&mut g.text);
                let params = std::mem::take(&mut g.params);
                generated = Some(g);
                (Some(text), None, params)
            }
            (gsql, installed, None) => (gsql, installed, q.params),
            _ => (None, None, Map::new()),
        };
        let step = q.kalzit_step.filter(|_| gsql_text.is_some());
        let (status, bytes, executed) = match (gsql_text, installed) {
            (Some(text), None) => {
                let names = c.query_names().await;
                let checked =
                    gsql::check_with(&text, Form::Interpret, names.as_deref()).map_err(SourceError::Rejected)?;
                if let Some(g) = checked.graph.as_deref().filter(|g| !g.eq_ignore_ascii_case(&c.graph)) {
                    return Err(SourceError::Rejected(other_graph(g)));
                }
                let pairs = query_pairs(Some(&checked.params), &params, &req.variables)?;
                let mut url = match c.api {
                    Api::V4 => c.gsql.join("gsql/v1/queries/interpret"),
                    Api::V3 => c.gsql.join("gsqlserver/interpreted_query"),
                }
                .map_err(|e| SourceError::failed("internal", e.to_string()))?;
                let mut all = Vec::with_capacity(pairs.len() + 1);
                if c.api == Api::V4 {
                    all.push(("graph".to_string(), c.graph.clone()));
                }
                all.extend(pairs);
                set_query(&mut url, &all);
                let body = Some((text.clone().into_bytes(), "text/plain"));
                let headers = [("gsql-timeout", timeout_ms.clone())];
                let (s, b) =
                    c.call(Method::POST, url, c.basic.clone(), body, &headers, max_bytes, Some(&mut charge)).await?;
                (s, b, text)
            }
            (None, Some(name)) => {
                if !is_name(&name) {
                    return Err(SourceError::rejected("tigergraph.query_name", format!("{name} is not a query name"))
                        .with("name", &name));
                }
                let declared = c.installed_params(&name).await?;
                let pairs = query_pairs(declared.as_deref(), &params, &req.variables)?;
                let mut url = c
                    .restpp
                    .join(&format!("query/{}/{name}", c.graph))
                    .map_err(|e| SourceError::failed("internal", e.to_string()))?;
                set_query(&mut url, &pairs);
                let headers = [("gsql-timeout", timeout_ms.clone()), ("response-limit", max_bytes.max(1).to_string())];
                let mut renew = false;
                loop {
                    let token = c.token(renew).await?;
                    let had_token = token.is_some();
                    let auth = token.and_then(|t| {
                        http_source::header_value(&format!("Bearer {t}"), "tigergraph.credentials_invalid").ok()
                    });
                    let (s, b) =
                        c.call(Method::GET, url.clone(), auth, None, &headers, max_bytes, Some(&mut charge)).await?;
                    // An expired or revoked token: fetch a new one once. 4.2 answers a token it
                    // does not accept with 403 and the code REST-10016 (the nightly job checks it).
                    if token_refused(s, &b) && !renew && had_token {
                        renew = true;
                        continue;
                    }
                    break (s, b, format!("{} {}", name, url.query().unwrap_or("")));
                }
            }
            _ => {
                return Err(SourceError::rejected(
                    "query.invalid_form",
                    "the query needs either gsql (an interpreted query), installed (a query name) or explore \
                     (an explorer step)",
                )
                .with("detail", "either gsql, installed or explore"));
            }
        };
        let body = c.parse(status, &bytes)?;
        drop(bytes);
        let mut body = c.ok_or_error(Answer { status, body })?;
        let mut results = body.get_mut("results").map(Value::take).unwrap_or(Value::Array(Vec::new()));
        drop(body);
        if let Some(g) = &generated {
            explore::tidy(&mut results, &g.reverse);
        }
        if step.as_deref() == Some(pushdown::COUNT_LABELS) {
            return pushdown::counts(&results).ok_or_else(|| {
                SourceError::failed("steps.pushdown_shape", "TigerGraph answered the graph step without its counts")
            });
        }
        // A pattern prints how many matches it kept; that is no part of the result.
        let found = from_pattern.as_ref().and_then(|_| super::pattern::take_found(&mut results));
        let mut result = to_result(&results, &req, conn.settings(), executed);
        if let (Some(g), QueryResult::Graph { graph }) = (&generated, &mut result) {
            for n in &g.notices {
                graph.notices.get_or_insert_with(Vec::new).push(n.clone().notice(NoticeSeverity::Info));
            }
            // Vertices asked for by id that did not come back, unless a limit cut the answer.
            if !g.asked.is_empty() && graph.truncated.is_none() {
                let found: Vec<String> = graph.nodes.iter().map(|n| n.id.clone()).collect();
                if let Some(d) = explore::missing(&g.asked, &found) {
                    graph.notices.get_or_insert_with(Vec::new).push(d.notice(NoticeSeverity::Info));
                }
            }
        }
        // The raw answer is gone; only the result's own charge remains.
        drop(charge);
        if let Some((pattern, compiled)) = &from_pattern {
            super::pattern::annotate(&mut result, pattern, compiled, found);
        }
        Ok(result)
    }
}

// ---- Kalzit's algorithm queries, installed with the install access ----

/// Which of Kalzit's algorithm queries the graph has, and the GSQL an install or removal runs.
/// `recorded` names the queries Kalzit installed on this source itself (Kalzit's own database).
/// `view.installer` false (a reader of the source): no call with the install access, no scripts;
/// installed queries show as `present`. `view.replace_changed`: the install script also replaces
/// queries changed in the database (and says so in its first line); without it they block it.
pub async fn algorithms_status(
    conn: &Connection,
    recorded: &[String],
    view: AlgorithmsView,
) -> Result<crate::shapes::TigerGraphAlgorithms, SourceError> {
    use crate::shapes::{TigerGraphAlgorithm, TigerGraphAlgorithmState as St, TigerGraphAlgorithms};
    let c = client(conn).await?;
    let names = c.query_names().await.unwrap_or_default();
    let configured = c.install_login().is_ok();
    let login = configured && view.installer;
    if login {
        // An install access that may do too much is refused before anything else.
        c.checked_install(false).await?;
    }
    let mut queries = Vec::new();
    for (name, text) in algorithms::shipped(&c.graph) {
        let state = if !names.iter().any(|n| n == name) {
            St::Missing
        } else if login {
            let installed = c.installed_text(name).await?;
            algorithms::state_of(name, &c.graph, installed.as_deref(), recorded.iter().any(|r| r == name))
        } else {
            St::Present
        };
        queries.push(TigerGraphAlgorithm { name: name.to_string(), state, gsql: text });
    }
    let named = |states: &[St]| -> Vec<&str> {
        queries.iter().filter(|q| states.contains(&q.state)).map(|q| q.name.as_str()).collect()
    };
    // Nothing is installed while a query of the same name is someone else's, nor, without the
    // explicit choice to replace them, while one Kalzit installed was changed in the database.
    let changed = named(&[St::Changed]);
    let blocked = !named(&[St::Foreign]).is_empty() || (!changed.is_empty() && !view.replace_changed);
    let install = (login && !blocked)
        .then(|| {
            let replace = named(&[St::Older, St::Changed]);
            algorithms::install_script(&c.graph, &replace, &named(&[St::Missing]), &changed)
        })
        .flatten();
    let ours: Vec<&str> =
        named(&[St::Current, St::Older, St::Changed]).into_iter().filter(|n| recorded.iter().any(|r| r == n)).collect();
    let remove = if login { algorithms::remove_script(&c.graph, &ours) } else { None };
    Ok(TigerGraphAlgorithms {
        install_credential: configured,
        replace_changed: view.replace_changed && !changed.is_empty(),
        version: algorithms::VERSION,
        install_checksum: install.as_deref().map(algorithms::script_checksum),
        install,
        remove_checksum: remove.as_deref().map(algorithms::script_checksum),
        remove,
        queries,
    })
}

/// Who looks at the algorithm queries, and what an install would replace (`algorithms_status`).
#[derive(Clone, Copy, Debug, Default)]
pub struct AlgorithmsView {
    /// May install and remove (the admin level of the source): the install access is used.
    pub installer: bool,
    /// Replace queries Kalzit installed that were changed in the database.
    pub replace_changed: bool,
}

/// Installs Kalzit's algorithm queries with the install access and answers the state after it with
/// the checksum of each query it installed. `confirmed` must be exactly the script
/// `algorithms_status` answers now (what the person saw); afterwards every query must be on the
/// graph byte for byte as shipped.
pub async fn install_algorithms(
    conn: &Connection,
    recorded: &[String],
    confirmed: &str,
    replace_changed: bool,
) -> Result<(crate::shapes::TigerGraphAlgorithms, Vec<(String, String)>), SourceError> {
    use crate::shapes::TigerGraphAlgorithmState as St;
    let view = AlgorithmsView { installer: true, replace_changed };
    let before = algorithms_status(conn, recorded, view).await?;
    if !before.install_credential {
        return Err(client_error_no_login());
    }
    if let Some(foreign) = before.queries.iter().find(|q| q.state == St::Foreign) {
        return Err(SourceError::rejected(
            "tigergraph.install_name_taken",
            format!("the graph has a query {} that Kalzit did not install; nothing was installed", foreign.name),
        )
        .with("name", &foreign.name));
    }
    if !replace_changed && let Some(changed) = before.queries.iter().find(|q| q.state == St::Changed) {
        return Err(SourceError::rejected(
            "tigergraph.install_changed_query",
            format!(
                "{} was changed in the database since Kalzit installed it; confirm replacing it to install",
                changed.name
            ),
        )
        .with("name", &changed.name));
    }
    let Some(script) = before.install.clone() else { return Ok((before, Vec::new())) };
    if !confirmed.eq_ignore_ascii_case(&algorithms::script_checksum(&script)) {
        return Err(script_changed());
    }
    let c = client(conn).await?;
    let output = c.install_command(&script).await?;
    let changed: Vec<String> =
        before.queries.iter().filter(|q| q.state != St::Current).map(|q| q.name.clone()).collect();
    let mut now_recorded = recorded.to_vec();
    now_recorded.extend(changed.iter().cloned());
    let after = algorithms_status(conn, &now_recorded, view).await?;
    if after.queries.iter().any(|q| q.state != St::Current) {
        let tail: String = output.chars().rev().take(2000).collect::<Vec<_>>().into_iter().rev().collect();
        return Err(SourceError::failed(
            "tigergraph.install_failed",
            format!("TigerGraph did not install every query as shipped: {}", tail.trim()),
        )
        .with("detail", tail.trim()));
    }
    let installed = after
        .queries
        .iter()
        .filter(|q| changed.contains(&q.name))
        .map(|q| (q.name.clone(), algorithms::checksum(&q.gsql, &c.graph)))
        .collect();
    Ok((after, installed))
}

/// Removes the algorithm queries Kalzit installed itself (`recorded`) with the install access, never
/// another query; answers the state after it and the names removed.
pub async fn remove_algorithms(
    conn: &Connection,
    recorded: &[String],
    confirmed: &str,
) -> Result<(crate::shapes::TigerGraphAlgorithms, Vec<String>), SourceError> {
    use crate::shapes::TigerGraphAlgorithmState as St;
    let before = algorithms_status(conn, recorded, AlgorithmsView { installer: true, replace_changed: false }).await?;
    if !before.install_credential {
        return Err(client_error_no_login());
    }
    let Some(script) = before.remove.clone() else { return Ok((before, Vec::new())) };
    if !confirmed.eq_ignore_ascii_case(&algorithms::script_checksum(&script)) {
        return Err(script_changed());
    }
    let c = client(conn).await?;
    c.install_command(&script).await?;
    let after = algorithms_status(conn, recorded, AlgorithmsView { installer: true, replace_changed: false }).await?;
    let removed = after.queries.iter().filter(|q| q.state == St::Missing).map(|q| q.name.clone()).collect();
    Ok((after, removed))
}

fn script_changed() -> SourceError {
    SourceError::rejected(
        "tigergraph.install_script_changed",
        "the confirmed GSQL is not the one Kalzit would run now; read it again and confirm that",
    )
}

fn client_error_no_login() -> SourceError {
    SourceError::rejected(
        "tigergraph.install_credential_missing",
        "the data source has no install access (installUser and installPassword), or runs TigerGraph 3.x",
    )
}

/// An installed query as `GET /gsql/v1/queries/info` describes it.
#[derive(Clone, Debug, PartialEq)]
struct QueryInfo {
    name: String,
    /// `graphUpdate`: whether the query changes data.
    updates: Option<bool>,
    /// The declared parameters in their order, `None` when the info has none to read.
    params: Option<Vec<gsql::Param>>,
}

/// The queries in the `results` of `GET /gsql/v1/queries/info` (4.2): one object per query with
/// `name`, `graphUpdate` and `endpoint.query.<graph>.<name>."GET/POST".parameters`.
fn query_infos(results: &Value, graph: &str) -> Vec<QueryInfo> {
    let items: Vec<&Value> = match results {
        Value::Array(a) => a.iter().collect(),
        other => vec![other],
    };
    let mut out: Vec<QueryInfo> = items
        .into_iter()
        .filter_map(|q| {
            let name = q.get("name").and_then(Value::as_str).filter(|n| is_name(n))?.to_string();
            let endpoint =
                q.get("endpoint").and_then(|e| e.get("query")).and_then(|e| e.get(graph)).and_then(|e| e.get(&name));
            let endpoint = endpoint.and_then(|e| e.get("GET/POST").or_else(|| e.as_object()?.values().next()));
            let updates =
                q.get("graphUpdate").or_else(|| endpoint.and_then(|e| e.get("graphUpdate"))).and_then(Value::as_bool);
            let params = endpoint.and_then(|e| e.get("parameters")).and_then(Value::as_object).map(info_params);
            Some(QueryInfo { name, updates, params })
        })
        .collect();
    out.truncate(MAX_SCHEMA_NAMES);
    out
}

/// The declared parameters from an info's `parameters`, in their `index` order. `query` (the
/// endpoint's own, without an index) and the `<v>.type` companion of an untyped vertex are left
/// out. A vertex is `is_id` with its `id_type` (`$<name>.type` when the type goes along), a list
/// has `max_count`.
fn info_params(params: &Map<String, Value>) -> Vec<gsql::Param> {
    let mut indexed: Vec<(u64, gsql::Param)> = params
        .iter()
        .filter_map(|(name, p)| {
            let index = p.get("index").and_then(Value::as_u64)?;
            if let Some(base) = name.strip_suffix(".type")
                && params.get(base).and_then(|b| b.get("id_type")).and_then(Value::as_str)
                    == Some(format!("${name}").as_str())
            {
                return None;
            }
            let is_id = p.get("is_id").is_some_and(|v| v == "true" || v == true);
            let ty = p.get("type").and_then(Value::as_str).unwrap_or("STRING").to_ascii_uppercase();
            let one = if is_id {
                match p.get("id_type").and_then(Value::as_str) {
                    Some(t) if !t.starts_with('$') && !t.is_empty() => ParamType::Vertex(Some(t.to_string())),
                    _ => ParamType::Vertex(None),
                }
            } else if ty.starts_with("UINT") {
                ParamType::Uint
            } else if ty.starts_with("INT") {
                ParamType::Int
            } else if ty == "FLOAT" || ty == "DOUBLE" {
                ParamType::Float
            } else if ty.starts_with("BOOL") {
                ParamType::Bool
            } else if ty == "DATETIME" {
                ParamType::Datetime
            } else {
                ParamType::String
            };
            let ty = if p.get("max_count").and_then(Value::as_u64).is_some_and(|m| m > 1) {
                ParamType::Many(Box::new(one))
            } else {
                one
            };
            Some((index, gsql::Param { name: name.clone(), ty }))
        })
        .collect();
    indexed.sort_by_key(|(i, _)| *i);
    indexed.into_iter().map(|(_, p)| p).collect()
}

/// A parameter type as GSQL writes it, for the query picker.
fn type_label(ty: &ParamType) -> String {
    match ty {
        ParamType::Int => "INT".into(),
        ParamType::Uint => "UINT".into(),
        ParamType::Float => "FLOAT".into(),
        ParamType::Bool => "BOOL".into(),
        ParamType::String => "STRING".into(),
        ParamType::Datetime => "DATETIME".into(),
        ParamType::Vertex(Some(t)) => format!("VERTEX<{t}>"),
        ParamType::Vertex(None) => "VERTEX".into(),
        ParamType::Many(inner) => format!("SET<{}>", type_label(inner)),
    }
}

fn query_names(v: &Value) -> Vec<String> {
    let mut out: Vec<String> = match v {
        Value::Array(a) => a
            .iter()
            .filter_map(|q| {
                q.as_str().map(String::from).or_else(|| q.get("name").and_then(Value::as_str).map(String::from))
            })
            .collect(),
        Value::Object(m) => m.keys().cloned().collect(),
        _ => Vec::new(),
    };
    out.retain(|n| is_name(n));
    out.truncate(MAX_SCHEMA_NAMES);
    out
}

/// "TigerGraph version: 4.1.0" or "release_3.10.1_..." to the version.
fn version_from(message: &str) -> Option<String> {
    for line in message.lines() {
        let l = line.to_ascii_lowercase();
        if let Some(at) = l.find("version:") {
            let v = line[at + 8..].trim();
            if v.starts_with(|c: char| c.is_ascii_digit()) {
                return Some(v.split_whitespace().next().unwrap_or(v).to_string());
            }
        }
        if let Some(at) = l.find("release_") {
            let v: String = line[at + 8..].chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

fn edition_from(message: &str) -> Option<String> {
    message.lines().find_map(|line| {
        let (label, value) = line.split_once(':')?;
        label.to_ascii_lowercase().contains("edition").then(|| value.trim().to_string()).filter(|v| !v.is_empty())
    })
}

#[cfg(test)]
mod tests;
