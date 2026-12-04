//! Alerting 0.7.2 through the real router and a real SQLite source (on PostgreSQL too when
//! `KALZIT_TEST_POSTGRES_URL` is set): notification policies, groups across rules with their
//! times on a manual clock, escalation and silences, Slack and Teams, the routing of rules, the
//! rights, and the update of 0.7.0 rules.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use futures_util::future::BoxFuture;
use http_body_util::BodyExt;
use kalzit::alerting::outbox::{self, Attempt, Outgoing, Transport};
use kalzit::alerting::{groups, scheduler};
use kalzit::app::{AppState, router};
use kalzit::clock::{Clock, ManualClock};
use kalzit::config::Config;
use serde_json::{Value, json};
use tower::ServiceExt;

mod common;

const SETUP_CODE: &str = "test-setup-code-0123456789";
const PASSWORD: &str = "Grün und sicher 2026";
const SEC: i64 = 1000;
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

impl Reply {
    fn reason(&self) -> &str {
        self.body["error"]["reason"].as_str().unwrap_or("")
    }
}

#[derive(Clone)]
enum Who {
    Owner,
    Token(String),
}

impl TestApp {
    async fn new() -> TestApp {
        let dir = tempfile::tempdir().unwrap();
        let mut config = Config::default();
        config.paths.data_dir = dir.path().to_path_buf();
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

    async fn ok(&mut self, method: Method, rest: &str, body: Option<Value>) -> Value {
        let r = self.call(&Who::Owner, method.clone(), rest, body).await;
        assert!(r.status.is_success(), "{method} {rest}: {} {}", r.status, r.body);
        r.body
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
        let ds = self.ok(Method::POST, "/datasources", Some(body)).await["id"].as_str().unwrap().to_string();
        self.ok(Method::PUT, &format!("/datasources/{ds}/alerting"), Some(json!({ "enabled": true }))).await;
        ds
    }

    async fn webhook(&mut self, name: &str) -> String {
        let body = json!({ "name": name, "kind": "webhook", "language": "de", "url": "http://127.0.0.1:9/hook" });
        self.ok(Method::POST, "/alerting/contact-points", Some(body)).await["id"].as_str().unwrap().to_string()
    }

    async fn rule(&mut self, ds: &str, name: &str, extra: Value) -> String {
        let mut body = json!({
            "name": name,
            "datasourceId": ds,
            "query": { "query": { "sql": "SELECT host, v FROM m" } },
            "reduce": { "shape": "frame", "function": "last" },
            "condition": { "op": "gt", "value": 1.5 },
            "intervalSecs": 60,
            "noDataState": "ok",
            "labels": { "team": "lager" },
        });
        for (k, v) in extra.as_object().unwrap() {
            body[k] = v.clone();
        }
        self.ok(Method::POST, "/alerting/rules", Some(body)).await["id"].as_str().unwrap().to_string()
    }

    async fn root(&mut self) -> Value {
        let r = self.ok(Method::GET, "/alerting/policies", None).await;
        r["items"][0].clone()
    }

    async fn count(&self, sql: &str) -> i64 {
        let (n,): (i64,) =
            sqlx::query_as(sqlx::AssertSqlSafe(sql.to_string())).fetch_one(&self.state.db).await.unwrap();
        n
    }

    /// The scheduler runs the due evaluations and the dispatcher the due groups.
    async fn tick(&self) -> usize {
        scheduler::run_due(&self.state).await.unwrap();
        groups::dispatch_due(&self.state).await.unwrap()
    }
}

/// A transport that records every message and its contact point.
#[derive(Default)]
struct Fake {
    sent: Mutex<Vec<(String, Value)>>,
}

impl Transport for Fake {
    fn send<'a>(&'a self, out: &'a Outgoing) -> BoxFuture<'a, Attempt> {
        Box::pin(async move {
            self.sent.lock().unwrap().push((out.contact_point_id.clone(), serde_json::to_value(&out.message).unwrap()));
            Attempt { ok: true, result: "ok".into(), ..Attempt::default() }
        })
    }
}

impl Fake {
    async fn take(&self, t: &TestApp) -> Vec<(String, Value)> {
        outbox::deliver_due(&t.state, self).await.unwrap();
        let mut sent: Vec<(String, Value)> = self.sent.lock().unwrap().drain(..).collect();
        sent.sort_by(|a, b| {
            a.0.cmp(&b.0).then(a.1["group"]["stage"].to_string().cmp(&b.1["group"]["stage"].to_string()))
        });
        sent
    }
}

fn names(message: &Value) -> Vec<String> {
    message["alerts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| format!("{}:{}", a["rule"]["name"].as_str().unwrap(), a["event"].as_str().unwrap()))
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn groups_bundle_rules_wait_repeat_escalate_and_resolve() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let team = t.webhook("Team Lager").await;
    let on_call = t.webhook("Bereitschaft").await;
    // Standard › Lager (team=lager): grouped by team, 30 s wait, 5 min interval, 1 h repeat,
    // step 1 after 5 minutes.
    let root = t.root().await;
    assert_eq!(root["name"], "Standard");
    assert_eq!(root["effective"]["delivers"], false);
    let body = json!({
        "parentId": root["id"], "name": "Lager",
        "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
        "groupBy": ["team"], "groupWaitSecs": 30, "groupIntervalSecs": 300, "repeatIntervalSecs": 3600,
        "contactPointIds": [team],
        "escalations": [{ "level": 1, "waitSecs": 300, "contactPointIds": [on_call] }],
    });
    let lager = t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    assert_eq!(lager["effective"]["delivers"], true);
    assert_eq!(lager["depth"], 1);
    let a = t.rule(&ds, "Latenz", json!({})).await;
    let b = t.rule(&ds, "Fehlerquote", json!({})).await;
    let fake = Fake::default();

    // Both rules fire: one group, nothing before the group wait.
    assert_eq!(t.tick().await, 0);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_groups").await, 1);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_group_pending").await, 2);
    let r = t.ok(Method::GET, &format!("/alerting/rules/{a}"), None).await;
    assert_eq!(r["routing"], "policies");
    assert_eq!(r["routes"][0]["path"][1]["name"], "Lager", "{r}");
    let g = t.ok(Method::GET, "/alerting/groups", None).await;
    assert_eq!(g["items"][0]["state"], "waiting");
    assert_eq!(g["items"][0]["labels"], json!({ "team": "lager" }));
    t.clock.advance_ms(30 * SEC);
    assert_eq!(groups::dispatch_due(&t.state).await.unwrap(), 1);
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].0, team);
    let m = &sent[0].1;
    assert_eq!(m["version"], 2);
    assert_eq!(m["event"], "firing");
    assert_eq!(m["group"]["kind"], "change");
    assert_eq!(m["group"]["policy"]["name"], "Lager");
    assert_eq!(names(m), ["Latenz:firing", "Fehlerquote:firing"]);
    assert!(m["alerts"].as_array().unwrap().iter().all(|a| a["changed"] == true));
    // Nothing changes: nothing more, the same slot twice records nothing either.
    t.clock.advance_ms(MINUTE);
    assert_eq!(t.tick().await, 0);
    assert_eq!(groups::dispatch_due(&t.state).await.unwrap(), 0);
    assert!(fake.take(&t).await.is_empty());
    let keys = t.count("SELECT COUNT(*) FROM alert_delivery_keys").await;
    assert_eq!(keys, 2);

    // After 5 minutes of firing: step 1, the whole group to the on-call contact point.
    t.clock.advance_ms(4 * MINUTE);
    t.tick().await;
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].0, on_call);
    assert_eq!(sent[0].1["event"], "escalation");
    assert_eq!(sent[0].1["group"]["stage"], "e1");
    assert_eq!(names(&sent[0].1).len(), 2);
    let g = t.ok(Method::GET, "/alerting/groups", None).await;
    assert_eq!(g["items"][0]["escalationLevel"], 1);

    // Both resolve: past the group interval the team and the step reached get the resolve.
    t.write("UPDATE m SET v = 1.0").await;
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    let sent = fake.take(&t).await;
    let resolved: Vec<&(String, Value)> = sent.iter().filter(|(_, m)| m["event"] == "resolved").collect();
    assert_eq!(resolved.len(), 2, "team and step: {sent:?}");
    assert!(resolved.iter().any(|(cp, _)| *cp == team) && resolved.iter().any(|(cp, _)| *cp == on_call));
    assert_eq!(names(&resolved[0].1), ["Latenz:resolved", "Fehlerquote:resolved"]);
    // Everything resolved and sent: the group is gone.
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_groups").await, 0);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_group_pending").await, 0);
    // The history names the group, the policy and the stage of each delivery.
    let h = t.ok(Method::GET, "/alerting/history?kind=delivery", None).await;
    let stages: Vec<&str> = h["items"].as_array().unwrap().iter().filter_map(|e| e["stage"].as_str()).collect();
    assert!(stages.contains(&"e1") && stages.contains(&"0"), "{h}");
    assert!(h["items"].as_array().unwrap().iter().all(|e| e["policyId"] == lager["id"]));
    assert!(h["items"].as_array().unwrap().iter().any(|e| e["ruleId"] == json!(b)));
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repetitions_follow_the_policy_and_a_silence_holds_the_escalation() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let team = t.webhook("Team").await;
    let on_call = t.webhook("Bereitschaft").await;
    let mut root = t.root().await;
    // The root itself delivers: no wait, 5 minutes interval, repeat after 10 minutes, step 1
    // after 15 minutes.
    root["groupWaitSecs"] = json!(0);
    root["repeatIntervalSecs"] = json!(600);
    root["contactPointIds"] = json!([team]);
    root["escalations"] = json!([{ "level": 1, "waitSecs": 900, "contactPointIds": [on_call] }]);
    let body = json!({
        "name": root["name"], "groupBy": root["groupBy"], "groupWaitSecs": 0, "groupIntervalSecs": 300,
        "repeatIntervalSecs": 600, "contactPointIds": [team],
        "escalations": [{ "level": 1, "waitSecs": 900, "contactPointIds": [on_call] }], "version": root["version"],
    });
    let id = root["id"].as_str().unwrap().to_string();
    t.ok(Method::PUT, &format!("/alerting/policies/{id}"), Some(body)).await;
    t.rule(&ds, "Latenz", json!({ "reminderSecs": 60 })).await;
    let fake = Fake::default();
    t.tick().await;
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].1["group"]["labels"], json!({ "alertname": "Latenz" }));
    // The rule's reminder of a minute does not apply; the policy repeats after 10 minutes.
    for _ in 0..9 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
    }
    assert!(fake.take(&t).await.is_empty());
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].1["event"], "reminder");
    assert_eq!(sent[0].1["group"]["stage"], "1");
    assert_eq!(sent[0].1["alerts"][0]["reminder"], 1);

    // Silenced at minute 10 (by the rule's label): the escalation (due at 15) holds.
    let silence = json!({ "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
                          "endsAt": t.now() + 30 * MINUTE, "comment": "Wartung" });
    let s = t.ok(Method::POST, "/alerting/silences", Some(silence)).await;
    groups::dispatch_due(&t.state).await.unwrap();
    for _ in 0..8 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
    }
    assert!(fake.take(&t).await.is_empty(), "nothing while silenced");
    let g = t.ok(Method::GET, "/alerting/groups", None).await;
    assert_eq!(g["items"][0]["escalationPaused"], true, "{g}");
    assert_eq!(g["items"][0]["escalationLevel"], 0);
    // The silence ends at minute 18 and is noticed at 19: the count goes on from 10 minutes, so
    // step 1 comes about 5 minutes later, not at once.
    let sid = s["id"].as_str().unwrap().to_string();
    t.ok(Method::POST, &format!("/alerting/silences/{sid}/expire"), None).await;
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    let early: Vec<(String, Value)> = fake.take(&t).await.into_iter().filter(|(cp, _)| *cp == on_call).collect();
    assert!(early.is_empty(), "{early:?}");
    for _ in 0..5 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
    }
    let sent = fake.take(&t).await;
    assert!(sent.iter().any(|(cp, m)| *cp == on_call && m["group"]["stage"] == "e1"), "{sent:?}");
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn routing_is_policies_or_direct_and_switches_without_double_sends() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let cp = t.webhook("Team").await;
    let root = t.root().await;
    let body = json!({
        "name": "Standard", "groupBy": ["alertname"], "groupWaitSecs": 0, "groupIntervalSecs": 300,
        "repeatIntervalSecs": 0, "contactPointIds": [cp], "version": root["version"],
    });
    t.ok(Method::PUT, &format!("/alerting/policies/{}", root["id"].as_str().unwrap()), Some(body)).await;
    // Without routing: direct with contact points, policies without.
    let direct = t.rule(&ds, "Direkt", json!({ "contactPointIds": [cp] })).await;
    let r = t.ok(Method::GET, &format!("/alerting/rules/{direct}"), None).await;
    assert_eq!(r["routing"], "direct");
    assert_eq!(r["routes"], json!([]));
    let r = t
        .call(
            &Who::Owner,
            Method::POST,
            "/alerting/rules",
            Some(json!({ "name": "x", "datasourceId": ds, "query": { "query": { "sql": "SELECT 1" } },
                         "reduce": { "shape": "frame", "function": "last" }, "condition": { "op": "gt", "value": 1 },
                         "routing": "policies", "contactPointIds": [cp] })),
        )
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "alerts.routing_invalid"), "{}", r.body);
    let fake = Fake::default();
    t.tick().await;
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].1["version"], 1, "direct rules keep version 1");

    // Switched to the policies: the same contact point does not get the firing again.
    let mut rule = t.ok(Method::GET, &format!("/alerting/rules/{direct}"), None).await;
    let mut body = json!({});
    for k in
        ["name", "datasourceId", "query", "reduce", "condition", "intervalSecs", "noDataState", "labels", "version"]
    {
        body[k] = rule[k].take();
    }
    body["routing"] = json!("policies");
    t.ok(Method::PUT, &format!("/alerting/rules/{direct}"), Some(body.clone())).await;
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    assert!(fake.take(&t).await.is_empty(), "deduplicated across the switch");
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_group_pending").await, 1);
    // And back to direct with the same contact point: it still has the instance, so it gets no
    // resolve from the group and no second firing from the rule.
    body["routing"] = json!("direct");
    body["contactPointIds"] = json!([cp]);
    body["version"] = json!(2);
    t.ok(Method::PUT, &format!("/alerting/rules/{direct}"), Some(body)).await;
    for _ in 0..6 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
    }
    let sent = fake.take(&t).await;
    assert!(sent.is_empty(), "{sent:?}");
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_group_pending").await, 0);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_groups").await, 0);
    // Its real resolve still reaches the contact point, once.
    t.write("UPDATE m SET v = 1.0").await;
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].1["version"], 1);
    assert_eq!(sent[0].1["instances"][0]["event"], "resolved");
    t.finish().await;
}

/// People without rights on a rule's source learn nothing of its data labels from the groups or
/// the route check: no label values, no silence matched on them, no way that only those labels
/// would take.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn groups_and_route_checks_hide_data_labels() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let cp = t.webhook("Team").await;
    let root = t.root().await;
    let root_id = root["id"].as_str().unwrap().to_string();
    // Policies on a data label (`host` comes from the series); "Host B" is made first.
    let host_b = t
        .ok(
            Method::POST,
            "/alerting/policies",
            Some(json!({ "parentId": root_id, "name": "Host B", "groupWaitSecs": 0,
                         "matchers": [{ "label": "host", "op": "=", "value": "b" }], "contactPointIds": [cp] })),
        )
        .await;
    let host = t
        .ok(
            Method::POST,
            "/alerting/policies",
            Some(json!({ "parentId": root_id, "name": "Host A", "groupWaitSecs": 0,
                         "matchers": [{ "label": "host", "op": "=", "value": "a" }], "contactPointIds": [cp] })),
        )
        .await;
    let host_id = host["id"].as_str().unwrap().to_string();
    let rule = t.rule(&ds, "Latenz", json!({})).await;
    t.tick().await;
    // A silence on the data label.
    let silence = json!({ "matchers": [{ "label": "host", "op": "=~", "value": "a.*" }],
                          "endsAt": t.now() + 3_600_000, "comment": "Wartung" });
    t.ok(Method::POST, "/alerting/silences", Some(silence)).await;
    let g = t.ok(Method::GET, "/alerting/groups", None).await;
    assert_eq!(g["items"][0]["policyId"], json!(host_id));
    assert_eq!((g["items"][0]["silencedInstances"].as_i64(), &g["items"][0]["dataHidden"]), (Some(1), &json!(false)));
    let r = t.ok(Method::POST, "/alerting/policies/route", Some(json!({ "ruleId": rule }))).await;
    assert_eq!(r["items"][0]["routes"][0]["policyId"], json!(host_id));

    let viewer = t.as_role("viewer").await;
    let r = t.call(&viewer, Method::GET, "/alerting/groups", None).await;
    let group = &r.body["items"][0];
    assert_eq!((&group["labels"], &group["dataHidden"]), (&json!({}), &json!(true)), "{}", r.body);
    // The silence matches the hidden `host`: for this caller it is matched by the rule's name only.
    assert_eq!(group["silencedInstances"], 0, "{}", r.body);
    // The policy was chosen by `host`: it is not named, nor anything that follows from it.
    for field in ["policyId", "nextSendAt", "escalationLevel", "repeats", "createdAt", "firingSince", "lastSentAt"] {
        assert!(group[field].is_null(), "{field}: {}", r.body);
    }
    assert_eq!(r.body["hiddenGroups"], 1, "{}", r.body);
    let r = t.call(&viewer, Method::GET, &format!("/alerting/groups?policyId={host_id}"), None).await;
    assert_eq!((&r.body["items"], &r.body["hiddenGroups"]), (&json!([]), &json!(1)), "{}", r.body);
    let active = |body: &Value| {
        body["items"].as_array().unwrap().iter().find(|p| p["id"] == json!(host_id)).unwrap()["activeGroups"].clone()
    };
    let r = t.call(&viewer, Method::GET, "/alerting/policies", None).await;
    assert_eq!((active(&r.body), &r.body["hiddenGroups"]), (json!(0), &json!(1)), "{}", r.body);
    let owner = t.ok(Method::GET, "/alerting/policies", None).await;
    assert_eq!((active(&owner), &owner["hiddenGroups"]), (json!(1), &json!(0)), "{owner}");
    let r = t.call(&viewer, Method::GET, &format!("/alerting/policies/{host_id}"), None).await;
    assert_eq!(r.body["activeGroups"], 0, "{}", r.body);
    // Nor do the rule's ways name it, and its group's deliveries are not in the history at all.
    let r = t.call(&viewer, Method::GET, &format!("/alerting/rules/{rule}"), None).await;
    assert_eq!(r.body["routes"][0]["policyId"], json!(root_id), "{}", r.body);
    let owner_rule = t.ok(Method::GET, &format!("/alerting/rules/{rule}"), None).await;
    assert_eq!(owner_rule["routes"][0]["policyId"], json!(host_id), "{owner_rule}");
    let fake = Fake::default();
    fake.take(&t).await;
    let r = t.call(&viewer, Method::GET, "/alerting/history?kind=delivery", None).await;
    assert_eq!((&r.body["items"], &r.body["nextCursor"]), (&json!([]), &Value::Null), "{}", r.body);
    let owner_history = t.ok(Method::GET, "/alerting/history?kind=delivery", None).await;
    assert!(owner_history["items"][0]["contactPointId"].is_string(), "{owner_history}");
    // Nor does the group's id tie it to anything.
    let r = t.call(&viewer, Method::GET, "/alerting/groups", None).await;
    assert!(r.body["items"][0]["id"].is_null(), "{}", r.body);
    let r = t.call(&viewer, Method::POST, "/alerting/policies/route", Some(json!({ "ruleId": rule }))).await;
    let item = &r.body["items"][0];
    assert_eq!(item["dataHidden"], true, "{}", r.body);
    assert_eq!(item["labels"], json!({ "alertname": "Latenz", "team": "lager" }), "{}", r.body);
    assert!(item["fingerprint"].as_str().unwrap().starts_with("hidden-"), "{}", r.body);
    // The way is that of the shown labels: the policy on `host` is not revealed.
    assert_eq!(item["routes"][0]["policyId"], json!(root_id), "{}", r.body);

    // A second group, later, in "Host B" (made before "Host A"): the owner sees the groups in
    // policy order, the viewer the hidden ones by when they started, so their order tells nothing,
    // and without their times.
    t.clock.advance_ms(MINUTE);
    t.rule(&ds, "Fehler B", json!({ "query": { "query": { "sql": "SELECT 'b' AS host, v FROM m" } } })).await;
    t.tick().await;
    let owner_groups = t.ok(Method::GET, "/alerting/groups", None).await;
    let policies: Vec<&Value> = owner_groups["items"].as_array().unwrap().iter().map(|g| &g["policyId"]).collect();
    assert_eq!(policies, [&host_b["id"], &json!(host_id)], "{owner_groups}");
    let r = t.call(&viewer, Method::GET, "/alerting/groups", None).await;
    let items = r.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{}", r.body);
    assert!(items.iter().all(|g| g["id"].is_null() && g["policyId"].is_null()), "{}", r.body);
    assert!(
        items.iter().all(|g| g["createdAt"].is_null() && g["firingSince"].is_null() && g["lastSentAt"].is_null()),
        "{}",
        r.body
    );
    assert_eq!(items.iter().map(|g| g["state"].as_str().unwrap()).collect::<Vec<_>>(), ["firing", "firing"]);
    assert!(owner_groups["items"].as_array().unwrap().iter().all(|g| g["createdAt"].is_i64()), "{owner_groups}");
    t.finish().await;
}

/// Groups are kept per data source: a rule of a source the caller may not see that fires with the
/// same labels as the caller's rule gets a group of its own, so the caller's group stays visible,
/// gets no extra message and keeps its counts, and the other group is hidden as a whole. A
/// group's deliveries of hidden data are not in the caller's history at all; a direct rule's
/// hidden delivery stays, without its data; a silence that matched hidden labels is not named.
/// Who sees an entry follows the source its rule had when it was written.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn groups_are_kept_per_data_source_and_hidden_deliveries_stay_out() {
    let mut t = TestApp::new().await;
    let shown_ds = t.source().await;
    // A second source on the same file, which the viewer may not query.
    let path = t.sqlite_path().to_string_lossy().to_string();
    let body = json!({ "name": "Lager intern", "kind": "sqlite", "settings": { "path": path } });
    let hidden_ds = t.ok(Method::POST, "/datasources", Some(body)).await["id"].as_str().unwrap().to_string();
    t.ok(Method::PUT, &format!("/datasources/{hidden_ds}/alerting"), Some(json!({ "enabled": true }))).await;
    sqlx::query(
        "INSERT INTO resource_grants (id, org_id, subject_type, subject_id, resource_type, resource_id, level, created_at) \
         VALUES ('g-viewer', $1, 'role', 'viewer', 'datasource', $2, 'query', 0)",
    )
    .bind(&t.org)
    .bind(&shown_ds)
    .execute(&t.state.db)
    .await
    .unwrap();
    let team = t.webhook("Team").await;
    let on_call = t.webhook("Bereitschaft").await;
    let root = t.root().await;
    let body = json!({
        "parentId": root["id"], "name": "Lager",
        "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
        "groupBy": ["team"], "groupWaitSecs": 30, "groupIntervalSecs": 300, "repeatIntervalSecs": 0,
        "contactPointIds": [team],
        "escalations": [{ "level": 1, "waitSecs": 300, "contactPointIds": [on_call] }],
    });
    let lager = t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    let lager_id = lager["id"].as_str().unwrap().to_string();
    // A silence on a rule of the hidden source.
    let silence = json!({ "matchers": [{ "label": "alertname", "op": "=", "value": "Stumm" }],
                          "endsAt": t.now() + 86_400_000, "comment": "Wartung" });
    t.ok(Method::POST, "/alerting/silences", Some(silence)).await;
    // The rules' first evaluation is after the silence began.
    t.clock.advance_ms(MINUTE);
    let shown = t.rule(&shown_ds, "Latenz", json!({})).await;
    let muted = t.rule(&hidden_ds, "Stumm", json!({ "labels": { "team": "keller" } })).await;
    let direct = t
        .rule(
            &hidden_ds,
            "Direkt",
            json!({ "labels": { "team": "keller" }, "routing": "direct", "contactPointIds": [team] }),
        )
        .await;
    let fake = Fake::default();
    t.tick().await;
    t.clock.advance_ms(30 * SEC);
    t.tick().await;
    let sent = fake.take(&t).await;
    let first = sent.iter().find(|s| s.1["version"] == 2).unwrap();
    assert_eq!(names(&first.1), ["Latenz:firing"]);
    let viewer = t.as_role("viewer").await;
    let r = t.call(&viewer, Method::GET, "/alerting/groups", None).await;
    let mine = r.body["items"][0].clone();
    assert_eq!((&mine["dataHidden"], &mine["labels"]), (&json!(false), &json!({ "team": "lager" })), "{}", r.body);
    let mine_id = mine["id"].as_str().unwrap().to_string();

    // A rule of the hidden source fires with the same labels: a group of its own.
    let hidden = t.rule(&hidden_ds, "Fehlerquote", json!({})).await;
    t.tick().await;
    t.clock.advance_ms(30 * SEC);
    t.tick().await;
    let sent = fake.take(&t).await;
    let groups: Vec<&Value> = sent.iter().filter(|s| s.1["version"] == 2).map(|s| &s.1).collect();
    assert_eq!(groups.len(), 1, "{sent:?}");
    assert_eq!(names(groups[0]), ["Fehlerquote:firing"]);
    assert_ne!(groups[0]["group"]["id"], json!(mine_id));
    // The caller's group: still there, whole, with its own instance only.
    let r = t.call(&viewer, Method::GET, "/alerting/groups", None).await;
    let items = r.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{}", r.body);
    assert_eq!((&items[0]["id"], &items[0]["instances"]), (&json!(mine_id), &json!(1)), "{}", r.body);
    assert_eq!(items[0]["policyId"], json!(lager_id), "{}", r.body);
    assert_eq!(items[1]["dataHidden"], true, "{}", r.body);
    for field in ["id", "policyId", "createdAt", "firingSince", "lastSentAt", "escalationLevel"] {
        assert!(items[1][field].is_null(), "{field}: {}", r.body);
    }
    assert_eq!(r.body["hiddenGroups"], 1, "{}", r.body);
    let r = t.call(&viewer, Method::GET, &format!("/alerting/policies/{lager_id}"), None).await;
    assert_eq!(r.body["activeGroups"], 1, "{}", r.body);

    // Step 1 after 5 minutes, for both groups.
    t.clock.advance_ms(5 * MINUTE);
    t.tick().await;
    let sent = fake.take(&t).await;
    assert_eq!(sent.iter().filter(|s| s.0 == on_call).count(), 2, "{sent:?}");

    let owner = t.ok(Method::GET, "/alerting/history?kind=delivery", None).await;
    let entries = owner["items"].as_array().unwrap();
    assert_eq!(entries.len(), 5, "{owner}");
    let grouped: Vec<&Value> = entries.iter().filter(|e| e["groupId"].is_string()).collect();
    assert_eq!(grouped.len(), 4, "{owner}");
    assert_eq!(grouped.iter().filter(|e| e["event"] == "escalation").count(), 2, "{owner}");

    let r = t.call(&viewer, Method::GET, "/alerting/history?kind=delivery", None).await;
    let entries = r.body["items"].as_array().unwrap();
    assert_eq!(entries.len(), 3, "{}", r.body);
    assert!(entries.iter().all(|e| e["ruleId"] != json!(hidden)), "{}", r.body);
    // The caller's own entries: one message per step, nothing more, complete.
    let own: Vec<&Value> = entries.iter().filter(|e| e["ruleId"] == json!(shown)).collect();
    let mut events: Vec<&str> = own.iter().map(|e| e["event"].as_str().unwrap()).collect();
    events.sort_unstable();
    assert_eq!(events, ["escalation", "firing"], "{}", r.body);
    for e in &own {
        assert_eq!((&e["dataHidden"], &e["groupId"]), (&json!(false), &json!(mine_id)), "{}", r.body);
        assert_eq!(e["labels"]["host"], "a", "{}", r.body);
        assert!(e["policyId"].is_string() && e["stage"].is_string() && e["contactPointId"].is_string());
    }
    // The direct rule's delivery: without data, with its own contact point.
    let d = entries.iter().find(|e| e["ruleId"] == json!(direct)).unwrap();
    assert_eq!((&d["dataHidden"], &d["labels"], &d["contactPointId"]), (&json!(true), &json!({}), &json!(team)));
    assert!(d["fingerprint"].as_str().unwrap().starts_with("hidden-"), "{}", r.body);
    // Asked for the hidden rule alone: nothing, and no further page.
    let r = t.call(&viewer, Method::GET, &format!("/alerting/history?ruleId={hidden}&kind=delivery"), None).await;
    assert_eq!((&r.body["items"], &r.body["nextCursor"]), (&json!([]), &Value::Null), "{}", r.body);
    // Its changes of state stay, without data.
    let r = t.call(&viewer, Method::GET, &format!("/alerting/history?ruleId={hidden}&kind=transition"), None).await;
    let changes = r.body["items"].as_array().unwrap();
    assert!(!changes.is_empty() && changes.iter().all(|e| e["dataHidden"] == true), "{}", r.body);
    // A page of one entry at a time ends at the same place as one large page.
    let mut cursor: Option<String> = None;
    let mut paged = 0;
    for _ in 0..10 {
        let rest = match &cursor {
            Some(c) => format!("/alerting/history?kind=delivery&limit=1&cursor={c}"),
            None => "/alerting/history?kind=delivery&limit=1".to_string(),
        };
        let r = t.call(&viewer, Method::GET, &rest, None).await;
        assert_eq!(r.status, StatusCode::OK, "{rest}: {}", r.body);
        paged += r.body["items"].as_array().unwrap().len();
        match r.body["nextCursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => break,
        }
    }
    assert_eq!(paged, 3, "{cursor:?}");
    // A label filter together with the leaving out of hidden group deliveries: only the caller's
    // own entries, though every rule here has `host=a`.
    let r = t.call(&viewer, Method::GET, "/alerting/history?label=host%3Da", None).await;
    let found = r.body["items"].as_array().unwrap();
    assert!(!found.is_empty(), "{}", r.body);
    assert!(found.iter().all(|e| e["ruleId"] == json!(shown) && e["dataHidden"] == false), "{}", r.body);
    let owner = t.ok(Method::GET, "/alerting/history?label=host%3Da", None).await;
    assert!(owner["items"].as_array().unwrap().iter().any(|e| e["ruleId"] == json!(hidden)), "{owner}");
    // A silence that matched hidden labels is not named.
    let r = t.call(&viewer, Method::GET, &format!("/alerting/history?ruleId={muted}&kind=transition"), None).await;
    let muted_entries = r.body["items"].as_array().unwrap();
    assert!(!muted_entries.is_empty(), "{}", r.body);
    assert!(muted_entries.iter().all(|e| e["silenceId"].is_null()), "{}", r.body);
    let owner = t.ok(Method::GET, &format!("/alerting/history?ruleId={muted}&kind=transition"), None).await;
    assert!(owner["items"].as_array().unwrap().iter().any(|e| e["silenceId"].is_string()), "{owner}");

    // When a contact point last sent follows hidden alerts too: with `alerts:contacts` only.
    let r = t.call(&viewer, Method::GET, &format!("/alerting/contact-points/{team}"), None).await;
    assert!(r.body["lastDelivery"].is_null(), "{}", r.body);
    let r = t.call(&viewer, Method::GET, "/alerting/contact-points", None).await;
    assert!(r.body["items"].as_array().unwrap().iter().all(|p| p["lastDelivery"].is_null()), "{}", r.body);
    let owner = t.ok(Method::GET, &format!("/alerting/contact-points/{team}"), None).await;
    assert_eq!(owner["lastDelivery"]["ok"], true, "{owner}");

    // An entry's data follows the source its rule had when it was written: the caller's rule
    // moved to the hidden source keeps its earlier entries visible.
    sqlx::query("UPDATE alert_rules SET datasource_id = $1 WHERE id = $2")
        .bind(&hidden_ds)
        .bind(&shown)
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.call(&viewer, Method::GET, &format!("/alerting/history?ruleId={shown}&kind=delivery"), None).await;
    let moved = r.body["items"].as_array().unwrap();
    assert_eq!(moved.len(), 2, "{}", r.body);
    assert!(moved.iter().all(|e| e["dataHidden"] == false && e["groupId"] == json!(mine_id)), "{}", r.body);
    // Entries without a source (of rules deleted before 0.7.3): the organization-wide rights
    // decide, so for the viewer a group's delivery is left out and a change of state is hidden.
    for (id, kind, group) in [("legacy-d", "delivery", Some("g-old")), ("legacy-t", "transition", None)] {
        sqlx::query(
            "INSERT INTO alert_history (id, org_id, rule_id, rule_name, fingerprint, labels, kind, to_state, at, \
             group_id) VALUES ($1, $2, 'gone', 'Alt', 'f', '{\"host\":\"z\"}', $3, 'firing', $4, $5)",
        )
        .bind(id)
        .bind(&t.org)
        .bind(kind)
        .bind(t.now())
        .bind(group)
        .execute(&t.state.db)
        .await
        .unwrap();
    }
    let r = t.call(&viewer, Method::GET, "/alerting/history?ruleId=gone", None).await;
    let gone = r.body["items"].as_array().unwrap();
    assert_eq!(gone.len(), 1, "{}", r.body);
    assert_eq!((&gone[0]["id"], &gone[0]["dataHidden"]), (&json!("legacy-t"), &json!(true)), "{}", r.body);
    let owner = t.ok(Method::GET, "/alerting/history?ruleId=gone", None).await;
    let gone = owner["items"].as_array().unwrap();
    assert_eq!(gone.len(), 2, "{owner}");
    assert!(gone.iter().all(|e| e["dataHidden"] == false && e["labels"]["host"] == "z"), "{owner}");
    t.finish().await;
}

/// What a group sent and when: first and last message, repetitions, firing start, escalation
/// level and next send.
type GroupTiming = (Option<i64>, Option<i64>, i64, Option<i64>, i64, i64);
/// A group with its source, repetitions, escalation level, firing start and last message.
type GroupPart = (String, Option<String>, i64, i64, Option<i64>, Option<i64>);

/// One group through repetitions, escalation steps and its resolve, minute by minute: which
/// contact point got which stage when. With `upgrade`, the group is made a group of 0.7.2 (a key
/// without the source, no source) after its first repetition and step 1, and then given its
/// source as the leading server does at start.
async fn escalating_group_timeline(upgrade: bool) -> Vec<(i64, String, String, String)> {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let team = t.webhook("Team").await;
    let on_call = t.webhook("Bereitschaft").await;
    let lead = t.webhook("Leitung").await;
    let root = t.root().await;
    let body = json!({
        "parentId": root["id"], "name": "Lager",
        "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
        "groupBy": ["team"], "groupWaitSecs": 0, "groupIntervalSecs": 300, "repeatIntervalSecs": 600,
        "contactPointIds": [team],
        "escalations": [
            { "level": 1, "waitSecs": 300, "contactPointIds": [on_call] },
            { "level": 2, "waitSecs": 1500, "contactPointIds": [lead] },
        ],
    });
    t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    t.rule(&ds, "Latenz", json!({})).await;
    let names_of = |cp: &str| {
        if cp == team {
            "team"
        } else if cp == on_call {
            "on_call"
        } else {
            "lead"
        }
        .to_string()
    };
    let fake = Fake::default();
    let mut timeline = Vec::new();
    let mut record = |minute: i64, sent: Vec<(String, Value)>| {
        for (cp, m) in sent {
            timeline.push((
                minute,
                names_of(&cp),
                m["group"]["stage"].as_str().unwrap_or("").to_string(),
                m["event"].as_str().unwrap_or("").to_string(),
            ));
        }
    };
    t.tick().await;
    record(0, fake.take(&t).await);
    for minute in 1..=34 {
        t.clock.advance_ms(MINUTE);
        if minute == 30 {
            t.write("UPDATE m SET v = 1.0").await;
        }
        t.tick().await;
        record(minute, fake.take(&t).await);
        if upgrade && minute == 12 {
            let before: GroupTiming = sqlx::query_as(
                "SELECT first_sent_at, last_sent_at, repeats, firing_since, escalation_level, next_send_at \
                 FROM alert_groups",
            )
            .fetch_one(&t.state.db)
            .await
            .unwrap();
            assert_eq!((before.2, before.4), (1, 1), "one repetition and step 1 before the update");
            sqlx::query("UPDATE alert_groups SET group_key = 'from-0.7.2', datasource_id = NULL")
                .execute(&t.state.db)
                .await
                .unwrap();
            assert_eq!(groups::rekey_legacy(&t.state).await.unwrap(), 1);
            let after: GroupTiming = sqlx::query_as(
                "SELECT first_sent_at, last_sent_at, repeats, firing_since, escalation_level, next_send_at \
                 FROM alert_groups",
            )
            .fetch_one(&t.state.db)
            .await
            .unwrap();
            assert_eq!(after, before, "the state stays");
            let (key, source): (String, Option<String>) =
                sqlx::query_as("SELECT group_key, datasource_id FROM alert_groups")
                    .fetch_one(&t.state.db)
                    .await
                    .unwrap();
            assert_ne!(key, "from-0.7.2");
            assert_eq!(source.as_deref(), Some(ds.as_str()));
            assert_eq!(groups::rekey_legacy(&t.state).await.unwrap(), 0, "once");
        }
    }
    t.finish().await;
    timeline
}

/// The update to groups per data source keeps a group's timing: after it, the next repetition and
/// the next escalation step come when they would have, and the resolve reaches every contact
/// point the group reached, the escalation steps' included.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn groups_of_0_7_2_keep_their_repetitions_escalation_and_resolves() {
    let control = escalating_group_timeline(false).await;
    let upgraded = escalating_group_timeline(true).await;
    assert_eq!(upgraded, control);
    // What the timeline holds: step 1 before the update, the second repetition and step 2 after
    // it, and the resolve for the on-call contact point as well.
    let has = |who: &str, stage: &str| upgraded.iter().any(|(_, w, s, _)| w == who && s == stage);
    assert!(has("on_call", "e1") && has("lead", "e2") && has("team", "2"), "{upgraded:?}");
    for who in ["team", "on_call", "lead"] {
        assert!(upgraded.iter().any(|(_, w, _, e)| w == who && e == "resolved"), "{who}: {upgraded:?}");
    }
    let firsts = upgraded.iter().filter(|(_, _, s, e)| s == "0" && e == "firing").count();
    assert_eq!(firsts, 1, "no second first message: {upgraded:?}");
}

/// A group of 0.7.2 with instances of two data sources is split: each part holds one source and
/// starts with the group's state, and nothing is sent for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mixed_groups_of_0_7_2_are_split_with_their_state() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let path = t.sqlite_path().to_string_lossy().to_string();
    let body = json!({ "name": "Lager intern", "kind": "sqlite", "settings": { "path": path } });
    let other = t.ok(Method::POST, "/datasources", Some(body)).await["id"].as_str().unwrap().to_string();
    t.ok(Method::PUT, &format!("/datasources/{other}/alerting"), Some(json!({ "enabled": true }))).await;
    let team = t.webhook("Team").await;
    let root = t.root().await;
    let body = json!({
        "parentId": root["id"], "name": "Lager",
        "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
        "groupBy": ["team"], "groupWaitSecs": 0, "groupIntervalSecs": 300, "repeatIntervalSecs": 3600,
        "contactPointIds": [team],
    });
    t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    let a = t.rule(&ds, "Latenz", json!({})).await;
    let b = t.rule(&other, "Fehlerquote", json!({})).await;
    let fake = Fake::default();
    t.tick().await;
    assert_eq!(fake.take(&t).await.len(), 2, "one group per source");
    // As 0.7.2 had it: one group for both, with some history of its own.
    let ids: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM alert_groups ORDER BY id").fetch_all(&t.state.db).await.unwrap();
    let (keep, gone) = (&ids[0].0, &ids[1].0);
    for sql in [
        "UPDATE alert_group_pending SET group_id = $1 WHERE group_id = $2",
        "DELETE FROM alert_groups WHERE id = $2 AND $1 <> $2",
        "UPDATE alert_groups SET group_key = 'from-0.7.2', datasource_id = NULL, repeats = 3, escalation_level = 1, \
         firing_since = 1700000000000 WHERE id = $1 AND $2 <> $1",
    ] {
        sqlx::query(sql).bind(keep).bind(gone).execute(&t.state.db).await.unwrap();
    }
    assert_eq!(groups::rekey_legacy(&t.state).await.unwrap(), 1);
    let parts: Vec<GroupPart> = sqlx::query_as(
        "SELECT id, datasource_id, repeats, escalation_level, firing_since, last_sent_at FROM alert_groups ORDER BY id",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    assert_eq!(parts.len(), 2, "{parts:?}");
    assert_eq!((parts[0].2, parts[0].3, parts[0].4, parts[0].5), (parts[1].2, parts[1].3, parts[1].4, parts[1].5));
    assert_eq!((parts[0].2, parts[0].3, parts[0].4), (3, 1, Some(1_700_000_000_000)), "{parts:?}");
    for (rule, source) in [(&a, &ds), (&b, &other)] {
        let (group_source,): (Option<String>,) = sqlx::query_as(
            "SELECT g.datasource_id FROM alert_group_pending p JOIN alert_groups g ON g.id = p.group_id \
             WHERE p.rule_id = $1",
        )
        .bind(rule)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
        assert_eq!(group_source.as_deref(), Some(source.as_str()));
    }
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    assert!(fake.take(&t).await.is_empty());
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_groups").await, 2);
    t.finish().await;
}

/// The body of a rule's update, from its stored form.
async fn rule_body(t: &mut TestApp, rule: &str) -> Value {
    let mut stored = t.ok(Method::GET, &format!("/alerting/rules/{rule}"), None).await;
    let mut body = json!({});
    for k in [
        "name",
        "datasourceId",
        "query",
        "reduce",
        "condition",
        "intervalSecs",
        "noDataState",
        "labels",
        "version",
        "routing",
        "contactPointIds",
    ] {
        body[k] = stored[k].take();
    }
    body
}

/// A rule moved to another data source: its instances end under the old source, with an entry
/// the people of the old source see, and what was sent of them is resolved under that source
/// (a group's resolve from its group, a direct rule's at once), so no receiver keeps an incident
/// open; everything written after the move apart from that is of the new source.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rule_moved_to_another_source_resolves_under_the_old_one() {
    let mut t = TestApp::new().await;
    let shown_ds = t.source().await;
    let path = t.sqlite_path().to_string_lossy().to_string();
    let body = json!({ "name": "Lager intern", "kind": "sqlite", "settings": { "path": path } });
    let hidden_ds = t.ok(Method::POST, "/datasources", Some(body)).await["id"].as_str().unwrap().to_string();
    t.ok(Method::PUT, &format!("/datasources/{hidden_ds}/alerting"), Some(json!({ "enabled": true }))).await;
    sqlx::query(
        "INSERT INTO resource_grants (id, org_id, subject_type, subject_id, resource_type, resource_id, level, created_at) \
         VALUES ('g-viewer', $1, 'role', 'viewer', 'datasource', $2, 'query', 0)",
    )
    .bind(&t.org)
    .bind(&shown_ds)
    .execute(&t.state.db)
    .await
    .unwrap();
    let team = t.webhook("Team").await;
    let pager = t.webhook("Pager").await;
    let root = t.root().await;
    let body = json!({
        "parentId": root["id"], "name": "Lager",
        "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
        "groupBy": ["team"], "groupWaitSecs": 0, "groupIntervalSecs": 300, "repeatIntervalSecs": 0,
        "contactPointIds": [team],
    });
    t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    let rule = t.rule(&shown_ds, "Latenz", json!({})).await;
    let direct = t
        .rule(
            &shown_ds,
            "Direkt",
            json!({ "labels": { "team": "keller" }, "routing": "direct", "contactPointIds": [pager] }),
        )
        .await;
    let fake = Fake::default();
    t.tick().await;
    assert_eq!(fake.take(&t).await.len(), 2);
    t.clock.advance_ms(MINUTE);
    let moved_at = t.now();
    for id in [&rule, &direct] {
        let mut body = rule_body(&mut t, id).await;
        body["datasourceId"] = json!(hidden_ds);
        t.ok(Method::PUT, &format!("/alerting/rules/{id}"), Some(body)).await;
    }
    // The direct rule's resolve is recorded with the move, the group's waits in its group.
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!((sent[0].0.as_str(), &sent[0].1["instances"][0]["event"]), (pager.as_str(), &json!("resolved")));
    assert_eq!(sent[0].1["instances"][0]["reason"], "source_changed", "{sent:?}");
    // The group's resolve goes with its next message, after the group interval.
    let mut sent = Vec::new();
    for _ in 0..6 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
        sent.extend(fake.take(&t).await);
    }
    let resolves: Vec<&(String, Value)> =
        sent.iter().filter(|(_, m)| m["version"] == 2 && m["event"] == "resolved").collect();
    assert_eq!(resolves.len(), 1, "{sent:?}");
    assert_eq!(resolves[0].0, team);
    assert_eq!(names(&resolves[0].1), ["Latenz:resolved"]);
    assert_eq!(resolves[0].1["alerts"][0]["reason"], "source_changed", "{sent:?}");
    // The people of the old source see the end and both resolves, as of the old source.
    let viewer = t.as_role("viewer").await;
    for id in [&rule, &direct] {
        let r = t.call(&viewer, Method::GET, &format!("/alerting/history?ruleId={id}&from={moved_at}"), None).await;
        let after = r.body["items"].as_array().unwrap();
        let ended: Vec<&Value> =
            after.iter().filter(|e| e["reason"] == "source_changed" && e["kind"] == "transition").collect();
        assert_eq!(ended.len(), 1, "{}", r.body);
        assert_eq!((&ended[0]["dataHidden"], &ended[0]["labels"]["host"]), (&json!(false), &json!("a")));
        assert_eq!((&ended[0]["fromState"], &ended[0]["toState"]), (&json!("firing"), &json!("ok")));
        let resolved: Vec<&Value> =
            after.iter().filter(|e| e["kind"] == "delivery" && e["event"] == "resolved").collect();
        assert_eq!(resolved.len(), 1, "{}", r.body);
        assert_eq!(resolved[0]["dataHidden"], false, "{}", r.body);
        // Everything else after the move is of the new source: hidden, and no group delivery
        // (a direct rule's hidden delivery stays, without data).
        for e in after.iter().filter(|e| e["reason"] != "source_changed" && e["event"] != "resolved") {
            assert_eq!((&e["dataHidden"], &e["groupId"], &e["labels"]), (&json!(true), &Value::Null, &json!({})));
        }
    }
    let owner =
        t.ok(Method::GET, &format!("/alerting/history?ruleId={rule}&from={moved_at}&kind=delivery"), None).await;
    assert!(owner["items"].as_array().unwrap().iter().any(|e| e["event"] == "firing"), "the new source's: {owner}");
    // Under the old source after the move: the end and the resolves, nothing else.
    let (old_sourced,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM alert_history WHERE rule_id IN ($1, $2) AND at >= $3 AND datasource_id = $4 \
         AND NOT (kind = 'transition' AND reason = 'source_changed') AND NOT (kind = 'delivery' AND event = 'resolved')",
    )
    .bind(&rule)
    .bind(&direct)
    .bind(moved_at)
    .bind(&shown_ds)
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    assert_eq!(old_sourced, 0);
    t.finish().await;
}

/// An evaluation that read the rule before it moved to another data source stores nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_evaluation_of_the_old_source_is_not_stored_after_a_move() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let path = t.sqlite_path().to_string_lossy().to_string();
    let body = json!({ "name": "Lager intern", "kind": "sqlite", "settings": { "path": path } });
    let other = t.ok(Method::POST, "/datasources", Some(body)).await["id"].as_str().unwrap().to_string();
    t.ok(Method::PUT, &format!("/datasources/{other}/alerting"), Some(json!({ "enabled": true }))).await;
    let rule = t.rule(&ds, "Latenz", json!({ "noDataState": "no_data" })).await;
    let stale = kalzit::alerting::evaluate::load_rule(&t.state.db, &rule).await.unwrap().unwrap();
    let mut body = rule_body(&mut t, &rule).await;
    body["datasourceId"] = json!(other);
    t.ok(Method::PUT, &format!("/alerting/rules/{rule}"), Some(body)).await;
    let outcome = kalzit::alerting::eval::Outcome::NoData;
    let stored = kalzit::alerting::evaluate::store(&t.state, &stale, t.now(), &outcome, 1).await.unwrap();
    assert_eq!(stored, 0);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_instances").await, 0);
    let (last,): (Option<i64>,) = sqlx::query_as("SELECT last_evaluated_at FROM alert_rules WHERE id = $1")
        .bind(&rule)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(last, None);
    // The rule as it is now is stored.
    let fresh = kalzit::alerting::evaluate::load_rule(&t.state.db, &rule).await.unwrap().unwrap();
    kalzit::alerting::evaluate::store(&t.state, &fresh, t.now(), &outcome, 1).await.unwrap();
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_instances").await, 1);
    t.finish().await;
}

/// A resolve because the way changed, sent to a contact point the old group reached at an
/// escalation step but the new group has not reached yet, frees that step's key there: the new
/// group's step reaches it again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rerouted_instance_escalates_again_to_a_step_it_had_reached() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let team = t.webhook("Team").await;
    let on_call = t.webhook("Bereitschaft").await;
    let root = t.root().await;
    let policy = |name: &str, value: &str, wait: i64| {
        json!({
            "parentId": root["id"], "name": name,
            "matchers": [{ "label": "team", "op": "=", "value": value }],
            "groupBy": ["team"], "groupWaitSecs": 0, "groupIntervalSecs": 300, "repeatIntervalSecs": 0,
            "contactPointIds": [team],
            "escalations": [{ "level": 1, "waitSecs": wait, "contactPointIds": [on_call] }],
        })
    };
    let first = t.ok(Method::POST, "/alerting/policies", Some(policy("Lager", "lager", 300))).await;
    t.rule(&ds, "Latenz", json!({})).await;
    let fake = Fake::default();
    t.tick().await;
    fake.take(&t).await;
    t.clock.advance_ms(5 * MINUTE);
    t.tick().await;
    let sent = fake.take(&t).await;
    assert_eq!((sent.len(), sent[0].0.as_str(), &sent[0].1["group"]["stage"]), (1, on_call.as_str(), &json!("e1")));
    // The way changes: "Lager" no longer matches, "Lager neu" does, its step after 10 minutes.
    let second = t.ok(Method::POST, "/alerting/policies", Some(policy("Lager neu", "lager", 600))).await;
    let mut body = policy("Lager", "keiner", 300);
    body["version"] = first["version"].clone();
    t.ok(Method::PUT, &format!("/alerting/policies/{}", first["id"].as_str().unwrap()), Some(body)).await;
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    let sent = fake.take(&t).await;
    // The step of the old group gets the resolve; the team keeps the alert (no resolve, no
    // second firing).
    let resolved: Vec<&str> =
        sent.iter().filter(|(_, m)| m["event"] == "resolved").map(|(cp, _)| cp.as_str()).collect();
    assert_eq!(resolved, [on_call.as_str()], "{sent:?}");
    assert!(sent.iter().all(|(cp, m)| m["event"] == "resolved" || cp != &team), "{sent:?}");
    // The new group's step 1 reaches the on-call contact point again.
    let mut stepped = Vec::new();
    for _ in 0..11 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
        stepped.extend(fake.take(&t).await);
    }
    let again: Vec<&(String, Value)> =
        stepped.iter().filter(|(cp, m)| *cp == on_call && m["group"]["stage"] == "e1").collect();
    assert_eq!(again.len(), 1, "{stepped:?}");
    assert_eq!(again[0].1["group"]["policy"]["id"], second["id"]);
    t.finish().await;
}

/// A group of 0.7.2 whose source's group exists already moves into it, which goes on with the
/// further state of both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_group_of_0_7_2_merges_into_its_sources_group() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let team = t.webhook("Team").await;
    let root = t.root().await;
    let body = json!({
        "parentId": root["id"], "name": "Lager",
        "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
        "groupBy": ["team"], "groupWaitSecs": 0, "groupIntervalSecs": 300, "repeatIntervalSecs": 3600,
        "contactPointIds": [team],
    });
    t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    t.rule(&ds, "Latenz", json!({})).await;
    let fake = Fake::default();
    t.tick().await;
    fake.take(&t).await;
    let (current, next): (String, i64) =
        sqlx::query_as("SELECT id, next_send_at FROM alert_groups").fetch_one(&t.state.db).await.unwrap();
    // A group of 0.7.2 next to it, further along: it holds the instance now.
    sqlx::query(
        "INSERT INTO alert_groups (id, org_id, policy_id, group_key, labels, catch_all, created_at, next_send_at, \
         due_at, first_sent_at, last_sent_at, repeats, firing_since, escalation_level) \
         SELECT 'old', org_id, policy_id, 'from-0.7.2', labels, 0, 1, $1, $1, 5, 6, 4, 7, 2 FROM alert_groups \
         WHERE id = $2",
    )
    .bind(next - 1000)
    .bind(&current)
    .execute(&t.state.db)
    .await
    .unwrap();
    sqlx::query("UPDATE alert_group_pending SET group_id = 'old'").execute(&t.state.db).await.unwrap();
    assert_eq!(groups::rekey_legacy(&t.state).await.unwrap(), 1);
    let merged: (i64, i64, Option<i64>, Option<i64>, i64) = sqlx::query_as(
        "SELECT repeats, escalation_level, firing_since, first_sent_at, next_send_at FROM alert_groups WHERE id = $1",
    )
    .bind(&current)
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    assert_eq!(merged, (4, 2, Some(7), Some(5), next - 1000));
    let (holder,): (String,) =
        sqlx::query_as("SELECT group_id FROM alert_group_pending").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(holder, current);
    // The emptied group of 0.7.2 is cleared up.
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_groups WHERE id = 'old'").await, 0);
    t.finish().await;
}

/// Group messages wait in the same queue as rules' messages: over the contact point's cap a new
/// firing is not queued (`queue_full`), but a group's resolves travel in a message of their own
/// and always go.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn group_messages_respect_the_queue_caps_but_their_resolves_go_through() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let cp = t.webhook("Team").await;
    let root = t.root().await;
    let body = json!({
        "name": "Standard", "groupBy": ["alertname"], "groupWaitSecs": 0, "groupIntervalSecs": 300,
        "repeatIntervalSecs": 0, "contactPointIds": [cp], "version": root["version"],
    });
    t.ok(Method::PUT, &format!("/alerting/policies/{}", root["id"].as_str().unwrap()), Some(body)).await;
    t.rule(&ds, "Latenz", json!({})).await;
    let fake = Fake::default();
    t.tick().await;
    assert_eq!(fake.take(&t).await.len(), 1);
    // The contact point has as many messages waiting as it may (not due for a long time).
    for _ in 0..outbox::MAX_PENDING_PER_CONTACT_POINT {
        sqlx::query(
            "INSERT INTO alert_deliveries (id, org_id, rule_id, contact_point_id, event, message, attempts, \
             next_attempt_at, created_at) VALUES ($1, $2, '', $3, 'firing', '{}', 0, $4, $5)",
        )
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(&t.org)
        .bind(&cp)
        .bind(t.now() + 86_400_000)
        .bind(t.now())
        .execute(&t.state.db)
        .await
        .unwrap();
    }
    // A second rule fires: its group's message is not queued.
    t.rule(&ds, "Fehlerquote", json!({})).await;
    t.clock.advance_ms(MINUTE);
    t.tick().await;
    assert!(fake.take(&t).await.is_empty());
    let full: i64 =
        t.count("SELECT COUNT(*) FROM alert_history WHERE kind = 'delivery' AND result = 'queue_full'").await;
    assert_eq!(full, 1);
    let (stage,): (Option<String>,) = sqlx::query_as("SELECT stage FROM alert_history WHERE result = 'queue_full'")
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(stage.as_deref(), Some("0"), "recorded as the group's delivery");
    // Both resolve: the resolves are a message of their own each and go despite the full queue.
    t.write("UPDATE m SET v = 1.0").await;
    for _ in 0..6 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
    }
    let sent = fake.take(&t).await;
    assert!(!sent.is_empty(), "the resolves go");
    for (_, m) in &sent {
        assert_eq!(m["event"], "resolved", "{m}");
        assert!(m["alerts"].as_array().unwrap().iter().all(|a| a["event"] == "resolved"), "{m}");
    }
    t.finish().await;
}

/// A changed way: the contact point the instance still reaches keeps it (no resolve, no second
/// firing, and later its real resolve); the one it left gets a resolve marked `rerouted`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_changed_way_resolves_only_where_the_instance_is_gone() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let shared = t.webhook("Gemeinsam").await;
    let only_a = t.webhook("Nur A").await;
    let root = t.root().await;
    let root_id = root["id"].as_str().unwrap().to_string();
    let body = json!({
        "name": "Standard", "groupBy": ["alertname"], "groupWaitSecs": 0, "groupIntervalSecs": 300,
        "repeatIntervalSecs": 0, "contactPointIds": [shared], "version": root["version"],
    });
    t.ok(Method::PUT, &format!("/alerting/policies/{root_id}"), Some(body)).await;
    let a = t
        .ok(
            Method::POST,
            "/alerting/policies",
            Some(json!({ "parentId": root_id, "name": "A", "groupWaitSecs": 0,
                         "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
                         "contactPointIds": [shared, only_a] })),
        )
        .await;
    let a_id = a["id"].as_str().unwrap().to_string();
    t.rule(&ds, "Latenz", json!({})).await;
    let fake = Fake::default();
    t.tick().await;
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 2, "{sent:?}");
    // A no longer matches: the instance now ends at the root, which reaches `shared` too.
    let body = json!({ "name": "A", "groupWaitSecs": 0, "matchers": [{ "label": "team", "op": "=", "value": "x" }],
                       "contactPointIds": [shared, only_a], "version": a["version"] });
    t.ok(Method::PUT, &format!("/alerting/policies/{a_id}"), Some(body)).await;
    for _ in 0..6 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
    }
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].0, only_a);
    assert_eq!(sent[0].1["alerts"][0]["event"], "resolved");
    assert_eq!(sent[0].1["alerts"][0]["reason"], "rerouted");
    // The real resolve reaches `shared` through the root.
    t.write("UPDATE m SET v = 1.0").await;
    for _ in 0..6 {
        t.clock.advance_ms(MINUTE);
        t.tick().await;
    }
    let sent = fake.take(&t).await;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].0, shared);
    assert_eq!(sent[0].1["alerts"][0]["event"], "resolved");
    assert!(sent[0].1["alerts"][0]["reason"].is_null());
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn policies_are_read_by_viewers_and_changed_by_admins_only() {
    let mut t = TestApp::new().await;
    let viewer = t.as_role("viewer").await;
    let editor = t.as_role("editor").await;
    let root = t.root().await;
    let root_id = root["id"].as_str().unwrap().to_string();
    assert_eq!(root_id, t.org, "the root's id is the organization's");
    let child =
        json!({ "parentId": root_id, "name": "Lager", "matchers": [{ "label": "team", "op": "=", "value": "lager" }] });
    for who in [&viewer, &editor] {
        let r = t.call(who, Method::GET, "/alerting/policies", None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let r = t
            .call(who, Method::POST, "/alerting/policies/route", Some(json!({ "labels": [{ "team": "lager" }] })))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let r = t.call(who, Method::GET, "/alerting/groups", None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let r = t.call(who, Method::POST, "/alerting/policies", Some(child.clone())).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    }
    let lager = t.ok(Method::POST, "/alerting/policies", Some(child.clone())).await;
    let lager_id = lager["id"].as_str().unwrap().to_string();
    for (who, method, rest, body) in [
        (&editor, Method::PUT, format!("/alerting/policies/{lager_id}"), Some(json!({ "name": "x", "version": 1 }))),
        (&editor, Method::DELETE, format!("/alerting/policies/{lager_id}"), None),
        (
            &viewer,
            Method::POST,
            format!("/alerting/policies/{lager_id}/move"),
            Some(json!({ "parentId": root_id, "position": 0 })),
        ),
    ] {
        let r = t.call(who, method, &rest, body).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{rest}: {}", r.body);
    }
    // The root: neither deleted nor moved.
    let r = t.call(&Who::Owner, Method::DELETE, &format!("/alerting/policies/{root_id}"), None).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "alerts.policy_root"));
    let r = t
        .call(
            &Who::Owner,
            Method::POST,
            &format!("/alerting/policies/{root_id}/move"),
            Some(json!({ "parentId": lager_id, "position": 0 })),
        )
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "alerts.policy_root"));
    // Moves: below itself is refused, between siblings and levels works and the tree answers.
    let kritisch =
        t.ok(Method::POST, "/alerting/policies", Some(json!({ "parentId": lager_id, "name": "Kritisch" }))).await;
    let kritisch_id = kritisch["id"].as_str().unwrap().to_string();
    let r = t
        .call(
            &Who::Owner,
            Method::POST,
            &format!("/alerting/policies/{lager_id}/move"),
            Some(json!({ "parentId": kritisch_id, "position": 0 })),
        )
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "alerts.policy_move_invalid"));
    // Siblings have names of their own.
    let r = t
        .call(&Who::Owner, Method::POST, "/alerting/policies", Some(json!({ "parentId": root_id, "name": "lager" })))
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "alerts.policy_name_taken"));
    let tree = t
        .ok(
            Method::POST,
            &format!("/alerting/policies/{kritisch_id}/move"),
            Some(json!({ "parentId": root_id, "position": 0 })),
        )
        .await;
    let order: Vec<&str> = tree["items"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(order, ["Standard", "Kritisch", "Lager"]);
    // The route check: first matching child, with the effective values.
    let r = t
        .ok(Method::POST, "/alerting/policies/route", Some(json!({ "labels": [{ "team": "lager" }, { "team": "x" }] })))
        .await;
    assert_eq!(
        r["items"][0]["routes"][0]["policyId"],
        json!(kritisch_id),
        "Kritisch matches everything and comes first"
    );
    // A stale version is a conflict with the stored policy.
    let body = json!({ "name": "Lager 2", "version": 99 });
    let r = t.call(&Who::Owner, Method::PUT, &format!("/alerting/policies/{lager_id}"), Some(body)).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(r.body["current"]["name"], "Lager");
    // Every change is audited, without URLs.
    let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM audit_events WHERE action LIKE 'alert_policy.%'")
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(n, 3);
    // Deleting a policy takes the ones below it along.
    t.ok(Method::POST, "/alerting/policies", Some(json!({ "parentId": lager_id, "name": "Unter" }))).await;
    let r = t.call(&Who::Owner, Method::DELETE, &format!("/alerting/policies/{lager_id}"), None).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    let tree = t.ok(Method::GET, "/alerting/policies", None).await;
    let order: Vec<&str> = tree["items"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(order, ["Standard", "Kritisch"]);

    // Another organization's policies are not found, and ours cannot use its contact points.
    let other = uuid::Uuid::now_v7().to_string();
    sqlx::query("INSERT INTO orgs (id, name, created_at) VALUES ($1, 'Andere', 0)")
        .bind(&other)
        .execute(&t.state.db)
        .await
        .unwrap();
    let foreign_cp = uuid::Uuid::now_v7().to_string();
    sqlx::query(
        "INSERT INTO alert_contact_points (id, org_id, name, kind, settings, version, created_at, updated_at) \
         VALUES ($1, $2, 'Fremd', 'webhook', '{\"url\":\"https://x.example/\",\"language\":\"de\"}', 1, 0, 0)",
    )
    .bind(&foreign_cp)
    .bind(&other)
    .execute(&t.state.db)
    .await
    .unwrap();
    let foreign_policy = uuid::Uuid::now_v7().to_string();
    sqlx::query(
        "INSERT INTO alert_policies (id, org_id, parent_id, position, name, matchers, continue_matching, version, \
         created_at, updated_at) VALUES ($1, $2, NULL, 0, 'Fremd', '[]', 0, 1, 0, 0)",
    )
    .bind(&foreign_policy)
    .bind(&other)
    .execute(&t.state.db)
    .await
    .unwrap();
    for (method, rest, body) in [
        (Method::GET, format!("/alerting/policies/{foreign_policy}"), None),
        (Method::PUT, format!("/alerting/policies/{foreign_policy}"), Some(json!({ "name": "x", "version": 1 }))),
        (Method::DELETE, format!("/alerting/policies/{foreign_policy}"), None),
        (
            Method::POST,
            format!("/alerting/policies/{foreign_policy}/move"),
            Some(json!({ "parentId": root_id, "position": 0 })),
        ),
        (Method::POST, "/alerting/policies".to_string(), Some(json!({ "parentId": foreign_policy, "name": "x" }))),
        (
            Method::POST,
            "/alerting/policies".to_string(),
            Some(json!({ "parentId": root_id, "name": "x", "contactPointIds": [foreign_cp] })),
        ),
    ] {
        let r = t.call(&Who::Owner, method.clone(), &rest, body).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{method} {rest}: {}", r.body);
    }
    t.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn contact_points_in_use_by_policies_cannot_be_deleted() {
    let mut t = TestApp::new().await;
    let cp = t.webhook("Team").await;
    let root = t.root().await;
    let body = json!({ "parentId": root["id"], "name": "Lager", "contactPointIds": [cp] });
    t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    let r = t.call(&Who::Owner, Method::DELETE, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "alerts.contact_point_in_use"));
    assert_eq!(r.body["error"]["params"]["policies"], "Lager");
    let c = t.ok(Method::GET, &format!("/alerting/contact-points/{cp}"), None).await;
    assert_eq!(c["policies"], 1);
    t.finish().await;
}

/// Unicode `\w` compiles to about 50 KB, within the 64 KiB an expression may take.
const WORD_PATTERN: &str = r"\w";
/// About 100 KB compiled: beyond the limit.
const TOO_LARGE_PATTERN: &str = r"\w{2}";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn policy_trees_follow_the_database_and_route_checks_are_bounded() {
    let mut t = TestApp::new().await;
    let root_id = t.root().await["id"].as_str().unwrap().to_string();
    let lager = json!([{ "label": "team", "op": "=", "value": "lager" }]);
    let mut ids = Vec::new();
    for name in ["A", "B"] {
        let body = json!({ "parentId": root_id, "name": name, "matchers": lager });
        ids.push(t.ok(Method::POST, "/alerting/policies", Some(body)).await["id"].as_str().unwrap().to_string());
    }
    let first_way = |r: &Value| r["items"][0]["routes"][0]["policyId"].as_str().unwrap().to_string();
    let check = json!({ "labels": [{ "team": "lager" }] });
    let r = t.ok(Method::POST, "/alerting/policies/route", Some(check.clone())).await;
    assert_eq!(first_way(&r), ids[0]);
    // Another server of the cluster swaps them and raises the counter; this one was not told.
    for sql in [
        "UPDATE alert_policies SET position = 1 - position WHERE parent_id IS NOT NULL",
        "UPDATE orgs SET alert_policy_revision = alert_policy_revision + 1",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(sql)).execute(&t.state.db).await.unwrap();
    }
    let r = t.ok(Method::POST, "/alerting/policies/route", Some(check.clone())).await;
    assert_eq!(first_way(&r), ids[1], "the tree follows the database");
    // A writer that only raises the versions shows too.
    sqlx::query("UPDATE alert_policies SET position = 1 - position, version = version + 1 WHERE parent_id IS NOT NULL")
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.ok(Method::POST, "/alerting/policies/route", Some(check.clone())).await;
    assert_eq!(first_way(&r), ids[0]);
    // Another server adds a first policy and later deletes it, without the counter. At the
    // delete only the number of policies tells: A's version goes up by the deleted one's, and the
    // deleted one had the oldest change.
    let extra = uuid::Uuid::now_v7().to_string();
    sqlx::query(
        "INSERT INTO alert_policies (id, org_id, parent_id, position, name, matchers, continue_matching, version, \
         created_at, updated_at) VALUES ($1, $2, $2, -1, 'Fremd erst', $3, 0, 1, 0, 0)",
    )
    .bind(&extra)
    .bind(&t.org)
    .bind(lager.to_string())
    .execute(&t.state.db)
    .await
    .unwrap();
    let r = t.ok(Method::POST, "/alerting/policies/route", Some(check.clone())).await;
    assert_eq!(first_way(&r), extra);
    sqlx::query("DELETE FROM alert_policies WHERE id = $1").bind(&extra).execute(&t.state.db).await.unwrap();
    sqlx::query("UPDATE alert_policies SET version = version + 1 WHERE id = $1")
        .bind(&ids[0])
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.ok(Method::POST, "/alerting/policies/route", Some(check.clone())).await;
    assert_eq!(first_way(&r), ids[0], "a delete shows by the count alone");

    // Label sets are held to the limits of the data.
    for labels in [
        json!([{ "team": "x".repeat(257) }]),
        json!([(0..42).map(|i| (format!("l{i}"), json!("v"))).collect::<serde_json::Map<_, _>>()]),
    ] {
        let r = t.call(&Who::Owner, Method::POST, "/alerting/policies/route", Some(json!({ "labels": labels }))).await;
        assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "alerts.route_labels_invalid"));
    }
    // Six policies that take everything and let the next be checked too: 100 sets would take 600
    // ways, the answer stops at 500.
    for i in 0..6 {
        let body = json!({ "parentId": root_id, "name": format!("Alle {i}"), "continue": true });
        t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    }
    let sets: Vec<Value> = (0..100).map(|i| json!({ "team": format!("t{i}") })).collect();
    let r = t.ok(Method::POST, "/alerting/policies/route", Some(json!({ "labels": sets }))).await;
    assert_eq!(r["truncated"], true);
    let ways: usize = r["items"].as_array().unwrap().iter().map(|i| i["routes"].as_array().unwrap().len()).sum();
    assert_eq!(ways, 500);
    let r = t.ok(Method::POST, "/alerting/policies/route", Some(check.clone())).await;
    assert_eq!(r["truncated"], false);

    // Policies take expressions up to the one limit of 64 KiB: a Unicode `\w` (about 50 KB) is
    // fine, `\w{2}` (about 100 KB) is refused, new or changed.
    let word = json!([{ "label": "instance", "op": "=~", "value": WORD_PATTERN }]);
    let body = json!({ "parentId": root_id, "name": "Wort", "matchers": word });
    let created = t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    assert_eq!(created["matchers"], word);
    let too_large = json!([{ "label": "instance", "op": "=~", "value": TOO_LARGE_PATTERN }]);
    let body = json!({ "parentId": root_id, "name": "Gross", "matchers": too_large });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/policies", Some(body)).await;
    assert_eq!(
        (r.status, r.reason()),
        (StatusCode::UNPROCESSABLE_ENTITY, "alerts.matcher_regex_invalid"),
        "{}",
        r.body
    );
    let change = json!({ "name": "Wort", "matchers": too_large, "version": created["version"] });
    let path = format!("/alerting/policies/{}", created["id"].as_str().unwrap());
    let r = t.call(&Who::Owner, Method::PUT, &path, Some(change)).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "alerts.matcher_regex_invalid"));

    // Repeat intervals stay at least the group interval they inherit, when a policy moves below
    // a slower parent and when a parent's group interval goes up.
    let slow = json!({ "parentId": root_id, "name": "Langsam", "groupIntervalSecs": 600 });
    let slow = t.ok(Method::POST, "/alerting/policies", Some(slow)).await;
    let slow_id = slow["id"].as_str().unwrap().to_string();
    let quick = json!({ "parentId": root_id, "name": "Schnell", "repeatIntervalSecs": 400 });
    let quick_id = t.ok(Method::POST, "/alerting/policies", Some(quick)).await["id"].as_str().unwrap().to_string();
    let r = t
        .call(
            &Who::Owner,
            Method::POST,
            &format!("/alerting/policies/{quick_id}/move"),
            Some(json!({ "parentId": slow_id, "position": 0 })),
        )
        .await;
    assert_eq!(
        (r.status, r.reason()),
        (StatusCode::UNPROCESSABLE_ENTITY, "alerts.policy_timing_invalid"),
        "{}",
        r.body
    );
    assert_eq!(r.body["error"]["params"]["policy"], "Schnell");
    let child = json!({ "parentId": slow_id, "name": "Kind", "repeatIntervalSecs": 700 });
    t.ok(Method::POST, "/alerting/policies", Some(child)).await;
    let faster = json!({ "name": "Langsam", "groupIntervalSecs": 900, "version": slow["version"] });
    let r = t.call(&Who::Owner, Method::PUT, &format!("/alerting/policies/{slow_id}"), Some(faster)).await;
    assert_eq!(
        (r.status, r.reason()),
        (StatusCode::UNPROCESSABLE_ENTITY, "alerts.policy_timing_invalid"),
        "{}",
        r.body
    );
    assert_eq!(r.body["error"]["params"]["policy"], "Kind");
    let fine = json!({ "name": "Langsam", "groupIntervalSecs": 700, "version": slow["version"] });
    t.ok(Method::PUT, &format!("/alerting/policies/{slow_id}"), Some(fine)).await;

    // Route checks are limited per person.
    let mut limited = false;
    for _ in 0..40 {
        let r = t.call(&Who::Owner, Method::POST, "/alerting/policies/route", Some(check.clone())).await;
        if r.status == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }
    assert!(limited, "30 route checks in 10 seconds");
    let viewer = t.as_role("viewer").await;
    let r = t.call(&viewer, Method::POST, "/alerting/policies/route", Some(check)).await;
    assert_eq!(r.status, StatusCode::OK, "another person still may");
    t.finish().await;
}

/// A receiver that answers 429 with `Retry-After: 12`.
#[expect(clippy::disallowed_methods, reason = "a chat receiver, not an API route")]
async fn busy_receiver() -> (SocketAddr, Arc<Mutex<Vec<(HeaderMap, Bytes)>>>, Arc<AtomicU16>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let status = Arc::new(AtomicU16::new(429));
    let (s, st) = (seen.clone(), status.clone());
    let app = Router::new().route(
        "/hook",
        axum::routing::post(move |headers: HeaderMap, body: Bytes| {
            let (s, st) = (s.clone(), st.clone());
            async move {
                s.lock().unwrap().push((headers, body));
                let code = StatusCode::from_u16(st.load(Ordering::SeqCst)).unwrap();
                (code, [(header::RETRY_AFTER, "12")])
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (addr, seen, status)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn slack_and_teams_keep_their_url_secret_and_respect_retry_after() {
    let mut t = TestApp::new().await;
    // Only https; the URL is never answered, only its host and end.
    let body = json!({ "name": "#lager", "kind": "slack", "language": "de", "url": "http://hooks.slack.com/services/T0/B0/x" });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(body)).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "alerts.chat_url_invalid"));
    let body = json!({ "name": "#lager", "kind": "slack", "language": "de", "url": "https://169.254.169.254/latest" });
    let r = t.call(&Who::Owner, Method::POST, "/alerting/contact-points", Some(body)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    let (addr, seen, status) = busy_receiver().await;
    let body = json!({ "name": "#lager", "kind": "slack", "language": "de",
                       "url": format!("https://127.0.0.1:{}/hook/geheim9Qx2", addr.port()) });
    let created = t.ok(Method::POST, "/alerting/contact-points", Some(body)).await;
    let id = created["id"].as_str().unwrap().to_string();
    assert_eq!(created["urlEnd"], "9Qx2");
    assert_eq!(created["host"], "127.0.0.1");
    assert!(created.get("url").is_none() && created.get("secret").is_none(), "{created}");
    assert!(!created.to_string().contains("geheim"));
    let stored: String = sqlx::query_scalar("SELECT settings FROM alert_contact_points WHERE id = $1")
        .bind(&id)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert!(!stored.contains("geheim"), "the URL is only in the encrypted store: {stored}");
    // A PUT without url keeps it.
    let r = t
        .ok(
            Method::PUT,
            &format!("/alerting/contact-points/{id}"),
            Some(json!({ "name": "#lager-alerts", "kind": "slack", "language": "en", "version": 1 })),
        )
        .await;
    assert_eq!(r["urlEnd"], "9Qx2");
    // Sent over plain http to the local receiver (the stored secret is replaced underneath, since
    // the test has no TLS receiver): 429 with its Retry-After.
    let mut conn = t.state.db.acquire().await.unwrap();
    kalzit::alerting::contact_points::store_secret(
        &mut conn,
        &t.state.secrets,
        &id,
        kalzit::alerting::contact_points::URL_FIELD,
        &format!("http://{addr}/hook"),
    )
    .await
    .unwrap();
    drop(conn);
    let r = t.ok(Method::POST, &format!("/alerting/contact-points/{id}/test"), None).await;
    assert_eq!(r["ok"], false);
    assert_eq!(r["result"], "429");
    assert_eq!(r["retryAfterSecs"], 12);
    let (_, raw) = seen.lock().unwrap().pop().unwrap();
    let body: Value = serde_json::from_slice(&raw).unwrap();
    assert_eq!(body["blocks"][0]["type"], "header");
    assert_eq!(body["blocks"][0]["text"]["text"], "[Test] Example rule");
    // Accepted the next time.
    status.store(200, Ordering::SeqCst);
    let r = t.ok(Method::POST, &format!("/alerting/contact-points/{id}/test"), None).await;
    assert_eq!(r["ok"], true, "{r}");
    // Teams gets an Adaptive Card.
    let body = json!({ "name": "Vertrieb", "kind": "teams", "language": "en",
                       "url": format!("https://127.0.0.1:{}/hook", addr.port()) });
    let teams = t.ok(Method::POST, "/alerting/contact-points", Some(body)).await;
    let teams_id = teams["id"].as_str().unwrap().to_string();
    let mut conn = t.state.db.acquire().await.unwrap();
    kalzit::alerting::contact_points::store_secret(
        &mut conn,
        &t.state.secrets,
        &teams_id,
        kalzit::alerting::contact_points::URL_FIELD,
        &format!("http://{addr}/hook"),
    )
    .await
    .unwrap();
    drop(conn);
    t.ok(Method::POST, &format!("/alerting/contact-points/{teams_id}/test"), None).await;
    let (_, raw) = seen.lock().unwrap().pop().unwrap();
    let body: Value = serde_json::from_slice(&raw).unwrap();
    assert_eq!(body["attachments"][0]["content"]["type"], "AdaptiveCard");
    // The audit log has the host, never the URL.
    let summaries: Vec<String> =
        sqlx::query_scalar("SELECT CAST(summary AS TEXT) FROM audit_events WHERE action LIKE 'alert_contact_point.%'")
            .fetch_all(&t.state.db)
            .await
            .unwrap();
    assert!(summaries.iter().all(|s| !s.contains("/hook")), "{summaries:?}");
    t.finish().await;
}

/// The update of 0.7.0: rules with contact points become direct, the others go through the
/// policies; every organization gets its root without contact points.
#[tokio::test]
async fn the_update_keeps_rules_with_contact_points_direct() {
    use sqlx::Connection;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kalzit.db");
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(false);
    let mut conn = sqlx::SqliteConnection::connect_with(&options).await.unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let mut files: Vec<_> = std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    let (before, after): (Vec<_>, Vec<_>) =
        files.into_iter().partition(|p| p.file_name().unwrap().to_string_lossy().as_ref() < "0047");
    for file in before {
        let sql = std::fs::read_to_string(&file).unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).execute(&mut conn).await.unwrap();
    }
    sqlx::raw_sql(
        "INSERT INTO orgs (id, name, created_at) VALUES ('o', 'MouseWerk', 7); \
         INSERT INTO alert_contact_points (id, org_id, name, kind, settings, version, created_at, updated_at) \
           VALUES ('cp', 'o', 'Team', 'webhook', '{}', 1, 0, 0); \
         INSERT INTO alert_rules (id, org_id, name, description, datasource_id, query, range_secs, reduce, condition, \
           interval_secs, for_secs, no_data_state, error_state, labels, reminder_secs, version, created_at, updated_at) \
           VALUES ('with', 'o', 'Mit', '', 'ds', '{}', 600, '{}', '{}', 60, 0, 'no_data', 'error', '{}', 3600, 1, 0, 0), \
                  ('without', 'o', 'Ohne', '', 'ds', '{}', 600, '{}', '{}', 60, 0, 'no_data', 'error', '{}', 0, 1, 0, 0); \
         INSERT INTO alert_rule_contact_points (rule_id, contact_point_id) VALUES ('with', 'cp');",
    )
    .execute(&mut conn)
    .await
    .unwrap();
    for file in after.iter().filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("0047")) {
        let sql = std::fs::read_to_string(file).unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).execute(&mut conn).await.unwrap();
    }
    let routing: Vec<(String, String, i64)> =
        sqlx::query_as("SELECT id, routing, reminder_secs FROM alert_rules ORDER BY id")
            .fetch_all(&mut conn)
            .await
            .unwrap();
    assert_eq!(routing, [("with".into(), "direct".into(), 3600), ("without".into(), "policies".into(), 0)]);
    let root: (String, String, Option<String>, String, Option<String>, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT id, org_id, parent_id, name, group_by, group_wait_secs, group_interval_secs, repeat_interval_secs, \
         created_at FROM alert_policies",
    )
    .fetch_one(&mut conn)
    .await
    .unwrap();
    assert_eq!(
        root,
        ("o".into(), "o".into(), None, "Standard".into(), Some("[\"alertname\"]".into()), 30, 300, 14400, 7)
    );
    let (links,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM alert_policy_contact_points").fetch_one(&mut conn).await.unwrap();
    assert_eq!(links, 0, "the root starts without contact points");
    conn.close().await.unwrap();
}

/// The update to data sources on history entries: each entry takes its rule's source; entries of
/// deleted rules stay without one.
#[tokio::test]
async fn the_update_gives_history_entries_their_rules_source() {
    use sqlx::Connection;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kalzit.db");
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(false);
    let mut conn = sqlx::SqliteConnection::connect_with(&options).await.unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let mut files: Vec<_> = std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    let (before, after): (Vec<_>, Vec<_>) =
        files.into_iter().partition(|p| p.file_name().unwrap().to_string_lossy().as_ref() < "0052");
    for file in before {
        let sql = std::fs::read_to_string(&file).unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).execute(&mut conn).await.unwrap();
    }
    sqlx::raw_sql(
        "INSERT INTO alert_rules (id, org_id, name, description, datasource_id, query, range_secs, reduce, condition, \
           interval_secs, for_secs, no_data_state, error_state, labels, reminder_secs, version, created_at, updated_at) \
           VALUES ('r1', 'o', 'A', '', 'ds1', '{}', 600, '{}', '{}', 60, 0, 'no_data', 'error', '{}', 0, 1, 0, 0); \
         INSERT INTO alert_history (id, org_id, rule_id, rule_name, fingerprint, labels, kind, attempt, at, group_id) \
         VALUES ('a', 'o', 'r1', 'A', 'f1', '{}', 'delivery', 1, 100, 'g'), \
                ('b', 'o', 'r1', 'A', 'f1', '{}', 'transition', NULL, 100, NULL), \
                ('c', 'o', 'gone', 'B', 'f2', '{}', 'delivery', 1, 100, 'g');",
    )
    .execute(&mut conn)
    .await
    .unwrap();
    for file in after.iter().filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("0052")) {
        let sql = std::fs::read_to_string(file).unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).execute(&mut conn).await.unwrap();
    }
    let sources: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, datasource_id FROM alert_history ORDER BY id").fetch_all(&mut conn).await.unwrap();
    assert_eq!(sources, [("a".into(), Some("ds1".into())), ("b".into(), Some("ds1".into())), ("c".into(), None)],);
    let (groups,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM pragma_table_info('alert_groups') WHERE name = 'datasource_id'")
            .fetch_one(&mut conn)
            .await
            .unwrap();
    assert_eq!(groups, 1);
    conn.close().await.unwrap();
}

/// Ending a rule's instances for a move waits for an evaluation that is storing (it holds the
/// rule's row, as `store` takes it first) and then sees what that evaluation stored, so its
/// resolve is not lost. On PostgreSQL (`KALZIT_TEST_POSTGRES_URL`) this is the row lock under
/// READ COMMITTED; on SQLite the write lock.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ending_for_a_move_waits_for_a_storing_evaluation() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let pager = t.webhook("Pager").await;
    let rule = t.rule(&ds, "Direkt", json!({ "routing": "direct", "contactPointIds": [pager] })).await;
    let now = t.now();
    // An evaluation storing: the rule's row first, then the instance it reported.
    let mut evaluation = kalzit::db::begin(&t.state.db).await.unwrap();
    sqlx::query("UPDATE alert_rules SET version = version WHERE id = $1")
        .bind(&rule)
        .execute(&mut *evaluation)
        .await
        .unwrap();
    let state = t.state.clone();
    let id = rule.clone();
    let ending = tokio::spawn(async move {
        let mut tx = kalzit::db::begin(&state.db).await.unwrap();
        let recorded =
            kalzit::alerting::evaluate::end_for_source_change(&state, &mut tx, &id, "elsewhere", now).await.unwrap();
        kalzit::db::commit(tx).await.unwrap();
        recorded
    });
    let ending = match tokio::time::timeout(std::time::Duration::from_millis(500), ending).await {
        Err(_) => None,
        Ok(done) => Some(done.unwrap()),
    };
    assert!(ending.is_none(), "it waits for the evaluation");
    sqlx::query(
        "INSERT INTO alert_instances (rule_id, fingerprint, org_id, labels, state, state_since, last_notified_at, \
         last_notified_state, last_notified_state_since) VALUES ($1, 'f', $2, '{\"host\":\"a\"}', 'firing', $3, $3, \
         'firing', $3)",
    )
    .bind(&rule)
    .bind(&t.org)
    .bind(now)
    .execute(&mut *evaluation)
    .await
    .unwrap();
    kalzit::db::commit(evaluation).await.unwrap();
    // Now it goes on, and resolves what the evaluation reported.
    for _ in 0..50 {
        if t.count("SELECT COUNT(*) FROM alert_instances").await == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_instances").await, 0);
    let resolves = t.count("SELECT COUNT(*) FROM alert_deliveries WHERE event = 'resolved' AND rule_id <> ''").await;
    assert_eq!(resolves, 1);
    t.finish().await;
}

/// A group's message waiting from 0.7.2 (without a source) gets its group's source when the group
/// gets it, and its history entry is written under that source.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waiting_message_of_0_7_2_is_written_under_its_groups_source() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    sqlx::query(
        "INSERT INTO resource_grants (id, org_id, subject_type, subject_id, resource_type, resource_id, level, created_at) \
         VALUES ('g-viewer', $1, 'role', 'viewer', 'datasource', $2, 'query', 0)",
    )
    .bind(&t.org)
    .bind(&ds)
    .execute(&t.state.db)
    .await
    .unwrap();
    let team = t.webhook("Team").await;
    let root = t.root().await;
    let body = json!({
        "parentId": root["id"], "name": "Lager",
        "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
        "groupBy": ["team"], "groupWaitSecs": 0, "groupIntervalSecs": 300, "repeatIntervalSecs": 0,
        "contactPointIds": [team],
    });
    t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    t.rule(&ds, "Latenz", json!({})).await;
    t.tick().await;
    // As 0.7.2 left it: the group and its waiting message without a source.
    sqlx::query("UPDATE alert_groups SET group_key = 'from-0.7.2', datasource_id = NULL")
        .execute(&t.state.db)
        .await
        .unwrap();
    sqlx::query("UPDATE alert_deliveries SET datasource_id = NULL").execute(&t.state.db).await.unwrap();
    assert_eq!(groups::rekey_legacy(&t.state).await.unwrap(), 1);
    let (source,): (Option<String>,) =
        sqlx::query_as("SELECT datasource_id FROM alert_deliveries").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(source.as_deref(), Some(ds.as_str()));
    let fake = Fake::default();
    assert_eq!(fake.take(&t).await.len(), 1);
    let (written,): (Option<String>,) =
        sqlx::query_as("SELECT datasource_id FROM alert_history WHERE kind = 'delivery'")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!(written.as_deref(), Some(ds.as_str()));
    let viewer = t.as_role("viewer").await;
    let r = t.call(&viewer, Method::GET, "/alerting/history?kind=delivery", None).await;
    let items = r.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{}", r.body);
    assert_eq!((&items[0]["dataHidden"], &items[0]["labels"]["host"]), (&json!(false), &json!("a")), "{}", r.body);
    t.finish().await;
}

/// Two changes of a rule at once: the second compares the source the first stored (the locked
/// row's), so a change to the source the rule has now ends nothing, and a change away from it does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ending_for_a_move_compares_the_locked_source() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let pager = t.webhook("Pager").await;
    let rule = t.rule(&ds, "Direkt", json!({ "routing": "direct", "contactPointIds": [pager] })).await;
    let fake = Fake::default();
    t.tick().await;
    fake.take(&t).await;
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_instances").await, 1);
    // A change that read the rule before another one moved it, to where it is now: nothing ends.
    let mut tx = kalzit::db::begin(&t.state.db).await.unwrap();
    let ended =
        kalzit::alerting::evaluate::end_for_source_change(&t.state, &mut tx, &rule, &ds, t.now()).await.unwrap();
    kalzit::db::commit(tx).await.unwrap();
    assert_eq!(ended, 0);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_instances").await, 1);
    // Away from the locked row's source: the instance ends and its resolve is recorded.
    let mut tx = kalzit::db::begin(&t.state.db).await.unwrap();
    let ended = kalzit::alerting::evaluate::end_for_source_change(&t.state, &mut tx, &rule, "elsewhere", t.now())
        .await
        .unwrap();
    kalzit::db::commit(tx).await.unwrap();
    assert_eq!(ended, 1);
    assert_eq!(t.count("SELECT COUNT(*) FROM alert_instances").await, 0);
    t.finish().await;
}

/// The messages still waiting in a group of 0.7.2 with instances of two sources: each message of
/// one source gets that source when the group is split, one mixing both keeps none, and its
/// history entries do not take the rules' sources either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn waiting_messages_of_a_split_group_of_0_7_2_keep_their_own_source() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let path = t.sqlite_path().to_string_lossy().to_string();
    let body = json!({ "name": "Lager intern", "kind": "sqlite", "settings": { "path": path } });
    let other = t.ok(Method::POST, "/datasources", Some(body)).await["id"].as_str().unwrap().to_string();
    t.ok(Method::PUT, &format!("/datasources/{other}/alerting"), Some(json!({ "enabled": true }))).await;
    let team = t.webhook("Team").await;
    let root = t.root().await;
    let body = json!({
        "parentId": root["id"], "name": "Lager",
        "matchers": [{ "label": "team", "op": "=", "value": "lager" }],
        "groupBy": ["team"], "groupWaitSecs": 0, "groupIntervalSecs": 300, "repeatIntervalSecs": 0,
        "contactPointIds": [team],
    });
    t.ok(Method::POST, "/alerting/policies", Some(body)).await;
    t.rule(&ds, "Latenz", json!({})).await;
    t.rule(&other, "Fehlerquote", json!({})).await;
    t.tick().await;
    // Two groups, one waiting message each; then as 0.7.2 had it: one group, no sources, and a
    // third waiting message with the instances of both.
    let groups: Vec<(String, String)> =
        sqlx::query_as("SELECT id, datasource_id FROM alert_groups ORDER BY id").fetch_all(&t.state.db).await.unwrap();
    assert_eq!(groups.len(), 2);
    let (keep, gone) = (&groups[0].0, &groups[1].0);
    let messages: Vec<(String, String)> =
        sqlx::query_as("SELECT id, message FROM alert_deliveries ORDER BY id").fetch_all(&t.state.db).await.unwrap();
    assert_eq!(messages.len(), 2);
    let mut mixed: Value = serde_json::from_str(&messages[0].1).unwrap();
    let more: Value = serde_json::from_str(&messages[1].1).unwrap();
    mixed["alerts"].as_array_mut().unwrap().extend(more["alerts"].as_array().unwrap().iter().cloned());
    mixed["deliveryId"] = json!("mixed");
    sqlx::query(
        "INSERT INTO alert_deliveries (id, org_id, rule_id, contact_point_id, event, message, attempts, \
         next_attempt_at, created_at, group_id, policy_id, stage) \
         SELECT 'mixed', org_id, rule_id, contact_point_id, event, $1, 0, next_attempt_at, created_at, group_id, \
         policy_id, stage FROM alert_deliveries WHERE id = $2",
    )
    .bind(mixed.to_string())
    .bind(&messages[0].0)
    .execute(&t.state.db)
    .await
    .unwrap();
    for sql in [
        "UPDATE alert_group_pending SET group_id = $1 WHERE group_id = $2",
        "UPDATE alert_deliveries SET group_id = $1, datasource_id = NULL WHERE $2 <> $1",
        "DELETE FROM alert_groups WHERE id = $2 AND $1 <> $2",
        "UPDATE alert_groups SET group_key = 'from-0.7.2', datasource_id = NULL WHERE id = $1 AND $2 <> $1",
    ] {
        sqlx::query(sql).bind(keep).bind(gone).execute(&t.state.db).await.unwrap();
    }
    assert_eq!(groups::rekey_legacy(&t.state).await.unwrap(), 1);
    let sources: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, datasource_id FROM alert_deliveries ORDER BY id")
            .fetch_all(&t.state.db)
            .await
            .unwrap();
    let of = |id: &str| sources.iter().find(|(d, _)| d == id).unwrap().1.clone();
    let mut single: Vec<Option<String>> = messages.iter().map(|(id, _)| of(id)).collect();
    single.sort();
    let mut expected = vec![Some(ds.clone()), Some(other.clone())];
    expected.sort();
    assert_eq!(single, expected, "{sources:?}");
    assert_eq!(of("mixed"), None, "{sources:?}");
    // Sent: the mixed message's entries have no source; the others have theirs.
    let fake = Fake::default();
    assert_eq!(fake.take(&t).await.len(), 3);
    let (without,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM alert_history WHERE kind = 'delivery' AND datasource_id IS NULL")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!(without, 2, "the two entries of the mixed message");
    let (with,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM alert_history WHERE kind = 'delivery' AND datasource_id IS NOT NULL")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!(with, 2);
    t.finish().await;
}

/// The check of a rule's locked row: it reads through the transaction (here one holding the
/// organization's lock, which on SQLite would make a second connection wait for "database is
/// locked"), refuses a source the caller may not query though the source checked before was one
/// they may, and lets through the source already checked or one they may query.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_locked_source_of_a_rule_is_checked_through_the_transaction() {
    use kalzit::alerting::rule::lock_and_check_source;
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let path = t.sqlite_path().to_string_lossy().to_string();
    let body = json!({ "name": "Lager intern", "kind": "sqlite", "settings": { "path": path } });
    let hidden = t.ok(Method::POST, "/datasources", Some(body)).await["id"].as_str().unwrap().to_string();
    sqlx::query(
        "INSERT INTO resource_grants (id, org_id, subject_type, subject_id, resource_type, resource_id, level, created_at) \
         VALUES ('g-viewer', $1, 'role', 'viewer', 'datasource', $2, 'query', 0)",
    )
    .bind(&t.org)
    .bind(&ds)
    .execute(&t.state.db)
    .await
    .unwrap();
    let rule = t.rule(&ds, "Latenz", json!({})).await;
    let ctx = |role: kalzit::authz::BuiltinRole, key: &str| kalzit::authz::OrgCtx {
        user: kalzit::auth::session::SessionUser {
            id: "someone".into(),
            email: "someone@example.de".into(),
            name: "Jemand".into(),
            is_server_admin: 0,
        },
        org_id: t.org.clone(),
        role: key.into(),
        permissions: role.permissions(),
        at_ms: t.now(),
        via: kalzit::authz::AccessVia::Member,
        member: true,
    };
    let viewer = ctx(kalzit::authz::BuiltinRole::Viewer, "viewer");
    let admin = ctx(kalzit::authz::BuiltinRole::Admin, "admin");
    // The row as it is: checked before, nothing read again; and a source they may query.
    let mut tx = kalzit::db::begin(&t.state.db).await.unwrap();
    kalzit::authz::lock_org(&mut tx, &t.org).await.unwrap();
    assert_eq!(lock_and_check_source(&mut tx, &viewer, &rule, &ds).await.unwrap(), ds);
    assert_eq!(lock_and_check_source(&mut tx, &viewer, &rule, "").await.unwrap(), ds);
    // Another change moved it to a source the viewer may not query.
    sqlx::query("UPDATE alert_rules SET datasource_id = $1 WHERE id = $2")
        .bind(&hidden)
        .bind(&rule)
        .execute(&mut *tx)
        .await
        .unwrap();
    let refused = lock_and_check_source(&mut tx, &viewer, &rule, &ds).await.unwrap_err();
    assert_eq!(
        (refused.code, refused.reason.as_ref().map(|r| r.code.as_str())),
        ("forbidden", Some("alerts.datasource_forbidden"))
    );
    assert_eq!(lock_and_check_source(&mut tx, &admin, &rule, &ds).await.unwrap(), hidden);
    kalzit::db::commit(tx).await.unwrap();
    // A rule that is gone.
    let mut tx = kalzit::db::begin(&t.state.db).await.unwrap();
    let gone = lock_and_check_source(&mut tx, &admin, "gone", "").await.unwrap_err();
    assert_eq!(gone.code, "not_found");
    drop(tx);
    t.finish().await;
}

/// Pausing, resuming and deleting a rule check the source of its locked row: with the right to
/// query it they go through (inside the transaction, on SQLite too), without it they are refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pause_and_delete_check_the_rules_source() {
    let mut t = TestApp::new().await;
    let ds = t.source().await;
    let path = t.sqlite_path().to_string_lossy().to_string();
    let body = json!({ "name": "Lager intern", "kind": "sqlite", "settings": { "path": path } });
    let hidden = t.ok(Method::POST, "/datasources", Some(body)).await["id"].as_str().unwrap().to_string();
    t.ok(Method::PUT, &format!("/datasources/{hidden}/alerting"), Some(json!({ "enabled": true }))).await;
    let role = t
        .ok(
            Method::POST,
            "/roles",
            Some(json!({ "name": "Alarmpflege", "description": "", "permissions": ["alerts:read", "alerts:write"] })),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    sqlx::query(
        "INSERT INTO resource_grants (id, org_id, subject_type, subject_id, resource_type, resource_id, level, created_at) \
         VALUES ('g-care', $1, 'role', $2, 'datasource', $3, 'query', 0)",
    )
    .bind(&t.org)
    .bind(&role)
    .bind(&ds)
    .execute(&t.state.db)
    .await
    .unwrap();
    let care = t.as_role(&role).await;
    let mine = t.rule(&ds, "Latenz", json!({})).await;
    let other = t.rule(&hidden, "Fehlerquote", json!({})).await;
    for action in ["pause", "resume"] {
        let r = t.call(&care, Method::POST, &format!("/alerting/rules/{mine}/{action}"), None).await;
        assert_eq!(r.status, StatusCode::OK, "{action}: {}", r.body);
        let r = t.call(&care, Method::POST, &format!("/alerting/rules/{other}/{action}"), None).await;
        assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "alerts.datasource_forbidden"), "{}", r.body);
    }
    let r = t.call(&care, Method::DELETE, &format!("/alerting/rules/{other}"), None).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "alerts.datasource_forbidden"), "{}", r.body);
    let r = t.call(&care, Method::DELETE, &format!("/alerting/rules/{mine}"), None).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    t.finish().await;
}
