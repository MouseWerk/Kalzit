//! Measurements of the Jira source against a fake Jira with a fixed latency per request
//! (docs/quality/performance/sources-and-timeouts.md, PERF-J1 to PERF-J3). They print request
//! counts and wall times and assert what the fixes promise: large pages, Data Center pages and
//! worklogs read together, one back-off per source. Ignored by default: they wait on purpose.
//!
//! `cargo test --lib datasources::jira::perf_tests -- --ignored --nocapture --test-threads=1`
//!
//! No real Jira is reached: every request goes to a stub on 127.0.0.1.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Bytes;
use axum::http::{Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::*;
use crate::datasources::Limits;
use crate::datasources::frame::ResponseBudget;
use crate::datasources::json_documents::test_connection;
use crate::datasources::targets::TargetPolicy;
use crate::shapes::TimeRange;

/// 2026-12-01 00:00 UTC to 2026-12-08 00:00 UTC.
const FROM: i64 = 1_796_083_200_000;
const TO: i64 = 1_796_688_000_000;
/// What one search page takes on a mid-sized Jira Cloud site, measured by others between
/// 250 and 900 ms; the low end keeps the runs short and the findings conservative.
const LATENCY: Duration = Duration::from_millis(250);

#[derive(Clone)]
struct Slow {
    issues: usize,
    latency: Duration,
    /// Search requests answered (and all requests).
    searches: Arc<AtomicUsize>,
    requests: Arc<AtomicUsize>,
    /// Worklog page requests.
    worklogs: Arc<AtomicUsize>,
    /// Requests per second the site allows before it answers 429 (0: no limit).
    per_second: usize,
    window: Arc<std::sync::Mutex<(Instant, usize)>>,
    throttled: Arc<AtomicUsize>,
    /// Requests being answered now, and the most at once.
    inflight: Arc<AtomicUsize>,
    peak: Arc<AtomicUsize>,
    /// Bytes of search answers sent, and what gzip makes of them.
    bytes: Arc<AtomicUsize>,
    gzipped: Arc<AtomicUsize>,
    /// The largest page the site answers (Data Center's `jira.search.views.default.max`).
    max_page: usize,
    cloud: bool,
}

/// An issue as Jira answers it, with only the asked fields, shaped like Cloud's v3 answers.
fn issue(n: usize, fields: &[String]) -> Value {
    let day = 1 + (n % 7);
    let user = json!({ "accountId": format!("5b10a2844c20165700ede{n:03}"), "displayName": "Anna Keller",
        "emailAddress": "anna@sunstone.example", "active": true, "timeZone": "Europe/Berlin", "accountType": "atlassian",
        "self": "https://sunstone.atlassian.net/rest/api/3/user?accountId=5b10a2844c20165700ede001",
        "avatarUrls": { "48x48": "https://avatar-management.example/a/48.png", "24x24": "https://avatar-management.example/a/24.png",
            "16x16": "https://avatar-management.example/a/16.png", "32x32": "https://avatar-management.example/a/32.png" } });
    let all = json!({
        "summary": format!("Checkout fails for basket {n} when the voucher is applied twice"),
        "status": { "self": "https://sunstone.atlassian.net/rest/api/3/status/10001", "description": "",
            "iconUrl": "https://sunstone.atlassian.net/", "name": "In Arbeit", "id": "10001",
            "statusCategory": { "self": "https://sunstone.atlassian.net/rest/api/3/statuscategory/4", "id": 4,
                "key": "indeterminate", "colorName": "yellow", "name": "In Arbeit" } },
        "priority": { "self": "https://sunstone.atlassian.net/rest/api/3/priority/2",
            "iconUrl": "https://sunstone.atlassian.net/images/icons/priorities/high.svg", "name": "Hoch", "id": "2" },
        "assignee": user,
        "created": format!("2026-12-0{day}T08:12:00.000+0000"),
        "resolutiondate": if n % 2 == 1 { json!(format!("2026-12-0{}T10:00:00.000+0000", (day + 1).min(7))) } else { Value::Null },
        "worklog": { "startAt": 0, "maxResults": 20, "total": 45, "worklogs": (0..20).map(|i| json!({
            "author": { "displayName": "Selin Aydin" }, "started": format!("2026-12-0{day}T1{}:00:00.000+0000", i % 10),
            "timeSpentSeconds": 900 })).collect::<Vec<_>>() },
    });
    let mut f = serde_json::Map::new();
    for id in fields {
        f.insert(id.clone(), all.get(id).cloned().unwrap_or(Value::Null));
    }
    json!({ "expand": "operations,versionedRepresentations,editmeta,changelog,renderedFields", "id": format!("{}", 10_000 + n),
        "self": format!("https://sunstone.atlassian.net/rest/api/3/issue/{}", 10_000 + n), "key": format!("SHOP-{n}"), "fields": f })
}

impl Slow {
    fn new(cloud: bool, issues: usize) -> Self {
        Self {
            issues,
            latency: LATENCY,
            searches: Arc::default(),
            requests: Arc::default(),
            worklogs: Arc::default(),
            per_second: 0,
            window: Arc::new(std::sync::Mutex::new((Instant::now(), 0))),
            throttled: Arc::default(),
            inflight: Arc::default(),
            peak: Arc::default(),
            bytes: Arc::default(),
            gzipped: Arc::default(),
            max_page: 1000,
            cloud,
        }
    }

    fn throttle(&self) -> bool {
        if self.per_second == 0 {
            return false;
        }
        let mut w = self.window.lock().unwrap();
        if w.0.elapsed() >= Duration::from_secs(1) {
            *w = (Instant::now(), 0);
        }
        w.1 += 1;
        w.1 > self.per_second
    }

    async fn handle(self, method: Method, uri: Uri, body: Bytes) -> Response {
        self.requests.fetch_add(1, Ordering::SeqCst);
        let now = self.inflight.fetch_add(1, Ordering::SeqCst) + 1;
        self.peak.fetch_max(now, Ordering::SeqCst);
        tokio::time::sleep(self.latency).await;
        self.inflight.fetch_sub(1, Ordering::SeqCst);
        if self.throttle() {
            self.throttled.fetch_add(1, Ordering::SeqCst);
            return (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "1")], "slow down").into_response();
        }
        let body: Value = if body.is_empty() { Value::Null } else { serde_json::from_slice(&body).unwrap() };
        let path = uri.path();
        let answer = match (method.as_str(), path) {
            ("GET", p) if p.ends_with("/myself") => json!({ "displayName": "Kalzit", "timeZone": "Europe/Berlin" }),
            ("GET", p) if p.ends_with("/field") => json!([
                { "id": "summary", "name": "Zusammenfassung", "schema": { "type": "string" } },
                { "id": "status", "name": "Status", "schema": { "type": "status" } },
                { "id": "priority", "name": "Priorität", "schema": { "type": "priority" } },
                { "id": "assignee", "name": "Zugewiesen", "schema": { "type": "user" } },
                { "id": "created", "name": "Erstellt", "schema": { "type": "datetime" } },
                { "id": "resolutiondate", "name": "Erledigt", "schema": { "type": "datetime" } }
            ]),
            ("POST", p) if p.ends_with("/search/approximate-count") => json!({ "count": self.issues }),
            ("POST", p) if p.ends_with("/search/jql") || p.ends_with("/search") => {
                self.searches.fetch_add(1, Ordering::SeqCst);
                let fields: Vec<String> = serde_json::from_value(body["fields"].clone()).unwrap_or_default();
                let size = (body["maxResults"].as_u64().unwrap_or(50) as usize).min(self.max_page);
                let start = if self.cloud {
                    body["nextPageToken"].as_str().map_or(0, |t| t.trim_start_matches('p').parse().unwrap())
                } else {
                    body["startAt"].as_u64().unwrap_or(0) as usize
                };
                let end = (start + size).min(self.issues);
                let page: Vec<Value> = (start..end).map(|n| issue(n + 1, &fields)).collect();
                let mut a = if self.cloud {
                    json!({ "issues": page, "isLast": end >= self.issues })
                } else {
                    json!({ "startAt": start, "maxResults": size, "total": self.issues, "issues": page })
                };
                if self.cloud && end < self.issues {
                    a["nextPageToken"] = json!(format!("p{end}"));
                }
                let text = a.to_string();
                self.bytes.fetch_add(text.len(), Ordering::SeqCst);
                self.gzipped.fetch_add(gzip_len(text.as_bytes()), Ordering::SeqCst);
                return (StatusCode::OK, [("content-type", "application/json")], text).into_response();
            }
            ("GET", p) if p.ends_with("/worklog") => {
                self.worklogs.fetch_add(1, Ordering::SeqCst);
                json!({ "startAt": 0, "maxResults": 5000, "total": 45, "worklogs": (0..45).map(|i| json!({
                    "author": { "displayName": "Selin Aydin" }, "started": format!("2026-12-03T1{}:00:00.000+0000", i % 10),
                    "timeSpentSeconds": 900 })).collect::<Vec<_>>() })
            }
            _ => return (StatusCode::NOT_FOUND, "no route").into_response(),
        };
        (StatusCode::OK, [("content-type", "application/json")], answer.to_string()).into_response()
    }
}

fn gzip_len(bytes: &[u8]) -> usize {
    use std::io::Write as _;
    let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    e.write_all(bytes).unwrap();
    e.finish().unwrap().len()
}

async fn serve(fake: Slow) -> String {
    let app =
        Router::new().fallback(move |method: Method, uri: Uri, body: Bytes| fake.clone().handle(method, uri, body));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://localhost:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    url
}

fn policy() -> TargetPolicy {
    TargetPolicy::new(&std::env::temp_dir().join("kalzit-none"), "sqlite::memory:", &[], &[])
}

async fn connection(url: &str, cloud: bool) -> Connection {
    if cloud {
        let settings = json!({ "deployment": "cloud", "url": url, "email": "read@sunstone.example" });
        test_connection(settings, &[("apiToken", "token-0123456789")], policy()).await
    } else {
        let settings = json!({ "deployment": "datacenter", "url": url });
        test_connection(settings, &[("personalAccessToken", "pat-0123456789")], policy()).await
    }
}

fn req(query: Value, timeout: Duration) -> SourceQuery {
    SourceQuery {
        ref_id: "A".into(),
        query,
        range: TimeRange { from: FROM, to: TO },
        interval_ms: 3_600_000,
        max_data_points: None,
        variables: Default::default(),
        identifier_variables: None,
        limits: Limits {
            timeout,
            max_rows: 100_000,
            budget: ResponseBudget::new(128 << 20),
            pattern: Default::default(),
        },
        cursor: None,
        filters: Vec::new(),
    }
}

/// PERF-J1: narrow queries read pages of 1,000 (the stub's largest, like Data Center's default);
/// Data Center reads the pages after the first together. Before the fix: pages of 100, one after
/// another, and the 10,000-issue series ran out of time at 350 ms a page.
#[tokio::test]
#[ignore = "measurement: waits on a slow fake for about a minute"]
async fn perf_j1_pages() {
    for (cloud, issues, ms, query) in [
        (true, 1_000, 250, json!({ "jql": "project = SHOP" })),
        (false, 1_000, 250, json!({ "jql": "project = SHOP" })),
        (true, 5_000, 250, json!({ "result": "timeseries", "jql": "project = SHOP" })),
        (false, 5_000, 250, json!({ "result": "timeseries", "jql": "project = SHOP" })),
        (true, 10_000, 250, json!({ "result": "timeseries", "jql": "project = SHOP" })),
        (false, 10_000, 250, json!({ "result": "timeseries", "jql": "project = SHOP" })),
        (true, 10_000, 350, json!({ "result": "timeseries", "jql": "project = SHOP" })),
    ] {
        let mut fake = Slow::new(cloud, issues);
        fake.latency = Duration::from_millis(ms);
        let url = serve(fake.clone()).await;
        let c = connection(&url, cloud).await;
        let started = Instant::now();
        let r = Jira.query(&c, req(query.clone(), Duration::from_secs(30))).await;
        let took = started.elapsed();
        let outcome = match &r {
            Ok(_) => "ok".to_string(),
            Err(e) => e.detail().reason.to_string(),
        };
        println!(
            "PERF-J1 {} {issues} issues {} at {ms} ms: {outcome} in {:.1} s, {} requests ({} searches), {} KB sent, {} KB gzipped",
            if cloud { "cloud" } else { "dc" },
            query["result"].as_str().unwrap_or("issues"),
            took.as_secs_f64(),
            fake.requests.load(Ordering::SeqCst),
            fake.searches.load(Ordering::SeqCst),
            fake.bytes.load(Ordering::SeqCst) / 1024,
            fake.gzipped.load(Ordering::SeqCst) / 1024,
        );
        let pages = fake.searches.load(Ordering::SeqCst);
        assert_eq!(outcome, "ok");
        assert_eq!(pages, issues.div_ceil(1000), "pages of 1,000");
        let peak = fake.peak.load(Ordering::SeqCst);
        if !cloud && pages > 2 {
            assert!(peak > 1, "Data Center pages after the first together");
        }
        assert!(peak <= api::GATE_SLOTS, "at most the gate's places at once: {peak}");
    }
}

/// PERF-J1, the proposed way for Data Center: the first page names the total, the others go out
/// four at a time, 1,000 issues each (`startAt` allows it; Cloud's token pages cannot).
#[tokio::test]
#[ignore = "measurement: waits on a slow fake"]
async fn perf_j1_proposed_data_center_pages() {
    for issues in [1_000, 10_000] {
        let fake = Slow::new(false, issues);
        let url = serve(fake.clone()).await;
        let base = url::Url::parse(&format!("{url}/rest/api/2/search")).unwrap();
        let http = crate::http::client(crate::http::HttpOptions {
            timeout: Duration::from_secs(60),
            extra_root_pem: None,
            skip_tls_verify: false,
            policy: Arc::new(policy()),
        })
        .unwrap();
        let page = |start: usize| {
            let http = &http;
            let base = base.clone();
            async move {
                let body = json!({ "jql": "project = SHOP", "fields": ["created", "resolutiondate"], "maxResults": 1000, "startAt": start });
                let mut h = reqwest::header::HeaderMap::new();
                h.insert("content-type", "application/json".parse().unwrap());
                let r =
                    http.send_checked(Method::POST, base, h, Some(body.to_string().into_bytes()), None).await.unwrap();
                let v: Value = serde_json::from_slice(&crate::http::read_limited(r, 64 << 20).await.unwrap()).unwrap();
                v
            }
        };
        let started = Instant::now();
        let first = page(0).await;
        let total = first["total"].as_u64().unwrap() as usize;
        let rest: Vec<Value> =
            futures_util::stream::iter((1000..total).step_by(1000)).map(page).buffer_unordered(4).collect().await;
        let got = first["issues"].as_array().unwrap().len()
            + rest.iter().map(|p| p["issues"].as_array().unwrap().len()).sum::<usize>();
        let took = started.elapsed();
        println!(
            "PERF-J1 proposed dc {issues} issues: {got} read in {:.1} s, {} searches",
            took.as_secs_f64(),
            fake.searches.load(Ordering::SeqCst)
        );
        assert_eq!(got, issues);
    }
}

/// PERF-J2: worklogs read the extra pages of every issue with more than 20 entries, several
/// issues at the same time, until the 5,000 entries the source keeps (112 issues of 45 here).
#[tokio::test]
#[ignore = "measurement: waits on a slow fake"]
async fn perf_j2_worklogs() {
    let fake = Slow::new(true, 200);
    let url = serve(fake.clone()).await;
    let c = connection(&url, true).await;
    let started = Instant::now();
    let r =
        Jira.query(&c, req(json!({ "result": "worklogs", "jql": "project = SHOP" }), Duration::from_secs(120))).await;
    let took = started.elapsed();
    println!(
        "PERF-J2 cloud 200 issues worklogs: {} in {:.1} s, {} requests ({} searches, {} worklog pages)",
        if r.is_ok() { "ok" } else { "error" },
        took.as_secs_f64(),
        fake.requests.load(Ordering::SeqCst),
        fake.searches.load(Ordering::SeqCst),
        fake.worklogs.load(Ordering::SeqCst),
    );
    let pages = fake.worklogs.load(Ordering::SeqCst);
    assert!(pages > 100, "a request per issue: {pages}");
    assert!(took < LATENCY * pages as u32 / 2, "several issues at the same time");
}

/// PERF-J3: six panels on one source and a site that allows 10 requests a second: one 429 holds
/// back every query of the source, and all six finish.
#[tokio::test]
#[ignore = "measurement: waits on a slow fake"]
async fn perf_j3_panels_share_the_rate_limit() {
    // The default five fields read 1,000 issues in one page; a wide table (with the description)
    // still reads pages of 100, ten per panel, and runs into the limit.
    for (name, query) in [
        ("default fields", json!({ "jql": "project = SHOP" })),
        ("wide table", json!({ "jql": "project = SHOP", "fields": ["summary", "status", "description"] })),
    ] {
        let mut fake = Slow::new(true, 1_000);
        fake.per_second = 10;
        fake.latency = Duration::from_millis(50);
        let url = serve(fake.clone()).await;
        let c = Arc::new(connection(&url, true).await);
        let started = Instant::now();
        let runs = (0..6).map(|_| {
            let c = c.clone();
            let query = query.clone();
            async move { Jira.query(&c, req(query, Duration::from_secs(30))).await }
        });
        let results = futures_util::future::join_all(runs).await;
        let took = started.elapsed();
        let failed: Vec<String> =
            results.iter().filter_map(|r| r.as_ref().err().map(|e| e.detail().reason.to_string())).collect();
        println!(
            "PERF-J3 6 panels x 1000 issues, {name}, 10 req/s: {} ok, failed {failed:?}, {:.1} s, {} requests, {} answered 429, at most {} at once",
            results.len() - failed.len(),
            took.as_secs_f64(),
            fake.requests.load(Ordering::SeqCst),
            fake.throttled.load(Ordering::SeqCst),
            fake.peak.load(Ordering::SeqCst),
        );
        assert!(failed.is_empty(), "{failed:?}");
        assert!(fake.peak.load(Ordering::SeqCst) <= api::GATE_SLOTS, "the gate bounds the source");
    }
}
