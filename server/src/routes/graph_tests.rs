//! Streamed graph queries and held results through the real router (board Graph087), with a
//! graph kind registered as a plugin's kind would be: it reads as many nodes and edges as its
//! query asks for through `GraphBuilder`, as the Neo4j, Memgraph and TigerGraph readers do, and
//! can pause between rows so a test can watch it read, cancel it or run out of time.

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::app::{AppState, router};
use crate::clock::ManualClock;
use crate::config::Config;
use crate::datasources::graph::{GraphBuilder, GraphLimits};
use crate::shapes::{Edge, Node};

const SETUP_CODE: &str = "test-setup-code-0123456789";
const NOW: i64 = 1_800_000_000_000;

struct T {
    app: Router,
    state: AppState,
    clock: Arc<ManualClock>,
    org: String,
    owner: String,
    dir: tempfile::TempDir,
}

struct Reply {
    status: StatusCode,
    content_type: String,
    bytes: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap_or(Value::Null)
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).to_string()
    }

    fn lines(&self) -> Vec<Value> {
        lines_of(&self.bytes)
    }

    fn reason(&self) -> (String, String) {
        let v = self.json();
        let r = &v["error"]["reason"];
        (r.as_str().unwrap_or("").to_string(), v["error"]["params"]["cause"].as_str().unwrap_or("").to_string())
    }
}

fn lines_of(bytes: &[u8]) -> Vec<Value> {
    String::from_utf8_lossy(bytes).lines().filter(|l| !l.is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

fn of_type<'a>(lines: &'a [Value], kind: &str) -> Vec<&'a Value> {
    lines.iter().filter(|l| l["type"] == kind).collect()
}

/// The graph kind of these tests: `{ "nodes": n, "edges": m, "pauseMs": p, "every": k }` reads n
/// nodes (labels `Kunde` and `Produkt` in turn) and m edges between them, pausing `p` ms after
/// every `k` rows.
struct BigGraph;

#[async_trait::async_trait]
impl crate::datasources::DataSourcePlugin for BigGraph {
    fn kind(&self) -> &'static str {
        "biggraph"
    }
    fn shapes(&self) -> &'static [crate::shapes::Shape] {
        &[crate::shapes::Shape::Graph]
    }
    fn check_settings(&self, _: &Value) -> Result<(), crate::datasources::FieldError> {
        Ok(())
    }
    async fn health(&self, _: &crate::datasources::Connection) -> crate::datasources::Health {
        crate::datasources::Health::connected("Biggraph", "1", false)
    }
    async fn schema(
        &self,
        _: &crate::datasources::Connection,
    ) -> Result<crate::datasources::SourceSchema, crate::datasources::SourceError> {
        Ok(crate::datasources::SourceSchema::Metrics { metrics: vec![], labels: vec![] })
    }
    async fn query(
        &self,
        _: &crate::datasources::Connection,
        req: crate::datasources::SourceQuery,
    ) -> Result<crate::shapes::QueryResult, crate::datasources::SourceError> {
        // `{ "documents": d }`: d documents, read as a reader that learns its answer's shape only
        // while reading does (ArangoDB, Gremlin): up to `read_limits`, then cut to the row limit.
        if let Some(d) = req.query["documents"].as_u64() {
            let (read_rows, _) = crate::datasources::graph::read_limits(&req.limits);
            let read = (d as usize).min(read_rows);
            let mut docs = crate::datasources::json_documents::DocumentsBuilder::new(
                req.limits.max_rows,
                req.limits.budget.clone(),
            );
            for i in 0..read.min(req.limits.max_rows) {
                if !docs.push(json!({ "nummer": i })) {
                    break;
                }
            }
            if read > req.limits.max_rows {
                docs.mark_limit(req.limits.max_rows);
            }
            return Ok(crate::shapes::QueryResult::Documents { documents: docs.finish() });
        }
        let mut n = req.query["nodes"].as_u64().unwrap_or(0) as usize;
        // `"pattern": true`: reads as a graph pattern does, at most its limit of matches.
        if req.query["pattern"].as_bool() == Some(true) {
            n = n.min(req.limits.pattern.max_limit as usize);
        }
        let m = req.query["edges"].as_u64().unwrap_or(0) as usize;
        let pause = req.query["pauseMs"].as_u64().unwrap_or(0);
        let every = req.query["every"].as_u64().unwrap_or(1_000).max(1) as usize;
        // `"edgeProps": true`: each edge has a property `menge` (a panel shows none of an edge's).
        let edge_props = req.query["edgeProps"].as_bool() == Some(true);
        // Node and edge ids start with `prefix`, so two queries of a panel can read other nodes.
        let prefix = req.query["prefix"].as_str().unwrap_or_default().to_string();
        let mut g =
            GraphBuilder::new(GraphLimits::from_settings(&json!({}), req.limits.max_rows, req.limits.budget.clone()));
        let mut rows = 0;
        let mut row = async || {
            rows += 1;
            if pause > 0 && rows % every == 0 {
                tokio::time::sleep(Duration::from_millis(pause)).await;
            }
        };
        for i in 0..n {
            let label = match req.query["label"].as_str() {
                Some(label) => label,
                None if i % 2 == 0 => "Kunde",
                None => "Produkt",
            };
            let properties = BTreeMap::from([
                ("name".to_string(), json!(format!("{label} {i}"))),
                ("land".to_string(), json!(["DE", "AT", "CH"][i % 3])),
            ]);
            if !g.add_node(Node { id: format!("{prefix}n{i}"), labels: vec![label.into()], properties }) {
                break;
            }
            row().await;
        }
        for j in 0..m {
            let (from, to) = (j % n.max(1), (j * 7 + 1) % n.max(1));
            let edge = Edge {
                id: format!("{prefix}e{j}"),
                edge_type: "KAUFT".into(),
                from: format!("{prefix}n{from}"),
                to: format!("{prefix}n{to}"),
                properties: if edge_props {
                    BTreeMap::from([("menge".to_string(), json!(format!("Menge {j}")))])
                } else {
                    BTreeMap::new()
                },
            };
            if !g.add_edge(edge, &[], &[]) {
                break;
            }
            row().await;
        }
        let mut graph = g.finish();
        // `"extras": true`: a path over the first edge and a suggested edge `AEHNLICH`, as a path
        // step and a source's suggestions give them, and a notice that names something of the source.
        if req.query["extras"].as_bool() == Some(true) && n > 2 && m > 0 {
            let (from, to) = (format!("{prefix}n0"), format!("{prefix}n{}", 1 % n));
            graph.paths = Some(vec![crate::shapes::GraphPath {
                nodes: vec![from.clone(), to],
                edges: vec![format!("{prefix}e0")],
                values: None,
            }]);
            graph.suggested = Some(vec![Edge {
                id: format!("{prefix}s0"),
                edge_type: "AEHNLICH".into(),
                from,
                to: format!("{prefix}n2"),
                properties: BTreeMap::new(),
            }]);
            graph.notices.get_or_insert_with(Vec::new).push(crate::shapes::Notice {
                severity: crate::shapes::NoticeSeverity::Info,
                code: "graph.columns_omitted".into(),
                params: Some(BTreeMap::from([("label".to_string(), "Kunde".to_string())])),
                text: "the label Kunde".into(),
            });
        }
        Ok(crate::shapes::QueryResult::Graph { graph })
    }
}

impl T {
    async fn new() -> T {
        let dir = tempfile::tempdir().unwrap();
        let mut config = Config::default();
        config.paths.data_dir = dir.path().join("data");
        std::fs::create_dir_all(&config.paths.data_dir).unwrap();
        let pool = crate::db::connect(&config.database_url(), 4).await.unwrap();
        let clock = Arc::new(ManualClock::new(NOW));
        let state = AppState::new(config, pool, clock.clone(), Some(SETUP_CODE.into())).await.unwrap();
        let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
        let app = router(state.clone()).layer(MockConnectInfo(peer));
        let mut t = T { app, state, clock, org: String::new(), owner: String::new(), dir };
        let r = t
            .send(
                Method::POST,
                "/api/setup",
                Some(json!({ "token": SETUP_CODE, "orgName": "Handel", "name": "Jörg",
                             "email": "joerg@example.de", "password": "Grün und sicher 2026" })),
                None,
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        t.org = r.json()["orgs"][0]["id"].as_str().unwrap().to_string();
        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users WHERE email = 'joerg@example.de'")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
        t.owner = t.session(&owner_id).await;
        let kind = crate::datasources::Kind {
            name: "Biggraph",
            hint_key: "datasources.kinds.biggraph.hint",
            settings: &[],
            plugin: Arc::new(BigGraph),
        };
        let origin = crate::datasources::registry::Origin::Plugin { version: "1.0.0".into() };
        t.state.datasources.registry().register(kind, origin).unwrap();
        t
    }

    async fn finish(self) {
        let T { app, state, dir, .. } = self;
        drop(app);
        crate::app::finish_test_app(state, dir).await;
    }

    async fn session(&self, user_id: &str) -> String {
        let token =
            crate::auth::session::create(&self.state.db, &self.state.config.sessions, NOW, user_id).await.unwrap();
        format!("kalzit_session={token}")
    }

    /// A new member with `role`; their user id and session.
    async fn member(&self, name: &str, role: &str) -> (String, String) {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO users (id, email, name, created_at) VALUES ($1, $2, $3, 0)")
            .bind(&id)
            .bind(format!("{name}@example.de"))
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
        let session = self.session(&id).await;
        (id, session)
    }

    fn request(&self, method: Method, path: &str, body: Option<Value>, cookie: Option<&str>) -> Request<Body> {
        let path = path.replace("~/", &format!("/api/orgs/{}/", self.org));
        let mut req = Request::builder().method(method).uri(path).header(header::HOST, "kalzit.test");
        if let Some(c) = cookie {
            req = req.header(header::COOKIE, c);
        }
        match body {
            Some(b) => req.header(header::CONTENT_TYPE, "application/json").body(Body::from(b.to_string())).unwrap(),
            None => req.body(Body::empty()).unwrap(),
        }
    }

    async fn send(&self, method: Method, path: &str, body: Option<Value>, cookie: Option<&str>) -> Reply {
        let res = self.app.clone().oneshot(self.request(method, path, body, cookie)).await.unwrap();
        let status = res.status();
        let content_type =
            res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        Reply { status, content_type, bytes }
    }

    async fn post(&self, path: &str, body: Value, cookie: &str) -> Reply {
        self.send(Method::POST, path, Some(body), Some(cookie)).await
    }

    async fn get(&self, path: &str, cookie: &str) -> Reply {
        self.send(Method::GET, path, None, Some(cookie)).await
    }

    async fn source(&self) -> String {
        self.source_with(json!({})).await
    }

    async fn source_with(&self, settings: Value) -> String {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query(
            "INSERT INTO datasources (id, org_id, name, kind, settings, created_at, updated_at) \
             VALUES ($1, $2, $3, 'biggraph', $4, 0, 0)",
        )
        .bind(&id)
        .bind(&self.org)
        // Names are unique per organization: one test may need several sources.
        .bind(format!("Handelsnetz {}", &id[id.len() - 6..]))
        .bind(settings.to_string())
        .execute(&self.state.db)
        .await
        .unwrap();
        id
    }

    async fn setting(&self, scope: &str, key: &str, value: Value) {
        let (list, path) = match scope {
            "server" => ("/api/admin/settings".to_string(), format!("/api/admin/settings/{key}")),
            _ => ("~/settings".to_string(), format!("~/settings/{key}")),
        };
        let current = self.get(&list, &self.owner).await;
        let items = current.json()["items"].clone();
        let version = items
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["key"] == key)
            .and_then(|s| s["version"].as_i64())
            .unwrap_or_else(|| panic!("{key} in {}", current.text()));
        let r = self
            .send(Method::PATCH, &path, Some(json!({ "value": value, "version": version })), Some(&self.owner))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{key}: {}", r.text());
    }

    async fn stream(&self, source: &str, query: Value, cookie: &str) -> Reply {
        self.post("~/query/stream", free(source, query), cookie).await
    }
}

fn free(source: &str, query: Value) -> Value {
    json!({ "queries": [{ "refId": "A", "datasourceId": source, "query": query }],
            "timeRange": { "from": NOW - 3_600_000, "to": NOW } })
}

fn result_id(lines: &[Value]) -> String {
    of_type(lines, "held")[0]["resultId"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn small_graphs_stream_whole_and_large_ones_are_held_with_their_groups() {
    let t = T::new().await;
    let source = t.source().await;

    let r = t.stream(&source, json!({ "nodes": 10, "edges": 9 }), &t.owner).await;
    assert_eq!((r.status, r.content_type.as_str()), (StatusCode::OK, "application/x-ndjson"), "{}", r.text());
    let lines = r.lines();
    assert_eq!(lines[0]["type"], "start");
    assert_eq!(lines[0]["limits"], json!({ "nodes": 100_000, "edges": 500_000 }));
    assert_eq!(of_type(&lines, "nodes")[0]["items"].as_array().unwrap().len(), 10);
    assert_eq!(of_type(&lines, "edges")[0]["items"].as_array().unwrap().len(), 9);
    let end = of_type(&lines, "end")[0];
    assert_eq!(
        (end["held"].clone(), end["complete"].clone(), end["nodes"].clone()),
        (json!(false), json!(true), json!(10))
    );
    assert_eq!(end["schema"]["labels"], json!(["Kunde", "Produkt"]));
    assert_eq!(lines.last().unwrap()["type"], "done");
    assert_eq!(t.state.graph_results.usage().1, 0, "a small result is not held");

    // Above 5,000 nodes the server holds it: more than today's 10,000 per source are read.
    let r = t.stream(&source, json!({ "nodes": 12_000, "edges": 30_000 }), &t.owner).await;
    let lines = r.lines();
    assert!(of_type(&lines, "nodes").is_empty(), "nothing of a held result goes to the browser");
    let id = result_id(&lines);
    assert_eq!(of_type(&lines, "start")[0]["resultId"], id.as_str(), "held under the id named at the start");
    let summary = of_type(&lines, "summary").into_iter().find(|s| s["partial"] == false).unwrap();
    let groups: Vec<(&str, u64)> = summary["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| (g["id"].as_str().unwrap(), g["nodes"].as_u64().unwrap()))
        .collect();
    assert_eq!(groups, [("g:Kunde", 6_000), ("g:Produkt", 6_000)]);
    let end = of_type(&lines, "end")[0];
    assert_eq!(
        (end["held"].clone(), end["nodes"].clone(), end["edges"].clone()),
        (json!(true), json!(12_000), json!(30_000))
    );
    assert_eq!(end["resultId"], id.as_str());

    // The held result answers its owner: state, groups, opening and search.
    let status = t.get(&format!("~/graph/results/{id}"), &t.owner).await;
    assert_eq!(status.status, StatusCode::OK, "{}", status.text());
    assert_eq!((status.json()["nodes"].clone(), status.json()["complete"].clone()), (json!(12_000), json!(true)));
    assert_eq!(status.json()["expiresInS"], 900);
    let levels = json!({ "levels": [{ "by": "label" }, { "by": "property", "key": "land" }], "expand": ["g:Kunde"] });
    let s = t.post(&format!("~/graph/results/{id}/summary"), levels, &t.owner).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    let ids: Vec<&str> = s.json()["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["id"].as_str().unwrap().to_string())
        .collect::<Vec<_>>()
        .leak()
        .iter()
        .map(String::as_str)
        .collect();
    assert!(ids.contains(&"g:Kunde/land=DE") && ids.contains(&"g:Produkt"), "{ids:?}");
    let too_many =
        t.post(&format!("~/graph/results/{id}/open"), json!({ "group": "g:Kunde", "maxNodes": 100 }), &t.owner).await;
    assert_eq!(too_many.status, StatusCode::CONFLICT, "{}", too_many.text());
    assert_eq!(too_many.reason().0, "graph.draw_budget");
    let opened = t
        .post(
            &format!("~/graph/results/{id}/open"),
            json!({ "group": "g:Kunde", "maxNodes": 100, "partial": true }),
            &t.owner,
        )
        .await;
    assert_eq!(opened.content_type, "application/x-ndjson");
    let lines = opened.lines();
    let end = of_type(&lines, "end")[0];
    assert_eq!((end["nodes"].clone(), end["nodesOf"].clone()), (json!(100), json!(6_000)));
    let found = t.post(&format!("~/graph/results/{id}/search"), json!({ "text": "produkt 11999" }), &t.owner).await;
    assert_eq!(found.json()["total"], 1, "{}", found.text());
    assert_eq!(found.json()["hits"][0]["path"], json!(["g:Produkt"]));

    // Released on request.
    let gone = t.send(Method::DELETE, &format!("~/graph/results/{id}"), None, Some(&t.owner)).await;
    assert_eq!(gone.status, StatusCode::NO_CONTENT);
    let after = t.get(&format!("~/graph/results/{id}"), &t.owner).await;
    assert_eq!((after.status, after.reason()), (StatusCode::NOT_FOUND, ("graph.result_gone".into(), "gone".into())));
    assert_eq!(t.state.graph_results.usage(), (0, 0));
    t.finish().await;
}

#[tokio::test]
async fn limits_come_from_the_settings_and_organizations_may_only_lower_them() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "graph.hold_max_nodes", json!(8_000)).await;
    let r = t.stream(&source, json!({ "nodes": 9_000, "edges": 10 }), &t.owner).await;
    let lines = r.lines();
    let end = of_type(&lines, "end")[0];
    assert_eq!(end["nodes"], 8_000, "{}", r.text());
    assert_eq!(end["truncated"]["reason"], "graph.node_limit");
    assert!(of_type(&lines, "notice").iter().any(|n| n["code"] == "graph.node_limit"));
    assert_eq!(of_type(&lines, "start")[0]["limits"]["nodes"], 8_000);

    // An organization lowers it; a higher value counts as the server's.
    t.setting("org", "graph.hold_max_nodes", json!(6_000)).await;
    let r = t.stream(&source, json!({ "nodes": 9_000, "edges": 0 }), &t.owner).await;
    assert_eq!(of_type(&r.lines(), "end")[0]["nodes"], 6_000);
    t.setting("org", "graph.hold_max_nodes", json!(50_000)).await;
    let r = t.stream(&source, json!({ "nodes": 9_000, "edges": 0 }), &t.owner).await;
    assert_eq!(of_type(&r.lines(), "end")[0]["nodes"], 8_000);

    // A person holds three results; a fourth replaces the oldest.
    let mut ids = Vec::new();
    for _ in 0..4 {
        ids.push(result_id(&t.stream(&source, json!({ "nodes": 6_000, "edges": 0 }), &t.owner).await.lines()));
    }
    assert_eq!(t.get(&format!("~/graph/results/{}", ids[0]), &t.owner).await.status, StatusCode::NOT_FOUND);
    for id in &ids[1..] {
        assert_eq!(t.get(&format!("~/graph/results/{id}"), &t.owner).await.status, StatusCode::OK);
    }
    // Running again with `replaces` frees the old one at once.
    let r = t
        .post(
            &format!("~/query/stream?replaces={}", ids[3]),
            free(&source, json!({ "nodes": 10, "edges": 0 })),
            &t.owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(t.get(&format!("~/graph/results/{}", ids[3]), &t.owner).await.status, StatusCode::NOT_FOUND);
    // The old request path stays as it was: 10,000 nodes per source.
    let old = t.post("~/query", free(&source, json!({ "nodes": 12_000, "edges": 0 })), &t.owner).await;
    assert_eq!(old.json()["results"]["A"]["result"]["graph"]["nodes"].as_array().unwrap().len(), 10_000);
    t.finish().await;
}

#[tokio::test]
async fn a_replaced_result_goes_only_when_the_new_read_ends_well() {
    let t = T::new().await;
    let source = t.source().await;
    let big = json!({ "nodes": 6_000, "edges": 0 });
    let mut ids = Vec::new();
    for _ in 0..3 {
        ids.push(result_id(&t.stream(&source, big.clone(), &t.owner).await.lines()));
    }
    let found = async |id: &str| t.get(&format!("~/graph/results/{id}"), &t.owner).await.status;

    // A stopped read keeps it: the view still shows it, and a step on the canvas meanwhile works.
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [],
        "panels": [{ "id": "g1", "type": "graph", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                     "targets": [{ "refId": "A", "datasourceId": source,
                                   "query": { "nodes": 100_000, "edges": 0, "pauseMs": 20, "every": 500 } }] }]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    let dashboard = created.json()["id"].as_str().unwrap().to_string();
    let path = format!("~/dashboards/{dashboard}/panels/g1/query/stream?replaces={}", ids[2]);
    let range = json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW }, "cursors": {} });
    let res = t.app.clone().oneshot(t.request(Method::POST, &path, Some(range), Some(&t.owner))).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body = res.into_body();
    let mut seen = Vec::new();
    while let Some(frame) = body.frame().await {
        seen.extend_from_slice(&frame.unwrap().into_data().unwrap_or_default());
        if lines_of(&seen[..seen.iter().rposition(|b| *b == b'\n').map_or(0, |p| p + 1)])
            .iter()
            .any(|l| l["type"] == "progress" && l["nodes"].as_u64().unwrap_or(0) > 0)
        {
            break;
        }
    }
    let opened = t.post(&format!("~/graph/results/{}/open", ids[2]), json!({ "group": "g:Kunde" }), &t.owner).await;
    assert_eq!(opened.status, StatusCode::OK, "{}", opened.text());
    drop(body);
    tokio::time::sleep(Duration::from_millis(200)).await;
    for id in &ids {
        assert_eq!(found(id).await, StatusCode::OK, "a stopped read releases nothing");
    }

    // A read that ends well releases it, and it makes room before the person's oldest result.
    let r = t.post(&format!("~/query/stream?replaces={}", ids[2]), free(&source, big.clone()), &t.owner).await;
    let newer = result_id(&r.lines());
    assert_eq!(found(&ids[2]).await, StatusCode::NOT_FOUND);
    assert_eq!(found(&ids[0]).await, StatusCode::OK, "the oldest stays: the replaced one made room");
    assert_eq!(found(&ids[1]).await, StatusCode::OK);
    assert_eq!(found(&newer).await, StatusCode::OK);

    // A small answer is not held, and what it replaces goes at its end all the same.
    let r = t.post(&format!("~/query/stream?replaces={newer}"), free(&source, json!({ "nodes": 10 })), &t.owner).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(found(&newer).await, StatusCode::NOT_FOUND);

    // Someone else's id is left alone.
    let (_, editor) = t.member("Emil", "editor").await;
    let r =
        t.post(&format!("~/query/stream?replaces={}", ids[0]), free(&source, json!({ "nodes": 10 })), &editor).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(found(&ids[0]).await, StatusCode::OK);
    t.finish().await;
}

#[tokio::test]
async fn held_results_expire_and_another_server_reads_again() {
    let t = T::new().await;
    let source = t.source().await;
    let id = result_id(&t.stream(&source, json!({ "nodes": 6_000, "edges": 0 }), &t.owner).await.lines());
    t.clock.advance_ms(14 * 60_000);
    assert_eq!(t.get(&format!("~/graph/results/{id}"), &t.owner).await.status, StatusCode::OK, "an access counts");
    t.clock.advance_ms(14 * 60_000);
    assert_eq!(t.get(&format!("~/graph/results/{id}"), &t.owner).await.status, StatusCode::OK);
    t.clock.advance_ms(15 * 60_000);
    let r = t.get(&format!("~/graph/results/{id}"), &t.owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::NOT_FOUND, ("graph.result_gone".into(), "gone".into())));

    // A result another Kalzit server read: this one says so, and the UI reads again (D22).
    let elsewhere = crate::graph_hold::HeldResults::new("another-server").new_id();
    let r = t.get(&format!("~/graph/results/{elsewhere}"), &t.owner).await;
    assert_eq!(r.reason(), ("graph.result_gone".into(), "elsewhere".into()));
    t.finish().await;
}

#[tokio::test]
async fn only_the_owner_with_the_right_behind_it_reaches_a_held_result() {
    let t = T::new().await;
    let source = t.source().await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let (editor_id, editor) = t.member("Emil", "editor").await;

    // Free queries need `datasources:query`, as before: a viewer does not even see the source.
    let r = t.stream(&source, json!({ "nodes": 6_000, "edges": 0 }), &viewer).await;
    let lines = r.lines();
    assert_eq!(of_type(&lines, "error")[0]["error"]["code"], "not_found", "{}", r.text());
    assert_eq!(t.state.graph_results.usage().1, 0);

    // Someone else's id answers like an unknown one.
    let id = result_id(&t.stream(&source, json!({ "nodes": 6_000, "edges": 0 }), &editor).await.lines());
    for cookie in [&viewer, &t.owner] {
        let r = t.get(&format!("~/graph/results/{id}"), cookie).await;
        assert_eq!((r.status, r.reason().1.as_str()), (StatusCode::NOT_FOUND, "gone"));
        let r = t.post(&format!("~/graph/results/{id}/search"), json!({ "text": "Kunde" }), cookie).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
        let r = t.send(Method::DELETE, &format!("~/graph/results/{id}"), None, Some(cookie)).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
    }
    assert_eq!(t.get(&format!("~/graph/results/{id}"), &editor).await.status, StatusCode::OK);

    // Without the right to query the source the result is released (frame 17).
    sqlx::query("UPDATE org_members SET role = 'viewer' WHERE user_id = $1")
        .bind(&editor_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.get(&format!("~/graph/results/{id}"), &editor).await;
    assert_eq!((r.status, r.reason().1.as_str()), (StatusCode::NOT_FOUND, "rights"), "{}", r.text());
    assert_eq!(t.state.graph_results.usage().1, 0);

    // A viewer streams a dashboard's stored graph query and works in its result while they may
    // read the dashboard.
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [],
        "panels": [{ "id": "g1", "type": "graph", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                     "targets": [{ "refId": "A", "datasourceId": source, "query": { "nodes": 7_000, "edges": 100 } }] }]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    let dashboard = created.json()["id"].as_str().unwrap().to_string();
    let body = json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW }, "cursors": {} });
    let r = t.post(&format!("~/dashboards/{dashboard}/panels/g1/query/stream"), body, &viewer).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let id = result_id(&r.lines());
    let opened = t.post(&format!("~/graph/results/{id}/open"), json!({ "group": "g:Produkt" }), &viewer).await;
    assert_eq!(of_type(&opened.lines(), "end")[0]["nodes"], 3_500);
    // A viewer may group by label and property, but not have communities or components worked
    // out: that is what the "Communities" step needs (`datasources:query`), and they have none.
    let status = t.get(&format!("~/graph/results/{id}"), &viewer).await;
    assert_eq!(status.json()["mayWorkOut"], false, "{}", status.text());
    for level in [json!({ "by": "community" }), json!({ "by": "component" })] {
        let r = t.post(&format!("~/graph/results/{id}/summary"), json!({ "levels": [level] }), &viewer).await;
        assert_eq!((r.status, r.reason().0.as_str()), (StatusCode::FORBIDDEN, "graph.level_forbidden"), "{}", r.text());
    }
    let by_land = json!({ "levels": [{ "by": "property", "key": "land" }] });
    assert_eq!(t.post(&format!("~/graph/results/{id}/summary"), by_land, &viewer).await.status, StatusCode::OK);
    // The owner reading the same panel holds query rights on its source, and may.
    let body = json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW }, "cursors": {} });
    let own =
        result_id(&t.post(&format!("~/dashboards/{dashboard}/panels/g1/query/stream"), body, &t.owner).await.lines());
    assert_eq!(t.get(&format!("~/graph/results/{own}"), &t.owner).await.json()["mayWorkOut"], true);
    let r =
        t.post(&format!("~/graph/results/{own}/summary"), json!({ "levels": [{ "by": "component" }] }), &t.owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let r = t.send(Method::DELETE, &format!("~/dashboards/{dashboard}"), None, Some(&t.owner)).await;
    assert!(r.status.is_success(), "{}", r.text());
    let r = t.get(&format!("~/graph/results/{id}"), &viewer).await;
    assert_eq!((r.status, r.reason().1.as_str()), (StatusCode::NOT_FOUND, "rights"));
    t.finish().await;
}

#[tokio::test]
async fn a_closed_request_keeps_what_was_read_as_incomplete() {
    let t = T::new().await;
    let source = t.source().await;
    let query = json!({ "nodes": 100_000, "edges": 0, "pauseMs": 20, "every": 500 });
    let req = t.request(Method::POST, "~/query/stream", Some(free(&source, query)), Some(&t.owner));
    let res = t.app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body = res.into_body();
    let mut seen = Vec::new();
    let mut id = String::new();
    // Read until the run reported more than the hold threshold, then close the request.
    while let Some(frame) = body.frame().await {
        seen.extend_from_slice(&frame.unwrap().into_data().unwrap_or_default());
        let lines = lines_of(&seen[..seen.iter().rposition(|b| *b == b'\n').map_or(0, |p| p + 1)]);
        if let Some(start) = of_type(&lines, "start").first() {
            id = start["resultId"].as_str().unwrap().to_string();
        }
        if of_type(&lines, "progress").iter().any(|p| p["nodes"].as_u64().unwrap_or(0) > 5_000) {
            assert!(of_type(&lines, "summary").iter().all(|s| s["partial"] == true), "growing groups while reading");
            break;
        }
    }
    assert!(!id.is_empty());
    drop(body);
    let mut status = None;
    for _ in 0..100 {
        let r = t.get(&format!("~/graph/results/{id}"), &t.owner).await;
        if r.status == StatusCode::OK {
            status = Some(r.json());
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let status = status.expect("what was read is held under the announced id");
    assert_eq!(status["complete"], false);
    let read = status["nodes"].as_u64().unwrap();
    assert!(read > 5_000 && read < 100_000, "{read}");
    assert!(status["notices"].as_array().unwrap().iter().any(|n| n["code"] == "graph.incomplete"));
    t.finish().await;
}

#[tokio::test]
async fn a_closed_free_reread_keeps_what_it_read_beside_the_result_it_was_to_replace() {
    let t = T::new().await;
    let source = t.source().await;
    let big = json!({ "nodes": 6_000, "edges": 0 });
    let mut ids = Vec::new();
    for _ in 0..3 {
        ids.push(result_id(&t.stream(&source, big.clone(), &t.owner).await.lines()));
    }
    let query = json!({ "nodes": 100_000, "edges": 0, "pauseMs": 20, "every": 500 });
    let path = format!("~/query/stream?replaces={}", ids[2]);
    let req = t.request(Method::POST, &path, Some(free(&source, query)), Some(&t.owner));
    let res = t.app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body = res.into_body();
    let mut seen = Vec::new();
    let mut id = String::new();
    while let Some(frame) = body.frame().await {
        seen.extend_from_slice(&frame.unwrap().into_data().unwrap_or_default());
        let lines = lines_of(&seen[..seen.iter().rposition(|b| *b == b'\n').map_or(0, |p| p + 1)]);
        if let Some(start) = of_type(&lines, "start").first() {
            id = start["resultId"].as_str().unwrap().to_string();
        }
        if of_type(&lines, "progress").iter().any(|p| p["nodes"].as_u64().unwrap_or(0) > 5_000) {
            break;
        }
    }
    assert!(!id.is_empty());
    drop(body);
    let mut kept = false;
    for _ in 0..100 {
        if t.get(&format!("~/graph/results/{id}"), &t.owner).await.status == StatusCode::OK {
            kept = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(kept, "what was read is held under the announced id");
    // The view still shows the result the read was to replace: it stays until the client says so.
    let old = t.get(&format!("~/graph/results/{}", ids[2]), &t.owner).await;
    assert_eq!(old.status, StatusCode::OK, "{}", old.text());
    t.finish().await;
}

#[tokio::test]
async fn a_held_answer_counts_its_memory_once_and_a_reread_borrows_what_it_replaces() {
    let t = T::new().await;
    let source = t.source().await;
    // The size of a node with an edge here, from a sample read.
    let sample = result_id(&t.stream(&source, json!({ "nodes": 10_000, "edges": 10_000 }), &t.owner).await.lines());
    let unit = t.state.graph_results.usage().0 / 10_000;
    assert!(t.state.graph_results.remove(&sample));
    // A read of about 12 MB on a server with 16 MB for held results: counted twice (while read
    // and once held) it would not fit.
    let k = 12_000_000 / unit.max(1);
    assert!((6_000..=100_000).contains(&k), "{unit} bytes per node and edge");
    t.setting("server", "graph.hold_max_server_bytes", json!(16_000_000)).await;
    let query = json!({ "nodes": k, "edges": k });
    let r = t.stream(&source, query.clone(), &t.owner).await;
    assert!(of_type(&r.lines(), "error").is_empty(), "{}", r.text());
    let first = result_id(&r.lines());
    let (bytes, count) = t.state.graph_results.usage();
    assert_eq!(count, 1);
    assert!(bytes > 8_000_000 && bytes < 16_000_000, "{bytes}");
    // Run again: about 4 MB are free, the rest of the read comes from the result it replaces.
    let r = t.post(&format!("~/query/stream?replaces={first}"), free(&source, query), &t.owner).await;
    assert!(of_type(&r.lines(), "error").is_empty(), "{}", r.text());
    let second = result_id(&r.lines());
    assert_ne!(first, second);
    assert_eq!(t.get(&format!("~/graph/results/{first}"), &t.owner).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.state.graph_results.usage(), (bytes, 1), "only the new result counts");
    t.finish().await;
}

#[tokio::test]
async fn a_source_that_runs_out_of_time_keeps_what_it_read() {
    let t = T::new().await;
    let source = t.source().await;
    t.state.datasources.test_settings.lock().unwrap().insert("datasources.query_timeout_secs".into(), json!(1));
    let query = json!({ "nodes": 4_000, "edges": 0, "pauseMs": 400, "every": 1_000 });
    let r = t.stream(&source, query, &t.owner).await;
    let lines = r.lines();
    assert!(of_type(&lines, "error").is_empty(), "{}", r.text());
    let end = of_type(&lines, "end")[0];
    assert_eq!(end["complete"], false);
    let nodes = end["nodes"].as_u64().unwrap();
    assert!(nodes > 0 && nodes < 4_000, "{nodes}");
    assert!(of_type(&lines, "notice").iter().any(|n| n["code"] == "graph.incomplete"));
    t.finish().await;
}

#[tokio::test]
async fn a_public_link_holds_one_result_for_all_visitors() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [],
        "panels": [{ "id": "g1", "type": "graph", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                     "targets": [{ "refId": "A", "datasourceId": source, "query": { "nodes": 6_000, "edges": 10 } }] }]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    let dashboard = created.json()["id"].as_str().unwrap().to_string();
    let link = t.post(&format!("~/dashboards/{dashboard}/public-links"), json!({}), &t.owner).await;
    assert!(link.status.is_success(), "{}", link.text());
    let token = link.json()["token"].as_str().unwrap().to_string();
    let range = json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW } });
    let shared = &t;
    let token = token.as_str();
    let visit = |path: String, body: Option<Value>| async move {
        let method = if body.is_some() { Method::POST } else { Method::GET };
        shared.send(method, &format!("/api/public/dashboards/{token}{path}"), body, None).await
    };
    let first = visit("/panels/g1/query/stream".into(), Some(range.clone())).await;
    assert_eq!(first.status, StatusCode::OK, "{}", first.text());
    let id = result_id(&first.lines());
    let again = visit("/panels/g1/query/stream".into(), Some(range.clone())).await;
    assert_eq!(result_id(&again.lines()), id, "the next visitor is served from the same result");
    assert_eq!(t.state.graph_results.usage().1, 1);

    // Visitors open groups and search, but keep the panel's grouping.
    let r = visit(format!("/graph/results/{id}/search"), Some(json!({ "text": "Kunde 0" }))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let r =
        visit(format!("/graph/results/{id}/summary"), Some(json!({ "levels": [{ "by": "property", "key": "land" }] })))
            .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = visit(format!("/graph/results/{id}/open"), Some(json!({ "group": "g:Kunde" }))).await;
    assert_eq!(of_type(&r.lines(), "end")[0]["nodes"], 3_000);
    // Their own filters are not used: they see what the panel shows (D2), here everything.
    let hide_all = json!({ "filters": { "mode": "hide", "filters": [{ "id": "f", "target": { "kind": "node" },
        "property": "land", "keepMissing": false, "condition": { "kind": "values", "values": ["none"] } }] } });
    let r = visit(format!("/graph/results/{id}/summary"), Some(hide_all)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let kunde = r.json()["groups"].as_array().unwrap().iter().find(|g| g["id"] == "g:Kunde").cloned();
    assert_eq!(kunde.map(|g| g["nodes"].clone()), Some(json!(3_000)), "{}", r.text());
    // Members cannot use the link's result as their own.
    assert_eq!(t.get(&format!("~/graph/results/{id}"), &t.owner).await.status, StatusCode::NOT_FOUND);

    // A link that stops working takes its result with it for visitors.
    t.setting("server", "sharing.public_enabled", json!(false)).await;
    let r = visit(format!("/graph/results/{id}"), None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.text());
    t.finish().await;
}

/// The body of `res` read to its end, giving up after `wait`.
async fn read_all(res: axum::response::Response, wait: Duration) -> Vec<u8> {
    tokio::time::timeout(wait, res.into_body().collect()).await.expect("the answer ends").unwrap().to_bytes().to_vec()
}

#[tokio::test]
async fn a_public_stream_says_nothing_of_hidden_queries_while_it_reads() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    // The hidden target runs, since a step reads it, and both read for longer than several ticks
    // and keep-alives; edge types of a graph without edges show nothing of it.
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [],
        "panels": [{ "id": "g1", "type": "graph", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                     "targets": [
                        { "refId": "A", "datasourceId": source,
                          "query": { "nodes": 3_000, "edges": 5, "pauseMs": 300, "every": 500 } },
                        { "refId": "Geheimziel", "datasourceId": source, "hide": true,
                          "query": { "nodes": 6_000, "edges": 0, "label": "Geheimlabel", "pauseMs": 200, "every": 1_000 } }
                     ],
                     "transformations": [{ "id": "z", "type": "countEdgeTypes", "frame": "Geheimziel" }] }]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    let dashboard = created.json()["id"].as_str().unwrap().to_string();
    let link = t.post(&format!("~/dashboards/{dashboard}/public-links"), json!({}), &t.owner).await;
    let token = link.json()["token"].as_str().unwrap().to_string();
    let range = json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW } });
    let r = t
        .send(Method::POST, &format!("/api/public/dashboards/{token}/panels/g1/query/stream"), Some(range), None)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    let text = r.text();
    let reading: Vec<&Value> =
        lines.iter().filter(|l| ["start", "progress", "summary"].contains(&l["type"].as_str().unwrap_or(""))).collect();
    for l in &reading {
        let l = l.to_string();
        assert!(!l.contains("Geheimziel") && !l.contains("Geheimlabel"), "{l}");
    }
    let progress = of_type(&lines, "progress");
    assert!(!progress.is_empty(), "keep-alives while it reads: {text}");
    assert!(progress.iter().all(|p| p.as_object().unwrap().len() == 1), "only keep-alives: {text}");
    assert!(of_type(&lines, "start").iter().all(|s| s["refId"] == "A"), "{text}");
    assert!(of_type(&lines, "summary").iter().all(|s| s["partial"] == false));
    assert!(of_type(&lines, "end").iter().all(|e| e["refId"] == "A"), "{text}");
    assert!(!text.contains("Geheimlabel"), "{text}");
    t.finish().await;
}

#[tokio::test]
async fn a_client_that_stops_reading_holds_up_nothing() {
    let t = T::new().await;
    let source = t.source().await;
    // Progress lines would fill the client's queue long before the read ends.
    let query = json!({ "nodes": 6_000, "edges": 0, "pauseMs": 100, "every": 500 });
    let req = t.request(Method::POST, "~/query/stream", Some(free(&source, query)), Some(&t.owner));
    let res = t.app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    // Not reading: the run goes on and holds its result all the same.
    let mut held = false;
    for _ in 0..100 {
        if t.state.graph_results.usage().1 == 1 {
            held = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(held, "the run was not held up by the client");
    // Its last lines waited only so long; then the run ended as if the client had closed.
    tokio::time::sleep(Duration::from_millis(800)).await;
    let lines = lines_of(&read_all(res, Duration::from_secs(5)).await);
    assert!(of_type(&lines, "done").is_empty(), "the run gave up on the client");
    t.finish().await;
}

#[tokio::test]
async fn streams_neither_use_nor_fill_the_query_cache() {
    let t = T::new().await;
    t.state.datasources.test_settings.lock().unwrap().insert("datasources.cache_enabled".into(), json!(true));
    let source = t.source_with(json!({ "cacheEnabled": true, "cacheTtlSecs": 600 })).await;
    let query = json!({ "nodes": 12_000, "edges": 0 });
    let old = t.post("~/query", free(&source, query.clone()), &t.owner).await;
    assert_eq!(old.json()["results"]["A"]["result"]["graph"]["nodes"].as_array().unwrap().len(), 10_000);
    let r = t.stream(&source, query.clone(), &t.owner).await;
    assert_eq!(of_type(&r.lines(), "end")[0]["nodes"], 12_000, "not the cached answer of POST /query");
    let again = t.post("~/query", free(&source, query), &t.owner).await;
    assert_eq!(again.json()["results"]["A"]["result"]["graph"]["nodes"].as_array().unwrap().len(), 10_000);
    t.finish().await;
}

#[tokio::test]
async fn a_sources_own_row_limit_still_lowers_a_stream() {
    let t = T::new().await;
    let source = t.source_with(json!({ "maxRows": 7_000 })).await;
    let r = t.stream(&source, json!({ "nodes": 9_000, "edges": 0 }), &t.owner).await;
    assert_eq!(of_type(&r.lines(), "end")[0]["nodes"], 7_000, "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn a_stream_lifts_the_row_limit_only_for_graphs() {
    let t = T::new().await;
    t.state.datasources.test_settings.lock().unwrap().insert("datasources.max_rows".into(), json!(50));
    let source = t.source().await;
    let r = t.stream(&source, json!({ "documents": 200 }), &t.owner).await;
    let lines = r.lines();
    let result = of_type(&lines, "result");
    let docs = &result[0]["outcome"]["result"]["documents"];
    assert_eq!(docs["documents"].as_array().unwrap().len(), 50, "{}", r.text());
    assert!(docs.to_string().contains("documents.limit"), "{docs}");
    let graph = t.stream(&source, json!({ "nodes": 6_000, "edges": 0 }), &t.owner).await;
    assert_eq!(of_type(&graph.lines(), "end")[0]["nodes"], 6_000, "{}", graph.text());
    t.finish().await;
}

#[tokio::test]
async fn a_stream_lifts_a_pattern_limit_for_graphs() {
    let t = T::new().await;
    t.state.datasources.test_settings.lock().unwrap().insert("datasources.max_rows".into(), json!(50));
    let source = t.source().await;
    let query = json!({ "nodes": 6_000, "edges": 0, "pattern": true });
    // `POST /query` keeps a pattern at the row limit.
    let r = t.post("~/query", free(&source, query.clone()), &t.owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let nodes = r.json()["results"]["A"]["result"]["graph"]["nodes"].as_array().map_or(0, Vec::len);
    assert_eq!(nodes, 50, "{}", r.text());
    // A stream reads its matches up to the hold limits.
    let graph = t.stream(&source, query, &t.owner).await;
    assert_eq!(of_type(&graph.lines(), "end")[0]["nodes"], 6_000, "{}", graph.text());
    t.finish().await;
}

#[tokio::test]
async fn a_lifted_pattern_limit_still_keeps_the_sources_and_the_querys_limits() {
    let t = T::new().await;
    t.state.datasources.test_settings.lock().unwrap().insert("datasources.max_rows".into(), json!(50));
    let query = json!({ "nodes": 6_000, "edges": 0, "pattern": true });
    // The source's own `maxRows` caps the lifted limit.
    let capped = t.source_with(json!({ "maxRows": 700 })).await;
    let graph = t.stream(&capped, query.clone(), &t.owner).await;
    assert_eq!(of_type(&graph.lines(), "end")[0]["nodes"], 700, "{}", graph.text());
    // So does the query's own limit.
    let source = t.source().await;
    let mut body = free(&source, query.clone());
    body["queries"][0]["limit"] = json!(300);
    let graph = t.post("~/query/stream", body, &t.owner).await;
    assert_eq!(of_type(&graph.lines(), "end")[0]["nodes"], 300, "{}", graph.text());
    // A viewer's panel stream reads its stored pattern up to the lifted limit, within the
    // source's `maxRows`.
    let (_, viewer) = t.member("Vera", "viewer").await;
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [],
        "panels": [
            { "id": "g1", "type": "graph", "title": "Alle", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
              "targets": [{ "refId": "A", "datasourceId": source, "query": query.clone() }] },
            { "id": "g2", "type": "graph", "title": "Begrenzt", "grid": { "x": 0, "y": 8, "w": 12, "h": 8 },
              "targets": [{ "refId": "A", "datasourceId": capped, "query": query }] }
        ]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    let dashboard = created.json()["id"].as_str().unwrap().to_string();
    let body = json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW }, "cursors": {} });
    for (panel, nodes) in [("g1", 6_000), ("g2", 700)] {
        let r = t.post(&format!("~/dashboards/{dashboard}/panels/{panel}/query/stream"), body.clone(), &viewer).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        assert_eq!(of_type(&r.lines(), "end")[0]["nodes"], nodes, "{panel}: {}", r.text());
    }
    t.finish().await;
}

#[tokio::test]
async fn a_cancelled_panel_keeps_nothing_its_steps_did_not_see() {
    let t = T::new().await;
    let source = t.source().await;
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [],
        "panels": [{ "id": "g1", "type": "graph", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                     "targets": [{ "refId": "A", "datasourceId": source,
                                   "query": { "nodes": 100_000, "edges": 0, "pauseMs": 20, "every": 500 } }] }]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    let dashboard = created.json()["id"].as_str().unwrap().to_string();
    let body = json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW }, "cursors": {} });
    let req = t.request(
        Method::POST,
        &format!("~/dashboards/{dashboard}/panels/g1/query/stream"),
        Some(body),
        Some(&t.owner),
    );
    let res = t.app.clone().oneshot(req).await.unwrap();
    let mut body = res.into_body();
    let mut seen = Vec::new();
    while let Some(frame) = body.frame().await {
        seen.extend_from_slice(&frame.unwrap().into_data().unwrap_or_default());
        if of_type(&lines_of(&seen[..seen.iter().rposition(|b| *b == b'\n').map_or(0, |p| p + 1)]), "progress")
            .iter()
            .any(|p| p["nodes"].as_u64().unwrap_or(0) > 5_000)
        {
            break;
        }
    }
    drop(body);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(t.state.graph_results.usage().1, 0, "a panel's raw read is not held");
    t.finish().await;
}

#[tokio::test]
async fn a_public_result_goes_with_a_changed_dashboard() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let mut model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [],
        "panels": [{ "id": "g1", "type": "graph", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                     "targets": [{ "refId": "A", "datasourceId": source, "query": { "nodes": 6_000, "edges": 10 } }] }]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    let dashboard = created.json()["id"].as_str().unwrap().to_string();
    let link = t.post(&format!("~/dashboards/{dashboard}/public-links"), json!({}), &t.owner).await;
    let token = link.json()["token"].as_str().unwrap().to_string();
    let range = json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW } });
    let path = format!("/api/public/dashboards/{token}/panels/g1/query/stream");
    let id = result_id(&t.send(Method::POST, &path, Some(range), None).await.lines());
    let status = format!("/api/public/dashboards/{token}/graph/results/{id}");
    assert_eq!(t.send(Method::GET, &status, None, None).await.status, StatusCode::OK);

    // The panel now shows other nodes: its old result is no answer for it.
    let version = t.get(&format!("~/dashboards/{dashboard}"), &t.owner).await.json()["version"].as_i64().unwrap();
    model["panels"][0]["targets"][0]["query"]["nodes"] = json!(7_000);
    let saved = t
        .send(
            Method::PUT,
            &format!("~/dashboards/{dashboard}"),
            Some(json!({ "model": model, "version": version })),
            Some(&t.owner),
        )
        .await;
    assert!(saved.status.is_success(), "{}", saved.text());
    assert_eq!(t.send(Method::GET, &status, None, None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.state.graph_results.usage().1, 0, "released");
    t.finish().await;
}

// Tables, saved options and view state, and shared holds of held results.
#[path = "graph_panel_tests.rs"]
mod panel_tests;

#[tokio::test]
async fn held_results_group_by_communities_filter_and_export_on_the_server() {
    let t = T::new().await;
    let source = t.source().await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let (_, editor) = t.member("Emil", "editor").await;
    let id = result_id(&t.stream(&source, json!({ "nodes": 6_000, "edges": 3_000 }), &editor).await.lines());
    let path = |rest: &str| format!("~/graph/results/{id}{rest}");

    // Communities and components: worked out on the server (the test source has no library),
    // named by size, and the summary says where.
    let levels = json!({ "levels": [{ "by": "community" }] });
    let s = t.post(&path("/summary"), levels.clone(), &editor).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    let summary = s.json();
    assert_eq!(summary["places"][0]["ranIn"], "server");
    assert_eq!(summary["places"][0]["reason"], "algorithm.no_library");
    assert!(summary["groups"].as_array().unwrap().iter().any(|g| g["id"] == "g:c=1" && g["kind"] == "community"));
    let total: u64 = summary["groups"].as_array().unwrap().iter().map(|g| g["nodes"].as_u64().unwrap()).sum();
    assert_eq!(total, 6_000);
    let again = t.post(&path("/summary"), levels, &editor).await;
    assert_eq!(again.json()["groups"], summary["groups"], "kept with the result, the same groups again");
    let s = t.post(&path("/summary"), json!({ "levels": [{ "by": "component" }] }), &editor).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    // The fixture's edges i -> 7i+1 (i < 3,000) over 6,000 nodes make 3,000 components. The 12
    // largest are groups by size, "k=1" first; the other 2,988 share one collecting group of
    // 5,875 nodes, which comes last although it is the largest (board Graph087, frames 5 and 7).
    let components = s.json();
    let groups = components["groups"].as_array().unwrap();
    let sizes: Vec<u64> = groups.iter().map(|g| g["nodes"].as_u64().unwrap()).collect();
    assert_eq!(sizes, [11, 11, 11, 11, 11, 11, 10, 10, 10, 10, 10, 9, 5_875]);
    let kinds: Vec<&str> = groups.iter().map(|g| g["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds[..12], ["component"; 12]);
    assert_eq!(groups[0]["id"], "g:k=1");
    let other = &groups[12];
    assert_eq!((&other["kind"], &other["values"]), (&json!("other"), &json!(2_988)));
    let bad = t.post(&path("/summary"), json!({ "levels": [{ "by": "community", "label": "Kunde" }] }), &editor).await;
    assert!(bad.status.is_client_error(), "{}", bad.text());
    assert_eq!(bad.reason().0, "graph.level_invalid");

    // Filters and their numbers on the whole result.
    let catalog = t.post(&path("/distribution"), json!({}), &editor).await;
    assert_eq!(catalog.status, StatusCode::OK, "{}", catalog.text());
    assert!(catalog.json()["catalog"].as_array().unwrap().iter().any(|e| e["property"] == "land"));
    let land =
        t.post(&path("/distribution"), json!({ "target": { "kind": "node" }, "property": "land" }), &editor).await;
    assert_eq!(land.json()["values"].as_array().unwrap().len(), 3, "{}", land.text());
    let de = json!({ "mode": "dim", "filters": [{ "id": "f", "target": { "kind": "node" }, "property": "land",
                     "keepMissing": false, "condition": { "kind": "values", "values": ["DE"] } }] });
    let s = t.post(&path("/summary"), json!({ "filters": de }), &editor).await;
    let totals = &s.json()["totals"];
    assert_eq!((totals["matchedNodes"].clone(), totals["allNodes"].clone()), (json!(2_000), json!(6_000)));
    let opened = t
        .post(&path("/open"), json!({ "group": "g:Kunde", "maxNodes": 50, "partial": true, "filters": de }), &editor)
        .await;
    let end = of_type(&opened.lines(), "end")[0].clone();
    assert!(!end["fadedNodes"].as_array().unwrap().is_empty(), "{end}");
    // The organization's limits apply, not only the fixed ceilings: one value per list here.
    t.setting("org", "graph.max_filter_values", json!(1)).await;
    let two = json!({ "mode": "dim", "filters": [{ "id": "f", "target": { "kind": "node" }, "property": "land",
                      "keepMissing": false, "condition": { "kind": "values", "values": ["DE", "AT"] } }] });
    let r = t.post(&path("/summary"), json!({ "filters": two }), &editor).await;
    assert_eq!((r.status, r.reason().0.as_str()), (StatusCode::UNPROCESSABLE_ENTITY, "graph.filter_invalid"));
    assert_eq!(t.post(&path("/summary"), json!({ "filters": de }), &editor).await.status, StatusCode::OK);

    // Files: `data:export`, the whole result or what is drawn, groups as a table.
    let file = t.post(&path("/export"), json!({ "format": "graphml" }), &editor).await;
    assert_eq!(file.status, StatusCode::OK, "{}", file.text());
    assert!(file.text().contains("<graphml"));
    let drawn = t.post(&path("/export"), json!({ "format": "csvNodes", "nodes": ["n0", "n1"] }), &editor).await;
    assert_eq!(drawn.status, StatusCode::OK, "{}", drawn.text());
    assert_eq!(drawn.text().trim_end().lines().count(), 3, "a header and the two drawn nodes: {}", drawn.text());
    let body = json!({ "format": "csvGroups", "levels": [{ "by": "label" }], "language": "en" });
    let groups = t.post(&path("/export"), body, &editor).await;
    assert_eq!(groups.status, StatusCode::OK, "{}", groups.text());
    assert!(groups.text().contains("group,") && groups.text().contains("g:Kunde"), "{}", groups.text());
    let (exported,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM audit_events WHERE action = 'data.exported'")
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(exported, 3);

    // Someone else's result answers as unknown, also with `data:export`; without it, no file.
    let r = t.post(&path("/export"), json!({ "format": "graphml" }), &t.owner).await;
    assert_eq!((r.status, r.reason().0.as_str()), (StatusCode::NOT_FOUND, "graph.result_gone"));
    let r = t.post(&path("/distribution"), json!({}), &t.owner).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = t.post(&path("/export"), json!({ "format": "graphml" }), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.text());
    let r = t.post(&path("/export"), json!({ "format": "xlsx" }), &editor).await;
    assert!(r.status.is_client_error(), "only the formats of a graph and its groups: {}", r.text());
    let r = t.post(&path("/export"), json!({ "format": "csvNodes", "nodes": vec!["n0"; 50_001] }), &editor).await;
    assert!(r.status.is_client_error(), "{}", r.text());
    t.finish().await;
}

#[cfg(test)]
#[path = "graph_share_tests.rs"]
mod share;
