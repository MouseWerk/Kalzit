//! The Jira source against a fake Jira over HTTP that answers like Jira Cloud (REST v3, search
//! by `nextPageToken`) or Data Center (REST v2, search by `startAt`), from recorded shapes of
//! their answers. No real Jira is reached.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use serde_json::{Value, json};

use super::*;
use crate::datasources::Limits;
use crate::datasources::frame::ResponseBudget;
use crate::datasources::json_documents::test_connection;
use crate::datasources::targets::TargetPolicy;
use crate::shapes::TimeRange;

const EMAIL: &str = "kalzit-read@sunstone.example";
const TOKEN: &str = "cloud-token-0123456789";
const PAT: &str = "dc-pat-9876543210";
/// 2026-12-01 00:00 UTC to 2026-12-08 00:00 UTC.
const FROM: i64 = 1_796_083_200_000;
const TO: i64 = 1_796_688_000_000;

fn policy() -> TargetPolicy {
    TargetPolicy::new(&std::env::temp_dir().join("kalzit-none"), "sqlite::memory:", &[], &[])
}

fn req(query: Value, vars: Value) -> SourceQuery {
    SourceQuery {
        ref_id: "A".into(),
        query,
        range: TimeRange { from: FROM, to: TO },
        interval_ms: 60_000,
        max_data_points: None,
        variables: serde_json::from_value(vars).unwrap(),
        identifier_variables: None,
        limits: Limits {
            timeout: Duration::from_secs(10),
            max_rows: 10_000,
            budget: ResponseBudget::new(8 << 20),
            pattern: Default::default(),
        },
        cursor: None,
        filters: Vec::new(),
    }
}

#[derive(Clone, Debug)]
struct Seen {
    method: String,
    path: String,
    query: String,
    auth: Option<String>,
    body: Value,
}

#[derive(Clone, Copy, PartialEq)]
enum Flavor {
    Cloud,
    DataCenter,
}

#[derive(Clone)]
struct Fake {
    flavor: Flavor,
    seen: Arc<Mutex<Vec<Seen>>>,
    /// Issues the search finds, in order.
    issues: Arc<Vec<Value>>,
    /// The first this many requests answer 429.
    throttle: Arc<AtomicUsize>,
    /// Answer 401 with the CAPTCHA header.
    captcha: bool,
    /// The account may create issues.
    can_create: bool,
    /// Agile is not installed.
    no_software: bool,
    /// The largest search page the site answers (Data Center's `jira.search.views.default.max`).
    page_cap: usize,
    /// Search pages answered with an issue less than asked, by `startAt` (issues moved meanwhile).
    short_at: Arc<Mutex<Vec<usize>>>,
}

fn issue(n: usize) -> Value {
    let day = 1 + (n % 7);
    json!({
        "id": format!("{}", 10_000 + n),
        "key": format!("SHOP-{n}"),
        "fields": {
            "summary": format!("Issue {n}"),
            "status": { "name": if n.is_multiple_of(2) { "Offen" } else { "Erledigt" }, "statusCategory": { "key": "new" } },
            "priority": { "name": "Hoch", "id": "2" },
            "assignee": if n.is_multiple_of(3) { Value::Null } else { json!({ "displayName": "Anna Keller", "accountId": "a1" }) },
            "created": format!("2026-12-0{day}T08:12:00.000+0000"),
            "resolutiondate": if n % 2 == 1 { json!(format!("2026-12-0{}T10:00:00.000+0000", (day + 1).min(7))) } else { Value::Null },
            "labels": ["shop", "web"],
            "customfield_10016": 3.5,
            "duedate": "2026-12-24",
            "description": { "type": "doc", "version": 1, "content": [
                { "type": "paragraph", "content": [ { "type": "text", "text": "Hallo" }, { "type": "text", "text": " Welt" } ] }
            ] },
            "issuetype": { "name": if n == 3 { "Epic" } else { "Bug" } },
            "issuelinks": links_of(n),
            "parent": if n == 2 { json!({ "key": "SHOP-1", "fields": { "summary": "Issue 1", "issuetype": { "name": "Bug" } } }) } else { Value::Null },
            "subtasks": if n == 1 { json!([{ "key": "SHOP-2", "fields": { "summary": "Issue 2", "issuetype": { "name": "Bug" } } }]) } else { json!([]) },
            "worklog": {
                "startAt": 0, "maxResults": 20, "total": if n == 1 { 2 } else { 1 },
                "worklogs": [ { "author": { "displayName": "Selin Aydin" }, "started": "2026-12-03T10:00:00.000+0000",
                    "timeSpentSeconds": 3600, "comment": { "type": "doc", "content": [ { "type": "paragraph", "content": [ { "type": "text", "text": "Index geprüft" } ] } ] } } ]
            }
        }
    })
}

/// SHOP-1 blocks SHOP-2 (seen from both ends) and is blocked by OPS-7, which no JQL matches.
fn links_of(n: usize) -> Value {
    let blocks = json!({ "id": "10000", "name": "Blocks", "inward": "is blocked by", "outward": "blocks" });
    let brief = |key: &str, summary: &str, ty: &str| {
        json!({ "key": key, "fields": { "summary": summary, "status": { "name": "In Arbeit" },
            "priority": { "name": "Hoch" }, "issuetype": { "name": ty } } })
    };
    match n {
        1 => json!([
            { "id": "9001", "type": blocks, "outwardIssue": brief("SHOP-2", "Issue 2", "Bug") },
            { "id": "9002", "type": blocks, "inwardIssue": brief("OPS-7", "Datenbank voll", "Störung") }
        ]),
        2 => json!([{ "id": "9001", "type": blocks, "inwardIssue": brief("SHOP-1", "Issue 1", "Bug") }]),
        _ => json!([]),
    }
}

fn fields() -> Value {
    json!([
        { "id": "summary", "name": "Zusammenfassung", "custom": false, "schema": { "type": "string", "system": "summary" } },
        { "id": "status", "name": "Status", "custom": false, "schema": { "type": "status" } },
        { "id": "priority", "name": "Priorität", "custom": false, "schema": { "type": "priority" } },
        { "id": "assignee", "name": "Zugewiesen", "custom": false, "schema": { "type": "user" } },
        { "id": "created", "name": "Erstellt", "custom": false, "schema": { "type": "datetime" } },
        { "id": "resolutiondate", "name": "Erledigt", "custom": false, "schema": { "type": "datetime" } },
        { "id": "labels", "name": "Labels", "custom": false, "schema": { "type": "array", "items": "string" } },
        { "id": "duedate", "name": "Fälligkeitsdatum", "custom": false, "schema": { "type": "date" } },
        { "id": "description", "name": "Beschreibung", "custom": false, "schema": { "type": "string" } },
        { "id": "customfield_10016", "name": "Story Points", "custom": true, "schema": { "type": "number", "custom": "x" } }
    ])
}

fn json_response(status: StatusCode, v: Value) -> Response {
    (status, [("content-type", "application/json")], v.to_string()).into_response()
}

impl Fake {
    fn new(flavor: Flavor, n: usize) -> Self {
        Self {
            flavor,
            seen: Arc::default(),
            issues: Arc::new((1..=n).map(issue).collect()),
            throttle: Arc::default(),
            captcha: false,
            can_create: false,
            no_software: false,
            page_cap: 1000,
            short_at: Arc::default(),
        }
    }

    fn rest(&self) -> &'static str {
        if self.flavor == Flavor::Cloud { "/rest/api/3" } else { "/rest/api/2" }
    }

    fn signed_in(&self, auth: Option<&str>) -> bool {
        let want = match self.flavor {
            Flavor::Cloud => {
                format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{EMAIL}:{TOKEN}")))
            }
            Flavor::DataCenter => format!("Bearer {PAT}"),
        };
        auth == Some(want.as_str())
    }

    fn handle(&self, method: &Method, uri: &Uri, headers: &HeaderMap, body: &[u8]) -> Response {
        let auth = headers.get("authorization").map(|v| v.to_str().unwrap().to_string());
        let body: Value = if body.is_empty() { Value::Null } else { serde_json::from_slice(body).unwrap() };
        let path = uri.path().to_string();
        let query: BTreeMap<String, String> =
            url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()).into_owned().collect();
        self.seen.lock().unwrap().push(Seen {
            method: method.to_string(),
            path: path.clone(),
            query: uri.query().unwrap_or_default().to_string(),
            auth: auth.clone(),
            body: body.clone(),
        });
        if self.throttle.load(Ordering::SeqCst) > 0 {
            self.throttle.fetch_sub(1, Ordering::SeqCst);
            return (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "1")], "slow down").into_response();
        }
        let rest = self.rest();
        if path == "/rest/api/2/serverInfo" {
            return json_response(
                StatusCode::OK,
                match self.flavor {
                    Flavor::Cloud => {
                        json!({ "baseUrl": "https://sunstone.atlassian.net", "version": "1001.0.0-SNAPSHOT",
                        "versionNumbers": [1001, 0, 0], "deploymentType": "Cloud", "serverTitle": "Jira" })
                    }
                    Flavor::DataCenter => json!({ "baseUrl": "https://jira.sunstone.intern", "version": "9.12.4",
                        "versionNumbers": [9, 12, 4], "deploymentType": "DataCenter", "serverTitle": "Jira" }),
                },
            );
        }
        if !self.signed_in(auth.as_deref()) {
            if self.captcha {
                return (StatusCode::FORBIDDEN, [("X-Seraph-LoginReason", "AUTHENTICATION_DENIED")], "")
                    .into_response();
            }
            return (StatusCode::UNAUTHORIZED, format!("Client must be authenticated {}", auth.unwrap_or_default()))
                .into_response();
        }
        match (method.as_str(), path.as_str()) {
            ("GET", p) if p == format!("{rest}/myself") => json_response(
                StatusCode::OK,
                json!({ "displayName": "Kalzit Lesezugang", "timeZone": "Europe/Berlin" }),
            ),
            ("GET", p) if p == format!("{rest}/project/search") && query.contains_key("orderBy") => json_response(
                StatusCode::OK,
                json!({ "total": 2, "isLast": true,
                    "values": [{ "key": "OPS", "name": "Betrieb" }, { "key": "SHOP", "name": "Shop" }] }),
            ),
            ("GET", p) if p == format!("{rest}/project/search") => {
                json_response(StatusCode::OK, json!({ "total": 14, "values": [{ "key": "SHOP" }], "isLast": false }))
            }
            ("GET", p) if p == format!("{rest}/project/SHOP/versions") => json_response(
                StatusCode::OK,
                json!([
                    { "id": "100", "name": "2026.48", "description": "Checkout", "released": true, "releaseDate": "2026-11-30" },
                    { "id": "101", "name": "2026.49", "description": "", "released": true, "releaseDate": "2026-12-02",
                      "startDate": "2026-12-01" },
                    { "id": "102", "name": "2026.50", "released": false, "releaseDate": "2026-12-07" },
                    { "id": "103", "name": "2026.40", "released": true, "releaseDate": "2026-10-01" },
                    { "id": "104", "name": "Ohne Datum", "released": true }
                ]),
            ),
            ("GET", p) if p == format!("{rest}/project") => {
                json_response(StatusCode::OK, json!([{ "key": "SHOP" }, { "key": "OPS" }]))
            }
            ("GET", p) if p == format!("{rest}/field") => json_response(StatusCode::OK, fields()),
            ("GET", p) if p == format!("{rest}/mypermissions") => json_response(
                StatusCode::OK,
                json!({ "permissions": { "CREATE_ISSUES": { "key": "CREATE_ISSUES", "havePermission": self.can_create } } }),
            ),
            ("POST", p) if p == format!("{rest}/search/approximate-count") => {
                json_response(StatusCode::OK, json!({ "count": self.matching(&body).len() + 3000 }))
            }
            ("POST", p) if p == "/rest/api/3/search/jql" && self.flavor == Flavor::Cloud => self.search_cloud(&body),
            ("POST", "/rest/api/2/search") if self.flavor == Flavor::DataCenter => self.search_dc(&body),
            ("GET", "/rest/agile/1.0/board") => {
                if self.no_software {
                    return json_response(StatusCode::NOT_FOUND, json!({ "errorMessages": ["null for uri"] }));
                }
                json_response(
                    StatusCode::OK,
                    json!({ "maxResults": 50, "startAt": 0, "isLast": true,
                        "values": [{ "id": 7, "name": "Shop Scrum", "type": "scrum" }] }),
                )
            }
            ("GET", "/rest/agile/1.0/board/7/sprint") => json_response(
                StatusCode::OK,
                json!({ "maxResults": 50, "startAt": 0, "isLast": true, "values": [
                    { "id": 22, "state": "closed", "name": "Shop 2026-23", "startDate": "2026-11-16T08:00:00.000Z",
                      "endDate": "2026-11-29T18:00:00.000Z", "completeDate": "2026-11-29T17:00:00.000Z", "goal": "" },
                    { "id": 24, "state": "active", "name": "Shop 2026-24", "startDate": "2026-11-30T08:00:00.000Z",
                      "endDate": "2026-12-13T18:00:00.000Z", "goal": "Checkout" }
                ] }),
            ),
            ("GET", p) if p.starts_with("/rest/agile/1.0/sprint/") => {
                let jql = query.get("jql").cloned().unwrap_or_default();
                let total = if jql.contains("statusCategory = Done") { 12 } else { 31 };
                let total = if p.contains("/22/") { total - 3 } else { total };
                json_response(StatusCode::OK, json!({ "startAt": 0, "maxResults": 0, "total": total, "issues": [] }))
            }
            ("GET", p) if p.starts_with(&format!("{rest}/issue/")) && p.ends_with("/worklog") => json_response(
                StatusCode::OK,
                json!({ "startAt": 0, "maxResults": 1000, "total": 2, "worklogs": [
                    { "author": { "displayName": "Anna Keller" }, "started": "2026-12-05T08:30:00.000+0000", "timeSpentSeconds": 5400,
                      "comment": { "type": "doc", "content": [ { "type": "paragraph", "content": [ { "type": "text", "text": "Fehler nachgestellt" } ] } ] } },
                    { "author": { "displayName": "Anna Keller" }, "started": "2026-12-05T13:00:00.000+0000", "timeSpentSeconds": 1800 }
                ] }),
            ),
            _ => json_response(StatusCode::NOT_FOUND, json!({ "errorMessages": [format!("no route {path}")] })),
        }
    }

    fn matching(&self, body: &Value) -> Vec<Value> {
        let jql = body["jql"].as_str().unwrap_or_default();
        if jql.contains("stauts") {
            return Vec::new();
        }
        if jql.contains("project = NONE") {
            return Vec::new();
        }
        self.issues.iter().cloned().collect()
    }

    fn bad_jql(body: &Value) -> Option<Response> {
        let jql = body["jql"].as_str().unwrap_or_default();
        jql.contains("stauts").then(|| {
            json_response(
                StatusCode::BAD_REQUEST,
                json!({ "errorMessages": ["Field 'stauts' does not exist or you do not have permission to view it."], "errors": {} }),
            )
        })
    }

    fn search_cloud(&self, body: &Value) -> Response {
        if let Some(r) = Self::bad_jql(body) {
            return r;
        }
        assert!(body.get("startAt").is_none(), "Cloud pages by token: {body}");
        let all = self.matching(body);
        let start: usize = body["nextPageToken"].as_str().map_or(0, |t| t.trim_start_matches("p").parse().unwrap());
        let size = (body["maxResults"].as_u64().unwrap() as usize).min(self.page_cap);
        let page: Vec<Value> = all.iter().skip(start).take(size).cloned().collect();
        let end = start + page.len();
        let mut answer = json!({ "issues": page, "isLast": end >= all.len() });
        if end < all.len() {
            answer["nextPageToken"] = json!(format!("p{end}"));
        }
        json_response(StatusCode::OK, answer)
    }

    fn search_dc(&self, body: &Value) -> Response {
        if let Some(r) = Self::bad_jql(body) {
            return r;
        }
        let all = self.matching(body);
        let start = body["startAt"].as_u64().unwrap() as usize;
        let mut size = (body["maxResults"].as_u64().unwrap() as usize).min(self.page_cap);
        if self.short_at.lock().unwrap().contains(&start) {
            size -= 1;
        }
        let page: Vec<Value> = all.iter().skip(start).take(size).cloned().collect();
        json_response(
            StatusCode::OK,
            json!({ "startAt": start, "maxResults": size, "total": all.len(), "issues": page }),
        )
    }
}

#[expect(clippy::disallowed_methods, reason = "a fake Jira, not an API route")]
fn app(fake: Fake) -> Router {
    Router::new()
        .route(
            "/moved/rest/api/2/serverInfo",
            axum::routing::get(|| async { (StatusCode::FOUND, [("location", "/elsewhere")]).into_response() }),
        )
        .route("/wiki/rest/api/2/serverInfo", axum::routing::get(|| async { "<html>Confluence</html>" }))
        .fallback(move |method: Method, uri: Uri, headers: HeaderMap, body: Bytes| {
            let fake = fake.clone();
            async move { fake.handle(&method, &uri, &headers, &body) }
        })
}

async fn serve(fake: Fake) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://localhost:{}", listener.local_addr().unwrap().port());
    let app = app(fake);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    url
}

/// `serve` over https with a self-signed certificate for `localhost`.
async fn serve_tls(fake: Fake) -> String {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let ck = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let tls = axum_server::tls_rustls::RustlsConfig::from_pem(
        ck.cert.pem().into_bytes(),
        ck.signing_key.serialize_pem().into_bytes(),
    )
    .await
    .unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("https://localhost:{}", listener.local_addr().unwrap().port());
    let app = app(fake);
    tokio::spawn(
        async move { axum_server::from_tcp_rustls(listener, tls).unwrap().serve(app.into_make_service()).await },
    );
    url
}

/// A Data Center server with a self-signed certificate is refused until "Don't verify
/// certificate" is on.
#[tokio::test]
async fn a_self_signed_data_center_is_reached_only_with_the_switch() {
    let url = serve_tls(Fake::new(Flavor::DataCenter, 1)).await;
    let h = Jira.health(&dc(&url, PAT).await).await;
    assert!(!h.ok, "refused without the switch: {h:?}");
    let settings = json!({ "deployment": "datacenter", "url": url, "tlsSkipVerify": true });
    let h = Jira.health(&test_connection(settings, &[("personalAccessToken", PAT)], policy()).await).await;
    assert!(h.ok, "{h:?}");
}

async fn cloud(url: &str, token: &str, extra: Value) -> Connection {
    let mut settings = json!({ "deployment": "cloud", "url": url, "email": EMAIL });
    for (k, v) in extra.as_object().unwrap() {
        settings[k] = v.clone();
    }
    test_connection(settings, &[("apiToken", token)], policy()).await
}

async fn dc(url: &str, token: &str) -> Connection {
    test_connection(json!({ "deployment": "datacenter", "url": url }), &[("personalAccessToken", token)], policy())
        .await
}

fn frame_of(r: QueryResult) -> crate::shapes::Frame {
    match r {
        QueryResult::Frame { frame } => frame,
        _ => panic!("frame"),
    }
}

fn meta(frame: &crate::shapes::Frame) -> Value {
    serde_json::to_value(frame).unwrap()["meta"].clone()
}

fn codes(frame: &crate::shapes::Frame) -> Vec<String> {
    meta(frame)["notices"].as_array().unwrap().iter().map(|n| n["code"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn cloud_issues_come_as_a_table_page_by_page_with_typed_columns() {
    let fake = Fake::new(Flavor::Cloud, 214);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let q = json!({ "jql": "project = SHOP AND $__timeFilter(created) ORDER BY created DESC",
        "fields": ["summary", "status", "assignee", "created", "labels", "customfield_10016", "duedate", "description"] });
    let frame = frame_of(Jira.query(&c, req(q, json!({}))).await.unwrap());
    let f = frame.fields();
    let names: Vec<&str> = f.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "key",
            "Zusammenfassung",
            "Status",
            "Zugewiesen",
            "Erstellt",
            "Labels",
            "Story Points",
            "Fälligkeitsdatum",
            "Beschreibung"
        ]
    );
    assert_eq!(f[0].values.len(), 214);
    assert_eq!(f[0].values[0], json!("SHOP-1"));
    assert_eq!(f[0].labels.as_ref().unwrap()["link"], format!("{url}/browse/"));
    assert_eq!(f[2].values[0], json!("Erledigt"));
    assert_eq!(f[3].values[2], Value::Null, "an issue without assignee");
    assert_eq!(f[4].field_type, FieldType::Time);
    assert_eq!(f[4].values[0], json!(parse_time("2026-12-02T08:12:00.000+0000").unwrap()));
    assert_eq!(f[5].field_type, FieldType::Json);
    assert_eq!(f[5].values[0], json!(["shop", "web"]));
    assert_eq!(f[6].values[0], json!(3.5));
    assert_eq!(f[7].field_type, FieldType::Date);
    assert_eq!(f[8].values[0], json!("Hallo Welt"));
    let seen = fake.seen.lock().unwrap().clone();
    let searches: Vec<&Seen> = seen.iter().filter(|s| s.path == "/rest/api/3/search/jql").collect();
    assert_eq!(searches.len(), 3, "pages of 100");
    assert_eq!(searches[1].body["nextPageToken"], "p100");
    let jql = searches[0].body["jql"].as_str().unwrap();
    // Berlin is UTC+1 in December.
    assert_eq!(
        jql,
        "project = SHOP AND (created >= \"2026-12-01 01:00\" AND created < \"2026-12-08 01:01\") ORDER BY created DESC"
    );
    assert!(seen.iter().all(|s| s.method == "GET" || s.path.contains("/search")), "only reads");
    let m = meta(&frame);
    let executed = m["executedQuery"].as_str().unwrap();
    assert!(executed.starts_with(&format!("GET {url}/rest/api/3/myself")), "{executed}");
    assert!(executed.contains("POST") && executed.contains("\"jql\""), "{executed}");
    assert!(!executed.contains(TOKEN) && !executed.contains("Basic"), "{executed}");
    assert!(codes(&frame).contains(&"jira.requests".to_string()));
}

#[tokio::test]
async fn the_limit_cuts_the_table_and_names_the_approximate_total() {
    let fake = Fake::new(Flavor::Cloud, 250);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({ "maxIssues": 120 })).await;
    let frame = frame_of(Jira.query(&c, req(json!({ "jql": "project = SHOP" }), json!({}))).await.unwrap());
    assert_eq!(frame.fields()[0].values.len(), 120);
    let m = meta(&frame);
    assert_eq!(m["rowsTruncated"], true);
    let n = m["notices"].as_array().unwrap().iter().find(|n| n["code"] == "jira.issue_limit").unwrap().clone();
    assert_eq!(n["params"]["limit"], "120");
    assert_eq!(n["params"]["total"], "3250");
    let seen = fake.seen.lock().unwrap().clone();
    let searches: Vec<&Seen> = seen.iter().filter(|s| s.path.ends_with("/search/jql")).collect();
    // Five narrow fields: one large page, never past the limit.
    assert_eq!(searches.len(), 1);
    assert_eq!(searches[0].body["maxResults"], 120);
    // The query's own limit wins, up to the server's.
    let frame = frame_of(Jira.query(&c, req(json!({ "jql": "", "limit": 5 }), json!({}))).await.unwrap());
    assert_eq!(frame.fields()[0].values.len(), 5);
    let e = Jira.query(&c, req(json!({ "jql": "", "limit": 10_001 }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "jira.limit_range");
}

#[tokio::test]
async fn data_center_signs_in_with_a_bearer_token_and_pages_by_offset() {
    let fake = Fake::new(Flavor::DataCenter, 150);
    let url = serve(fake.clone()).await;
    let c = dc(&url, PAT).await;
    let frame = frame_of(
        Jira.query(&c, req(json!({ "jql": "labels in ($team)" }), json!({ "team": ["web", "a\"b"] }))).await.unwrap(),
    );
    assert_eq!(frame.fields()[0].values.len(), 150);
    let seen = fake.seen.lock().unwrap().clone();
    let searches: Vec<&Seen> = seen.iter().filter(|s| s.path == "/rest/api/2/search").collect();
    assert_eq!(searches.iter().map(|s| s.body["startAt"].as_u64().unwrap()).collect::<Vec<_>>(), [0]);
    assert_eq!(searches[0].body["maxResults"], 1000, "one large page; the 150 issues fit in it");
    assert_eq!(searches[0].body["jql"], "labels in (\"web\", \"a\\\"b\")");
    assert!(
        seen.iter()
            .filter(|s| s.path != "/rest/api/2/serverInfo")
            .all(|s| s.auth.as_deref() == Some(&format!("Bearer {PAT}")))
    );
}

#[tokio::test]
async fn data_center_reads_the_pages_after_the_first_together_in_the_sites_page_size() {
    // The site answers at most 300 per page; Kalzit asks for 1,000 and follows.
    let mut fake = Fake::new(Flavor::DataCenter, 1_000);
    fake.page_cap = 300;
    let url = serve(fake.clone()).await;
    let c = dc(&url, PAT).await;
    let mut r = req(json!({ "jql": "project = SHOP" }), json!({}));
    r.limits.max_rows = 100_000;
    let frame = frame_of(Jira.query(&c, r).await.unwrap());
    let keys = &frame.fields()[0].values;
    assert_eq!(keys.len(), 1_000);
    assert!(keys.iter().enumerate().all(|(i, k)| *k == json!(format!("SHOP-{}", i + 1))), "in order, no gap");
    let seen = fake.seen.lock().unwrap().clone();
    let starts: Vec<u64> =
        seen.iter().filter(|s| s.path == "/rest/api/2/search").map(|s| s.body["startAt"].as_u64().unwrap()).collect();
    assert_eq!(starts[0], 0, "the first page alone names the total");
    let mut rest = starts[1..].to_vec();
    rest.sort();
    assert_eq!(rest, [300, 600, 900]);
    let sizes: Vec<u64> = seen
        .iter()
        .filter(|s| s.path == "/rest/api/2/search")
        .map(|s| s.body["maxResults"].as_u64().unwrap())
        .collect();
    assert_eq!(sizes[0], 1_000);
    assert!(sizes[1..].iter().all(|n| *n == 300 || *n == 100), "{sizes:?}");
    assert!(!codes(&frame).contains(&"jira.issue_limit".to_string()));
}

#[tokio::test]
async fn data_center_fills_a_short_page_in_the_middle() {
    let fake = Fake::new(Flavor::DataCenter, 2_500);
    fake.short_at.lock().unwrap().push(1_000);
    let url = serve(fake.clone()).await;
    let c = dc(&url, PAT).await;
    let mut r = req(json!({ "jql": "project = SHOP", "limit": 2_200 }), json!({}));
    r.limits.max_rows = 100_000;
    let frame = frame_of(Jira.query(&c, r).await.unwrap());
    let keys = &frame.fields()[0].values;
    assert_eq!(keys.len(), 2_200);
    assert!(keys.iter().enumerate().all(|(i, k)| *k == json!(format!("SHOP-{}", i + 1))), "in order, no gap");
    let seen = fake.seen.lock().unwrap().clone();
    let mut starts: Vec<u64> =
        seen.iter().filter(|s| s.path == "/rest/api/2/search").map(|s| s.body["startAt"].as_u64().unwrap()).collect();
    starts.sort();
    assert_eq!(starts, [0, 1_000, 1_999, 2_000], "the one missing issue read on its own");
    // More issues than the limit: said so, with Data Center's total.
    let m = meta(&frame);
    assert_eq!(m["rowsTruncated"], true);
    let n = m["notices"].as_array().unwrap().iter().find(|n| n["code"] == "jira.issue_limit").unwrap().clone();
    assert_eq!(n["params"]["total"], "2500");
}

#[tokio::test]
async fn one_429_holds_back_every_query_of_the_source() {
    let fake = Fake::new(Flavor::Cloud, 3);
    let url = serve(fake.clone()).await;
    let c = Arc::new(cloud(&url, TOKEN, json!({})).await);
    // Warm up: time zone and fields are read once per connection.
    Jira.query(&c, req(json!({ "jql": "" }), json!({}))).await.unwrap();
    fake.seen.lock().unwrap().clear();
    fake.throttle.store(1, Ordering::SeqCst);
    let searches = || fake.seen.lock().unwrap().iter().filter(|s| s.path.ends_with("/search/jql")).count();
    let run =
        |c: Arc<Connection>| tokio::spawn(async move { Jira.query(&c, req(json!({ "jql": "" }), json!({}))).await });
    let first = run(c.clone());
    // The first query is answered 429 with `Retry-After: 1`.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(searches(), 1);
    let others: Vec<_> = (0..3).map(|_| run(c.clone())).collect();
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(searches(), 1, "the other queries wait for Jira's limit too, without asking");
    let frame = frame_of(first.await.unwrap().unwrap());
    assert!(codes(&frame).contains(&"jira.waited".to_string()));
    for o in others {
        let frame = frame_of(o.await.unwrap().unwrap());
        assert!(codes(&frame).contains(&"jira.waited".to_string()), "{:?}", codes(&frame));
    }
    assert_eq!(searches(), 5, "one refused, then one per query");
}

#[tokio::test]
async fn the_test_names_product_account_projects_and_warnings() {
    let mut fake = Fake::new(Flavor::Cloud, 1);
    fake.can_create = true;
    let url = serve(fake.clone()).await;
    let h = Jira.health(&cloud(&url, TOKEN, json!({})).await).await;
    assert!(h.ok, "{h:?}");
    assert_eq!(h.detail.params["engine"], "Jira Cloud");
    assert_eq!(h.detail.params["user"], "Kalzit Lesezugang");
    assert_eq!(h.detail.params["projects"], "14");
    assert_eq!(h.detail.params["software"], "true");
    let warnings: Vec<&str> = h.warnings.iter().map(|w| w.reason).collect();
    assert_eq!(warnings, ["jira.account_can_write"]);

    let mut fake = Fake::new(Flavor::DataCenter, 1);
    fake.no_software = true;
    let url = serve(fake).await;
    let h = Jira.health(&dc(&url, PAT).await).await;
    assert!(h.ok, "{h:?}");
    assert_eq!(h.detail.params["engine"], "Jira Data Center");
    assert_eq!(h.detail.params["projects"], "2");
    let warnings: Vec<&str> = h.warnings.iter().map(|w| w.reason).collect();
    assert_eq!(warnings, ["jira.no_software", "jira.version_untested"]);
}

#[tokio::test]
async fn the_test_fails_at_the_right_field() {
    let url = serve(Fake::new(Flavor::DataCenter, 1)).await;
    // A Data Center set up as Cloud.
    let h = Jira.health(&cloud(&url, TOKEN, json!({})).await).await;
    assert!(!h.ok);
    assert_eq!(h.detail.reason, "jira.wrong_deployment");
    assert_eq!((h.detail.params["field"].as_str(), h.detail.params["detected"].as_str()), ("deployment", "datacenter"));
    // A refused token never shows in the error.
    let h = Jira.health(&dc(&url, "wrong-pat-secret").await).await;
    assert_eq!(h.detail.reason, "source.auth_failed");
    assert!(!format!("{:?}", h.detail).contains("wrong-pat-secret"), "{:?}", h.detail);
    // No token at all.
    let c = test_connection(json!({ "deployment": "datacenter", "url": url }), &[], policy()).await;
    let h = Jira.health(&c).await;
    assert_eq!(
        (h.detail.reason, h.detail.params["field"].as_str()),
        ("jira.credentials_missing", "personalAccessToken")
    );
    // Not Jira, and a redirect.
    let h = Jira.health(&dc(&format!("{url}/wiki"), PAT).await).await;
    assert_eq!((h.detail.reason, h.detail.params["field"].as_str()), ("jira.not_jira", "url"));
    let h = Jira.health(&cloud(&format!("{url}/moved"), TOKEN, json!({})).await).await;
    assert_eq!(h.detail.reason, "jira.redirect_refused");
    // A metadata address is refused before anything is sent.
    let h = Jira.health(&dc("http://169.254.169.254", PAT).await).await;
    assert_eq!(h.code, Some("datasource_target_blocked"), "{h:?}");

    let mut fake = Fake::new(Flavor::DataCenter, 1);
    fake.captcha = true;
    let url = serve(fake).await;
    let h = Jira.health(&dc(&url, "wrong").await).await;
    assert_eq!(h.detail.reason, "jira.captcha");
}

/// A site that names `cloud_id` at `/_edge/tenant_info` and answers every other path with the
/// path itself, so a test sees where the client sent its request.
#[expect(clippy::disallowed_methods, reason = "a fake Jira site and gateway, not an API route")]
async fn serve_gateway(cloud_id: &'static str) -> (String, Arc<Mutex<Vec<String>>>) {
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let log = Arc::clone(&seen);
    let app = Router::new()
        .route(
            "/_edge/tenant_info",
            axum::routing::get(move || async move { axum::Json(json!({ "cloudId": cloud_id })) }),
        )
        .fallback(move |uri: Uri| {
            let log = Arc::clone(&log);
            async move {
                log.lock().unwrap().push(uri.path().to_string());
                json_response(StatusCode::OK, json!({ "accountId": "a1", "displayName": "Kalzit" }))
            }
        });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://localhost:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen)
}

async fn scoped_client(url: &str) -> api::Client {
    let conn = cloud(url, TOKEN, json!({ "scopedToken": true })).await;
    let target = api::Target {
        url,
        deployment: Deployment::Cloud,
        email: Some(EMAIL),
        scoped: true,
        ca_cert: None,
        skip_verify: false,
    };
    api::Client::open(&conn, target).unwrap().with_gateway(reqwest::Url::parse(&format!("{url}/ex/jira/")).unwrap())
}

#[tokio::test]
async fn a_scoped_token_goes_through_the_gateway_with_the_sites_cloud_id() {
    let (url, seen) = serve_gateway("4a1c-77e2").await;
    let api = scoped_client(&url).await;
    let budget = ResponseBudget::new(1 << 20);
    let run = api::Run::new(&budget, Duration::from_secs(10));
    let me = api.get(&api::Endpoint::Myself, None, api::MAX_SMALL_RESPONSE, &run).await.unwrap();
    assert_eq!(me["accountId"], "a1");
    // The cloud ID is read once; later requests reuse it.
    api.get(&api::Endpoint::Projects, None, api::MAX_SMALL_RESPONSE, &run).await.unwrap();
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 2, "{seen:?}");
    assert_eq!(seen[0], "/ex/jira/4a1c-77e2/rest/api/3/myself");
    assert!(seen[1].starts_with("/ex/jira/4a1c-77e2/rest/api/3/"), "{seen:?}");
}

#[tokio::test]
async fn a_cloud_id_that_could_leave_the_gateway_path_is_refused() {
    let (url, seen) = serve_gateway("../../evil").await;
    let api = scoped_client(&url).await;
    let budget = ResponseBudget::new(1 << 20);
    let run = api::Run::new(&budget, Duration::from_secs(10));
    let e = api.get(&api::Endpoint::Myself, None, api::MAX_SMALL_RESPONSE, &run).await.unwrap_err();
    assert_eq!((e.detail().reason, e.detail().params["field"].as_str()), ("jira.cloud_id_unknown", "url"));
    assert!(seen.lock().unwrap().is_empty(), "nothing is sent past the refused cloud ID");
}

#[tokio::test]
async fn jira_slowing_down_is_waited_out() {
    let fake = Fake::new(Flavor::Cloud, 3);
    fake.throttle.store(1, Ordering::SeqCst);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let frame = frame_of(Jira.query(&c, req(json!({ "jql": "" }), json!({}))).await.unwrap());
    assert_eq!(frame.fields()[0].values.len(), 3);
    assert!(codes(&frame).contains(&"jira.waited".to_string()), "{:?}", codes(&frame));
}

#[tokio::test]
async fn jira_errors_on_the_jql_are_its_own_text() {
    let url = serve(Fake::new(Flavor::Cloud, 3)).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let e = Jira.query(&c, req(json!({ "jql": "project = SHOP AND stauts = Offen" }), json!({}))).await.unwrap_err();
    let d = e.detail();
    assert_eq!(d.reason, "jira.jql_invalid");
    assert!(d.params["detail"].contains("Field 'stauts' does not exist"), "{d:?}");
    let e = Jira.query(&c, req(json!({ "jql": "labels = $nope" }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "jira.variable_missing");
    let e = Jira.query(&c, req(json!({ "jql": "", "fields": ["summary\"]"] }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "jira.field_invalid");
    let e = Jira.query(&c, req(json!({ "jql": "", "path": "/rest/api/3/issue" }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "query.invalid_form", "the form has no path of its own");
}

#[tokio::test]
async fn the_time_series_counts_created_resolved_and_open_per_day() {
    let fake = Fake::new(Flavor::Cloud, 14);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let q = json!({ "result": "timeseries", "jql": "project = SHOP ORDER BY created", "series": ["created", "resolved", "open"] });
    let frame = frame_of(Jira.query(&c, req(q, json!({}))).await.unwrap());
    let f = frame.fields();
    assert_eq!(f.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["time", "created", "resolved", "open"]);
    let created: u64 = f[1].values.iter().map(|v| v.as_u64().unwrap()).sum();
    let resolved: u64 = f[2].values.iter().map(|v| v.as_u64().unwrap()).sum();
    assert_eq!((created, resolved), (14, 7));
    // Days start at midnight in Berlin, the account's zone.
    let first = f[0].values[0].as_i64().unwrap();
    assert_eq!(first, FROM - 3_600_000);
    // The open count goes on from the count before the range (3000 + 14 matches of the fake).
    assert_eq!(f[3].values.last().unwrap().as_i64().unwrap(), 3014 + 14 - 7);
    let seen = fake.seen.lock().unwrap().clone();
    let search = seen.iter().find(|s| s.path.ends_with("/search/jql")).unwrap();
    assert_eq!(search.body["fields"], json!(["created", "resolutiondate"]));
    let jql = search.body["jql"].as_str().unwrap();
    assert!(jql.starts_with("(project = SHOP) AND ((created >= ") && jql.contains("OR (resolved >= "), "{jql}");
    assert!(!jql.contains("ORDER BY"), "{jql}");
    assert!(codes(&frame).contains(&"jira.counted".to_string()));
}

#[tokio::test]
async fn sprints_list_newest_first_with_their_counts() {
    let fake = Fake::new(Flavor::Cloud, 1);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let frame =
        frame_of(Jira.query(&c, req(json!({ "result": "sprints", "board": 7, "jql": "" }), json!({}))).await.unwrap());
    let f = frame.fields();
    assert_eq!(f[0].values, [json!("Shop 2026-24"), json!("Shop 2026-23")]);
    assert_eq!(f[1].values, [json!("active"), json!("closed")]);
    assert_eq!(f[5].values, [json!(31), json!(28)]);
    assert_eq!(f[6].values, [json!(12), json!(9)]);
    assert_eq!(f[7].values, [json!("Checkout"), Value::Null]);
    let seen = fake.seen.lock().unwrap().clone();
    let sprint = seen.iter().find(|s| s.path == "/rest/agile/1.0/board/7/sprint").unwrap();
    assert!(sprint.query.contains("state=active%2Cclosed%2Cfuture"), "{}", sprint.query);
    let e = Jira.query(&c, req(json!({ "result": "sprints", "jql": "" }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "jira.board_missing");
}

#[tokio::test]
async fn worklogs_are_one_row_per_entry_or_sums_without_people() {
    let fake = Fake::new(Flavor::Cloud, 2);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let frame = frame_of(Jira.query(&c, req(json!({ "result": "worklogs", "jql": "" }), json!({}))).await.unwrap());
    let f = frame.fields();
    assert_eq!(
        f.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
        ["issue", "person", "started", "duration", "comment"]
    );
    // SHOP-1 has more entries than the search carried, so they were read; SHOP-2's one came along.
    assert_eq!(f[0].values, [json!("SHOP-1"), json!("SHOP-1"), json!("SHOP-2")]);
    assert_eq!(f[3].values, [json!(1800.0), json!(5400.0), json!(3600.0)]);
    assert_eq!(f[3].labels.as_ref().unwrap()["unit"], "s");
    assert_eq!(f[4].values, [Value::Null, json!("Fehler nachgestellt"), json!("Index geprüft")]);
    let paths: Vec<String> = fake.seen.lock().unwrap().iter().map(|s| s.path.clone()).collect();
    assert!(paths.contains(&"/rest/api/3/issue/SHOP-1/worklog".to_string()));
    assert!(!paths.contains(&"/rest/api/3/issue/SHOP-2/worklog".to_string()));

    let c = cloud(&url, TOKEN, json!({ "hideWorklogPeople": true })).await;
    let frame = frame_of(Jira.query(&c, req(json!({ "result": "worklogs", "jql": "" }), json!({}))).await.unwrap());
    let f = frame.fields();
    assert_eq!(f.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["issue", "day", "duration"]);
    // SHOP-1's two entries of 5 December add up; SHOP-2 has one on 3 December.
    assert_eq!(f[0].values, [json!("SHOP-1"), json!("SHOP-2")]);
    assert_eq!(f[2].values, [json!(7200.0), json!(3600.0)]);
    assert!(codes(&frame).contains(&"jira.people_hidden".to_string()));
}

#[tokio::test]
async fn the_schema_lists_fields_and_boards() {
    let url = serve(Fake::new(Flavor::Cloud, 1)).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    match Jira.schema(&c).await.unwrap() {
        SourceSchema::Jira { fields, boards, projects } => {
            assert!(fields.iter().any(|f| f.id == "customfield_10016" && f.ty == "number" && f.custom));
            assert_eq!(boards, [JiraBoard { id: 7, name: "Shop Scrum".into(), ty: "scrum".into() }]);
            assert_eq!(
                projects,
                [
                    JiraProject { key: "OPS".into(), name: "Betrieb".into() },
                    JiraProject { key: "SHOP".into(), name: "Shop".into() }
                ]
            );
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn settings_are_checked_per_field() {
    let ok = json!({ "deployment": "cloud", "url": "https://sunstone.atlassian.net", "email": EMAIL });
    assert!(Jira.check_settings(&ok).is_ok());
    let field = |v: Value| Jira.check_settings(&v).unwrap_err().field;
    assert_eq!(field(json!({ "deployment": "cloud", "url": "https://sunstone.atlassian.net" })), "email");
    // Plain http:// is allowed, as for every source (the form warns).
    assert!(
        Jira.check_settings(&json!({ "deployment": "cloud", "url": "http://jira.example", "email": EMAIL })).is_ok()
    );
    assert_eq!(field(json!({ "deployment": "server", "url": "https://j" })), "deployment");
    assert_eq!(field(json!({ "deployment": "datacenter", "url": "https://j", "maxIssues": 10_001 })), "maxIssues");
    assert_eq!(field(json!({ "deployment": "datacenter", "url": "https://j", "caCert": "nope" })), "caCert");
    // "Don't verify certificate" is the shared switch: a target field, refused where nothing is
    // encrypted.
    assert!(
        Jira.check_settings(&json!({ "deployment": "datacenter", "url": "https://j", "tlsSkipVerify": true })).is_ok()
    );
    assert!(Jira.check_settings(&json!({ "deployment": "datacenter", "url": "https://jira.intern/jira" })).is_ok());
    // Hidden on Cloud, so refused there instead of taking effect unseen; off is fine.
    let e = Jira
        .check_settings(&json!({ "deployment": "cloud", "url": "https://sunstone.atlassian.net", "email": EMAIL,
            "tlsSkipVerify": true }))
        .unwrap_err();
    assert_eq!((e.field, e.detail.reason), ("tlsSkipVerify", "jira.tls_skip_cloud"));
    assert!(
        Jira.check_settings(&json!({ "deployment": "cloud", "url": "https://sunstone.atlassian.net", "email": EMAIL,
            "tlsSkipVerify": false }))
            .is_ok()
    );
    let skip = SETTINGS.iter().find(|s| s.name == "tlsSkipVerify").unwrap();
    assert!(skip.target);
    let e = super::kind()
        .validate_settings(&json!({ "deployment": "datacenter", "url": "http://jira.intern", "tlsSkipVerify": true }))
        .unwrap_err();
    assert_eq!((e.field, e.detail.reason), ("tlsSkipVerify", "settings.tls_skip_needs_tls"));
}

#[test]
fn values_read_as_their_column_type() {
    assert_eq!(cell(FieldType::String, &json!({ "name": "Hoch", "id": "2" })), json!("Hoch"));
    assert_eq!(cell(FieldType::String, &json!({ "value": "Lager" })), json!("Lager"));
    assert_eq!(cell(FieldType::Json, &json!([{ "name": "2026.48" }, "x"])), json!(["2026.48", "x"]));
    assert_eq!(cell(FieldType::Number, &json!("4")), json!(4.0));
    assert_eq!(cell(FieldType::Time, &json!("nonsense")), Value::Null);
    assert_eq!(cell(FieldType::Date, &json!("2026-12-24")), json!(1_798_070_400_000_i64));
    assert_eq!(parse_time("2026-12-05T08:12:00.000+0100"), Some(1_796_454_720_000));
    assert_eq!(parse_time("2026-11-30T08:00:00.000Z"), Some(1_796_025_600_000));
}

fn graph_of(r: QueryResult) -> crate::shapes::GraphSet {
    match r {
        QueryResult::Graph { graph } => graph,
        _ => panic!("graph"),
    }
}

fn graph_codes(g: &crate::shapes::GraphSet) -> Vec<String> {
    g.notices.iter().flatten().map(|n| n.code.clone()).collect()
}

#[tokio::test]
async fn links_come_as_a_graph_with_neighbours_and_parents() {
    let fake = Fake::new(Flavor::Cloud, 3);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let g =
        graph_of(Jira.query(&c, req(json!({ "result": "links", "jql": "project = SHOP" }), json!({}))).await.unwrap());
    let ids: Vec<&str> = g.nodes.iter().map(|n| n.id.as_str()).collect();
    assert_eq!(ids, ["SHOP-1", "SHOP-2", "SHOP-3", "OPS-7"]);
    assert_eq!(g.nodes[2].labels, ["Epic"]);
    assert_eq!(g.nodes[0].properties["Zusammenfassung"], json!("Issue 1"));
    assert_eq!(g.nodes[0].properties["outside"], json!(false));
    // The neighbour carries what the link told, and is marked.
    let ops = &g.nodes[3];
    assert_eq!((ops.labels.as_slice(), &ops.properties["outside"]), (&["Störung".to_string()][..], &json!(true)));
    assert_eq!(ops.properties["Status"], json!("In Arbeit"));
    let edges: Vec<(&str, &str, &str)> =
        g.edges.iter().map(|e| (e.from.as_str(), e.edge_type.as_str(), e.to.as_str())).collect();
    // The link seen from both ends is one edge; the parent relation from both ends too.
    assert_eq!(
        edges,
        [("SHOP-1", "blocks", "SHOP-2"), ("OPS-7", "blocks", "SHOP-1"), ("SHOP-1", "parent of", "SHOP-2")]
    );
    assert_eq!(g.edges[0].properties["inward"], json!("is blocked by"));
    assert_eq!(g.edges[2].properties["kind"], json!("hierarchy"));
    assert!(graph_codes(&g).contains(&"jira.outside_nodes".to_string()));
    let search = fake.seen.lock().unwrap().iter().find(|s| s.path.ends_with("/search/jql")).unwrap().clone();
    let asked: Vec<&str> = search.body["fields"].as_array().unwrap().iter().map(|f| f.as_str().unwrap()).collect();
    assert!(asked.contains(&"issuelinks") && asked.contains(&"parent") && asked.contains(&"subtasks"), "{asked:?}");

    // Without neighbours and without the hierarchy only the link between matches is left.
    let q = json!({ "result": "links", "jql": "project = SHOP", "neighbours": false, "hierarchy": false });
    let g = graph_of(Jira.query(&c, req(q, json!({}))).await.unwrap());
    assert_eq!(g.nodes.len(), 3);
    assert_eq!(g.edges.len(), 1);
    // Without links and hierarchy nothing connects: the empty state says so.
    let q = json!({ "result": "links", "jql": "project = SHOP", "linkEdges": false, "hierarchy": false });
    let g = graph_of(Jira.query(&c, req(q, json!({}))).await.unwrap());
    assert!(g.edges.is_empty());
    assert!(!graph_codes(&g).contains(&"jira.no_links".to_string()), "nothing was asked for");
}

#[tokio::test]
async fn a_graph_reads_at_most_500_issues() {
    let fake = Fake::new(Flavor::Cloud, 520);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let g = graph_of(Jira.query(&c, req(json!({ "result": "links", "jql": "" }), json!({}))).await.unwrap());
    assert_eq!(g.nodes.iter().filter(|n| n.properties["outside"] == json!(false)).count(), 500);
    assert!(graph_codes(&g).contains(&"jira.link_issue_limit".to_string()));
    let e = Jira.query(&c, req(json!({ "result": "links", "jql": "", "limit": 501 }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "jira.limit_range");
}

#[tokio::test]
async fn versions_become_annotations_with_the_template_mapping() {
    let fake = Fake::new(Flavor::Cloud, 1);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let frame =
        frame_of(Jira.query(&c, req(json!({ "result": "versions", "project": "SHOP" }), json!({}))).await.unwrap());
    let f = frame.fields();
    let names: Vec<&str> = f.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["time", "timeEnd", "text", "tags", "name", "link"]);
    assert_eq!(f[0].field_type, FieldType::Date);
    // Released ones in the range (a day of slack on either side): 2026.48 and 2026.49.
    assert_eq!(f[4].values, [json!("2026.48"), json!("2026.49")]);
    assert_eq!(f[0].values[1], json!(parse_date("2026-12-02").unwrap()));
    assert_eq!(f[2].values, [json!("2026.48: Checkout"), json!("2026.49")]);
    assert_eq!(f[3].values[0], json!(["release", "SHOP"]));
    assert_eq!(f[5].values[0], json!(format!("{url}/projects/SHOP/versions/100")));

    // All versions, as spans from the start to the release, with an own text.
    let q = json!({ "result": "versions", "project": "SHOP", "versions": "all",
        "mapping": { "time": "startDate", "end": "releaseDate", "text": "Release {name}", "tags": ["{project}"] } });
    let frame = frame_of(Jira.query(&c, req(q, json!({}))).await.unwrap());
    let f = frame.fields();
    assert_eq!(f[4].values, [json!("2026.49")], "only one has a start date in range");
    assert_eq!(f[1].values[0], json!(parse_date("2026-12-02").unwrap()));
    assert_eq!(f[2].values[0], json!("Release 2026.49"));

    let e = Jira.query(&c, req(json!({ "result": "versions" }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "jira.project_missing");
    let q = json!({ "result": "versions", "project": "SHOP", "mapping": { "time": "created" } });
    assert_eq!(Jira.query(&c, req(q, json!({}))).await.unwrap_err().detail().reason, "jira.mapping_field");
}

#[tokio::test]
async fn issues_become_annotations_as_spans_until_resolved() {
    let fake = Fake::new(Flavor::Cloud, 2);
    let url = serve(fake.clone()).await;
    let c = cloud(&url, TOKEN, json!({})).await;
    let q = json!({ "result": "events", "jql": "project = OPS AND $__timeFilter(created)" });
    let frame = frame_of(Jira.query(&c, req(q, json!({}))).await.unwrap());
    let f = frame.fields();
    assert_eq!(
        f.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
        ["time", "timeEnd", "text", "tags", "key", "link"]
    );
    assert_eq!(f[0].field_type, FieldType::Time);
    assert_eq!(f[0].values[0], json!(parse_time("2026-12-02T08:12:00.000+0000").unwrap()));
    // SHOP-1 is resolved; SHOP-2 is open and runs until now.
    assert_eq!(f[1].values[0], json!(parse_time("2026-12-03T10:00:00.000+0000").unwrap()));
    assert!(f[1].values[1].as_i64().unwrap() > TO);
    assert_eq!(f[2].values, [json!("SHOP-1 Issue 1"), json!("SHOP-2 Issue 2")]);
    assert_eq!(f[3].values[0], json!(["shop", "web", "Hoch"]));
    assert_eq!(f[5].values[1], json!(format!("{url}/browse/SHOP-2")));
    let search = fake.seen.lock().unwrap().iter().find(|s| s.path.ends_with("/search/jql")).unwrap().clone();
    assert_eq!(search.body["fields"], json!(["created", "resolutiondate", "summary", "labels", "priority"]));

    // A point on the updated date; a field that is no date is refused.
    let q = json!({ "result": "events", "jql": "", "mapping": { "time": "duedate", "text": "{summary}", "tags": [] } });
    let frame = frame_of(Jira.query(&c, req(q, json!({}))).await.unwrap());
    assert_eq!(frame.fields()[0].field_type, FieldType::Date);
    assert_eq!(frame.fields()[1].values, [Value::Null, Value::Null]);
    let q = json!({ "result": "events", "jql": "", "mapping": { "time": "summary" } });
    assert_eq!(Jira.query(&c, req(q, json!({}))).await.unwrap_err().detail().reason, "jira.mapping_time");
    let q = json!({ "result": "events", "jql": "", "mapping": { "text": "{bad field}", "tags": ["{x/y}"] } });
    assert!(Jira.query(&c, req(q, json!({}))).await.is_ok(), "no placeholder is no field");
}
