//! Explorations through the real router and database (docs/api/explorations.md): saving one as a
//! saved analysis of its own kind within the organization's limits, the query right for its steps,
//! running a stored step for readers, notes with their rights and limits, snapshots, the list's
//! kind filter, the trash and purge, and the audit trail. The graph source points at a closed port;
//! what reaches the database is covered by the e2e tests against Neo4j.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use kalzit::app::{AppState, router};
use kalzit::clock::{Clock, ManualClock};
use kalzit::config::Config;
use serde_json::{Value, json};
use tower::ServiceExt;

mod common;

const SETUP_CODE: &str = "test-setup-code-0123456789";

struct TestApp {
    app: Router,
    clock: Arc<ManualClock>,
    state: AppState,
    _dir: tempfile::TempDir,
    owner: String,
    org: String,
}

struct Reply {
    status: StatusCode,
    body: Value,
}

impl Reply {
    fn titles(&self) -> Vec<String> {
        assert_eq!(self.status, StatusCode::OK, "{}", self.body);
        self.body["items"].as_array().unwrap().iter().map(|i| i["title"].as_str().unwrap().to_string()).collect()
    }
}

async fn test_app(db_url: Option<String>) -> TestApp {
    let dir = common::private_tempdir();
    let mut config = Config::default();
    config.paths.data_dir = dir.path().to_path_buf();
    config.database.url = db_url;
    let pool = kalzit::db::connect(&config.database_url(), 4).await.unwrap();
    let clock = Arc::new(ManualClock::new(T0));
    let state = AppState::new(config, pool, clock.clone(), Some(SETUP_CODE.into())).await.unwrap();
    let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
    let app = router(state.clone()).layer(MockConnectInfo(peer));
    let mut t = TestApp { app, clock, state, _dir: dir, owner: String::new(), org: String::new() };
    let setup = t
        .send(
            Method::POST,
            "/api/setup",
            Some(json!({ "token": SETUP_CODE, "orgName": "Müller & Söhne", "name": "Jörg Müller",
                         "email": "joerg@example.de", "password": "Grün und sicher 2026" })),
            None,
        )
        .await;
    assert_eq!(setup.status, StatusCode::OK, "{}", setup.body);
    t.org = setup.body["orgs"][0]["id"].as_str().unwrap().to_string();
    let owner_id = setup.body["id"].as_str().unwrap().to_string();
    t.owner = t.session_for(&owner_id).await;
    t
}

impl TestApp {
    async fn send(&self, method: Method, path: &str, body: Option<Value>, cookie: Option<&str>) -> Reply {
        let mut req = Request::builder().method(method).uri(path).header(header::HOST, "kalzit.test");
        if let Some(c) = cookie {
            req = req.header(header::COOKIE, c);
        }
        let req = match body {
            Some(b) => req.header(header::CONTENT_TYPE, "application/json").body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        Reply { status, body: serde_json::from_slice(&bytes).unwrap_or(Value::Null) }
    }

    /// `~` stands for `/api/orgs/<the org>`.
    fn path(&self, path: &str) -> String {
        match path.strip_prefix('~') {
            Some(rest) => format!("/api/orgs/{}{rest}", self.org),
            None => format!("/api{path}"),
        }
    }

    async fn get(&self, path: &str, cookie: &str) -> Reply {
        self.send(Method::GET, &self.path(path), None, Some(cookie)).await
    }

    async fn post(&self, path: &str, body: Value, cookie: &str) -> Reply {
        self.send(Method::POST, &self.path(path), Some(body), Some(cookie)).await
    }

    async fn put(&self, path: &str, body: Value, cookie: &str) -> Reply {
        self.send(Method::PUT, &self.path(path), Some(body), Some(cookie)).await
    }

    async fn delete(&self, path: &str, cookie: &str) -> Reply {
        self.send(Method::DELETE, &self.path(path), None, Some(cookie)).await
    }

    async fn session_for(&self, user_id: &str) -> String {
        let cfg = &self.state.config.sessions;
        let token = kalzit::auth::session::create(&self.state.db, cfg, self.clock.now_ms(), user_id).await.unwrap();
        format!("kalzit_session={token}")
    }

    /// A new user in the organization with `role`, signed in: (user id, cookie).
    async fn member(&self, name: &str, role: &str) -> (String, String) {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO users (id, email, name, created_at) VALUES ($1, $2, $3, 0)")
            .bind(&id)
            .bind(format!("{}@example.de", name.to_lowercase()))
            .bind(name)
            .execute(&self.state.db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO org_members (org_id, user_id, role, created_at) VALUES ($1, $2, $3, 0)")
            .bind(&self.org)
            .bind(&id)
            .bind(role)
            .execute(&self.state.db)
            .await
            .unwrap();
        let cookie = self.session_for(&id).await;
        (id, cookie)
    }

    async fn folder(&self, name: &str, restricted: bool) -> String {
        id_of(self.post("~/folders", json!({ "name": name, "restricted": restricted }), &self.owner).await)
    }

    async fn grant(&self, subject_type: &str, subject: &str, resource_type: &str, resource: &str, level: &str) {
        let body = json!({ "subjectType": subject_type, "subjectId": subject, "resourceType": resource_type,
                           "resourceId": resource, "level": level });
        let r = self.post("~/grants", body, &self.owner).await;
        assert!(r.status.is_success(), "{}", r.body);
    }

    /// A Neo4j source that answers nothing (a closed port).
    async fn graph_source(&self, name: &str) -> String {
        let r = self
            .post(
                "~/datasources",
                json!({ "name": name, "kind": "neo4j", "settings": { "host": "127.0.0.1", "port": 1 },
                        "secrets": { "password": "kalzit-test-1" } }),
                &self.owner,
            )
            .await;
        id_of(r)
    }

    /// A TigerGraph source on the live fake (`common::fake_tigergraph`), named `name`, and how
    /// many queries the fake ran.
    async fn live_source(&self, name: &str) -> (String, Arc<std::sync::atomic::AtomicUsize>) {
        let (addr, runs) = common::fake_tigergraph().await;
        let r = self
            .post(
                "~/datasources",
                json!({ "name": name, "kind": "tigergraph",
                        "settings": { "url": format!("http://{addr}"), "graph": "kunden", "user": "leser" },
                        "secrets": { "password": "kalzit-test-1" } }),
                &self.owner,
            )
            .await;
        (id_of(r), runs)
    }

    /// The audit entries about `resource_id`, oldest first.
    async fn audit(&self, resource_id: &str) -> Vec<Value> {
        let r = self.get(&format!("~/audit?resourceType=analysis&resourceId={resource_id}"), &self.owner).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let mut out = r.body["items"].as_array().unwrap().clone();
        out.reverse();
        out
    }

    async fn actions(&self, resource_id: &str) -> Vec<String> {
        self.audit(resource_id).await.iter().map(|e| e["action"].as_str().unwrap().to_string()).collect()
    }

    /// Sets a server setting as the server admin.
    async fn setting(&self, key: &str, value: Value) {
        let path = format!("/api/admin/settings/{key}");
        let all = self.send(Method::GET, "/api/admin/settings", None, Some(&self.owner)).await;
        let version = all.body["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["key"] == key)
            .map(|s| s["version"].as_i64().unwrap())
            .unwrap();
        let r = self
            .send(Method::PATCH, &path, Some(json!({ "value": value, "version": version })), Some(&self.owner))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{key}: {}", r.body);
    }

    /// Sets an organization setting as its owner.
    async fn org_setting(&self, key: &str, value: Value) {
        let all = self.get("~/settings", &self.owner).await;
        let version = all.body["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["key"] == key)
            .map(|s| s["version"].as_i64().unwrap())
            .unwrap_or_else(|| panic!("{key} in {}", all.body));
        let path = self.path(&format!("~/settings/{key}"));
        let r = self
            .send(Method::PATCH, &path, Some(json!({ "value": value, "version": version })), Some(&self.owner))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{key}: {}", r.body);
    }

    async fn patch(&self, path: &str, body: Value, cookie: &str) -> Reply {
        self.send(Method::PATCH, &self.path(path), Some(body), Some(cookie)).await
    }

    /// A page for visitors, without an account.
    async fn visit(&self, path: &str) -> Reply {
        self.send(Method::GET, &self.path(path), None, None).await
    }

    async fn role(&self, user_id: &str, role: &str) {
        sqlx::query("UPDATE org_members SET role = $1 WHERE org_id = $2 AND user_id = $3")
            .bind(role)
            .bind(&self.org)
            .bind(user_id)
            .execute(&self.state.db)
            .await
            .unwrap();
    }
}

const T0: i64 = 1_800_000_000_000;
const DAY: i64 = 24 * 3_600_000;

fn id_of(r: Reply) -> String {
    assert!(r.status.is_success(), "{}", r.body);
    r.body["id"].as_str().unwrap().to_string()
}

/// An exploration of `source`: a query, two nodes found by `kundennr` and by the internal id, one
/// step, a position and a pin.
fn model(title: &str, source: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "title": title,
        "targets": [{ "refId": "A", "datasourceId": source,
                      "query": { "cypher": "MATCH (k:Kunde)-[r:KAUFT]->(p) RETURN k, r, p LIMIT 500" } }],
        "visualization": { "type": "network", "options": {} },
        "exploration": {
            "datasourceId": source,
            "keys": { "Kunde": "kundennr", "Lieferant": null },
            "nodes": [
                { "id": "4:a:1", "label": "Kunde", "value": "K-1003", "caption": "Anna Weber" },
                { "id": "4:a:9", "label": "Lieferant", "caption": "Südvertrieb KG" }
            ],
            "steps": [{ "node": "4:a:1", "limit": 25, "types": ["KAUFT"], "direction": "out" }],
            "view": { "positions": [{ "id": "4:a:1", "x": 10.0, "y": -4.5 }], "pinned": ["4:a:1"] }
        }
    })
}

/// An exploration of the live fake: one query that loads the graph and one that fails, a panel
/// that names no property but the caption, and a view that hides Bernd (`s2`) and the `LIEFERT`
/// edge from the supplier to Anna.
fn live_model(title: &str, source: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "title": title,
        "targets": [
            { "refId": "A", "datasourceId": source,
              "query": { "gsql": "INTERPRET QUERY () FOR GRAPH kunden { S = {Kunde.*}; PRINT S; }" } },
            { "refId": "B", "datasourceId": source,
              "query": { "gsql": "INTERPRET QUERY () FOR GRAPH kunden { PRINT \"FEHLER\"; }" } }
        ],
        "visualization": { "type": "network", "options": { "clickDetails": false, "caption": "name" } },
        "exploration": {
            "datasourceId": source,
            "keys": { "Kunde": "kundennr", "Lieferant": null },
            "nodes": [
                { "id": "s1", "label": "Kunde", "value": "K-1003", "caption": "Anna Weber" },
                { "id": "s2", "label": "Kunde", "value": "K-2001", "caption": "Bernd Verborgen" },
                { "id": "Lieferant:9", "label": "Lieferant", "caption": "Südvertrieb KG" }
            ],
            "steps": [],
            "view": {
                "positions": [{ "id": "s1", "x": 1.0, "y": 2.0 }, { "id": "s2", "x": 3.0, "y": 4.0 }],
                "pinned": ["s1", "s2"],
                "hidden": ["s2"],
                "hiddenEdges": [{ "from": "Lieferant:9", "to": "s1", "type": "LIEFERT" }]
            }
        }
    })
}

/// A note on the customer `value`.
fn note_on(value: &str, text: &str) -> Value {
    json!({ "node": { "label": "Kunde", "key": "kundennr", "value": value }, "text": text })
}

/// What a visitor's answer must never hold of the live fake: the hidden customer and his note,
/// properties the panel does not show, the source's name, the query text and the error.
fn nothing_hidden(body: &Value) {
    let text = body.to_string();
    for word in [
        "Bernd",
        "K-2001",
        "Kunde:2",
        "LIEFERT",
        "KENNT",
        "IBAN",
        "geheim",
        "Tigerquelle",
        "INTERPRET",
        "FEHLER",
        "tg-intern",
        "Nur intern",
    ] {
        assert!(!text.contains(word), "{word} in {text}");
    }
}

fn plain(title: &str, source: &str) -> Value {
    let mut m = model(title, source);
    m.as_object_mut().unwrap().remove("exploration");
    m
}

fn note(text: &str) -> Value {
    json!({ "node": { "label": "Kunde", "key": "kundennr", "value": "K-1003", "caption": "Anna Weber" }, "text": text })
}

/// Every flow runs on SQLite, and on PostgreSQL when `KALZIT_TEST_POSTGRES_URL` is set.
macro_rules! on_both_databases {
    ($($flow:ident,)*) => {
        mod sqlite {
            use super::*;
            $(
                #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
                async fn $flow() {
                    super::$flow(test_app(None).await).await
                }
            )*
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn postgres_flows() {
            let Some(base) = common::postgres_url("PostgreSQL flows") else { return };
            $(
                let schema = common::postgres_schema(&base).await;
                let url = schema.url.clone();
                $flow(test_app(Some(url)).await).await;
                schema.drop_now().await;
            )*
        }
    };
}

on_both_databases! {
    notes_on_shown_links_need_the_public_right,
    public_snapshots_are_removed_by_their_creator_or_admins,
    public_links_answer_live_graphs_without_what_they_hide,
    public_snapshots_keep_nothing_the_view_hides,
    explorations_are_a_kind_of_saved_analysis,
    explorations_are_checked_and_bounded,
    steps_need_the_query_right_to_be_saved,
    readers_run_stored_steps,
    notes_follow_the_exploration,
    snapshots_need_the_share_right,
    purge_takes_notes_and_snapshots,
    every_route_checks_the_role,
    hidden_explorations_stay_hidden,
    other_organizations_reach_nothing,
    snapshots_are_deleted_by_their_maker,
    snapshots_per_exploration_are_bounded,
    notes_come_along_with_a_copy,
    public_links_follow_the_sharing_rules,
    public_snapshots_show_only_what_they_hold,
}

async fn explorations_are_a_kind_of_saved_analysis(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let created = t.post("~/analyses", json!({ "model": model("Käufe im Frühjahr", &source) }), &t.owner).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    assert_eq!(created.body["kind"], "exploration");
    assert_eq!(created.body["exploration"], json!({ "nodes": 2, "steps": 1, "notes": 0 }));
    assert_eq!(created.body["model"]["exploration"]["view"]["pinned"], json!(["4:a:1"]));
    let id = created.body["id"].as_str().unwrap().to_string();
    // An analysis of the same source stays an analysis; the filter tells them apart.
    let other = t.post("~/analyses", json!({ "model": plain("Nur Abfrage", &source) }), &t.owner).await;
    assert_eq!(other.body["kind"], "analysis", "{}", other.body);
    assert_eq!(other.body["exploration"], Value::Null);
    assert_eq!(t.get("~/analyses?explorations=true", &t.owner).await.titles(), ["Käufe im Frühjahr"]);
    assert_eq!(t.get("~/analyses?explorations=false", &t.owner).await.titles(), ["Nur Abfrage"]);
    let counts = t.get("~/analyses/counts?explorations=true", &t.owner).await;
    assert_eq!(counts.body["total"], 1, "{}", counts.body);
    // Saving and the trash work as for analyses; the audit says which kind it was.
    let mut changed = model("Käufe im Frühjahr", &source);
    changed["exploration"]["view"]["selected"] = json!(["4:a:9"]);
    let saved = t.put(&format!("~/analyses/{id}"), json!({ "model": changed, "version": 1 }), &t.owner).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    assert_eq!(saved.body["model"]["exploration"]["view"]["selected"], json!(["4:a:9"]));
    assert_eq!(t.delete(&format!("~/analyses/{id}"), &t.owner).await.status, StatusCode::NO_CONTENT);
    assert_eq!(t.actions(&id).await, ["analysis.created", "analysis.updated", "analysis.deleted"]);
    assert!(t.audit(&id).await.iter().all(|e| e["summary"]["kind"] == "exploration"));
    // The limits are told to every member.
    let limits = t.get("~/graph/limits", &t.owner).await;
    assert_eq!(limits.body["maxExplorations"], 2000, "{}", limits.body);
    assert_eq!(limits.body["maxExplorationSteps"], 50);
    assert_eq!(limits.body["maxExplorationBytes"], 2_000_000);
    assert_eq!(limits.body["maxNotes"], 500);
    assert_eq!(limits.body["maxNoteChars"], 2000);
}

async fn explorations_are_checked_and_bounded(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    // A node the view names must be listed with its key; the steps' source is one of the queries'.
    let mut bad = model("Kaputt", &source);
    bad["exploration"]["view"]["selected"] = json!(["4:a:404"]);
    let r = t.post("~/analyses", json!({ "model": bad }), &t.owner).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert!(r.body["error"]["message"].as_str().unwrap().contains("view.selected"), "{}", r.body);
    let mut bad = model("Kaputt", &source);
    bad["exploration"]["datasourceId"] = json!("0190d1f2-0000-7000-8000-000000000001");
    assert_eq!(t.post("~/analyses", json!({ "model": bad }), &t.owner).await.status, StatusCode::UNPROCESSABLE_ENTITY);
    let mut bad = model("Kaputt", &source);
    bad["visualization"] = json!({ "type": "table" });
    assert_eq!(t.post("~/analyses", json!({ "model": bad }), &t.owner).await.status, StatusCode::UNPROCESSABLE_ENTITY);
    // Steps per exploration: the organization's limit.
    t.setting("graph.max_exploration_steps", json!(2)).await;
    let mut long = model("Lang", &source);
    long["exploration"]["steps"] = json!(vec![json!({ "node": "4:a:1", "limit": 5 }); 3]);
    let r = t.post("~/analyses", json!({ "model": long }), &t.owner).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.too_many_steps", "{}", r.body);
    // The size of the stored text.
    t.setting("graph.max_exploration_bytes", json!(10_000)).await;
    let mut big = model("Groß", &source);
    let nodes: Vec<Value> = (0..200)
        .map(|i| {
            json!({ "id": format!("4:a:{i:04}"), "label": "Kunde", "value": format!("K-{i:06}"),
                    "caption": "Kundin mit einem langen Namen" })
        })
        .collect();
    big["exploration"]["nodes"] = json!(nodes);
    big["exploration"]["steps"] = json!([]);
    big["exploration"]["view"] = json!({});
    let r = t.post("~/analyses", json!({ "model": big }), &t.owner).await;
    assert_eq!(r.body["error"]["reason"], "exploration.too_large", "{}", r.body);
    // Explorations per organization, counted outside the trash; one back from the trash counts.
    t.setting("graph.max_explorations", json!(1)).await;
    let first = id_of(t.post("~/analyses", json!({ "model": model("Eins", &source) }), &t.owner).await);
    let r = t.post("~/analyses", json!({ "model": model("Zwei", &source) }), &t.owner).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.limit");
    // Analyses are not counted.
    assert_eq!(
        t.post("~/analyses", json!({ "model": plain("Abfrage", &source) }), &t.owner).await.status,
        StatusCode::CREATED
    );
    assert_eq!(t.delete(&format!("~/analyses/{first}"), &t.owner).await.status, StatusCode::NO_CONTENT);
    id_of(t.post("~/analyses", json!({ "model": model("Zwei", &source) }), &t.owner).await);
    let r = t.post(&format!("~/analyses/{first}/restore"), json!({}), &t.owner).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.limit");
}

async fn steps_need_the_query_right_to_be_saved(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let folder = t.folder("Vertrieb", false).await;
    let id =
        id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source), "folderId": folder }), &t.owner).await);
    // A viewer with an edit grant on the folder writes explorations there but may not query.
    let (vera_id, vera) = t.member("Vera", "viewer").await;
    let grant = json!({ "subjectType": "user", "subjectId": vera_id, "resourceType": "folder",
                        "resourceId": folder, "level": "edit" });
    assert!(t.post("~/grants", grant, &t.owner).await.status.is_success());
    // What leaves the query and the steps alone saves: the name, the view.
    let mut renamed = model("Käufe, umbenannt", &source);
    renamed["exploration"]["view"]["selected"] = json!(["4:a:9"]);
    let r = t.put(&format!("~/analyses/{id}"), json!({ "model": renamed, "version": 1 }), &vera).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // A new step needs datasources:query on the source: whoever reads the exploration runs it.
    let mut more = model("Käufe", &source);
    more["exploration"]["steps"] = json!([{ "node": "4:a:1", "limit": 5 }, { "node": "4:a:9", "limit": 5 }]);
    let r = t.put(&format!("~/analyses/{id}"), json!({ "model": more.clone(), "version": 2 }), &vera).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    // So does a step that expands another node with the same step: another key value, another
    // key, another label, or another internal id where the label has no key.
    let mut retargets = Vec::new();
    let mut value = model("Käufe", &source);
    value["exploration"]["nodes"][0]["value"] = json!("K-9999");
    retargets.push(value);
    let mut key = model("Käufe", &source);
    key["exploration"]["keys"]["Kunde"] = json!("email");
    key["exploration"]["nodes"][0]["value"] = json!("anna@example.org");
    retargets.push(key);
    let mut label = model("Käufe", &source);
    label["exploration"]["keys"]["Partner"] = json!("kundennr");
    label["exploration"]["nodes"][0]["label"] = json!("Partner");
    retargets.push(label);
    let mut by_id = model("Käufe", &source);
    by_id["exploration"]["steps"][0]["node"] = json!("4:a:9");
    retargets.push(by_id);
    for retarget in retargets {
        let r = t.put(&format!("~/analyses/{id}"), json!({ "model": retarget.clone(), "version": 2 }), &vera).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{retarget}: {}", r.body);
    }
    // The same node under another id (found again after a reload) still runs the same step.
    let mut moved = model("Käufe, umbenannt", &source);
    moved["exploration"]["nodes"][0]["id"] = json!("4:b:1");
    moved["exploration"]["steps"][0]["node"] = json!("4:b:1");
    moved["exploration"]["view"] = json!({ "pinned": ["4:b:1"] });
    let r = t.put(&format!("~/analyses/{id}"), json!({ "model": moved, "version": 2 }), &vera).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let more_version = 3;
    // A query grant on the source is enough.
    t.grant("user", &vera_id, "datasource", &source, "query").await;
    let r = t.put(&format!("~/analyses/{id}"), json!({ "model": more, "version": more_version }), &vera).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

async fn readers_run_stored_steps(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let body = json!({ "timeRange": { "from": T0 - DAY, "to": T0 } });
    let step = format!("~/analyses/{id}/exploration/steps/0");
    // The viewer may not query the source, yet runs the stored step; the closed port answers an
    // error, whose source text only who may read or query the source sees.
    let r = t.post(&step, body.clone(), &viewer).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["node"], Value::Null);
    assert!(r.body["outcome"]["error"].is_object(), "{}", r.body);
    let owner = t.post(&step, body.clone(), &t.owner).await;
    assert_eq!(owner.status, StatusCode::OK, "{}", owner.body);
    assert!(owner.body["outcome"]["error"].is_object(), "{}", owner.body);
    // Only stored steps: an index past the end is unknown, and the body takes no query.
    assert_eq!(
        t.post(&format!("~/analyses/{id}/exploration/steps/1"), body.clone(), &viewer).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        t.post(&format!("~/analyses/{id}/exploration/steps/x"), body.clone(), &viewer).await.status,
        StatusCode::NOT_FOUND
    );
    let free = json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "query": "MATCH (n) DETACH DELETE n" });
    assert_eq!(t.post(&step, free, &viewer).await.status, StatusCode::UNPROCESSABLE_ENTITY);
    // A member who may not read the exploration does not learn that it exists.
    let folder = t.folder("Geheim", true).await;
    let hidden =
        id_of(t.post("~/analyses", json!({ "model": model("Geheim", &source), "folderId": folder }), &t.owner).await);
    let r = t.post(&format!("~/analyses/{hidden}/exploration/steps/0"), body.clone(), &viewer).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    // A plain analysis has no steps; one in the trash runs nothing.
    let other = id_of(t.post("~/analyses", json!({ "model": plain("Nur Abfrage", &source) }), &t.owner).await);
    let r = t.post(&format!("~/analyses/{other}/exploration/steps/0"), body.clone(), &t.owner).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(t.delete(&format!("~/analyses/{id}"), &t.owner).await.status, StatusCode::NO_CONTENT);
    assert_eq!(t.post(&step, body, &t.owner).await.status, StatusCode::NOT_FOUND);
}

async fn notes_follow_the_exploration(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let notes = format!("~/analyses/{id}/notes");
    // Writing needs analyses:write; reading, analyses:read.
    assert_eq!(t.post(&notes, note("Von Vera"), &viewer).await.status, StatusCode::FORBIDDEN);
    let created = t.post(&notes, note("Hat zweimal nach Support gefragt.\nVor dem Gespräch prüfen."), &editor).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    assert_eq!(created.body["authorName"], "Erika");
    assert_eq!(created.body["node"]["value"], "K-1003");
    assert_eq!(created.body["updatedAt"], Value::Null);
    let note_id = created.body["id"].as_str().unwrap().to_string();
    let listed = t.get(&notes, &viewer).await;
    assert_eq!(listed.status, StatusCode::OK, "{}", listed.body);
    assert_eq!(listed.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(t.get(&format!("~/analyses/{id}"), &viewer).await.body["exploration"]["notes"], 1);
    // A node is named by its key value: text, a number or true or false.
    let mut odd = note("Datum als Schlüssel");
    odd["node"]["value"] = json!({ "$type": "date", "value": "2026-01-01" });
    assert_eq!(t.post(&notes, odd, &editor).await.status, StatusCode::UNPROCESSABLE_ENTITY);
    // Only the author changes a note, with the version check.
    let one = format!("{notes}/{note_id}");
    let r = t.put(&one, json!({ "text": "Von Jörg", "version": 1 }), &t.owner).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let r = t.put(&one, json!({ "text": "Geprüft am 3. Dez.", "version": 1 }), &editor).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["version"], 2);
    assert!(r.body["updatedAt"].is_i64());
    let r = t.put(&one, json!({ "text": "Alter Stand", "version": 1 }), &editor).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.body["current"]["text"], "Geprüft am 3. Dez.");
    // Length and count limits.
    t.setting("graph.max_note_chars", json!(10)).await;
    let r = t.post(&notes, note("Viel zu lang für zehn"), &editor).await;
    assert_eq!(r.body["error"]["reason"], "exploration.note_too_long", "{}", r.body);
    let r = t.post(&notes, note("   "), &editor).await;
    assert_eq!(r.body["error"]["reason"], "exploration.note_empty", "{}", r.body);
    t.setting("graph.max_notes", json!(1)).await;
    let r = t.post(&notes, note("Zwei"), &editor).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.notes_limit");
    // Deleting: everyone who edits the exploration; not the viewer.
    assert_eq!(t.delete(&one, &viewer).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.delete(&one, &t.owner).await.status, StatusCode::NO_CONTENT);
    assert_eq!(t.delete(&one, &t.owner).await.status, StatusCode::NOT_FOUND);
    assert_eq!(
        t.actions(&id).await,
        ["analysis.created", "exploration.note_created", "exploration.note_updated", "exploration.note_deleted"]
    );
    let updated = t.audit(&id).await.into_iter().find(|e| e["action"] == "exploration.note_updated").unwrap();
    assert_eq!(updated["summary"], json!({ "noteId": note_id, "version": 2 }), "{updated}");
    let entries = serde_json::to_string(&t.audit(&id).await).unwrap();
    assert!(!entries.contains("Geprüft") && !entries.contains("Support"), "the audit holds no note text");
    // In the trash, notes can be read and not written.
    t.setting("graph.max_notes", json!(500)).await;
    t.setting("graph.max_note_chars", json!(2000)).await;
    assert_eq!(t.post(&notes, note("Bleibt"), &editor).await.status, StatusCode::CREATED);
    assert_eq!(t.delete(&format!("~/analyses/{id}"), &t.owner).await.status, StatusCode::NO_CONTENT);
    assert_eq!(t.get(&notes, &t.owner).await.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(t.post(&notes, note("Nach dem Löschen"), &t.owner).await.status, StatusCode::NOT_FOUND);
}

async fn snapshots_need_the_share_right(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let path = format!("~/analyses/{id}/snapshots");
    let body = json!({ "title": "Käufe, 30. Nov", "timeRange": { "from": T0 - DAY, "to": T0 }, "notes": true });
    assert_eq!(t.post(&path, body.clone(), &viewer).await.status, StatusCode::FORBIDDEN);
    // The closed port loads nothing, so there is nothing to keep.
    let r = t.post(&path, body, &t.owner).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.snapshot_failed");
    let listed = t.get(&path, &viewer).await;
    assert_eq!(listed.status, StatusCode::OK, "{}", listed.body);
    assert_eq!(listed.body["items"], json!([]));
    // A snapshot as one is stored: readers read it, may not delete it, and it expires.
    sqlx::query(
        "INSERT INTO exploration_snapshots (id, org_id, analysis_id, title, created_by, created_at, expires_at, \
         graph, view, notes, size_bytes) VALUES ('s1', $1, $2, 'Stand', NULL, $3, $4, $5, '{}', NULL, 10)",
    )
    .bind(&t.org)
    .bind(&id)
    .bind(T0)
    .bind(T0 + DAY)
    .bind(r#"{"nodes":[],"edges":[],"schema":{"labels":[],"edgeTypes":[],"propertyKeys":{}}}"#)
    .execute(&t.state.db)
    .await
    .unwrap();
    let one = t.get(&format!("{path}/s1"), &viewer).await;
    assert_eq!(one.status, StatusCode::OK, "{}", one.body);
    assert_eq!(one.body["graph"]["nodes"], json!([]));
    assert_eq!(one.body["mayDelete"], false);
    assert_eq!(t.get(&path, &viewer).await.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(t.delete(&format!("{path}/s1"), &viewer).await.status, StatusCode::FORBIDDEN);
    // Snapshots of explorations count against the organization's caps with the dashboards':
    // a full organization is refused before the source is asked.
    t.setting("sharing.snapshots_per_org", json!(1)).await;
    let r = t.post(&path, body_again(), &t.owner).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "sharing.too_many_snapshots", "{}", r.body);
    t.setting("sharing.snapshots_per_org", json!(500)).await;
    // The bytes count too: the stored one takes 2 MB of an organization's 1 MB.
    sqlx::query("UPDATE exploration_snapshots SET size_bytes = 2097152 WHERE id = 's1'")
        .execute(&t.state.db)
        .await
        .unwrap();
    t.setting("sharing.snapshot_bytes_per_org", json!(1_048_576)).await;
    let r = t.post(&path, body_again(), &t.owner).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "sharing.snapshot_storage_full", "{}", r.body);
    t.setting("sharing.snapshot_bytes_per_org", json!(1_073_741_824)).await;
    t.clock.advance_ms(2 * DAY);
    assert_eq!(t.get(&format!("{path}/s1"), &viewer).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.get(&path, &viewer).await.body["items"], json!([]));
}

fn body_again() -> Value {
    json!({ "title": "Käufe, 1. Dez", "timeRange": { "from": T0 - DAY, "to": T0 } })
}

/// Fifty unexpired snapshots are all one exploration keeps, counted before the source is asked.
async fn snapshots_per_exploration_are_bounded(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    for i in 0..50 {
        stored_snapshot(&t, &format!("s{i}"), &id, None).await;
    }
    let r = t.post(&format!("~/analyses/{id}/snapshots"), body_again(), &t.owner).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.snapshots_limit", "{}", r.body);
}

async fn purge_takes_notes_and_snapshots(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    assert_eq!(
        t.post(&format!("~/analyses/{id}/notes"), note("Weg damit"), &t.owner).await.status,
        StatusCode::CREATED
    );
    assert_eq!(t.delete(&format!("~/analyses/{id}"), &t.owner).await.status, StatusCode::NO_CONTENT);
    assert_eq!(t.delete(&format!("~/analyses/{id}/purge"), &t.owner).await.status, StatusCode::NO_CONTENT);
    let (left,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM exploration_notes WHERE analysis_id = $1")
        .bind(&id)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

/// One stored snapshot of `analysis` made by `maker` (the closed port makes none through the route).
async fn stored_snapshot(t: &TestApp, id: &str, analysis: &str, maker: Option<&str>) {
    sqlx::query(
        "INSERT INTO exploration_snapshots (id, org_id, analysis_id, title, created_by, created_at, expires_at, \
         graph, view, notes, size_bytes) VALUES ($1, $2, $3, 'Stand', $4, $5, $6, $7, '{}', NULL, 10)",
    )
    .bind(id)
    .bind(&t.org)
    .bind(analysis)
    .bind(maker)
    .bind(T0)
    .bind(T0 + DAY)
    .bind(r#"{"nodes":[],"edges":[],"schema":{"labels":[],"edgeTypes":[],"propertyKeys":{}}}"#)
    .execute(&t.state.db)
    .await
    .unwrap();
}

/// Viewers read, run and look; editors and admins also save, write notes and make snapshots
/// (board Graph084, frame 22). Every route answers for the role, not only the list.
async fn every_route_checks_the_role(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let (_, admin) = t.member("Adam", "admin").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let range = json!({ "from": T0 - DAY, "to": T0 });
    let snapshot = json!({ "title": "Stand", "timeRange": range });
    let step = json!({ "timeRange": range });
    // A viewer opens it, runs its stored steps and reads its notes and snapshots.
    assert_eq!(t.get(&format!("~/analyses/{id}"), &viewer).await.status, StatusCode::OK);
    let r = t.post(&format!("~/analyses/{id}/exploration/steps/0"), step.clone(), &viewer).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.get(&format!("~/analyses/{id}/notes"), &viewer).await.status, StatusCode::OK);
    assert_eq!(t.get(&format!("~/analyses/{id}/snapshots"), &viewer).await.status, StatusCode::OK);
    // ...and changes nothing: no new exploration, no save, no note, no snapshot, no delete.
    let r = t.post("~/analyses", json!({ "model": model("Von Vera", &source) }), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let body = json!({ "model": model("Von Vera", &source), "version": 1 });
    let r = t.put(&format!("~/analyses/{id}"), body, &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let r = t.post(&format!("~/analyses/{id}/notes"), note("Vera"), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let r = t.post(&format!("~/analyses/{id}/snapshots"), snapshot.clone(), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    assert_eq!(t.delete(&format!("~/analyses/{id}"), &viewer).await.status, StatusCode::FORBIDDEN);
    // Editors and admins save explorations with steps, write notes and reach the snapshot itself
    // (which the closed port leaves empty).
    for (name, cookie) in [("Erika", &editor), ("Adam", &admin)] {
        let created = t.post("~/analyses", json!({ "model": model(name, &source) }), cookie).await;
        assert_eq!(created.status, StatusCode::CREATED, "{name}: {}", created.body);
        let own = created.body["id"].as_str().unwrap().to_string();
        let mut changed = model(name, &source);
        changed["exploration"]["steps"] = json!([{ "node": "4:a:9", "limit": 10 }]);
        let r = t.put(&format!("~/analyses/{own}"), json!({ "model": changed, "version": 1 }), cookie).await;
        assert_eq!(r.status, StatusCode::OK, "{name}: {}", r.body);
        let r = t.post(&format!("~/analyses/{id}/notes"), note(name), cookie).await;
        assert_eq!(r.status, StatusCode::CREATED, "{name}: {}", r.body);
        let r = t.post(&format!("~/analyses/{id}/snapshots"), snapshot.clone(), cookie).await;
        assert_eq!(r.body["error"]["reason"], "exploration.snapshot_failed", "{name}: {}", r.body);
        assert_eq!(t.delete(&format!("~/analyses/{own}"), cookie).await.status, StatusCode::NO_CONTENT);
    }
    // An admin deletes an editor's note, and may not change it; a viewer does neither.
    let notes = t.get(&format!("~/analyses/{id}/notes"), &viewer).await;
    let erika = notes.body["items"].as_array().unwrap().iter().find(|n| n["text"] == "Erika").unwrap().clone();
    let one = format!("~/analyses/{id}/notes/{}", erika["id"].as_str().unwrap());
    let r = t.put(&one, json!({ "text": "Adam", "version": 1 }), &admin).await;
    assert_eq!(r.body["error"]["reason"], "exploration.note_author", "{}", r.body);
    assert_eq!(t.put(&one, json!({ "text": "Vera", "version": 1 }), &viewer).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.delete(&one, &viewer).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.delete(&one, &admin).await.status, StatusCode::NO_CONTENT);
}

/// Someone who may not read the exploration learns nothing about it on any route, and a note or
/// snapshot is only reached through the exploration it belongs to.
async fn hidden_explorations_stay_hidden(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (vera_id, viewer) = t.member("Vera", "viewer").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let folder = t.folder("Geheim", true).await;
    let hidden =
        id_of(t.post("~/analyses", json!({ "model": model("Geheim", &source), "folderId": folder }), &t.owner).await);
    let open = id_of(t.post("~/analyses", json!({ "model": model("Offen", &source) }), &t.owner).await);
    let note_id = id_of(t.post(&format!("~/analyses/{hidden}/notes"), note("Geheim"), &t.owner).await);
    stored_snapshot(&t, "s1", &hidden, None).await;
    let range = json!({ "from": T0 - DAY, "to": T0 });
    for cookie in [&viewer, &editor] {
        let base = format!("~/analyses/{hidden}");
        assert_eq!(t.get(&base, cookie).await.status, StatusCode::NOT_FOUND);
        let step = t.post(&format!("{base}/exploration/steps/0"), json!({ "timeRange": range }), cookie).await;
        assert_eq!(step.status, StatusCode::NOT_FOUND);
        assert_eq!(t.get(&format!("{base}/notes"), cookie).await.status, StatusCode::NOT_FOUND);
        assert_eq!(t.post(&format!("{base}/notes"), note("x"), cookie).await.status, StatusCode::NOT_FOUND);
        let r = t.put(&format!("{base}/notes/{note_id}"), json!({ "text": "x", "version": 1 }), cookie).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
        assert_eq!(t.delete(&format!("{base}/notes/{note_id}"), cookie).await.status, StatusCode::NOT_FOUND);
        assert_eq!(t.get(&format!("{base}/snapshots"), cookie).await.status, StatusCode::NOT_FOUND);
        let r = t.post(&format!("{base}/snapshots"), json!({ "title": "x", "timeRange": range }), cookie).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
        assert_eq!(t.get(&format!("{base}/snapshots/s1"), cookie).await.status, StatusCode::NOT_FOUND);
        assert_eq!(t.delete(&format!("{base}/snapshots/s1"), cookie).await.status, StatusCode::NOT_FOUND);
        // Through an exploration they may read, the other one's note and snapshot are unknown.
        let r =
            t.put(&format!("~/analyses/{open}/notes/{note_id}"), json!({ "text": "x", "version": 1 }), &editor).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
        let r = t.delete(&format!("~/analyses/{open}/notes/{note_id}"), &editor).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
        assert_eq!(t.get(&format!("~/analyses/{open}/snapshots/s1"), cookie).await.status, StatusCode::NOT_FOUND);
    }
    // A view grant on the folder lets the viewer open it and run its steps, without any right on
    // the data source: the steps run as stored queries.
    t.grant("user", &vera_id, "folder", &folder, "view").await;
    let r = t.post(&format!("~/analyses/{hidden}/exploration/steps/0"), json!({ "timeRange": range }), &viewer).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let notes = t.get(&format!("~/analyses/{hidden}/notes"), &viewer).await;
    assert_eq!(notes.body["items"].as_array().unwrap().len(), 1, "{}", notes.body);
    assert_eq!(t.get(&format!("~/analyses/{hidden}/snapshots/s1"), &viewer).await.status, StatusCode::OK);
}

/// A member of another organization reaches nothing of this one's explorations, through their own
/// organization's routes or this one's.
async fn other_organizations_reach_nothing(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let note_id = id_of(t.post(&format!("~/analyses/{id}/notes"), note("Intern"), &t.owner).await);
    stored_snapshot(&t, "s1", &id, None).await;
    let (stranger_id, stranger) = t.member("Fremd", "editor").await;
    let body = json!({ "name": "Andere GmbH", "ownerUserId": stranger_id });
    let other = id_of(t.post("/admin/orgs", body, &t.owner).await);
    sqlx::query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2")
        .bind(&t.org)
        .bind(&stranger_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    let range = json!({ "from": T0 - DAY, "to": T0 });
    let refused = |s: StatusCode| s == StatusCode::NOT_FOUND || s == StatusCode::FORBIDDEN;
    for base in [format!("/orgs/{other}/analyses/{id}"), format!("~/analyses/{id}")] {
        let r = t.post(&format!("{base}/exploration/steps/0"), json!({ "timeRange": range }), &stranger).await;
        assert!(refused(r.status), "{base}: {}", r.status);
        assert!(refused(t.get(&format!("{base}/notes"), &stranger).await.status), "{base}");
        assert!(refused(t.post(&format!("{base}/notes"), note("x"), &stranger).await.status), "{base}");
        let r = t.put(&format!("{base}/notes/{note_id}"), json!({ "text": "x", "version": 1 }), &stranger).await;
        assert!(refused(r.status), "{base}");
        assert!(refused(t.delete(&format!("{base}/notes/{note_id}"), &stranger).await.status), "{base}");
        assert!(refused(t.get(&format!("{base}/snapshots"), &stranger).await.status), "{base}");
        assert!(refused(t.get(&format!("{base}/snapshots/s1"), &stranger).await.status), "{base}");
        assert!(refused(t.delete(&format!("{base}/snapshots/s1"), &stranger).await.status), "{base}");
        let r = t.post(&format!("{base}/snapshots"), json!({ "title": "x", "timeRange": range }), &stranger).await;
        assert!(refused(r.status), "{base}");
    }
    // An exploration there may not name this organization's data source for its steps.
    let mut theirs = model("Klau", &source);
    theirs["targets"] = json!([]);
    let r = t.post(&format!("/orgs/{other}/analyses"), json!({ "model": theirs }), &stranger).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    // Nothing changed here.
    let notes = t.get(&format!("~/analyses/{id}/notes"), &t.owner).await;
    assert_eq!(notes.body["items"].as_array().unwrap().len(), 1);
    let snapshots = t.get(&format!("~/analyses/{id}/snapshots"), &t.owner).await;
    assert_eq!(snapshots.body["items"].as_array().unwrap().len(), 1);
}

/// The maker of a snapshot deletes it without the share right; others need it. Both are audited.
async fn snapshots_are_deleted_by_their_maker(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (vera_id, viewer) = t.member("Vera", "viewer").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    stored_snapshot(&t, "von-vera", &id, Some(&vera_id)).await;
    stored_snapshot(&t, "von-joerg", &id, None).await;
    let path = format!("~/analyses/{id}/snapshots");
    let listed = t.get(&path, &viewer).await;
    let may: Vec<(String, bool)> = listed.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["id"].as_str().unwrap().to_string(), s["mayDelete"].as_bool().unwrap()))
        .collect();
    assert!(may.contains(&("von-vera".into(), true)) && may.contains(&("von-joerg".into(), false)), "{may:?}");
    assert_eq!(t.delete(&format!("{path}/von-joerg"), &viewer).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.delete(&format!("{path}/von-vera"), &viewer).await.status, StatusCode::NO_CONTENT);
    assert_eq!(t.delete(&format!("{path}/von-joerg"), &editor).await.status, StatusCode::NO_CONTENT);
    let deleted = ["analysis.created", "exploration.snapshot_deleted", "exploration.snapshot_deleted"];
    assert_eq!(t.actions(&id).await, deleted);
}

/// "Speichern als…" takes the notes along when asked: copied with their authors and times, within
/// the limit, for whoever may write the copy and read the original.
async fn notes_come_along_with_a_copy(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let original = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let written = t.post(&format!("~/analyses/{original}/notes"), note("Von Jörg"), &t.owner).await;
    assert_eq!(written.status, StatusCode::CREATED, "{}", written.body);
    let copy = id_of(t.post("~/analyses", json!({ "model": model("Käufe, Kopie", &source) }), &editor).await);
    let path = format!("~/analyses/{copy}/notes/copy");
    assert_eq!(t.post(&path, json!({ "from": original }), &viewer).await.status, StatusCode::FORBIDDEN);
    let r = t.post(&path, json!({ "from": original }), &editor).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let items = r.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["authorName"], "Jörg Müller");
    assert_eq!(items[0]["createdAt"], written.body["createdAt"]);
    assert_ne!(items[0]["id"], written.body["id"]);
    // The original keeps its own; the copy's are its own from now on.
    let id = items[0]["id"].as_str().unwrap();
    assert_eq!(t.delete(&format!("~/analyses/{copy}/notes/{id}"), &editor).await.status, StatusCode::NO_CONTENT);
    assert_eq!(
        t.get(&format!("~/analyses/{original}/notes"), &editor).await.body["items"].as_array().unwrap().len(),
        1
    );
    // Not onto itself, not past the limit, and audited without text.
    let r = t.post(&format!("~/analyses/{original}/notes/copy"), json!({ "from": original }), &t.owner).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    t.setting("graph.max_notes", json!(1)).await;
    assert_eq!(t.post(&format!("~/analyses/{copy}/notes"), note("Eigene"), &editor).await.status, StatusCode::CREATED);
    let r = t.post(&path, json!({ "from": original }), &editor).await;
    assert_eq!(r.body["error"]["reason"], "exploration.notes_limit", "{}", r.body);
    // A note longer than the limit allows now is not cut or left behind: nothing is copied.
    t.setting("graph.max_notes", json!(500)).await;
    t.setting("graph.max_note_chars", json!(5)).await;
    let r = t.post(&path, json!({ "from": original }), &editor).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.note_too_long", "{}", r.body);
    assert_eq!(t.get(&format!("~/analyses/{copy}/notes"), &editor).await.body["items"].as_array().unwrap().len(), 1);
    let entries = t.audit(&copy).await;
    let copied = entries.iter().find(|e| e["action"] == "exploration.notes_copied").unwrap();
    assert_eq!(copied["summary"]["count"], 1, "{copied}");
    assert!(!serde_json::to_string(&entries).unwrap().contains("Von Jörg"));
}

/// The one answer visitors get for every link that is not there: no reason, no source.
fn unavailable(r: &Reply) {
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    let text = r.body.to_string();
    assert!(!text.contains("Kundengraph") && !text.contains("MATCH"), "{text}");
}

/// Public links of explorations (board Graph084, frame 14) under the dashboards' rules: who makes
/// them, the switches, the creator's rights on every request, the trash, saving (D1), expiry and
/// revoking, and the neutral answer for visitors.
async fn public_links_follow_the_sharing_rules(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let (adam_id, admin) = t.member("Adam", "admin").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let path = format!("~/analyses/{id}/public-links");
    let body = json!({ "notes": true, "expiresAt": T0 + 7 * DAY });
    // Off by default for the server.
    let r = t.post(&path, body.clone(), &admin).await;
    assert_eq!(r.body["error"]["reason"], "sharing.public_off", "{}", r.body);
    t.setting("sharing.public_enabled", json!(true)).await;
    // dashboards:public: org admins and owners, not editors or viewers.
    assert_eq!(t.post(&path, body.clone(), &viewer).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.post(&path, body.clone(), &editor).await.status, StatusCode::FORBIDDEN);
    // The organization may turn it off.
    t.org_setting("sharing.org_public_enabled", json!(false)).await;
    let r = t.post(&path, body.clone(), &admin).await;
    assert_eq!(r.body["error"]["reason"], "sharing.public_off", "{}", r.body);
    t.org_setting("sharing.org_public_enabled", json!(true)).await;
    // The expiry stays within the server's longest.
    let r = t.post(&path, json!({ "expiresAt": T0 + 400 * DAY }), &admin).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    let created = t.post(&path, body.clone(), &admin).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    let link = created.body["link"].clone();
    assert_eq!(link["status"], "active");
    assert_eq!(link["notes"], true);
    assert_eq!(link["expiresAt"], T0 + 7 * DAY);
    assert_eq!(link["analysisTitle"], "Käufe");
    let link_id = link["id"].as_str().unwrap().to_string();
    let token = created.body["token"].as_str().unwrap().to_string();
    // Plain analyses have no public links; an unknown token answers like any other.
    let other = id_of(t.post("~/analyses", json!({ "model": plain("Abfrage", &source) }), &t.owner).await);
    assert_eq!(
        t.post(&format!("~/analyses/{other}/public-links"), json!({}), &admin).await.status,
        StatusCode::NOT_FOUND
    );
    unavailable(&t.visit("/public/explorations/kein-token").await);
    // The closed port loads nothing: visitors get the neutral answer, the creator sees when.
    unavailable(&t.visit(&format!("/public/explorations/{token}")).await);
    let mine = t.get("~/exploration-links?mine=true", &admin).await;
    assert_eq!(mine.status, StatusCode::OK, "{}", mine.body);
    assert_eq!(mine.body["items"][0]["id"], link_id.as_str());
    assert_eq!(mine.body["items"][0]["failedAt"], T0, "{}", mine.body);
    // Others see their own only; the owner manages all; by exploration.
    assert_eq!(t.get("~/exploration-links", &editor).await.body["items"], json!([]));
    let all = t.get(&format!("~/exploration-links?analysisId={id}"), &t.owner).await;
    assert_eq!(all.body["items"].as_array().unwrap().len(), 1, "{}", all.body);
    assert_eq!(
        t.patch(&format!("~/exploration-links/{link_id}"), json!({ "expiresAt": T0 + DAY }), &editor).await.status,
        StatusCode::NOT_FOUND
    );
    // D1: saving an exploration with an active public link needs dashboards:public.
    let mut changed = model("Käufe, neu", &source);
    changed["exploration"]["view"]["selected"] = json!(["4:a:9"]);
    let r = t.put(&format!("~/analyses/{id}"), json!({ "model": changed.clone(), "version": 1 }), &editor).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.public_links_active", "{}", r.body);
    assert_eq!(r.body["error"]["params"]["links"], "1", "{}", r.body);
    let r = t.put(&format!("~/analyses/{id}"), json!({ "model": changed, "version": 1 }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // Suspended while the creator lacks a right or the exploration is in the trash; back after.
    let status = |r: Reply| (r.body["items"][0]["status"].clone(), r.body["items"][0]["suspendedReason"].clone());
    t.role(&adam_id, "editor").await;
    assert_eq!(status(t.get("~/exploration-links", &t.owner).await), (json!("suspended"), json!("creatorRights")));
    unavailable(&t.visit(&format!("/public/explorations/{token}")).await);
    t.role(&adam_id, "admin").await;
    assert_eq!(t.delete(&format!("~/analyses/{id}"), &t.owner).await.status, StatusCode::NO_CONTENT);
    assert_eq!(status(t.get("~/exploration-links", &t.owner).await), (json!("suspended"), json!("explorationTrashed")));
    assert_eq!(t.post(&format!("~/analyses/{id}/restore"), json!({}), &t.owner).await.status, StatusCode::OK);
    t.setting("sharing.public_enabled", json!(false)).await;
    assert_eq!(status(t.get("~/exploration-links", &t.owner).await), (json!("suspended"), json!("sharingOff")));
    t.setting("sharing.public_enabled", json!(true)).await;
    assert_eq!(status(t.get("~/exploration-links", &t.owner).await), (json!("active"), Value::Null));
    // The expiry changes within the longest; revoking is final.
    let r = t.patch(&format!("~/exploration-links/{link_id}"), json!({ "expiresAt": T0 + 3 * DAY }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["expiresAt"], T0 + 3 * DAY);
    assert_eq!(
        t.post(&format!("~/exploration-links/{link_id}/revoke"), json!({}), &editor).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        t.post(&format!("~/exploration-links/{link_id}/revoke"), json!({}), &t.owner).await.status,
        StatusCode::NO_CONTENT
    );
    let again = t.post(&format!("~/exploration-links/{link_id}/revoke"), json!({}), &t.owner).await;
    assert!(again.status.is_client_error(), "{}", again.body);
    assert_eq!(status(t.get("~/exploration-links", &t.owner).await).0, json!("revoked"));
    unavailable(&t.visit(&format!("/public/explorations/{token}")).await);
    // Saving needs nothing more once no link is active.
    let version = t.get(&format!("~/analyses/{id}"), &editor).await.body["version"].clone();
    let r = t
        .put(&format!("~/analyses/{id}"), json!({ "model": model("Käufe", &source), "version": version }), &editor)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let actions = t.actions(&id).await;
    for action in
        ["exploration.public_link_created", "exploration.public_link_expiry_changed", "exploration.public_link_revoked"]
    {
        assert!(actions.iter().any(|a| a == action), "{action} in {actions:?}");
    }
    assert!(!serde_json::to_string(&t.audit(&id).await).unwrap().contains(&token), "the audit holds no token");
}

/// Public snapshots of explorations (board Graph084, frame 15): made only with what a public link
/// needs, served as stored (the drawing's graph, the view, notes without authors) while the
/// creator keeps the rights on its sources, emptied when revoked.
async fn public_snapshots_show_only_what_they_hold(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let (adam_id, admin) = t.member("Adam", "admin").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let path = format!("~/analyses/{id}/snapshots");
    let body = json!({ "title": "Stand", "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true, "notes": true });
    let r = t.post(&path, body.clone(), &admin).await;
    assert_eq!(r.body["error"]["reason"], "sharing.public_off", "{}", r.body);
    t.setting("sharing.public_enabled", json!(true)).await;
    // An editor shares inside the organization, not publicly.
    assert_eq!(t.post(&path, body.clone(), &editor).await.status, StatusCode::FORBIDDEN);
    // The closed port loads nothing, so there is nothing to keep.
    let r = t.post(&path, body, &admin).await;
    assert_eq!(r.body["error"]["reason"], "exploration.snapshot_failed", "{}", r.body);
    // One as the route stores it: only what the drawing shows, notes without authors.
    let (token, hash) = kalzit::sharing::new_token();
    let graph = json!({ "nodes": [{ "id": "n1", "labels": ["Kunde"], "properties": { "name": "Anna Weber" } }],
                        "edges": [], "schema": { "labels": [], "edgeTypes": [], "propertyKeys": {} } });
    let panel = json!({ "panel": { "id": "p1", "type": "network", "title": "Käufe", "transparent": false,
                                   "grid": { "x": 0, "y": 0, "w": 24, "h": 12 }, "targets": [{ "refId": "A" }],
                                   "options": {} },
                        "refId": "A" });
    let notes = json!([{ "nodeId": "n1", "text": "Vor dem Gespräch prüfen.", "createdAt": T0, "updatedAt": null }]);
    sqlx::query(
        "INSERT INTO exploration_snapshots (id, org_id, analysis_id, title, created_by, created_at, expires_at, \
         graph, view, notes, size_bytes, public, token_hash, datasource_ids, panel) \
         VALUES ('p1', $1, $2, 'Stand für alle', $3, $4, $5, $6, $7, $8, 100, 1, $9, $10, $11)",
    )
    .bind(&t.org)
    .bind(&id)
    .bind(&adam_id)
    .bind(T0)
    .bind(T0 + DAY)
    .bind(graph.to_string())
    .bind(json!({ "pinned": ["n1"], "positions": [{ "id": "n1", "x": 1.0, "y": 2.0 }] }).to_string())
    .bind(notes.to_string())
    .bind(&hash)
    .bind(json!([source]).to_string())
    .bind(panel.to_string())
    .execute(&t.state.db)
    .await
    .unwrap();
    let page = format!("/public/exploration-snapshots/{token}");
    let r = t.visit(&page).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["title"], "Stand für alle");
    assert_eq!(r.body["complete"], true);
    assert_eq!(r.body["response"]["results"]["A"]["result"]["graph"]["nodes"][0]["id"], "n1", "{}", r.body);
    assert_eq!(r.body["view"]["pinned"], json!(["n1"]));
    assert_eq!(r.body["notes"], notes);
    assert_eq!(r.body["expiresAt"], T0 + DAY);
    let text = r.body.to_string();
    assert!(!text.contains("Kundengraph") && !text.contains("MATCH") && !text.contains("Adam"), "{text}");
    // A plain internal snapshot has no public page.
    stored_snapshot(&t, "intern", &id, None).await;
    unavailable(&t.visit("/public/exploration-snapshots/intern").await);
    // The lists of shares carry it; the exploration's own list too.
    let listed = t.get("~/exploration-snapshots", &t.owner).await;
    let ours = listed.body["items"].as_array().unwrap().iter().find(|s| s["id"] == "p1").unwrap().clone();
    assert_eq!(ours["public"], true, "{ours}");
    assert_eq!(ours["status"], "active");
    // The creator without query rights on its sources: suspended, the neutral answer.
    t.role(&adam_id, "viewer").await;
    unavailable(&t.visit(&page).await);
    let listed = t.get("~/exploration-snapshots", &t.owner).await;
    let ours = listed.body["items"].as_array().unwrap().iter().find(|s| s["id"] == "p1").unwrap().clone();
    assert_eq!((ours["status"].clone(), ours["suspendedReason"].clone()), (json!("suspended"), json!("creatorRights")));
    t.role(&adam_id, "admin").await;
    assert_eq!(t.visit(&page).await.status, StatusCode::OK);
    // Revoked: final, its content gone, and no longer in the exploration's list.
    let r = t.post("~/exploration-snapshots/p1/revoke", json!({}), &admin).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    unavailable(&t.visit(&page).await);
    let (graph, notes): (String, Option<String>) =
        sqlx::query_as("SELECT graph, notes FROM exploration_snapshots WHERE id = 'p1'")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!((graph.as_str(), notes), ("{}", None));
    let own = t.get(&path, &t.owner).await;
    assert!(own.body["items"].as_array().unwrap().iter().all(|s| s["id"] != "p1"), "{}", own.body);
    assert!(t.actions(&id).await.iter().any(|a| a == "exploration.snapshot_revoked"));
}

/// A public link on a source that answers (the live fake): every visit runs the stored query with
/// the creator's rights checked first (no answer is kept between visits), and the answer holds
/// only what the drawing shows: no hidden node or edge, no edge at a hidden node, no note on a
/// hidden node, no property the panel does not show, no source name, query text or error text.
async fn public_links_answer_live_graphs_without_what_they_hide(t: TestApp) {
    use std::sync::atomic::Ordering::SeqCst;
    let (source, runs) = t.live_source("Tigerquelle").await;
    let (adam_id, admin) = t.member("Adam", "admin").await;
    let id = id_of(t.post("~/analyses", json!({ "model": live_model("Käufe", &source) }), &t.owner).await);
    let notes = format!("~/analyses/{id}/notes");
    let r = t.post(&notes, note_on("K-1003", "Vor dem Gespräch prüfen."), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = t.post(&notes, note_on("K-2001", "Nur intern: Bernd zahlt spät."), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    t.setting("sharing.public_enabled", json!(true)).await;
    let created = t
        .post(&format!("~/analyses/{id}/public-links"), json!({ "notes": true, "expiresAt": T0 + 7 * DAY }), &admin)
        .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    let page = format!("/public/explorations/{}", created.body["token"].as_str().unwrap());
    // The data sources' own query cache serves dashboards' links as well; off here, so every run
    // of the link reaches the source.
    t.setting("datasources.cache_enabled", json!(false)).await;
    let before = runs.load(SeqCst);
    let r = t.visit(&page).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let graph = &r.body["response"]["results"]["A"]["result"]["graph"];
    let ids: Vec<&str> = graph["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["Kunde:1", "Lieferant:9"], "{graph}");
    let edges: Vec<&str> = graph["edges"].as_array().unwrap().iter().map(|e| e["type"].as_str().unwrap()).collect();
    assert_eq!(edges, ["KAUFT"], "{graph}");
    assert_eq!(graph["nodes"][0]["properties"], json!({ "name": "Anna Weber" }), "{graph}");
    assert_eq!(r.body["notes"].as_array().unwrap().len(), 1, "{}", r.body);
    assert_eq!(r.body["notes"][0]["nodeId"], "Kunde:1");
    assert_eq!(
        r.body["view"],
        json!({ "positions": [{ "id": "Kunde:1", "x": 1.0, "y": 2.0 }], "pinned": ["Kunde:1"] })
    );
    // The failed query leaves the answer incomplete, without saying why.
    assert_eq!(r.body["complete"], false);
    assert!(r.body["response"]["results"].get("B").is_none(), "{}", r.body);
    nothing_hidden(&r.body);
    // Every visit runs again: nothing is kept between visits.
    let first = runs.load(SeqCst) - before;
    assert!(first >= 1, "the visit ran the query");
    assert_eq!(t.visit(&page).await.status, StatusCode::OK);
    assert_eq!(runs.load(SeqCst) - before, 2 * first, "the second visit ran again");
    // The creator's rights are checked before anything runs: without them nothing reaches the
    // source, and the visitor gets the neutral answer.
    t.role(&adam_id, "editor").await;
    let ran = runs.load(SeqCst);
    unavailable(&t.visit(&page).await);
    assert_eq!(runs.load(SeqCst), ran, "nothing ran without the creator's rights");
    t.role(&adam_id, "admin").await;
    let r = t.visit(&page).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(runs.load(SeqCst) > ran, "with the rights back it runs again");
    nothing_hidden(&r.body);
}

/// A public snapshot of a live exploration keeps only what the drawing shows: what the view hides
/// is neither stored nor named in the stored view, and notes on hidden nodes stay behind.
async fn public_snapshots_keep_nothing_the_view_hides(t: TestApp) {
    let (source, _) = t.live_source("Tigerquelle").await;
    let (_, admin) = t.member("Adam", "admin").await;
    let id = id_of(t.post("~/analyses", json!({ "model": live_model("Käufe", &source) }), &t.owner).await);
    let notes = format!("~/analyses/{id}/notes");
    let r = t.post(&notes, note_on("K-1003", "Vor dem Gespräch prüfen."), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = t.post(&notes, note_on("K-2001", "Nur intern: Bernd zahlt spät."), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    t.setting("sharing.public_enabled", json!(true)).await;
    // The view by the ids of the graph in view, as the page sends it.
    let view = json!({ "positions": [{ "id": "Kunde:1", "x": 1.0, "y": 2.0 }, { "id": "Kunde:2", "x": 3.0, "y": 4.0 }],
                       "hidden": ["Kunde:2"],
                       "hiddenEdges": [{ "from": "Lieferant:9", "to": "Kunde:1", "type": "LIEFERT" }] });
    let body = json!({ "title": "Stand", "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true, "notes": true,
                       "view": view });
    let r = t.post(&format!("~/analyses/{id}/snapshots"), body, &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let snapshot_id = r.body["id"].as_str().unwrap().to_string();
    let token = r.body["token"].as_str().unwrap().to_string();
    let (graph, view, notes): (String, String, Option<String>) =
        sqlx::query_as("SELECT graph, view, notes FROM exploration_snapshots WHERE id = $1")
            .bind(&snapshot_id)
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    nothing_hidden(&json!({ "graph": graph, "view": view, "notes": notes }));
    let r = t.visit(&format!("/public/exploration-snapshots/{token}")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let graph = &r.body["response"]["results"]["A"]["result"]["graph"];
    let ids: Vec<&str> = graph["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["Kunde:1", "Lieferant:9"], "{graph}");
    assert_eq!(graph["edges"].as_array().unwrap().len(), 1, "{graph}");
    assert_eq!(r.body["view"], json!({ "positions": [{ "id": "Kunde:1", "x": 1.0, "y": 2.0 }] }));
    assert_eq!(r.body["notes"].as_array().unwrap().len(), 1, "{}", r.body);
    nothing_hidden(&r.body);
}

/// Writing a note while an active public link shows notes needs `dashboards:public` (rule D1):
/// new, changed and copied notes; links without notes are not reached, and nothing changes for
/// those who hold the right.
async fn notes_on_shown_links_need_the_public_right(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let (_, admin) = t.member("Adam", "admin").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    let other = id_of(t.post("~/analyses", json!({ "model": model("Andere", &source) }), &t.owner).await);
    let notes = format!("~/analyses/{id}/notes");
    let r = t.post(&notes, note("Erste"), &editor).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let note_id = r.body["id"].as_str().unwrap().to_string();
    assert_eq!(
        t.post(&format!("~/analyses/{other}/notes"), note("Drüben"), &t.owner).await.status,
        StatusCode::CREATED
    );
    t.setting("sharing.public_enabled", json!(true)).await;
    let links = format!("~/analyses/{id}/public-links");
    // A link without notes: notes stay free to write.
    let r = t.post(&links, json!({ "notes": false, "expiresAt": T0 + DAY }), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(t.post(&notes, note("Zweite"), &editor).await.status, StatusCode::CREATED);
    // A link with notes: an editor's new, changed and copied notes are refused.
    let r = t.post(&links, json!({ "notes": true, "expiresAt": T0 + DAY }), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let shown_id = r.body["link"]["id"].as_str().unwrap().to_string();
    let refused = |r: Reply, field: &str| {
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
        assert_eq!(r.body["error"]["reason"], "exploration.public_links_active", "{}", r.body);
        assert_eq!(r.body["error"]["field"], field, "{}", r.body);
        assert_eq!(r.body["error"]["params"]["links"], "1", "{}", r.body);
    };
    refused(t.post(&notes, note("Dritte"), &editor).await, "text");
    refused(t.put(&format!("{notes}/{note_id}"), json!({ "text": "Geändert", "version": 1 }), &editor).await, "text");
    refused(t.post(&format!("{notes}/copy"), json!({ "from": other }), &editor).await, "from");
    assert_eq!(t.get(&notes, &editor).await.body["items"].as_array().unwrap().len(), 2);
    // With dashboards:public it goes live.
    assert_eq!(t.post(&notes, note("Von Adam"), &admin).await.status, StatusCode::CREATED);
    // Once the link with notes is revoked, the editor writes again.
    let r = t.post(&format!("~/exploration-links/{shown_id}/revoke"), json!({}), &admin).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    let r = t.put(&format!("{notes}/{note_id}"), json!({ "text": "Geändert", "version": 1 }), &editor).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

/// A public snapshot is removed like it is revoked: only by its creator or an organization admin,
/// not by everyone who may share, and audited as revoked.
async fn public_snapshots_are_removed_by_their_creator_or_admins(t: TestApp) {
    let source = t.graph_source("Kundengraph").await;
    let (_, editor) = t.member("Erika", "editor").await;
    let (adam_id, admin) = t.member("Adam", "admin").await;
    let (_, other_admin) = t.member("Olga", "admin").await;
    let id = id_of(t.post("~/analyses", json!({ "model": model("Käufe", &source) }), &t.owner).await);
    stored_snapshot(&t, "offen", &id, Some(&adam_id)).await;
    let (_, hash) = kalzit::sharing::new_token();
    sqlx::query("UPDATE exploration_snapshots SET public = 1, token_hash = $1 WHERE id = 'offen'")
        .bind(&hash)
        .execute(&t.state.db)
        .await
        .unwrap();
    let path = format!("~/analyses/{id}/snapshots");
    let may = |r: Reply| r.body["items"][0]["mayDelete"].as_bool().unwrap();
    assert!(!may(t.get(&path, &editor).await), "an editor may share, not remove a public one");
    assert!(may(t.get(&path, &admin).await));
    assert!(may(t.get(&path, &other_admin).await));
    let r = t.delete(&format!("{path}/offen"), &editor).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    assert_eq!(r.body["error"]["reason"], "exploration.snapshot_not_yours", "{}", r.body);
    assert_eq!(t.delete(&format!("{path}/offen"), &other_admin).await.status, StatusCode::NO_CONTENT);
    let entries = t.audit(&id).await;
    let last = entries.last().unwrap();
    assert_eq!(last["action"], "exploration.snapshot_revoked", "{entries:?}");
    assert_eq!((&last["summary"]["snapshotId"], &last["summary"]["public"]), (&json!("offen"), &json!(true)), "{last}");
}
