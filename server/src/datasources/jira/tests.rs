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
            "worklog": {
                "startAt": 0, "maxResults": 20, "total": if n == 1 { 2 } else { 1 },
                "worklogs": [ { "author": { "displayName": "Selin Aydin" }, "started": "2026-12-03T10:00:00.000+0000",
                    "timeSpentSeconds": 3600, "comment": { "type": "doc", "content": [ { "type": "paragraph", "content": [ { "type": "text", "text": "Index geprüft" } ] } ] } } ]
            }
        }
    })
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
            ("GET", p) if p == format!("{rest}/project/search") => {
                json_response(StatusCode::OK, json!({ "total": 14, "values": [{ "key": "SHOP" }], "isLast": false }))
            }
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
        let size = body["maxResults"].as_u64().unwrap() as usize;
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
        let size = body["maxResults"].as_u64().unwrap() as usize;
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
    let searches = fake.seen.lock().unwrap().iter().filter(|s| s.path.ends_with("/search/jql")).count();
    assert_eq!(searches, 2, "100 and 20, never past the limit");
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
    assert_eq!(searches.iter().map(|s| s.body["startAt"].as_u64().unwrap()).collect::<Vec<_>>(), [0, 100]);
    assert_eq!(searches[0].body["jql"], "labels in (\"web\", \"a\\\"b\")");
    assert!(
        seen.iter()
            .filter(|s| s.path != "/rest/api/2/serverInfo")
            .all(|s| s.auth.as_deref() == Some(&format!("Bearer {PAT}")))
    );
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
    let target = api::Target { url, deployment: Deployment::Cloud, email: Some(EMAIL), scoped: true, ca_cert: None };
    api::Client::new(&conn, target).unwrap().with_gateway(reqwest::Url::parse(&format!("{url}/ex/jira/")).unwrap())
}

#[tokio::test]
async fn a_scoped_token_goes_through_the_gateway_with_the_sites_cloud_id() {
    let (url, seen) = serve_gateway("4a1c-77e2").await;
    let api = scoped_client(&url).await;
    let budget = ResponseBudget::new(1 << 20);
    let mut run = api::Run::new(&budget, Duration::from_secs(10));
    let me = api.get(&api::Endpoint::Myself, None, api::MAX_SMALL_RESPONSE, &mut run).await.unwrap();
    assert_eq!(me["accountId"], "a1");
    // The cloud ID is read once; later requests reuse it.
    api.get(&api::Endpoint::Projects, None, api::MAX_SMALL_RESPONSE, &mut run).await.unwrap();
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
    let mut run = api::Run::new(&budget, Duration::from_secs(10));
    let e = api.get(&api::Endpoint::Myself, None, api::MAX_SMALL_RESPONSE, &mut run).await.unwrap_err();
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
        SourceSchema::Jira { fields, boards } => {
            assert!(fields.iter().any(|f| f.id == "customfield_10016" && f.ty == "number" && f.custom));
            assert_eq!(boards, [JiraBoard { id: 7, name: "Shop Scrum".into(), ty: "scrum".into() }]);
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
    assert_eq!(field(json!({ "deployment": "cloud", "url": "http://jira.example", "email": EMAIL })), "url");
    assert_eq!(field(json!({ "deployment": "server", "url": "https://j" })), "deployment");
    assert_eq!(field(json!({ "deployment": "datacenter", "url": "https://j", "maxIssues": 10_001 })), "maxIssues");
    assert_eq!(field(json!({ "deployment": "datacenter", "url": "https://j", "caCert": "nope" })), "caCert");
    // There is no switch to skip certificate checks.
    assert_eq!(field(json!({ "deployment": "datacenter", "url": "https://j", "tlsSkipVerify": true })), "settings");
    assert!(Jira.check_settings(&json!({ "deployment": "datacenter", "url": "https://jira.intern/jira" })).is_ok());
    assert!(SETTINGS.iter().all(|s| !s.name.to_ascii_lowercase().contains("skip")));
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
