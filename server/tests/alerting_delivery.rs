//! Alerting's scheduler, outbox and channels through the real router and a real SQLite source
//! (on PostgreSQL too when `KALZIT_TEST_POSTGRES_URL` is set): rules are evaluated with a manual
//! clock, webhooks go to a local receiver and are checked against their signature, and a fake
//! transport stands in where attempts must fail or a crash is simulated.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use futures_util::future::BoxFuture;
use http_body_util::BodyExt;
use kalzit::alerting::outbox::{self, Attempt, Channels, Outgoing, Transport};
use kalzit::alerting::scheduler;
use kalzit::app::{AppState, router};
use kalzit::clock::{Clock, ManualClock};
use kalzit::config::Config;
use serde_json::{Value, json};
use tower::ServiceExt;

mod common;

const SETUP_CODE: &str = "test-setup-code-0123456789";
const PASSWORD: &str = "Grün und sicher 2026";
const MINUTE: i64 = 60_000;

struct TestApp {
    app: Router,
    clock: Arc<ManualClock>,
    state: AppState,
    dir: Arc<tempfile::TempDir>,
    sources: tempfile::TempDir,
    org: String,
    owner: String,
    schema: Option<common::PgSchema>,
}

struct Reply {
    status: StatusCode,
    body: Value,
}

#[derive(Clone)]
enum Who {
    Owner,
    Token(String),
}

impl TestApp {
    async fn new() -> TestApp {
        Self::with_mail(None).await
    }

    /// With a mail server without TLS on `smtp_port` of this computer.
    async fn with_mail(smtp_port: Option<u16>) -> TestApp {
        let dir = tempfile::tempdir().unwrap();
        let mut config = Config::default();
        config.paths.data_dir = dir.path().to_path_buf();
        if let Some(port) = smtp_port {
            config.smtp.host = "127.0.0.1".into();
            config.smtp.port = port;
            config.smtp.security = "none".into();
            config.smtp.from_name = "Kalzit".into();
            config.smtp.from_address = "kalzit@example.com".into();
        }
        let schema = common::database().await;
        config.database.url = schema.as_ref().map(|s| s.url.clone());
        let pool = kalzit::db::connect(&config.database_url(), 4).await.unwrap();
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let state = AppState::new(config, pool, clock.clone(), Some(SETUP_CODE.into())).await.unwrap();
        let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
        let app = router(state.clone()).layer(MockConnectInfo(peer));
        let mut t = TestApp {
            app,
            clock,
            state,
            dir: Arc::new(dir),
            sources: common::private_tempdir(),
            org: String::new(),
            owner: String::new(),
            schema,
        };
        let r = t
            .raw(
                Method::POST,
                "/api/setup",
                Some(json!({ "token": SETUP_CODE, "orgName": "MouseWerk", "name": "Lea Hoffmann",
                             "email": "lea@example.de", "password": PASSWORD })),
                None,
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        t.org = r.body["orgs"][0]["id"].as_str().unwrap().to_string();
        t
    }

    async fn finish(mut self) {
        let finish = common::Finish::new(self.state.clone(), self.dir.clone()).with_schema(self.schema.take());
        let sources = std::mem::replace(&mut self.sources, tempfile::tempdir().unwrap());
        drop(self);
        finish.finish().await;
        common::remove_dir(sources);
    }

    async fn raw(&mut self, method: Method, path: &str, body: Option<Value>, who: Option<&Who>) -> Reply {
        let mut req = Request::builder().method(method).uri(path).header(header::HOST, "kalzit.test");
        match who {
            Some(Who::Owner) => req = req.header(header::COOKIE, self.owner.clone()),
            Some(Who::Token(t)) => req = req.header(header::AUTHORIZATION, format!("Bearer {t}")),
            None => {}
        }
        let req = match body {
            Some(b) => req.header(header::CONTENT_TYPE, "application/json").body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        if let Some(set) = res.headers().get(header::SET_COOKIE) {
            let set = set.to_str().unwrap();
            if set.starts_with("kalzit_session=") && self.owner.is_empty() {
                self.owner = set.split(';').next().unwrap().to_string();
            }
        }
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Reply { status, body }
    }

    async fn call(&mut self, who: &Who, method: Method, rest: &str, body: Option<Value>) -> Reply {
        let path = format!("/api/orgs/{}{rest}", self.org);
        self.raw(method, &path, body, Some(who)).await
    }

    async fn as_role(&mut self, role: &str) -> Who {
        let body = json!({ "name": format!("{role}-1"), "role": role });
        let r = self.call(&Who::Owner, Method::POST, "/service-accounts", Some(body)).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        let id = r.body["id"].as_str().unwrap().to_string();
        let path = format!("/service-accounts/{id}/tokens");
        let r = self.call(&Who::Owner, Method::POST, &path, Some(json!({ "name": "t" }))).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        Who::Token(r.body["token"].as_str().unwrap().to_string())
    }

    fn now(&self) -> i64 {
        self.clock.now_ms()
    }

    fn sqlite_path(&self) -> std::path::PathBuf {
        self.sources.path().join("lager.db")
    }

    /// Runs `sql` on the SQLite file behind the source.
    async fn write(&self, sql: &str) {
        let pool = sqlx::SqlitePool::connect(&kalzit::config::sqlite_url(&self.sqlite_path())).await.unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string())).execute(&pool).await.unwrap();
        pool.close().await;
    }

    /// A SQLite source with `m (host TEXT, v REAL)`, opted in to alerting.
    async fn source(&mut self) -> String {
        let dir = self.sources.path().to_string_lossy().to_string();
        let r = self
            .raw(
                Method::PATCH,
                "/api/admin/settings/datasources.sqlite_dirs",
                Some(json!({ "value": [dir], "version": 0 })),
                Some(&Who::Owner),
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        self.write("CREATE TABLE m (host TEXT, v REAL); INSERT INTO m VALUES ('a', 2.0);").await;
        let path = self.sqlite_path().to_string_lossy().to_string();
        let body = json!({ "name": "Lager", "kind": "sqlite", "settings": { "path": path } });
        let r = self.call(&Who::Owner, Method::POST, "/datasources", Some(body)).await;
        assert!(r.status.is_success(), "{}", r.body);
        let ds = r.body["id"].as_str().unwrap().to_string();
        let r = self
            .call(&Who::Owner, Method::PUT, &format!("/datasources/{ds}/alerting"), Some(json!({ "enabled": true })))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        ds
    }

    /// A webhook contact point to `url`; answers its id and secret.
    async fn webhook(&mut self, url: &str) -> (String, String) {
        self.webhook_named("Lager-Webhook", url).await
    }

    async fn webhook_named(&mut self, name: &str, url: &str) -> (String, String) {
        let body = json!({ "name": name, "kind": "webhook", "language": "de", "url": url });
        let r = self.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(body)).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        (r.body["id"].as_str().unwrap().to_string(), r.body["secret"].as_str().unwrap().to_string())
    }

    async fn rule(&mut self, ds: &str, contact_point: &str, extra: Value) -> String {
        let mut body = json!({
            "name": "Lager-API Latenz",
            "datasourceId": ds,
            "query": { "query": { "sql": "SELECT host, v FROM m" } },
            "reduce": { "shape": "frame", "function": "last" },
            "condition": { "op": "gt", "value": 1.5 },
            "intervalSecs": 60,
            "forSecs": 0,
            "reminderSecs": 0,
            "noDataState": "ok",
            "labels": { "team": "lager" },
            "contactPointIds": [contact_point],
        });
        for (k, v) in extra.as_object().unwrap() {
            body[k] = v.clone();
        }
        let r = self.call(&Who::Owner, Method::POST, "/alerting/rules", Some(body)).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        r.body["id"].as_str().unwrap().to_string()
    }

    async fn count(&self, sql: &str) -> i64 {
        let (n,): (i64,) =
            sqlx::query_as(sqlx::AssertSqlSafe(sql.to_string())).fetch_one(&self.state.db).await.unwrap();
        n
    }

    /// Adds `n` copies of the message waiting for `contact_point`, each due a millisecond before
    /// the last, so they come first.
    async fn copies(&self, contact_point: &str, n: i64) {
        let (org, rule, event, message, due): (String, String, String, String, i64) = sqlx::query_as(
            "SELECT org_id, rule_id, event, message, next_attempt_at FROM alert_deliveries WHERE contact_point_id = $1 \
             ORDER BY created_at, id LIMIT 1",
        )
        .bind(contact_point)
        .fetch_one(&self.state.db)
        .await
        .unwrap();
        let mut tx = kalzit::db::begin(&self.state.db).await.unwrap();
        for i in 1..=n {
            sqlx::query(
                "INSERT INTO alert_deliveries (id, org_id, rule_id, contact_point_id, event, message, attempts, \
                 next_attempt_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $7)",
            )
            .bind(uuid::Uuid::now_v7().to_string())
            .bind(&org)
            .bind(&rule)
            .bind(contact_point)
            .bind(&event)
            .bind(&message)
            .bind(due - i)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        kalzit::db::commit(tx).await.unwrap();
    }

    /// Sets an organization setting.
    async fn org_setting(&mut self, key: &str, value: Value) {
        let r = self
            .call(
                &Who::Owner,
                Method::PATCH,
                &format!("/settings/{key}"),
                Some(json!({ "value": value, "version": 0 })),
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }

    /// One look of the scheduler, a minute later than the last.
    async fn next_minute(&self) -> usize {
        self.clock.advance_ms(MINUTE);
        scheduler::run_due(&self.state).await.unwrap()
    }
}

/// A webhook receiver that records what it gets and answers with `status`.
struct Receiver {
    addr: SocketAddr,
    seen: Arc<Mutex<Vec<(HeaderMap, Bytes)>>>,
    status: Arc<AtomicU16>,
}

#[expect(clippy::disallowed_methods, reason = "a webhook receiver, not an API route")]
async fn receiver() -> Receiver {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let status = Arc::new(AtomicU16::new(204));
    let (s, st) = (seen.clone(), status.clone());
    let app = Router::new().route(
        "/hook",
        axum::routing::post(move |headers: HeaderMap, body: Bytes| {
            let (s, st) = (s.clone(), st.clone());
            async move {
                s.lock().unwrap().push((headers, body));
                StatusCode::from_u16(st.load(Ordering::SeqCst)).unwrap()
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Receiver { addr, seen, status }
}

impl Receiver {
    fn url(&self) -> String {
        format!("http://{}/hook", self.addr)
    }

    fn take(&self) -> Vec<(HeaderMap, Value, Bytes)> {
        self.seen.lock().unwrap().drain(..).map(|(h, b)| (h, serde_json::from_slice(&b).unwrap(), b)).collect()
    }
}

/// A transport that records the messages and fails while `fail` is set.
#[derive(Default)]
struct Fake {
    sent: Mutex<Vec<Value>>,
    /// The `sent_to` of every message handed over.
    seen_sent_to: Mutex<Vec<Vec<String>>>,
    fail: AtomicBool,
    /// Records the message, then never answers: the sender dies mid-send.
    hang: AtomicBool,
    /// Contact points whose messages never get an answer (a blackholed receiver).
    hang_for: Mutex<Vec<String>>,
    /// The result of every attempt instead of `503` while `fail` is set.
    fail_with: Mutex<Option<String>>,
    /// Contact point of every message handed over, in order.
    seen_points: Mutex<Vec<String>>,
    /// Told each time a message is recorded and the send starts to hang.
    hung: tokio::sync::Notify,
}

impl Transport for Fake {
    fn send<'a>(&'a self, out: &'a Outgoing) -> BoxFuture<'a, Attempt> {
        Box::pin(async move {
            self.seen_sent_to.lock().unwrap().push(out.sent_to.clone());
            self.seen_points.lock().unwrap().push(out.contact_point_id.clone());
            if self.fail.load(Ordering::SeqCst) {
                let result = self.fail_with.lock().unwrap().clone().unwrap_or_else(|| "503".into());
                return Attempt { ok: false, result, ..Attempt::default() };
            }
            self.sent.lock().unwrap().push(serde_json::to_value(&out.message).unwrap());
            let blackholed = self.hang_for.lock().unwrap().contains(&out.contact_point_id);
            if self.hang.load(Ordering::SeqCst) || blackholed {
                self.hung.notify_one();
                std::future::pending::<()>().await;
            }
            Attempt { ok: true, result: "ok".into(), ..Attempt::default() }
        })
    }
}

impl Fake {
    fn take(&self) -> Vec<Value> {
        self.sent.lock().unwrap().drain(..).collect()
    }
}

/// Checks `Kalzit-Signature` the way a receiver does.
fn verify(headers: &HeaderMap, body: &[u8], secret: &str) {
    let header = headers["kalzit-signature"].to_str().unwrap();
    let t: i64 = header.split(',').next().unwrap().strip_prefix("t=").unwrap().parse().unwrap();
    assert_eq!(kalzit::alerting::webhook::signature(&[secret], t, body), header);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rules_fire_and_resolve_with_signed_webhooks() {
    let mut t = TestApp::new().await;
    let hook = receiver().await;
    let ds = t.source().await;
    let (cp, secret) = t.webhook(&hook.url()).await;
    let rule = t.rule(&ds, &cp, json!({})).await;
    let channels = Channels(t.state.clone());

    // The first look evaluates the rule at its slot; the same slot never runs twice.
    assert_eq!(scheduler::run_due(&t.state).await.unwrap(), 1);
    assert_eq!(scheduler::run_due(&t.state).await.unwrap(), 0);
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/rules/{rule}"), None).await;
    assert_eq!(r.body["state"], "firing", "{}", r.body);
    assert_eq!(r.body["instances"][0]["labels"], json!({ "__field__": "v", "host": "a" }));
    assert_eq!(r.body["instances"][0]["lastValue"], 2.0);
    let tick = r.body["lastEvaluatedAt"].as_i64().unwrap();
    assert!(tick <= t.now() && t.now() - tick < MINUTE);

    // Sent after the commit, signed, with the reduced value only.
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let got = hook.take();
    assert_eq!(got.len(), 1);
    let (headers, body, raw) = &got[0];
    verify(headers, raw, &secret);
    assert_eq!(headers["kalzit-event"], "firing");
    assert_eq!(headers["kalzit-delivery"].to_str().unwrap(), body["deliveryId"].as_str().unwrap());
    assert_eq!(headers[header::CONTENT_TYPE], "application/json");
    assert_eq!(body["version"], 1);
    assert_eq!(body["organization"]["name"], "MouseWerk");
    assert_eq!(body["rule"]["labels"], json!({ "team": "lager" }));
    assert_eq!(body["instances"][0]["value"], 2.0);
    assert_eq!(body["instances"][0]["event"], "firing");
    assert_eq!(body["evaluatedAt"], tick);

    // Still firing: nothing new to send.
    assert_eq!(t.next_minute().await, 1);
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 0);

    // Resolved.
    t.write("UPDATE m SET v = 1.0").await;
    assert_eq!(t.next_minute().await, 1);
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let got = hook.take();
    let (headers, body, raw) = &got[0];
    verify(headers, raw, &secret);
    assert_eq!(headers["kalzit-event"], "resolved");
    assert_eq!(body["instances"][0]["state"], "ok");

    // Every attempt is in the history and at the contact point.
    let r = t.call(&Who::Owner, Method::GET, "/alerting/history?kind=delivery", None).await;
    let events: Vec<&str> = r.body["items"].as_array().unwrap().iter().map(|e| e["event"].as_str().unwrap()).collect();
    assert_eq!(events, ["resolved", "firing"], "{}", r.body);
    assert!(r.body["items"].as_array().unwrap().iter().all(|e| e["result"] == "ok" && e["attempt"] == 1));
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!(r.body["lastDelivery"]["ok"], true, "{}", r.body);

    // Alerting off for the organization: rules are kept, not evaluated.
    let body = json!({ "value": false, "version": 0 });
    let r = t.call(&Who::Owner, Method::PATCH, "/settings/alerting.org_enabled", Some(body)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.next_minute().await, 0);
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_crash_between_commit_and_send_neither_loses_nor_repeats_a_message() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    let rule = t.rule(&ds, &cp, json!({})).await;
    let fake = Fake::default();

    // The evaluation committed its message, then the server stopped before sending it.
    assert_eq!(scheduler::run_due(&t.state).await.unwrap(), 1);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_deliveries").await, 1);
    // After the restart the same slot is evaluated again (a new planner knows nothing): it is
    // stored already, so nothing is recorded twice.
    let tick: i64 =
        sqlx::query_scalar("SELECT last_evaluated_at FROM alert_rules").fetch_one(&t.state.db).await.unwrap();
    kalzit::alerting::evaluate::evaluate(&t.state, &rule, tick).await.unwrap();
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_deliveries").await, 1);
    // A sender that claimed it and died holds it until its lease runs out.
    sqlx::query("UPDATE alert_deliveries SET lease_until = $1")
        .bind(t.now() + 60_000)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 0);
    t.clock.advance_ms(60_001);
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 1);
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 0);
    let sent = fake.take();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["event"], "firing");
    // Later evaluations of the same firing never record it again.
    assert_eq!(t.next_minute().await, 1);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_deliveries").await, 1);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_delivery_keys").await, 1);
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_deliveries_are_tried_three_times_with_pauses() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    t.rule(&ds, &cp, json!({})).await;
    let fake = Fake::default();
    fake.fail.store(true, Ordering::SeqCst);
    scheduler::run_due(&t.state).await.unwrap();
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 1);
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 0, "not before the pause");
    t.clock.advance_ms(10_000);
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 1);
    t.clock.advance_ms(60_000);
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 1);
    t.clock.advance_ms(3_600_000);
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 0, "given up after three");
    let attempts: Vec<(i64, String)> =
        sqlx::query_as("SELECT attempt, result FROM alert_history WHERE kind = 'delivery' ORDER BY attempt")
            .fetch_all(&t.state.db)
            .await
            .unwrap();
    assert_eq!(attempts, [(1, "503".into()), (2, "503".into()), (3, "503".into())]);
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!(r.body["lastDelivery"]["error"], "503", "{}", r.body);
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resolve_held_back_by_a_silence_is_sent_when_it_ends() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    let rule = t.rule(&ds, &cp, json!({})).await;
    let fake = Fake::default();
    scheduler::run_due(&t.state).await.unwrap();
    outbox::deliver_due(&t.state, &fake).await.unwrap();
    assert_eq!(fake.take()[0]["event"], "firing");

    let silence = json!({ "matchers": [{ "label": "alertname", "op": "=", "value": "Lager-API Latenz" }],
                          "endsAt": t.now() + 3_600_000, "comment": "Wartung" });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/silences", Some(silence)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let silence_id = r.body["id"].as_str().unwrap().to_string();
    // The series goes away; after three evaluations the instance ends, silently.
    t.write("DELETE FROM m").await;
    for _ in 0..3 {
        t.next_minute().await;
    }
    outbox::deliver_due(&t.state, &fake).await.unwrap();
    assert!(fake.take().is_empty());
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_owed_resolves").await, 1);
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/rules/{rule}"), None).await;
    assert!(
        r.body["instances"].as_array().unwrap().iter().all(|i| i["labels"] != json!({ "__field__": "v", "host": "a" }))
    );

    // The silence ends: the resolve is sent once.
    let r = t.call(&Who::Owner, Method::POST, &format!("/alerting/silences/{silence_id}/expire"), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    t.next_minute().await;
    outbox::deliver_due(&t.state, &fake).await.unwrap();
    let sent = fake.take();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["event"], "resolved");
    assert_eq!(sent[0]["instances"][0]["reason"], "series_gone");
    assert_eq!(sent[0]["instances"][0]["labels"], json!({ "__field__": "v", "host": "a" }));
    t.next_minute().await;
    outbox::deliver_due(&t.state, &fake).await.unwrap();
    assert!(fake.take().is_empty());
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_owed_resolves").await, 0);
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn previews_run_with_the_editors_rights_and_store_nothing() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let viewer = t.as_role("viewer").await;
    let editor = t.as_role("editor").await;
    let draft = json!({
        "name": "Entwurf", "datasourceId": ds,
        "query": { "query": { "sql": "SELECT host, v FROM m" } },
        "reduce": { "shape": "frame", "function": "last" },
        "condition": { "op": "gt", "value": 1.5 },
        "forSecs": 120, "language": "en",
    });
    let r = t.call(&viewer, Method::POST, "/alerting/rules/preview", Some(draft.clone())).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let r = t.call(&editor, Method::POST, "/alerting/rules/preview", Some(draft.clone())).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["shape"], "frame");
    assert_eq!(r.body["datasourceOptedIn"], true);
    assert_eq!(
        r.body["series"][0],
        json!({ "labels": { "__field__": "v", "host": "a" }, "field": "v", "value": 2.0, "conditionMet": true })
    );
    assert_eq!(r.body["valueFields"], json!(["v"]));
    assert_eq!(r.body["labelFields"], json!(["host"]));
    assert_eq!(
        (r.body["instances"][0]["state"].as_str(), r.body["instances"][0]["pendingTarget"].as_str()),
        (Some("pending"), Some("firing"))
    );
    assert_eq!(r.body["message"]["subject"], "[Firing] Entwurf · MouseWerk", "{}", r.body);
    assert_eq!(r.body["message"]["webhook"]["instances"][0]["value"], 2.0);
    // A failing query answers its source's error to the editor; still nothing is stored.
    let mut broken = draft.clone();
    broken["query"] = json!({ "query": { "sql": "SELECT nope FROM nirgends" } });
    let r = t.call(&editor, Method::POST, "/alerting/rules/preview", Some(broken)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["error"]["code"], "alerting.query_failed");
    assert!(r.body["queryError"]["code"].is_string(), "{}", r.body);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_rules").await, 0);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_instances").await, 0);
    // Another organization's source is not found.
    let other = uuid::Uuid::now_v7().to_string();
    let mut foreign = draft.clone();
    foreign["datasourceId"] = json!(other);
    let r = t.call(&editor, Method::POST, "/alerting/rules/preview", Some(foreign)).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    // Limited per person.
    let mut limited = false;
    for _ in 0..25 {
        let r = t.call(&editor, Method::POST, "/alerting/rules/preview", Some(draft.clone())).await;
        if r.status == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
    }
    assert!(limited);
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_sends_are_signed_limited_audited_and_respect_the_target_rules() {
    let mut t = TestApp::new().await;
    let hook = receiver().await;
    let editor = t.as_role("editor").await;
    let (cp, secret) = t.webhook(&hook.url()).await;
    let path = format!("/alerting/contact-points/{cp}/test");
    let r = t.call(&editor, Method::POST, &path, None).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = t.call(&Who::Owner, Method::POST, &path, None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!((r.body["ok"].as_bool(), r.body["result"].as_str()), (Some(true), Some("ok")));
    let got = hook.take();
    let (headers, body, raw) = &got[0];
    verify(headers, raw, &secret);
    assert_eq!(headers["kalzit-event"], "test");
    assert_eq!(body["rule"]["name"], "Beispielregel");
    // The receiver's answer is the result.
    hook.status.store(503, Ordering::SeqCst);
    let r = t.call(&Who::Owner, Method::POST, &path, None).await;
    assert_eq!((r.body["ok"].as_bool(), r.body["result"].as_str()), (Some(false), Some("503")), "{}", r.body);
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!(r.body["lastDelivery"]["error"], "503");
    // A metadata address is refused when sending, whatever was stored.
    sqlx::query("UPDATE alert_contact_points SET settings = $1")
        .bind(json!({ "url": "http://169.254.169.254/latest", "language": "de" }).to_string())
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.call(&Who::Owner, Method::POST, &path, None).await;
    assert_eq!((r.body["ok"].as_bool(), r.body["result"].as_str()), (Some(false), Some("blocked")), "{}", r.body);
    // At most 5 per minute and contact point.
    for _ in 0..2 {
        t.call(&Who::Owner, Method::POST, &path, None).await;
    }
    let r = t.call(&Who::Owner, Method::POST, &path, None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.body);
    let tested: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'alert_contact_point.tested'")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!(tested, 5);
    let summaries: Vec<(String,)> =
        sqlx::query_as("SELECT summary FROM audit_events").fetch_all(&t.state.db).await.unwrap();
    assert!(summaries.iter().all(|(s,)| !s.contains(&secret) && !s.contains("/hook")));
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn panels_show_the_state_of_their_rules() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let viewer = t.as_role("viewer").await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    let model = json!({ "schemaVersion": 2, "title": "Lager", "timeRange": { "from": "now-6h", "to": "now" },
        "panels": [{ "id": "p1", "type": "table", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
            "targets": [{ "refId": "A", "datasourceId": ds, "query": { "sql": "SELECT host, v FROM m" } }] }] });
    let r = t.call(&Who::Owner, Method::POST, "/dashboards", Some(json!({ "model": model }))).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let dashboard = r.body["id"].as_str().unwrap().to_string();
    let rule = t.rule(&ds, &cp, json!({ "dashboardId": dashboard, "panelId": "p1" })).await;
    scheduler::run_due(&t.state).await.unwrap();
    let r = t.call(&viewer, Method::GET, &format!("/alerting/panels?dashboardId={dashboard}"), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let panel = &r.body["items"][0];
    assert_eq!((panel["panelId"].as_str(), panel["state"].as_str()), (Some("p1"), Some("firing")), "{}", r.body);
    assert_eq!(panel["rules"][0]["id"], rule.as_str());
    assert_eq!(panel["rules"][0]["condition"], json!({ "op": "gt", "value": 1.5 }));
    // A viewer may not read the source: the state, without labels or values.
    assert_eq!(panel["rules"][0]["dataHidden"], true, "{}", r.body);
    assert_eq!(panel["rules"][0]["instances"][0]["state"], "firing");
    assert_eq!(panel["rules"][0]["instances"][0]["lastValue"], Value::Null);
    assert_eq!(panel["rules"][0]["instances"][0]["labels"], json!({}));
    assert_eq!(panel["silenced"], false);
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/panels?dashboardId={dashboard}"), None).await;
    let owner_rule = &r.body["items"][0]["rules"][0];
    assert_eq!(owner_rule["dataHidden"], false, "{}", r.body);
    assert_eq!(owner_rule["instances"][0]["lastValue"], 2.0);
    assert_eq!(owner_rule["instances"][0]["labels"], json!({ "__field__": "v", "host": "a" }));
    let unknown = uuid::Uuid::now_v7();
    let r = t.call(&viewer, Method::GET, &format!("/alerting/panels?dashboardId={unknown}"), None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    // `alerts:read` without read access to the dashboard: no badge.
    let role = json!({ "name": "Nur Alarme", "description": "", "permissions": ["alerts:read"] });
    let r = t.call(&Who::Owner, Method::POST, "/roles", Some(role)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let alerts_only = t.as_role(r.body["id"].as_str().unwrap()).await;
    let r = t.call(&alerts_only, Method::GET, &format!("/alerting/panels?dashboardId={dashboard}"), None).await;
    assert!(matches!(r.status, StatusCode::FORBIDDEN | StatusCode::NOT_FOUND), "{}", r.body);
    assert!(!r.body.to_string().contains(&rule));
    t.finish().await;
}

/// A mail server without TLS that refuses recipients with `refuse` in the address and records
/// every accepted `RCPT TO`.
async fn fake_smtp() -> (u16, Arc<Mutex<Vec<String>>>) {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let accepted = Arc::new(Mutex::new(Vec::new()));
    let log = accepted.clone();
    tokio::spawn(async move {
        loop {
            let Ok((socket, _)) = listener.accept().await else { return };
            let log = log.clone();
            tokio::spawn(async move {
                let (read, mut write) = socket.into_split();
                let mut lines = BufReader::new(read).lines();
                let _ = write.write_all(b"220 fake\r\n").await;
                let mut in_data = false;
                let mut to = String::new();
                while let Ok(Some(line)) = lines.next_line().await {
                    let answer: &[u8] = if in_data {
                        if line != "." {
                            continue;
                        }
                        in_data = false;
                        log.lock().unwrap().push(to.clone());
                        b"250 queued\r\n"
                    } else if let Some(rest) = line.strip_prefix("RCPT TO:<") {
                        to = rest.trim_end_matches('>').to_string();
                        if to.contains("refuse") { b"550 no such user\r\n" } else { b"250 ok\r\n" }
                    } else if line == "DATA" {
                        in_data = true;
                        b"354 go on\r\n"
                    } else if line == "QUIT" {
                        let _ = write.write_all(b"221 bye\r\n").await;
                        return;
                    } else {
                        b"250 ok\r\n"
                    };
                    let _ = write.write_all(answer).await;
                }
            });
        }
    });
    (port, accepted)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mail_goes_to_each_recipient_once_and_a_refused_one_does_not_stop_the_others() {
    let (port, accepted) = fake_smtp().await;
    let mut t = TestApp::with_mail(Some(port)).await;
    let ds = t.source().await;
    let body = json!({ "name": "Bereitschaft", "kind": "mail", "language": "en",
                       "recipients": ["refuse@example.de", "lea@example.de"] });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(body)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let cp = r.body["id"].as_str().unwrap().to_string();
    t.rule(&ds, &cp, json!({})).await;
    let channels = Channels(t.state.clone());
    scheduler::run_due(&t.state).await.unwrap();
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    assert_eq!(*accepted.lock().unwrap(), ["lea@example.de"]);
    let (result, sent_to): (String, String) =
        sqlx::query_as("SELECT result, sent_to FROM alert_deliveries").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(result, "mail.recipient_rejected");
    assert_eq!(sent_to, r#"["lea@example.de"]"#);
    // The retry mails only the one not reached.
    t.clock.advance_ms(10_000);
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    assert_eq!(*accepted.lock().unwrap(), ["lea@example.de"], "lea is not mailed twice");
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!(r.body["lastDelivery"]["error"], "mail.recipient_rejected", "{}", r.body);
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sender_that_dies_mid_send_is_repeated_with_the_same_id_and_given_up_after_three() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    t.rule(&ds, &cp, json!({})).await;
    let fake = Fake::default();
    fake.hang.store(true, Ordering::SeqCst);
    scheduler::run_due(&t.state).await.unwrap();
    // A recipient an earlier attempt reached is handed to the next one.
    sqlx::query("UPDATE alert_deliveries SET sent_to = '[\"lea@example.de\"]'").execute(&t.state.db).await.unwrap();
    for _ in 0..3 {
        // The attempt is dropped only once it is inside the send, however slow the machine is to
        // claim it (a fixed wait dropped it before the send on a slow runner), and then it hangs.
        let mut run = Box::pin(outbox::deliver_due(&t.state, &fake));
        let reached = tokio::select! {
            done = &mut run => panic!("it hangs, but it answered {done:?}"),
            notified = tokio::time::timeout(std::time::Duration::from_secs(60), fake.hung.notified()) => notified.is_ok(),
        };
        assert!(reached, "the attempt reaches the receiver");
        assert!(tokio::time::timeout(std::time::Duration::from_millis(200), &mut run).await.is_err(), "it hangs");
        // The sender dies: its attempt is gone, the claim stays.
        drop(run);
        // Claimed: nobody else sends it while the lease lasts.
        assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 0);
        t.clock.advance_ms(5 * MINUTE + 1);
    }
    let sent = fake.take();
    assert_eq!(sent.len(), 3);
    assert!(sent.iter().all(|m| m["deliveryId"] == sent[0]["deliveryId"]), "the same Kalzit-Delivery");
    assert!(fake.seen_sent_to.lock().unwrap().iter().all(|s| s == &["lea@example.de".to_string()]));
    // Every attempt was claimed: given up, not tried a fourth time.
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 0);
    assert!(fake.take().is_empty());
    let (attempts, result, done): (i64, String, Option<i64>) =
        sqlx::query_as("SELECT attempts, result, done_at FROM alert_deliveries").fetch_one(&t.state.db).await.unwrap();
    assert_eq!((attempts, result.as_str(), done.is_some()), (3, "interrupted", true));
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_workers_never_send_the_same_message() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    t.rule(&ds, &cp, json!({})).await;
    scheduler::run_due(&t.state).await.unwrap();
    let fake = Fake::default();
    let (a, b) = tokio::join!(outbox::deliver_due(&t.state, &fake), outbox::deliver_due(&t.state, &fake));
    assert_eq!(a.unwrap() + b.unwrap(), 1);
    assert_eq!(fake.take().len(), 1);
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_source_error_stays_in_the_server_log() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    let broken = json!({ "query": { "query": { "sql": "SELECT geheim FROM nirgends_tabelle" } } });
    let rule = t.rule(&ds, &cp, broken).await;
    scheduler::run_due(&t.state).await.unwrap();
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/rules/{rule}"), None).await;
    assert_eq!(r.body["lastError"], json!({ "code": "alerting.query_failed" }), "{}", r.body);
    assert_eq!(r.body["state"], "error");
    let fake = Fake::default();
    outbox::deliver_due(&t.state, &fake).await.unwrap();
    let sent = fake.take();
    assert_eq!(sent[0]["instances"][0]["error"], json!({ "code": "alerting.query_failed" }));
    for sql in [
        "SELECT COALESCE(last_error, '') FROM alert_rules",
        "SELECT COALESCE(last_error, '') FROM alert_instances",
        "SELECT COALESCE(error, '') FROM alert_history",
        "SELECT message FROM alert_deliveries",
    ] {
        let texts: Vec<(String,)> =
            sqlx::query_as(sqlx::AssertSqlSafe(sql.to_string())).fetch_all(&t.state.db).await.unwrap();
        for (text,) in texts {
            assert!(!text.contains("nirgends") && !text.contains("no such table"), "{sql}: {text}");
        }
    }
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_webhook_never_reaches_kalzit_itself() {
    let mut t = TestApp::new().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    let port = t.state.config.http_addr().unwrap().port();
    for url in [format!("http://127.0.0.1:{port}/api/setup"), format!("http://localhost:{port}/x")] {
        sqlx::query("UPDATE alert_contact_points SET settings = $1")
            .bind(json!({ "url": url, "language": "de" }).to_string())
            .execute(&t.state.db)
            .await
            .unwrap();
        let r = t.call(&Who::Owner, Method::POST, &format!("/alerting/contact-points/{cp}/test"), None).await;
        assert_eq!(
            (r.body["ok"].as_bool(), r.body["result"].as_str()),
            (Some(false), Some("blocked")),
            "{url}: {}",
            r.body
        );
    }
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn previews_need_the_right_to_query_the_source_and_skips_are_stored() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let role = json!({ "name": "Alarmpflege", "description": "", "permissions": ["alerts:read", "alerts:write"] });
    let r = t.call(&Who::Owner, Method::POST, "/roles", Some(role)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let custom = t.as_role(r.body["id"].as_str().unwrap()).await;
    let draft = json!({ "datasourceId": ds, "query": { "query": { "sql": "SELECT host, v FROM m" } },
                        "reduce": { "shape": "frame", "function": "last" }, "condition": { "op": "gt", "value": 1 } });
    let r = t.call(&custom, Method::POST, "/alerting/rules/preview", Some(draft)).await;
    assert!(matches!(r.status, StatusCode::FORBIDDEN | StatusCode::NOT_FOUND), "{}", r.body);
    assert!(r.body.get("series").is_none());

    // A slot that passes while the rule still runs is counted on the rule.
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    let rule = t.rule(&ds, &cp, json!({})).await;
    let started = scheduler::due(&t.state).await.unwrap();
    assert_eq!(started.len(), 1);
    t.clock.advance_ms(MINUTE);
    assert!(scheduler::due(&t.state).await.unwrap().is_empty());
    t.clock.advance_ms(MINUTE);
    assert!(scheduler::due(&t.state).await.unwrap().is_empty());
    scheduler::run(&t.state, &started[0]).await;
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/rules/{rule}"), None).await;
    assert_eq!(r.body["skippedEvaluations"], 1, "{}", r.body);
    t.finish().await;
}

/// A receiver that never answers holds at most its own slots: the messages to other contact
/// points go out while its messages hang.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_blackholed_receiver_does_not_hold_up_the_others() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (slow, _) = t.webhook_named("Schwarzes Loch", "http://127.0.0.1:9/slow").await;
    let (fast, _) = t.webhook_named("Bereitschaft", "http://127.0.0.1:9/fast").await;
    t.rule(&ds, &slow, json!({ "contactPointIds": [slow, fast] })).await;
    scheduler::run_due(&t.state).await.unwrap();
    // Many more messages to the slow one than the worker sends at once, all due earlier.
    t.copies(&slow, 3 * outbox::MAX_IN_FLIGHT as i64).await;
    let fake = Fake::default();
    fake.hang_for.lock().unwrap().push(slow.clone());
    let run = outbox::deliver_due(&t.state, &fake);
    assert!(tokio::time::timeout(std::time::Duration::from_millis(1500), run).await.is_err(), "the slow one hangs");
    let points = fake.seen_points.lock().unwrap().clone();
    assert_eq!(points.iter().filter(|p| **p == fast).count(), 1, "{points:?}");
    assert_eq!(points.iter().filter(|p| **p == slow).count(), outbox::MAX_IN_FLIGHT_PER_CONTACT_POINT, "{points:?}");
    t.finish().await;
}

/// After repeated timeouts the worker pauses a contact point without using up attempts, and
/// sends its messages once the pause is over.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_timeouts_pause_a_contact_point() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    t.rule(&ds, &cp, json!({})).await;
    scheduler::run_due(&t.state).await.unwrap();
    t.copies(&cp, 7).await;
    let fake = Fake::default();
    fake.fail.store(true, Ordering::SeqCst);
    *fake.fail_with.lock().unwrap() = Some("timeout".into());
    let made = outbox::deliver_due(&t.state, &fake).await.unwrap();
    assert!((outbox::BREAKER_FAILURES as usize..8).contains(&made), "{made}");
    let until = t.state.alerting.breakers.open_until(&cp, t.now()).expect("paused");
    assert_eq!(until, t.now() + outbox::BREAKER_OPEN_MS);
    let paused = t
        .count(&format!(
            "SELECT COUNT(*) FROM alert_deliveries WHERE result = 'circuit_open' AND attempts = 0 \
             AND next_attempt_at = {until}"
        ))
        .await;
    assert_eq!(paused, 8 - made as i64);
    // Nothing goes out while paused, everything after.
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 0);
    t.clock.advance_ms(outbox::BREAKER_OPEN_MS + 1);
    fake.fail.store(false, Ordering::SeqCst);
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 8);
    assert_eq!(fake.take().len(), 8);
    assert!(t.state.alerting.breakers.open_until(&cp, t.now()).is_none());
    t.finish().await;
}

/// Messages beyond the organization's hourly limit are not sent, and beyond its waiting limit
/// not queued; both are in the history with their result. A resolve that is owed is exempt from
/// both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_organization_has_hourly_and_waiting_limits() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    t.rule(&ds, &cp, json!({})).await;
    t.org_setting("alerting.max_messages_per_org_hour", json!(1)).await;
    scheduler::run_due(&t.state).await.unwrap();
    t.copies(&cp, 2).await;
    let fake = Fake::default();
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 3);
    assert_eq!(fake.take().len(), 1);
    assert_eq!(
        t.count("SELECT COUNT(*) FROM alert_deliveries WHERE result = 'rate_limited' AND done_at IS NOT NULL").await,
        2
    );
    let r = t.call(&Who::Owner, Method::GET, "/alerting/history?kind=delivery", None).await;
    let results: Vec<&str> =
        r.body["items"].as_array().unwrap().iter().map(|e| e["result"].as_str().unwrap()).collect();
    assert_eq!(results.iter().filter(|r| **r == "rate_limited").count(), 2, "{}", r.body);
    // Held back by a limit: no failed delivery of the contact point.
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!(r.body["lastDelivery"]["ok"], true, "{}", r.body);

    // The hour is used up, but the resolve of the reported firing still goes out.
    t.write("UPDATE m SET v = 1.0").await;
    assert_eq!(t.next_minute().await, 1);
    assert_eq!(outbox::deliver_due(&t.state, &fake).await.unwrap(), 1);
    let sent = fake.take();
    assert_eq!((sent.len(), sent[0]["event"].as_str()), (1, Some("resolved")));

    // With as many messages waiting as allowed, a firing is not queued, its resolve is.
    t.copies(&cp, outbox::MAX_PENDING_PER_ORG).await;
    t.write("UPDATE m SET v = 2.0").await;
    assert_eq!(t.next_minute().await, 1);
    let (result, done, attempts): (String, Option<i64>, i64) =
        sqlx::query_as("SELECT result, done_at, attempts FROM alert_deliveries WHERE result = 'queue_full'")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!((result.as_str(), done.is_some(), attempts), ("queue_full", true, 0));
    let r = t.call(&Who::Owner, Method::GET, "/alerting/history?kind=delivery", None).await;
    let full = r.body["items"].as_array().unwrap().iter().find(|e| e["result"] == "queue_full").cloned();
    assert_eq!(full.map(|e| (e["event"].clone(), e["attempt"].clone())), Some((json!("firing"), json!(0))));
    t.write("UPDATE m SET v = 1.0").await;
    assert_eq!(t.next_minute().await, 1);
    assert_eq!(
        t.count("SELECT COUNT(*) FROM alert_deliveries WHERE event = 'resolved' AND done_at IS NULL").await,
        1,
        "the second resolve waits to be sent"
    );
    t.finish().await;
}

/// A contact point whose receiver is gone fills only its own queue: the organization's other
/// contact points keep getting messages, and what waits too long is given up.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dead_contact_point_does_not_lock_out_its_organization() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (dead, _) = t.webhook_named("Weg", "http://127.0.0.1:9/dead").await;
    let (alive, _) = t.webhook_named("Da", "http://127.0.0.1:9/alive").await;
    t.rule(&ds, &dead, json!({ "contactPointIds": [dead, alive] })).await;
    scheduler::run_due(&t.state).await.unwrap();
    t.copies(&dead, outbox::MAX_PENDING_PER_CONTACT_POINT).await;
    // Resolve and fire again: a new firing for both contact points.
    t.write("UPDATE m SET v = 1.0").await;
    t.next_minute().await;
    t.write("UPDATE m SET v = 2.0").await;
    t.next_minute().await;
    let firing = |cp: &str| {
        format!(
            "SELECT COUNT(*) FROM alert_deliveries WHERE contact_point_id = '{cp}' AND event = 'firing' \
             AND result = 'queue_full'"
        )
    };
    assert_eq!(t.count(&firing(&dead)).await, 1);
    assert_eq!(t.count(&firing(&alive)).await, 0);
    assert_eq!(
        t.count(&format!(
            "SELECT COUNT(*) FROM alert_deliveries WHERE contact_point_id = '{alive}' AND done_at IS NULL"
        ))
        .await,
        3
    );
    // An hour later, whatever still waits is given up and in the history.
    t.clock.advance_ms(outbox::MAX_WAIT_MS + 1);
    let fake = Fake::default();
    fake.hang_for.lock().unwrap().push(dead.clone());
    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), outbox::deliver_due(&t.state, &fake)).await;
    assert!(t.count("SELECT COUNT(*) FROM alert_deliveries WHERE result = 'expired'").await >= 100);
    let r = t.call(&Who::Owner, Method::GET, "/alerting/history?kind=delivery&limit=200", None).await;
    assert!(r.body["items"].as_array().unwrap().iter().any(|e| e["result"] == "expired"), "{}", r.body);
    t.finish().await;
}

/// A message recorded while slow sends hold slots goes out at once, not when they end.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_message_does_not_wait_for_slow_sends() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (slow, _) = t.webhook_named("Langsam", "http://127.0.0.1:9/slow").await;
    let (fast, _) = t.webhook_named("Schnell", "http://127.0.0.1:9/fast").await;
    t.rule(&ds, &slow, json!({ "contactPointIds": [slow, fast] })).await;
    scheduler::run_due(&t.state).await.unwrap();
    t.copies(&slow, 4).await;
    // The message to the fast one is not due yet when the run starts.
    sqlx::query("UPDATE alert_deliveries SET next_attempt_at = $1 WHERE contact_point_id = $2")
        .bind(t.now() + 3_600_000)
        .bind(&fast)
        .execute(&t.state.db)
        .await
        .unwrap();
    let fake = Fake::default();
    fake.hang_for.lock().unwrap().push(slow.clone());
    let sent_fast = || fake.seen_points.lock().unwrap().contains(&fast);
    let check = async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!sent_fast());
        sqlx::query("UPDATE alert_deliveries SET next_attempt_at = $1 WHERE contact_point_id = $2")
            .bind(t.now())
            .bind(&fast)
            .execute(&t.state.db)
            .await
            .unwrap();
        t.state.alerting.outbox.notify_one();
        let started = std::time::Instant::now();
        while !sent_fast() {
            assert!(started.elapsed() < std::time::Duration::from_secs(5), "the new message waited");
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    };
    tokio::select! {
        _ = outbox::deliver_due(&t.state, &fake) => panic!("the run ended while sends hang"),
        () = check => {}
    }
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn contact_points_and_test_sends_are_limited_per_organization() {
    let mut t = TestApp::new().await;
    t.org_setting("alerting.max_contact_points_per_org", json!(5)).await;
    let mut points = Vec::new();
    for i in 0..5 {
        points.push(t.webhook_named(&format!("Punkt {i}"), "http://127.0.0.1:9/hook").await.0);
    }
    let body = json!({ "name": "Punkt 5", "kind": "webhook", "language": "de", "url": "http://127.0.0.1:9/hook" });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(body)).await;
    assert_eq!(
        (r.status, r.body["error"]["reason"].as_str()),
        (StatusCode::CONFLICT, Some("alerts.too_many_contact_points_in_org")),
        "{}",
        r.body
    );
    assert_eq!(r.body["error"]["params"]["max"], "5", "{}", r.body);
    // 4 per contact point stays below its own limit; the organization's 20 are used up.
    for i in 0..scheduler::TESTS_PER_ORG_MINUTE as usize {
        let path = format!("/alerting/contact-points/{}/test", points[i % 5]);
        let r = t.call(&Who::Owner, Method::POST, &path, None).await;
        assert_eq!(r.status, StatusCode::OK, "{i}: {}", r.body);
    }
    let r = t.call(&Who::Owner, Method::POST, &format!("/alerting/contact-points/{}/test", points[0]), None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.body);
    t.finish().await;
}

/// Viewers and editors who may not read or query a rule's source see states and counts, not
/// what the data says: no labels, values, fingerprints or error parameters, in rules, instances,
/// history and the silence preview, and nothing to probe hidden labels with.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn people_without_source_rights_see_states_not_data() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    let rule = t.rule(&ds, &cp, json!({})).await;
    // A label value longer than allowed: an error with parameters (the server's limits).
    let long = json!({ "name": "Lange Labels",
                       "query": { "query": { "sql": "SELECT substr(hex(zeroblob(200)), 1, 300) AS host, v FROM m" } } });
    let broken = t.rule(&ds, &cp, long).await;
    scheduler::run_due(&t.state).await.unwrap();
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/rules/{broken}"), None).await;
    let label_error = json!({ "code": "alerting.label_too_long", "params": { "what": "value", "max": "256" } });
    assert_eq!(r.body["lastError"], label_error, "{}", r.body);
    assert_eq!(r.body["dataHidden"], false);
    let r = t.call(&Who::Owner, Method::GET, "/alerting/history?label=host=a", None).await;
    assert!(!r.body["items"].as_array().unwrap().is_empty(), "{}", r.body);
    // The label filter is case-sensitive.
    let r = t.call(&Who::Owner, Method::GET, "/alerting/history?label=host=A", None).await;
    assert_eq!(r.body["items"], json!([]), "{}", r.body);
    // A silence on a data label.
    let silence = json!({ "matchers": [{ "label": "host", "op": "=", "value": "a" }],
                          "endsAt": t.now() + 3_600_000, "comment": "Wartung" });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/silences", Some(silence)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/rules/{rule}"), None).await;
    assert_eq!(r.body["instances"][0]["silencedBy"].as_array().unwrap().len(), 1, "{}", r.body);
    let by_host = json!({ "matchers": [{ "label": "host", "op": "=", "value": "a" }] });
    let by_name = json!({ "matchers": [{ "label": "alertname", "op": "=", "value": "Lager-API Latenz" }] });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/silences/preview", Some(by_host.clone())).await;
    assert_eq!(r.body["items"][0]["labels"]["host"], "a", "{}", r.body);

    let viewer = t.as_role("viewer").await;
    let role = json!({ "name": "Alarmpflege", "description": "", "permissions": ["alerts:read", "alerts:write"] });
    let r = t.call(&Who::Owner, Method::POST, "/roles", Some(role)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let editor_without_source = t.as_role(r.body["id"].as_str().unwrap()).await;
    for who in [viewer, editor_without_source.clone()] {
        let r = t.call(&who, Method::GET, &format!("/alerting/rules/{rule}"), None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        assert_eq!((r.body["dataHidden"].as_bool(), r.body["state"].as_str()), (Some(true), Some("firing")));
        let instance = &r.body["instances"][0];
        assert_eq!((&instance["labels"], &instance["lastValue"]), (&json!({}), &Value::Null), "{}", r.body);
        assert_eq!(instance["state"], "firing");
        assert!(instance["fingerprint"].as_str().unwrap().starts_with("hidden-"), "{}", r.body);
        // Silences are matched by the rule's name only: the silence on `host` does not show.
        assert_eq!(instance["silencedBy"], json!([]), "{}", r.body);
        let r = t.call(&who, Method::GET, &format!("/alerting/rules/{broken}"), None).await;
        assert_eq!(r.body["lastError"], label_error, "{}", r.body);
        let r = t.call(&who, Method::GET, "/alerting/rules", None).await;
        assert!(r.body["items"].as_array().unwrap().iter().all(|i| i["dataHidden"] == true), "{}", r.body);
        let r = t.call(&who, Method::GET, "/alerting/history", None).await;
        let items = r.body["items"].as_array().unwrap();
        assert!(!items.is_empty());
        for e in items {
            assert_eq!((&e["dataHidden"], &e["labels"], &e["value"]), (&json!(true), &json!({}), &Value::Null), "{e}");
            assert!(e["fingerprint"].as_str().unwrap().starts_with("hidden-"), "{e}");
            let error = &e["error"];
            assert!(error.is_null() || error == &label_error || error.get("params").is_none(), "{e}");
        }
        // A label filter does not tell which hidden labels exist.
        let r = t.call(&who, Method::GET, "/alerting/history?label=host=a", None).await;
        assert_eq!(r.body["items"], json!([]), "{}", r.body);
    }
    // The silence preview neither shows nor matches hidden labels.
    let r = t.call(&editor_without_source, Method::POST, "/alerting/silences/preview", Some(by_host)).await;
    assert_eq!((r.status, &r.body["items"]), (StatusCode::OK, &json!([])), "{}", r.body);
    let r = t.call(&editor_without_source, Method::POST, "/alerting/silences/preview", Some(by_name)).await;
    let item = &r.body["items"][0];
    assert_eq!((&item["labels"], &item["dataHidden"]), (&json!({}), &json!(true)), "{}", r.body);
    assert!(item["fingerprint"].as_str().unwrap().starts_with("hidden-"), "{}", r.body);
    t.finish().await;
}

/// Two series that flap in antiphase: every evaluation resolves one and fires the other. The
/// resolves go in messages of their own and always go out; the firings stay under the hourly
/// limit.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resolves_do_not_carry_firings_past_the_hourly_limit() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    t.write("INSERT INTO m VALUES ('b', 1.0)").await;
    t.rule(&ds, &cp, json!({})).await;
    t.org_setting("alerting.max_messages_per_org_hour", json!(1)).await;
    let fake = Fake::default();
    scheduler::run_due(&t.state).await.unwrap();
    outbox::deliver_due(&t.state, &fake).await.unwrap();
    for minute in 0..4 {
        let (up, down) = if minute % 2 == 0 { ("b", "a") } else { ("a", "b") };
        t.write(&format!("UPDATE m SET v = 2.0 WHERE host = '{up}'; UPDATE m SET v = 1.0 WHERE host = '{down}'")).await;
        t.next_minute().await;
        outbox::deliver_due(&t.state, &fake).await.unwrap();
    }
    let sent = fake.take();
    let events: Vec<&str> = sent.iter().map(|m| m["event"].as_str().unwrap()).collect();
    // The first firing only; then one resolve per minute, each in a message of its own.
    assert_eq!(events, ["firing", "resolved", "resolved", "resolved", "resolved"], "{events:?}");
    assert!(sent.iter().all(|m| m["instances"].as_array().unwrap().len() == 1));
    assert_eq!(
        t.count("SELECT COUNT(*) FROM alert_deliveries WHERE event = 'firing' AND result = 'rate_limited'").await,
        4
    );
    t.finish().await;
}

/// A resolve that is owed does not expire with the messages that waited too long.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_owed_resolve_does_not_expire() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let (cp, _) = t.webhook("http://127.0.0.1:9/hook").await;
    t.rule(&ds, &cp, json!({})).await;
    let fake = Fake::default();
    scheduler::run_due(&t.state).await.unwrap();
    outbox::deliver_due(&t.state, &fake).await.unwrap();
    t.copies(&cp, 1).await;
    t.write("UPDATE m SET v = 1.0").await;
    t.next_minute().await;
    t.clock.advance_ms(outbox::MAX_WAIT_MS + 1);
    fake.take();
    outbox::deliver_due(&t.state, &fake).await.unwrap();
    let sent = fake.take();
    assert_eq!(sent.iter().map(|m| m["event"].as_str().unwrap()).collect::<Vec<_>>(), ["resolved"]);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_deliveries WHERE event = 'firing' AND result = 'expired'").await, 1);
    t.finish().await;
}

/// A webhook receiver over HTTPS with a self-signed certificate for `localhost`: its URL, and the
/// requests it got.
#[expect(clippy::disallowed_methods, reason = "a webhook receiver, not an API route")]
async fn tls_receiver() -> (String, Arc<Mutex<Vec<Bytes>>>) {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let ck = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let (cert, key) = (ck.cert.pem(), ck.signing_key.serialize_pem());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    let app = Router::new().route(
        "/hook",
        axum::routing::post(move |body: Bytes| {
            let s = s.clone();
            async move {
                s.lock().unwrap().push(body);
                StatusCode::NO_CONTENT
            }
        }),
    );
    let tls = axum_server::tls_rustls::RustlsConfig::from_pem(cert.into_bytes(), key.into_bytes()).await.unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(
        async move { axum_server::from_tcp_rustls(listener, tls).unwrap().serve(app.into_make_service()).await },
    );
    (format!("https://localhost:{port}/hook"), seen)
}

/// A webhook to a self-signed receiver is refused until "Don't verify certificate" is on; turning
/// it on and off is audited; mail has no such switch, and Slack needs its URL again to change it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_webhook_skips_the_certificate_check_only_when_told() {
    let mut t = TestApp::new().await;
    let (url, seen) = tls_receiver().await;
    let (cp, _) = t.webhook(&url).await;
    let test = format!("/alerting/contact-points/{cp}/test");
    let r = t.call(&Who::Owner, Method::POST, &test, None).await;
    assert_eq!(r.body["ok"].as_bool(), Some(false), "refused without the switch: {}", r.body);
    assert!(seen.lock().unwrap().is_empty());

    let path = format!("/alerting/contact-points/{cp}");
    let version = t.call(&Who::Owner, Method::GET, &path, None).await.body["version"].as_i64().unwrap();
    let body = json!({ "name": "Lager-Webhook", "kind": "webhook", "language": "de", "url": url,
                       "tlsSkipVerify": true, "version": version });
    // Only those who manage contact points may set it.
    let editor = t.as_role("editor").await;
    let r = t.call(&editor, Method::PUT, &path, Some(body.clone())).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let r = t.call(&Who::Owner, Method::PUT, &path, Some(body)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["tlsSkipVerify"], true, "{}", r.body);
    let r = t.call(&Who::Owner, Method::POST, &test, None).await;
    assert_eq!((r.body["ok"].as_bool(), r.body["result"].as_str()), (Some(true), Some("ok")), "{}", r.body);
    assert_eq!(seen.lock().unwrap().len(), 1);

    let version = t.call(&Who::Owner, Method::GET, &path, None).await.body["version"].as_i64().unwrap();
    let body = json!({ "name": "Lager-Webhook", "kind": "webhook", "language": "de", "url": url, "version": version });
    let r = t.call(&Who::Owner, Method::PUT, &path, Some(body)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["tlsSkipVerify"], false, "{}", r.body);
    let actions: Vec<(String,)> = sqlx::query_as(
        "SELECT action FROM audit_events WHERE action LIKE 'alert_contact_point.tls_verify_%' ORDER BY rowid",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    let actions: Vec<&str> = actions.iter().map(|a| a.0.as_str()).collect();
    assert_eq!(actions, ["alert_contact_point.tls_verify_off", "alert_contact_point.tls_verify_on"]);

    // Slack keeps its URL as the secret: changing the switch needs it again.
    let slack = json!({ "name": "Kanal", "kind": "slack", "language": "de", "url": url });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(slack)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let slack_path = format!("/alerting/contact-points/{}", r.body["id"].as_str().unwrap());
    let version = r.body["version"].as_i64().unwrap();
    let without_url =
        json!({ "name": "Kanal", "kind": "slack", "language": "de", "tlsSkipVerify": true, "version": version });
    let r = t.call(&Who::Owner, Method::PUT, &slack_path, Some(without_url)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "alerts.chat_url_resend", "{}", r.body);
    let with_url = json!({ "name": "Kanal", "kind": "slack", "language": "de", "url": url,
                           "tlsSkipVerify": true, "version": version });
    let r = t.call(&Who::Owner, Method::PUT, &slack_path, Some(with_url)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(r.body.get("url").is_none_or(Value::is_null), "the URL is never answered: {}", r.body);

    // Mail goes through the server's mail settings, and over http:// nothing is encrypted.
    let mail = json!({ "name": "Bereitschaft", "kind": "mail", "language": "de",
                       "recipients": ["bereitschaft@mousewerk.test"], "tlsSkipVerify": true });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(mail)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "alerts.tls_skip_unsupported", "{}", r.body);
    assert_eq!(r.body["error"]["field"], "tlsSkipVerify", "{}", r.body);
    let plain = json!({ "name": "Klartext", "kind": "webhook", "language": "de",
                        "url": url.replace("https://", "http://"), "tlsSkipVerify": true });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(plain)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "alerts.tls_skip_needs_https", "{}", r.body);
    t.finish().await;
}

/// One issue of the mock Jira.
#[derive(Clone)]
struct MockIssue {
    id: String,
    key: String,
    fields: Value,
    done: bool,
    comments: Vec<Value>,
}

/// A Jira Cloud stand-in: issues, comments, transitions, label search and what the form reads.
/// It records every request with its `Authorization` header.
#[derive(Default)]
struct MockJiraState {
    issues: Vec<MockIssue>,
    requests: Vec<(String, String, Option<String>)>,
    /// No transition is offered from the issue's status.
    no_transitions: bool,
    /// The next issue creation answers `429` with `Retry-After: 30`.
    slow_down_once: bool,
    /// The next issue creation makes the issue but answers `503`: the answer is lost.
    lose_create_once: bool,
    /// Searches that would find an issue and answer none, as Jira Cloud's search before it
    /// catches up.
    lagging_searches: usize,
}

struct MockJira {
    addr: SocketAddr,
    state: Arc<Mutex<MockJiraState>>,
    /// Served over https with a self-signed certificate for `localhost`.
    tls: bool,
}

impl MockJira {
    fn url(&self) -> String {
        if self.tls { format!("https://localhost:{}/", self.addr.port()) } else { format!("http://{}/", self.addr) }
    }

    fn issues(&self) -> Vec<MockIssue> {
        self.state.lock().unwrap().issues.clone()
    }

    /// Requests that change something in Jira (a search reads).
    fn writes(&self) -> Vec<String> {
        let s = self.state.lock().unwrap();
        s.requests
            .iter()
            .filter(|(m, p, _)| m == "POST" && !p.ends_with("/search/jql"))
            .map(|(_, p, _)| p.clone())
            .collect()
    }

    fn close(&self, key: &str) {
        let mut s = self.state.lock().unwrap();
        s.issues.iter_mut().find(|i| i.key == key).unwrap().done = true;
    }
}

fn mock_issue_view(i: &MockIssue) -> Value {
    json!({ "id": i.id, "key": i.key,
            "fields": { "status": { "statusCategory": { "key": if i.done { "done" } else { "new" } } } } })
}

fn mock_answer(state: &Arc<Mutex<MockJiraState>>, method: &Method, path: &str, body: &[u8]) -> (StatusCode, Value) {
    let mut s = state.lock().unwrap();
    let Some(rest) = path.strip_prefix("/rest/api/3/") else { return (StatusCode::NOT_FOUND, json!({})) };
    let parts: Vec<&str> = rest.split('/').collect();
    let body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let find = |s: &MockJiraState, id: &str| s.issues.iter().position(|i| i.id == id || i.key == id);
    match (method.as_str(), parts.as_slice()) {
        ("GET", ["myself"]) => (StatusCode::OK, json!({ "accountId": "a-1", "displayName": "Kalzit Alerts" })),
        ("POST", ["search", "jql"]) => {
            let jql = body["jql"].as_str().unwrap_or_default().to_string();
            let label = jql.split("labels = \"").nth(1).and_then(|r| r.split('"').next()).unwrap_or_default();
            let mut found: Vec<&MockIssue> = s
                .issues
                .iter()
                .filter(|i| i.fields["labels"].as_array().is_some_and(|l| l.iter().any(|x| x == label)))
                .collect();
            found.reverse();
            if !found.is_empty() && s.lagging_searches > 0 {
                s.lagging_searches -= 1;
                return (StatusCode::OK, json!({ "issues": [] }));
            }
            let max = body["maxResults"].as_u64().unwrap_or(50) as usize;
            (StatusCode::OK, json!({ "issues": found.into_iter().take(max).map(mock_issue_view).collect::<Vec<_>>() }))
        }
        ("POST", ["issue"]) => {
            if s.slow_down_once {
                s.slow_down_once = false;
                return (StatusCode::TOO_MANY_REQUESTS, json!({ "errorMessages": ["Rate limit"] }));
            }
            let n = s.issues.len() + 1;
            let issue = MockIssue {
                id: (10_000 + n).to_string(),
                key: format!("OPS-{n}"),
                fields: body["fields"].clone(),
                done: false,
                comments: Vec::new(),
            };
            let answer = json!({ "id": issue.id, "key": issue.key });
            s.issues.push(issue);
            if s.lose_create_once {
                s.lose_create_once = false;
                return (StatusCode::SERVICE_UNAVAILABLE, json!({ "errorMessages": ["Gateway"] }));
            }
            (StatusCode::CREATED, answer)
        }
        ("GET", ["issue", id]) => match find(&s, id) {
            Some(at) => (StatusCode::OK, mock_issue_view(&s.issues[at])),
            None => (StatusCode::NOT_FOUND, json!({ "errorMessages": ["Issue does not exist"] })),
        },
        ("POST", ["issue", id, "comment"]) => match find(&s, id) {
            Some(at) => {
                s.issues[at].comments.push(body["body"].clone());
                (StatusCode::CREATED, json!({ "id": "c" }))
            }
            None => (StatusCode::NOT_FOUND, json!({})),
        },
        ("GET", ["issue", _, "transitions"]) => {
            let list = if s.no_transitions {
                json!([])
            } else {
                json!([{ "id": "31", "name": "Erledigt", "to": { "id": "10001", "name": "Erledigt" } }])
            };
            (StatusCode::OK, json!({ "transitions": list }))
        }
        ("POST", ["issue", id, "transitions"]) => {
            let at = find(&s, id).unwrap();
            assert_eq!(body["transition"]["id"], "31");
            s.issues[at].done = true;
            (StatusCode::NO_CONTENT, Value::Null)
        }
        ("GET", ["issue", "createmeta", "OPS", "issuetypes"]) => {
            (StatusCode::OK, json!({ "issueTypes": [{ "id": "10004", "name": "Störung" }], "total": 1 }))
        }
        ("GET", ["issue", "createmeta", "OPS", "issuetypes", "10004"]) => (
            StatusCode::OK,
            json!({ "fields": [
                { "fieldId": "summary", "name": "Zusammenfassung", "required": true, "schema": { "type": "string" } },
                { "fieldId": "customfield_10010", "name": "Team", "required": true,
                  "schema": { "type": "option", "custom": "com.atlassian.jira.plugin.system.customfieldtypes:select" },
                  "allowedValues": [{ "value": "Lager" }] },
                { "fieldId": "customfield_10011", "name": "Freigabe durch", "required": true, "schema": { "type": "user" } },
            ] }),
        ),
        ("GET", ["mypermissions"]) => (
            StatusCode::OK,
            json!({ "permissions": {
                "CREATE_ISSUES": { "havePermission": true },
                "ADD_COMMENTS": { "havePermission": true },
                "TRANSITION_ISSUES": { "havePermission": false },
            } }),
        ),
        ("GET", ["project", "search"]) => {
            (StatusCode::OK, json!({ "values": [{ "key": "OPS", "name": "Betrieb" }], "isLast": true }))
        }
        ("GET", ["priority", "search"]) => {
            (StatusCode::OK, json!({ "values": [{ "id": "1", "name": "Höchste" }, { "id": "3", "name": "Mittel" }] }))
        }
        ("GET", ["project", "OPS", "statuses"]) => {
            (StatusCode::OK, json!([{ "id": "10004", "statuses": [{ "id": "10001", "name": "Erledigt" }] }]))
        }
        _ => (StatusCode::NOT_FOUND, json!({ "errorMessages": ["unknown"] })),
    }
}

async fn mock_jira() -> MockJira {
    mock_jira_on(false).await
}

async fn mock_jira_on(tls: bool) -> MockJira {
    let state = Arc::new(Mutex::new(MockJiraState::default()));
    let shared = state.clone();
    let app = Router::new().fallback(move |method: Method, uri: axum::http::Uri, headers: HeaderMap, body: Bytes| {
        let state = shared.clone();
        async move {
            let auth = headers.get(header::AUTHORIZATION).map(|v| v.to_str().unwrap().to_string());
            state.lock().unwrap().requests.push((method.to_string(), uri.path().to_string(), auth));
            let (status, value) = mock_answer(&state, &method, uri.path(), &body);
            let mut response = axum::response::Response::new(Body::from(if value.is_null() {
                String::new()
            } else {
                value.to_string()
            }));
            *response.status_mut() = status;
            if status == StatusCode::TOO_MANY_REQUESTS {
                response.headers_mut().insert(header::RETRY_AFTER, "30".parse().unwrap());
            }
            response
        }
    });
    if tls {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let ck = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
        let config = axum_server::tls_rustls::RustlsConfig::from_pem(
            ck.cert.pem().into_bytes(),
            ck.signing_key.serialize_pem().into_bytes(),
        )
        .await
        .unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum_server::from_tcp_rustls(listener, config).unwrap().serve(app.into_make_service()).await
        });
        return MockJira { addr, state, tls };
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    MockJira { addr, state, tls }
}

const JIRA_TOKEN: &str = "ATATT3xJiraTokenNurFuerTests0815";

impl TestApp {
    /// A Jira contact point on the mock; `extra` is merged into its `jira` settings.
    async fn jira(&mut self, jira: &MockJira, extra: Value) -> String {
        let mut settings = json!({
            "deployment": "cloud", "url": jira.url(), "email": "kalzit-alerts@sunstone.example",
            "project": "ops", "issueType": "10004", "issueTypeName": "Störung",
            "summary": "[Kalzit] {group}: {count} feuern", "intro": "Gemeldet von Kalzit für {org}.",
            "labels": ["kalzit", "betrieb"],
        });
        for (k, v) in extra.as_object().unwrap() {
            settings[k] = v.clone();
        }
        let body = json!({ "name": "Jira Betrieb", "kind": "jira", "language": "de", "jira": settings,
                           "token": JIRA_TOKEN });
        let r = self.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(body)).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        assert!(!r.body.to_string().contains(JIRA_TOKEN), "{}", r.body);
        r.body["id"].as_str().unwrap().to_string()
    }
}

fn comment_text(comment: &Value) -> String {
    comment.to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jira_opens_one_issue_per_alert_and_comments_until_it_is_closed() {
    let mut t = TestApp::new().await;
    let jira = mock_jira().await;
    let ds = t.source().await;
    let cp = t.jira(&jira, json!({})).await;
    let r = t.call(&Who::Owner, Method::GET, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!((r.body["kind"].as_str(), r.body["host"].as_str()), (Some("jira"), Some("127.0.0.1")), "{}", r.body);
    assert_eq!(r.body["jira"]["project"], "OPS", "the key is stored in capitals");
    assert_eq!(r.body["jira"]["onResolve"], "comment");
    let rule = t.rule(&ds, &cp, json!({ "labels": { "team": "lager", "severity": "critical" } })).await;
    let channels = Channels(t.state.clone());

    // Fires: one issue, with the fingerprint label, through the contact point's own access.
    scheduler::run_due(&t.state).await.unwrap();
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let issues = jira.issues();
    assert_eq!(issues.len(), 1);
    let fields = &issues[0].fields;
    assert_eq!(fields["project"]["key"], "OPS");
    assert_eq!(fields["issuetype"]["id"], "10004");
    assert_eq!(fields["summary"], "[Kalzit] Lager-API Latenz: 1 feuern");
    let labels: Vec<&str> = fields["labels"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect();
    assert_eq!(&labels[..2], ["kalzit", "betrieb"]);
    let fingerprint = labels[2].strip_prefix("kalzit-").unwrap().to_string();
    assert_eq!(fingerprint.len(), 12);
    assert_eq!(fields["description"]["type"], "doc", "Cloud gets a document");
    assert!(fields["description"].to_string().contains("Gemeldet von Kalzit für MouseWerk."));
    let basic = base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        format!("kalzit-alerts@sunstone.example:{JIRA_TOKEN}"),
    );
    {
        let s = jira.state.lock().unwrap();
        assert!(s.requests.iter().all(|(_, _, auth)| auth.as_deref() == Some(format!("Basic {basic}").as_str())));
        // Before it opened the issue, Kalzit searched the label.
        assert_eq!(s.requests[0].1, "/rest/api/3/search/jql");
    }
    let kept: (String, String) =
        sqlx::query_as("SELECT fingerprint, issue_key FROM alert_jira_issues").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(kept, (fingerprint.clone(), "OPS-1".to_string()));

    // Still firing: nothing new. Resolved: a comment, the issue stays as it is.
    assert_eq!(t.next_minute().await, 1);
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 0);
    t.write("UPDATE m SET v = 1.0").await;
    t.next_minute().await;
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let issue = &jira.issues()[0];
    assert_eq!(issue.comments.len(), 1);
    assert!(comment_text(&issue.comments[0]).contains("Behoben seit"), "{}", issue.comments[0]);
    assert!(!issue.done, "a comment does not close the issue");

    // Fires again while the issue is open: a comment on the same issue.
    t.write("UPDATE m SET v = 2.0").await;
    t.next_minute().await;
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    assert_eq!(jira.issues().len(), 1);
    assert_eq!(jira.issues()[0].comments.len(), 2);

    // A person closes it in Jira; after the next resolve the group fires again: a new issue that
    // names the old one.
    jira.close("OPS-1");
    t.write("UPDATE m SET v = 1.0").await;
    t.next_minute().await;
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    assert_eq!(jira.issues()[0].comments.len(), 2, "a closed issue gets no resolve comment");
    t.write("UPDATE m SET v = 2.0").await;
    t.next_minute().await;
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let issues = jira.issues();
    assert_eq!(issues.len(), 2);
    assert_eq!(issues[1].key, "OPS-2");
    assert!(issues[1].fields["description"].to_string().contains("Vorheriger Vorgang: OPS-1"));
    let kept: String =
        sqlx::query_scalar("SELECT issue_key FROM alert_jira_issues").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(kept, "OPS-2");

    // The issue key in the history: only for people who may read or query the rule's source.
    let r = t.call(&Who::Owner, Method::GET, "/alerting/history?kind=delivery", None).await;
    let first = r.body["items"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(first["issueKey"], "OPS-1", "{}", r.body);
    assert_eq!(first["issueUrl"], format!("{}browse/OPS-1", jira.url()));
    let role = json!({ "name": "Nur Alarme", "description": "", "permissions": ["alerts:read"] });
    let r = t.call(&Who::Owner, Method::POST, "/roles", Some(role)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let without_source = t.as_role(r.body["id"].as_str().unwrap()).await;
    let r = t.call(&without_source, Method::GET, "/alerting/history?kind=delivery", None).await;
    let items = r.body["items"].as_array().unwrap();
    assert!(!items.is_empty());
    for e in items {
        assert_eq!(
            (&e["issueKey"], &e["issueUrl"], &e["dataHidden"]),
            (&Value::Null, &Value::Null, &json!(true)),
            "{e}"
        );
    }
    assert!(!r.body.to_string().contains("OPS-"), "{}", r.body);
    // Settings without alerts:contacts: name, kind and host only.
    let r = t.call(&without_source, Method::GET, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!((r.body["jira"].is_null(), r.body["host"].as_str()), (true, Some("127.0.0.1")), "{}", r.body);
    let _ = rule;
    // The token is nowhere: no answer, no audit entry.
    let summaries: Vec<(String,)> =
        sqlx::query_as("SELECT summary FROM audit_events").fetch_all(&t.state.db).await.unwrap();
    assert!(summaries.iter().all(|(s,)| !s.contains(JIRA_TOKEN) && !s.contains(&basic)));
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jira_sends_one_delivery_per_alert_at_a_time_and_a_resolve_waits_for_its_firing() {
    let mut t = TestApp::new().await;
    let jira = mock_jira().await;
    let ds = t.source().await;
    let cp = t.jira(&jira, json!({})).await;
    t.rule(&ds, &cp, json!({})).await;
    let channels = Channels(t.state.clone());
    // The firing's first attempt fails; before its retry is due, the rule resolves.
    jira.state.lock().unwrap().slow_down_once = true;
    scheduler::run_due(&t.state).await.unwrap();
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    assert!(jira.issues().is_empty());
    t.write("UPDATE m SET v = 1.0").await;
    t.next_minute().await;
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_deliveries WHERE done_at IS NULL").await, 2);
    // The firing's retry comes later than the resolve.
    sqlx::query("UPDATE alert_deliveries SET next_attempt_at = $1 WHERE event = 'firing'")
        .bind(t.now() + 5_000)
        .execute(&t.state.db)
        .await
        .unwrap();
    let before = jira.state.lock().unwrap().requests.len();
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 0, "the resolve waits for its firing");
    assert_eq!(jira.state.lock().unwrap().requests.len(), before, "nothing went to Jira");
    // The firing opens the issue, then the resolve comments on it: no orphan issue.
    t.clock.advance_ms(5_000);
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    let issues = jira.issues();
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].comments.len(), 1);
    assert!(comment_text(&issues[0].comments[0]).contains("Behoben seit"), "{}", issues[0].comments[0]);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_deliveries WHERE done_at IS NULL").await, 0);
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jira_does_not_open_a_second_issue_after_a_lost_answer() {
    let mut t = TestApp::new().await;
    let jira = mock_jira().await;
    let ds = t.source().await;
    let cp = t.jira(&jira, json!({})).await;
    t.rule(&ds, &cp, json!({})).await;
    let channels = Channels(t.state.clone());
    // Jira makes the issue but the answer is lost; its search finds the issue only on the second
    // try after that.
    {
        let mut s = jira.state.lock().unwrap();
        s.lose_create_once = true;
        s.lagging_searches = 1;
    }
    scheduler::run_due(&t.state).await.unwrap();
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    assert_eq!(jira.issues().len(), 1);
    let (result, next): (String, i64) =
        sqlx::query_as("SELECT result, next_attempt_at FROM alert_deliveries").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(result, "503");
    assert_eq!(next - t.now(), 30_000, "the retry gives Jira's search time to find the issue");
    t.clock.advance_ms(30_000);
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    assert_eq!(jira.issues().len(), 1, "the retry found the issue by its label and made no second one");
    assert!(jira.issues()[0].comments.is_empty(), "the found issue holds the message already: no comment");
    let kept: String =
        sqlx::query_scalar("SELECT issue_key FROM alert_jira_issues").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(kept, "OPS-1");
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jira_searches_twice_after_the_delivery_before_lost_its_answer() {
    let mut t = TestApp::new().await;
    let jira = mock_jira().await;
    let ds = t.source().await;
    let cp = t.jira(&jira, json!({})).await;
    t.rule(&ds, &cp, json!({})).await;
    let channels = Channels(t.state.clone());
    // The firing's issue is made but its answer is lost, and the delivery is given up.
    jira.state.lock().unwrap().lose_create_once = true;
    scheduler::run_due(&t.state).await.unwrap();
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    assert_eq!(jira.issues().len(), 1);
    sqlx::query("UPDATE alert_deliveries SET done_at = $1").bind(t.now()).execute(&t.state.db).await.unwrap();
    // A second instance fires; Jira's first search does not find the issue yet.
    jira.state.lock().unwrap().lagging_searches = 1;
    t.write("INSERT INTO m VALUES ('b', 2.0)").await;
    t.next_minute().await;
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let issues = jira.issues();
    assert_eq!(issues.len(), 1, "the second search found the issue: no second one");
    let kept: String =
        sqlx::query_scalar("SELECT issue_key FROM alert_jira_issues").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(kept, "OPS-1");
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jira_prefers_an_open_issue_with_the_label_over_a_closed_kept_one() {
    let mut t = TestApp::new().await;
    let jira = mock_jira().await;
    let ds = t.source().await;
    let cp = t.jira(&jira, json!({})).await;
    t.rule(&ds, &cp, json!({})).await;
    let channels = Channels(t.state.clone());
    scheduler::run_due(&t.state).await.unwrap();
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    // The kept issue is closed; someone opened another one with the same label.
    jira.close("OPS-1");
    {
        let mut s = jira.state.lock().unwrap();
        let mut copy = s.issues[0].clone();
        copy.id = "10002".into();
        copy.key = "OPS-2".into();
        copy.done = false;
        s.issues.push(copy);
    }
    t.write("UPDATE m SET v = 1.0").await;
    t.next_minute().await;
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let issues = jira.issues();
    assert_eq!(issues.len(), 2, "no third issue");
    assert!(issues[0].comments.is_empty(), "the closed one is left alone");
    assert_eq!(issues[1].comments.len(), 1, "the open one with the label gets the resolve");
    let kept: String =
        sqlx::query_scalar("SELECT issue_key FROM alert_jira_issues").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(kept, "OPS-2");
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jira_finds_its_issue_by_label_and_moves_it_on_resolve() {
    let mut t = TestApp::new().await;
    let jira = mock_jira().await;
    let ds = t.source().await;
    let cp = t
        .jira(&jira, json!({ "onResolve": "transition", "resolveStatus": { "id": "10001", "name": "Erledigt" } }))
        .await;
    t.rule(&ds, &cp, json!({})).await;
    let channels = Channels(t.state.clone());
    // Jira slows Kalzit down: the attempt fails with 429 and waits as Retry-After says.
    jira.state.lock().unwrap().slow_down_once = true;
    scheduler::run_due(&t.state).await.unwrap();
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    assert!(jira.issues().is_empty());
    let (result, next): (String, i64) =
        sqlx::query_as("SELECT result, next_attempt_at FROM alert_deliveries").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(result, "429");
    assert_eq!(next - t.now(), 30_000, "the next attempt waits as Retry-After says");
    t.clock.advance_ms(30_000);
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    assert_eq!(jira.issues().len(), 1);

    // The mapping is lost (a restored backup): the label finds the issue, no second one opens.
    sqlx::query("DELETE FROM alert_jira_issues").execute(&t.state.db).await.unwrap();
    t.write("UPDATE m SET v = 1.0").await;
    t.next_minute().await;
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let issues = jira.issues();
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].comments.len(), 1);
    assert!(issues[0].done, "the resolve moved the issue to Erledigt");
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_jira_issues").await, 1, "found by its label, kept again");

    // Fires again: the issue is closed, so a new one. When no transition goes from its status,
    // the resolve stays a comment and the delivery notes it.
    t.write("UPDATE m SET v = 2.0").await;
    t.next_minute().await;
    outbox::deliver_due(&t.state, &channels).await.unwrap();
    assert_eq!(jira.issues().len(), 2);
    jira.state.lock().unwrap().no_transitions = true;
    t.write("UPDATE m SET v = 1.0").await;
    t.next_minute().await;
    assert_eq!(outbox::deliver_due(&t.state, &channels).await.unwrap(), 1);
    let issues = jira.issues();
    assert!(!issues[1].done);
    assert_eq!(issues[1].comments.len(), 1);
    let r = t.call(&Who::Owner, Method::GET, "/alerting/history?kind=delivery", None).await;
    let newest = &r.body["items"][0];
    assert_eq!(
        (newest["result"].as_str(), newest["note"].as_str()),
        (Some("ok"), Some("jira.transition_failed")),
        "{}",
        r.body
    );
    assert_eq!(newest["issueKey"], "OPS-2");
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jira_check_and_lists_write_nothing_and_a_test_opens_one_issue() {
    let mut t = TestApp::new().await;
    let jira = mock_jira().await;
    let editor = t.as_role("editor").await;
    let settings = json!({ "deployment": "cloud", "url": jira.url(), "email": "kalzit-alerts@sunstone.example",
                           "project": "OPS", "issueType": "10004", "summary": "[Kalzit] {group}",
                           "onResolve": "transition", "resolveStatus": { "id": "10001", "name": "Erledigt" } });
    let probe = json!({ "jira": settings, "token": JIRA_TOKEN });
    let r = t.call(&editor, Method::POST, "/alerting/contact-points/jira/check", Some(probe.clone())).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "organization admins only");
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points/jira/check", Some(probe.clone())).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["ok"], false, "{}", r.body);
    let reasons: Vec<&str> =
        r.body["problems"].as_array().unwrap().iter().map(|p| p["reason"].as_str().unwrap()).collect();
    assert_eq!(
        reasons,
        ["alerts.jira.permission_missing", "alerts.jira.field_missing", "alerts.jira.field_unsupported"],
        "{}",
        r.body
    );
    assert_eq!(r.body["problems"][0]["params"]["permission"], "TRANSITION_ISSUES");
    assert_eq!(r.body["problems"][1]["params"]["field"], "Team");
    assert_eq!(r.body["requiredFields"][0]["options"], json!(["Lager"]));
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points/jira/lookup", Some(probe)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["projects"], json!([{ "id": "OPS", "name": "Betrieb" }]));
    assert_eq!(r.body["issueTypes"][0]["name"], "Störung");
    assert_eq!(r.body["priorities"].as_array().unwrap().len(), 2);
    assert_eq!(r.body["statuses"][0]["id"], "10001");
    assert!(jira.writes().is_empty(), "check and lists write nothing: {:?}", jira.writes());
    assert!(!r.body.to_string().contains(JIRA_TOKEN));

    // The stored token is used for another check only at the same address.
    let cp = t
        .jira(
            &jira,
            json!({ "fields": [{ "id": "customfield_10010", "name": "Team", "kind": "option",
                                                "value": "Lager" }] }),
        )
        .await;
    // Plain http only to this machine: the token goes with every request.
    let mut plain = settings.clone();
    plain["url"] = json!("http://127.0.0.2:9/");
    let r = t
        .call(
            &Who::Owner,
            Method::POST,
            "/alerting/contact-points/jira/lookup",
            Some(json!({ "jira": plain, "contactPointId": cp })),
        )
        .await;
    assert_eq!(
        (r.status, r.body["error"]["reason"].as_str(), r.body["error"]["field"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("alerts.jira.url_invalid"), Some("jira.url")),
        "{}",
        r.body
    );
    let mut moved = settings.clone();
    moved["url"] = json!("http://localhost:9/");
    let r = t
        .call(
            &Who::Owner,
            Method::POST,
            "/alerting/contact-points/jira/lookup",
            Some(json!({ "jira": moved, "contactPointId": cp })),
        )
        .await;
    assert_eq!(
        (r.status, r.body["error"]["reason"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("alerts.jira.token_required")),
        "{}",
        r.body
    );
    let r = t
        .call(
            &Who::Owner,
            Method::POST,
            "/alerting/contact-points/jira/lookup",
            Some(json!({ "jira": settings, "contactPointId": cp })),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // Changing the address needs the token again.
    let current = t.call(&Who::Owner, Method::GET, &format!("/alerting/contact-points/{cp}"), None).await.body;
    let mut jira_settings = current["jira"].clone();
    jira_settings["url"] = json!("http://localhost:9/");
    let change = json!({ "name": "Jira Betrieb", "kind": "jira", "language": "de", "jira": jira_settings,
                         "version": current["version"] });
    let r = t.call(&Who::Owner, Method::PUT, &format!("/alerting/contact-points/{cp}"), Some(change)).await;
    assert_eq!(r.body["error"]["reason"], "alerts.jira.token_required", "{}", r.body);

    // The lists load at most 30 times a minute per organization (the check 5 times).
    let mut limited = false;
    for _ in 0..40 {
        let r = t
            .call(
                &Who::Owner,
                Method::POST,
                "/alerting/contact-points/jira/lookup",
                Some(json!({ "jira": settings, "contactPointId": cp })),
            )
            .await;
        if r.status == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }
    assert!(limited, "the lists have a limit per organization");

    // A test opens exactly one issue, labelled kalzit-test, and answers its key.
    let r = t.call(&Who::Owner, Method::POST, &format!("/alerting/contact-points/{cp}/test"), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!((r.body["ok"].as_bool(), r.body["issueKey"].as_str()), (Some(true), Some("OPS-1")), "{}", r.body);
    let issues = jira.issues();
    assert_eq!(issues.len(), 1);
    assert!(issues[0].fields["labels"].as_array().unwrap().contains(&json!("kalzit-test")));
    assert_eq!(issues[0].fields["customfield_10010"], json!({ "value": "Lager" }));
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_jira_issues").await, 0, "a test issue is not kept");
    t.finish().await;
}

/// A Jira contact point on a self-signed Data Center: refused until "Don't verify certificate" is
/// on, which only `alerts:contacts` sets and which needs the token again; over http:// the switch
/// is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_jira_contact_point_skips_the_certificate_check_only_when_told() {
    let mut t = TestApp::new().await;
    let jira = mock_jira_on(true).await;
    let cp = t.jira(&jira, json!({})).await;
    let test = format!("/alerting/contact-points/{cp}/test");
    let r = t.call(&Who::Owner, Method::POST, &test, None).await;
    assert_eq!(r.body["ok"].as_bool(), Some(false), "refused without the switch: {}", r.body);
    assert!(jira.issues().is_empty());

    let path = format!("/alerting/contact-points/{cp}");
    let current = t.call(&Who::Owner, Method::GET, &path, None).await.body;
    let change = |token: Option<&str>| {
        let mut body = json!({ "name": "Jira Betrieb", "kind": "jira", "language": "de",
                               "jira": current["jira"], "tlsSkipVerify": true, "version": current["version"] });
        if let Some(token) = token {
            body["token"] = json!(token);
        }
        body
    };
    let editor = t.as_role("editor").await;
    let r = t.call(&editor, Method::PUT, &path, Some(change(Some(JIRA_TOKEN)))).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    // Who may receive the token changes with the check: it is sent again.
    let r = t.call(&Who::Owner, Method::PUT, &path, Some(change(None))).await;
    assert_eq!(r.body["error"]["reason"], "alerts.jira.token_required", "{}", r.body);
    let r = t.call(&Who::Owner, Method::PUT, &path, Some(change(Some(JIRA_TOKEN)))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["tlsSkipVerify"], true, "{}", r.body);
    let r = t.call(&Who::Owner, Method::POST, &test, None).await;
    assert_eq!(r.body["ok"].as_bool(), Some(true), "{}", r.body);
    assert_eq!(jira.issues().len(), 1);
    // The form's lists read with the same switch and the stored token.
    let lookup = json!({ "jira": current["jira"], "contactPointId": cp, "tlsSkipVerify": true });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points/jira/lookup", Some(lookup)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let actions: Vec<(String,)> = sqlx::query_as(
        "SELECT action FROM audit_events WHERE action LIKE 'alert_contact_point.tls_verify_%' ORDER BY rowid",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    assert_eq!(actions.iter().map(|a| a.0.as_str()).collect::<Vec<_>>(), ["alert_contact_point.tls_verify_off"]);

    // Over http:// nothing is encrypted.
    let plain = mock_jira().await;
    let mut settings = current["jira"].clone();
    settings["url"] = json!(plain.url());
    let body = json!({ "name": "Jira Klartext", "kind": "jira", "language": "de", "jira": settings,
                       "token": JIRA_TOKEN, "tlsSkipVerify": true });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(body)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "alerts.tls_skip_needs_https", "{}", r.body);
    t.finish().await;
}
