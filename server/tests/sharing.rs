//! Public links and snapshots through the real router and database (docs/api/sharing.md): the
//! happy paths per shape, every way a public token stops working (all answering alike), what a
//! visitor may and may not send, the snapshot size cap, expiry and revocation, and the cleanup.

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
use kalzit::dashboards::model::SCHEMA_VERSION;
use serde_json::{Value, json};
use tower::ServiceExt;

mod common;

const SETUP_CODE: &str = "test-setup-code-0123456789";
const T0: i64 = 1_800_000_000_000;
const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;

struct TestApp {
    app: Router,
    clock: Arc<ManualClock>,
    state: AppState,
    _dir: tempfile::TempDir,
    sources: tempfile::TempDir,
    owner: String,
    owner_id: String,
    org: String,
}

struct Reply {
    status: StatusCode,
    body: Value,
    headers: axum::http::HeaderMap,
}

/// Sends `req` to `app`.
async fn call(app: &Router, req: Request<Body>) -> Reply {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    Reply { status, body: serde_json::from_slice(&bytes).unwrap_or(Value::Null), headers }
}

impl Reply {
    fn reason(&self) -> &str {
        self.body["error"]["reason"].as_str().unwrap_or("")
    }

    fn ok(&self) -> &Value {
        assert!(self.status.is_success(), "{}: {}", self.status, self.body);
        &self.body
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
    let sources = common::private_tempdir();
    let mut t = TestApp {
        app,
        clock,
        state,
        _dir: dir,
        sources,
        owner: String::new(),
        owner_id: String::new(),
        org: String::new(),
    };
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
    t.owner_id = setup.body["id"].as_str().unwrap().to_string();
    t.owner = t.session_for(&t.owner_id).await;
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
        call(&self.app, req).await
    }

    /// A public route from another client address.
    async fn visit_from(&self, address: &str, path: &str) -> Reply {
        let peer: SocketAddr = format!("{address}:50000").parse().unwrap();
        let app = router(self.state.clone()).layer(MockConnectInfo(peer));
        let req = Request::builder()
            .method(Method::GET)
            .uri(format!("/api/public{path}"))
            .header(header::HOST, "kalzit.test")
            .body(Body::empty())
            .unwrap();
        call(&app, req).await
    }

    /// An organization route with an API token instead of a session.
    async fn post_with_token(&self, path: &str, body: Value, token: &str) -> Reply {
        self.with_token(Method::POST, path, body, token).await
    }

    async fn with_token(&self, method: Method, path: &str, body: Value, token: &str) -> Reply {
        let req = Request::builder()
            .method(method)
            .uri(self.path(path))
            .header(header::HOST, "kalzit.test")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        call(&self.app, req).await
    }

    async fn put(&self, path: &str, body: Value, cookie: &str) -> Reply {
        self.send(Method::PUT, &self.path(path), Some(body), Some(cookie)).await
    }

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

    async fn patch(&self, path: &str, body: Value, cookie: &str) -> Reply {
        self.send(Method::PATCH, &self.path(path), Some(body), Some(cookie)).await
    }

    /// `visit` of a GET path the caller builds.
    async fn visit_owned(&self, path: String) -> Reply {
        self.visit(&path, None).await
    }

    /// A public route, without a session.
    async fn visit(&self, path: &str, body: Option<Value>) -> Reply {
        let method = if body.is_some() { Method::POST } else { Method::GET };
        self.send(method, &format!("/api/public{path}"), body, None).await
    }

    async fn session_for(&self, user_id: &str) -> String {
        let cfg = &self.state.config.sessions;
        let token = kalzit::auth::session::create(&self.state.db, cfg, self.clock.now_ms(), user_id).await.unwrap();
        format!("kalzit_session={token}")
    }

    /// A new member with `role`: their id and session.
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
        let session = self.session_for(&id).await;
        (id, session)
    }

    async fn set_role(&self, user_id: &str, role: &str) {
        sqlx::query("UPDATE org_members SET role = $1 WHERE org_id = $2 AND user_id = $3")
            .bind(role)
            .bind(&self.org)
            .bind(user_id)
            .execute(&self.state.db)
            .await
            .unwrap();
    }

    async fn setting(&self, scope: &str, key: &str, value: Value) {
        let (list, path) = match scope {
            "server" => ("/admin/settings".to_string(), format!("/admin/settings/{key}")),
            _ => ("~/settings".to_string(), format!("~/settings/{key}")),
        };
        let current = self.get(&list, &self.owner).await;
        let version = current.body["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["key"] == key)
            .map(|s| s["version"].as_i64().unwrap())
            .unwrap_or_else(|| panic!("{key} in {}", current.body));
        let r = self.patch(&path, json!({ "value": value, "version": version }), &self.owner).await;
        assert_eq!(r.status, StatusCode::OK, "{key}: {}", r.body);
    }

    async fn allow(&self, key: &str) {
        let dir = self.sources.path().to_string_lossy().to_string();
        self.setting("server", key, json!([dir])).await;
    }

    /// A SQLite source with `orders (region TEXT, amount INTEGER)`: frames.
    async fn sql_source(&self) -> String {
        self.allow("datasources.sqlite_dirs").await;
        let path = self.sources.path().join("orders.db");
        let pool = sqlx::SqlitePool::connect(&kalzit::config::sqlite_url(&path)).await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE orders (region TEXT, amount INTEGER); \
             INSERT INTO orders VALUES ('Nord', 120), ('Süd', 80);",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool.close().await;
        let body =
            json!({ "name": "Bestellungen intern", "kind": "sqlite", "settings": { "path": path.to_string_lossy() } });
        self.post("~/datasources", body, &self.owner).await.ok()["id"].as_str().unwrap().to_string()
    }

    /// Writes to the SQLite source's file directly, as another program would.
    async fn change_orders(&self, sql: &str) {
        let path = self.sources.path().join("orders.db");
        let pool = sqlx::SqlitePool::connect(&kalzit::config::sqlite_url(&path)).await.unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string())).execute(&pool).await.unwrap();
        pool.close().await;
    }

    /// A JSON file source: documents.
    async fn json_source(&self) -> String {
        self.allow("datasources.file_dirs").await;
        let path = self.sources.path().join("tickets.json");
        std::fs::write(
            &path,
            r#"[{"id": 1, "title": "Drucker", "zeit": "2027-01-15T08:00:00Z"}, {"id": 2, "title": "VPN"}]"#,
        )
        .unwrap();
        let body = json!({ "name": "Tickets intern", "kind": "file", "settings": { "path": path.to_string_lossy() } });
        self.post("~/datasources", body, &self.owner).await.ok()["id"].as_str().unwrap().to_string()
    }

    async fn dashboard(&self, model: Value) -> String {
        self.post("~/dashboards", json!({ "folderId": null, "model": model }), &self.owner).await.ok()["id"]
            .as_str()
            .unwrap()
            .to_string()
    }

    /// A dashboard with a frame panel (`p1`), a documents panel (`p2`), a constant, a custom
    /// variable, an annotation and links: everything a visitor must not see.
    async fn shared_dashboard(&self) -> (String, String, String) {
        let sql = self.sql_source().await;
        let docs = self.json_source().await;
        let model = json!({
            "schemaVersion": SCHEMA_VERSION, "title": "Umsatz", "timeRange": { "from": "now-6h", "to": "now" },
            "variables": [
                { "name": "region", "type": "custom", "options": ["Nord", "Süd"], "current": { "value": "Nord" } },
                { "name": "geheim", "type": "constant", "current": "db-intern-01" }
            ],
            "annotations": [ { "id": "a", "name": "Wartungsfenster", "datasourceId": sql, "query": { "sql": "SELECT 1" } } ],
            "links": [ { "type": "url", "title": "Intranet", "url": "https://intranet.example/" } ],
            "panels": [
                { "id": "p1", "type": "table", "title": "Bestellungen", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                  "targets": [ { "refId": "A", "datasourceId": sql, "query": { "sql": "SELECT region, amount FROM orders ORDER BY region" } } ],
                  "links": [ { "title": "Details", "url": "/dashboards/anderes" } ] },
                { "id": "p2", "type": "documents", "title": "Tickets", "grid": { "x": 12, "y": 0, "w": 12, "h": 8 },
                  "targets": [ { "refId": "A", "datasourceId": docs, "query": {} } ] }
            ]
        });
        (self.dashboard(model).await, sql, docs)
    }

    async fn link(&self, dashboard: &str, body: Value, cookie: &str) -> Reply {
        self.post(&format!("~/dashboards/{dashboard}/public-links"), body, cookie).await
    }

    async fn link_status(&self, link_id: &str) -> (String, Value) {
        let list = self.get("~/public-links", &self.owner).await;
        let item = list.ok()["items"].as_array().unwrap().iter().find(|l| l["id"] == link_id).cloned().unwrap();
        (item["status"].as_str().unwrap().to_string(), item.get("suspendedReason").cloned().unwrap_or(Value::Null))
    }
}

fn range(from: i64, to: i64) -> Value {
    json!({ "timeRange": { "from": from, "to": to } })
}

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
    public_links_are_off_until_the_server_allows_them,
    public_links_serve_the_stored_queries_per_shape,
    every_link_that_does_not_work_answers_alike,
    visitors_choose_only_a_range_within_the_window,
    expiry_changes_and_revocation_are_final_and_audited,
    snapshots_freeze_results_in_their_shapes,
    snapshots_respect_rights_switches_and_size,
    ended_shares_are_deleted_after_30_days,
    guessing_costs_only_the_guesser,
    one_visitor_cannot_use_up_a_link,
    public_answers_are_neither_kept_nor_indexed,
    api_tokens_cannot_publish,
    saving_what_a_live_link_shows_needs_the_permission,
    visitors_get_only_what_the_panel_shows,
    restores_and_analyses_behind_live_links_need_the_permission,
    linked_templates_bind_their_inputs_on_dashboards_and_public_links,
    public_pages_are_not_indexed,
    a_flood_of_visitors_is_slowed_never_refused,
    lists_show_ended_links_without_checking_their_creator,
    a_busy_server_answer_is_never_reused,
    snapshots_are_capped_per_organization_and_person,
    visitors_run_in_query_slots_of_their_own,
    views_are_counted_in_memory_and_written_in_batches,
    a_page_of_more_panels_than_slots_waits_for_them,
    only_so_many_visitors_wait_for_a_slot,
    snapshot_titles_are_hidden_like_dashboard_titles,
    a_shared_all_reads_the_values_when_it_runs,
    a_shared_all_needs_query_rights_on_the_options_source,
    shares_hold_on_to_the_sources_their_values_pick,
    map_images_come_through_kalzit_only,
    map_sources_are_checked_and_failures_stay_contained,
    map_images_go_through_the_proxy_and_are_limited_per_viewer,
    map_images_stop_with_the_link,
    public_graphs_on_the_map_keep_only_coordinates,
}

/// A link or snapshot whose values pick another source of a data source variable than its default
/// holds on to that source: the creator's right to query it is checked when the share is made
/// and whenever it is served, and losing it suspends the share.
async fn shares_hold_on_to_the_sources_their_values_pick(t: TestApp) {
    let sql = t.sql_source().await;
    let path = t.sources.path().join("orders.db");
    let body =
        json!({ "name": "Bestellungen Staging", "kind": "sqlite", "settings": { "path": path.to_string_lossy() } });
    let other = t.post("~/datasources", body, &t.owner).await.ok()["id"].as_str().unwrap().to_string();
    let model = json!({
        "schemaVersion": SCHEMA_VERSION, "title": "Quellen", "timeRange": { "from": "now-6h", "to": "now" },
        "variables": [ { "name": "quelle", "type": "datasource", "datasourceKind": "sqlite", "current": sql },
                       { "name": "filter", "type": "adhoc", "datasourceId": sql,
                         "current": [ { "key": "region", "operator": "!=", "value": "Ostgeheim" } ] } ],
        "panels": [ { "id": "p1", "type": "table", "title": "Bestellungen", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                      "targets": [ { "refId": "A", "datasourceId": "$quelle",
                                     "query": { "sql": "SELECT region FROM orders WHERE $__filter" } } ] } ]
    });
    let dashboard = t.dashboard(model).await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let role = t
        .post(
            "~/roles",
            json!({ "name": "Teilen", "description": "", "permissions": ["dashboards:read", "dashboards:public"] }),
            &t.owner,
        )
        .await;
    let role_id = role.ok()["id"].as_str().unwrap().to_string();
    let (creator_id, creator) = t.member("Clara", &role_id).await;
    let grant = |source: &str| {
        json!({ "subjectType": "user", "subjectId": creator_id, "resourceType": "datasource",
                "resourceId": source, "level": "query" })
    };
    let g = t.post("~/grants", grant(&sql), &t.owner).await;
    assert!(g.status.is_success(), "{}", g.body);
    let picks = json!({ "variables": { "quelle": other } });

    // Picking a source the creator may not query is refused when the share is made.
    let r = t.link(&dashboard, picks.clone(), &creator).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let mut snapshot = json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true });
    snapshot["variables"] = picks["variables"].clone();
    let path = format!("~/dashboards/{dashboard}/snapshots");
    assert_eq!(t.post(&path, snapshot.clone(), &creator).await.status, StatusCode::FORBIDDEN);

    // With the right, both are made and hold on to the picked source.
    let g = t.post("~/grants", grant(&other), &t.owner).await;
    assert!(g.status.is_success(), "{}", g.body);
    let other_grant = g.ok()["id"].as_str().unwrap().to_string();
    let created = t.link(&dashboard, picks, &creator).await;
    let token = created.ok()["token"].as_str().unwrap().to_string();
    let link_id = created.body["link"]["id"].as_str().unwrap().to_string();
    let query = format!("/dashboards/{token}/panels/p1/query");
    assert_eq!(t.visit(&query, Some(range(T0 - HOUR, T0))).await.status, StatusCode::OK);
    // Visitors see neither the picked source's id nor the filters' keys and values: a data source
    // variable shows no value, ad hoc filters only how many there are.
    let page = t.visit(&format!("/dashboards/{token}"), None).await;
    assert_eq!(page.status, StatusCode::OK, "{}", page.body);
    let text = page.body.to_string();
    assert!(!text.contains(&other) && !text.contains(&sql), "{text}");
    assert!(!text.contains("Ostgeheim") && !text.contains("\"region\""), "{text}");
    let variables = page.body["dashboard"]["variables"].as_array().unwrap();
    assert_eq!(variables[1]["value"], 1, "{text}");
    let made = t.post(&path, snapshot, &creator).await;
    let snapshot_id = made.ok()["snapshot"]["id"].as_str().unwrap().to_string();
    let (kept,): (String,) = sqlx::query_as("SELECT datasource_ids FROM snapshots WHERE id = $1")
        .bind(&snapshot_id)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    let kept: Vec<String> = serde_json::from_str(&kept).unwrap();
    assert!(kept.contains(&other), "{kept:?}");

    // Losing the right on the picked source alone suspends both, though the default stays.
    let r = t.send(Method::DELETE, &t.path(&format!("~/grants/{other_grant}")), None, Some(&t.owner)).await;
    assert!(r.status.is_success(), "{}", r.body);
    assert_eq!(t.link_status(&link_id).await, ("suspended".to_string(), json!("creatorRights")));
    assert_eq!(t.visit(&query, Some(range(T0 - HOUR, T0))).await.status, StatusCode::NOT_FOUND);
    let snapshot = t.get(&format!("~/snapshots/{snapshot_id}"), &t.owner).await;
    assert_eq!(snapshot.ok()["snapshot"]["suspendedReason"], "creatorRights", "{}", snapshot.body);
}

async fn public_links_are_off_until_the_server_allows_them(t: TestApp) {
    let (dashboard, _, _) = t.shared_dashboard().await;
    let r = t.link(&dashboard, json!({}), &t.owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "sharing.public_off"), "{}", r.body);
    // Editors lack `dashboards:public`, whatever the switch says.
    let (_, editor) = t.member("Erika", "editor").await;
    // Every member reads the switches and limits in effect, for the Share dialog.
    let off = t.get("~/sharing", &editor).await;
    assert_eq!(
        off.ok(),
        &json!({ "serverPublic": false, "orgPublic": true, "maxExpiryDays": 365, "snapshotMaxBytes": 10 * 1024 * 1024 }),
    );
    // Members only: someone who left the organization, or has no session, learns nothing.
    let (gone_id, gone) = t.member("Gunnar", "viewer").await;
    assert_eq!(t.get("~/sharing", &gone).await.status, StatusCode::OK);
    sqlx::query("DELETE FROM org_members WHERE user_id = $1").bind(&gone_id).execute(&t.state.db).await.unwrap();
    let refused = t.get("~/sharing", &gone).await;
    assert!(
        matches!(refused.status, StatusCode::FORBIDDEN | StatusCode::NOT_FOUND),
        "{}: {}",
        refused.status,
        refused.body
    );
    assert!(refused.body.get("serverPublic").is_none(), "{}", refused.body);
    let anonymous = t.send(Method::GET, &t.path("~/sharing"), None, None).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED, "{}", anonymous.body);
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    assert_eq!(t.link(&dashboard, json!({}), &editor).await.status, StatusCode::FORBIDDEN);
    // An organization can only turn it off.
    t.setting("org", "sharing.org_public_enabled", json!(false)).await;
    assert_eq!(t.link(&dashboard, json!({}), &t.owner).await.reason(), "sharing.public_off");
    let org_off = t.get("~/sharing", &editor).await;
    assert_eq!((&org_off.ok()["serverPublic"], &org_off.body["orgPublic"]), (&json!(true), &json!(false)));
    t.setting("org", "sharing.org_public_enabled", json!(true)).await;
    assert_eq!(t.link(&dashboard, json!({}), &t.owner).await.status, StatusCode::CREATED);
}

async fn public_links_serve_the_stored_queries_per_shape(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, sql, docs) = t.shared_dashboard().await;
    let created = t.link(&dashboard, json!({}), &t.owner).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    let token = created.body["token"].as_str().unwrap().to_string();
    let link = &created.body["link"];
    assert_eq!(link["expiresAt"], T0 + 30 * DAY);
    assert_eq!(link["maxWindowMs"], 7 * DAY);
    assert_eq!(link["timeRange"], json!({ "from": "now-6h", "to": "now" }));
    assert_eq!(link["variables"], json!({ "region": "Nord" }));
    assert_eq!(link["status"], "active");
    // The token is kept only as its hash.
    let (stored,): (String,) =
        sqlx::query_as("SELECT token_hash FROM public_links").fetch_one(&t.state.db).await.unwrap();
    assert!(stored.len() == 64 && stored != token);
    assert!(token.len() >= 22, "at least 128 bits");

    let page = t.visit(&format!("/dashboards/{token}"), None).await;
    let text = page.ok().to_string();
    for leak in [
        &sql,
        &docs,
        "SELECT",
        "orders",
        "Bestellungen intern",
        "db-intern-01",
        "geheim",
        "Wartungsfenster",
        "intranet.example",
        "/dashboards/anderes",
        "datasourceId",
    ] {
        assert!(!text.contains(leak), "{leak} in {text}");
    }
    assert_eq!(page.body["dashboard"]["title"], "Umsatz");
    // The server's clock, which the window is counted from: the page works its ranges out from it.
    assert_eq!(page.body["now"], T0);
    assert_eq!(page.body["dashboard"]["variables"], json!([{ "name": "region", "type": "custom", "value": "Nord" }]));
    assert_eq!(page.body["dashboard"]["panels"][0]["targets"], json!([{ "refId": "A", "hide": false }]));

    let frame = t.visit(&format!("/dashboards/{token}/panels/p1/query"), Some(range(T0 - HOUR, T0))).await;
    let a = &frame.ok()["results"]["A"];
    assert_eq!(a["result"]["shape"], "frame", "{}", frame.body);
    assert_eq!(a["result"]["frame"]["fields"][1]["values"], json!(["120", "80"]), "{}", frame.body);
    assert!(a["result"]["frame"].get("meta").and_then(|m| m.get("executedQuery")).is_none(), "{}", frame.body);
    let documents = t.visit(&format!("/dashboards/{token}/panels/p2/query"), Some(range(T0 - HOUR, T0))).await;
    let d = &documents.ok()["results"]["A"]["result"];
    assert_eq!(d["shape"], "documents", "{}", documents.body);
    assert_eq!(d["documents"]["documents"][0]["title"], "Drucker", "{}", documents.body);
    assert!(d["documents"].get("executedQuery").is_none());

    // One page load counted (in memory, written in batches); nothing about the visitor kept.
    kalzit::sharing::flush_views(&t.state).await.unwrap();
    let (views, last): (i64, Option<i64>) =
        sqlx::query_as("SELECT views, last_viewed_at FROM public_links").fetch_one(&t.state.db).await.unwrap();
    assert_eq!((views, last), (1, Some(T0)));
    let (audited,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM audit_events WHERE action = 'public_link.created'")
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(audited, 1);
    let (with_token,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM audit_events WHERE summary LIKE $1")
        .bind(format!("%{token}%"))
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(with_token, 0);
}

async fn every_link_that_does_not_work_answers_alike(mut t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, sql, docs) = t.shared_dashboard().await;
    // The creator is an admin made for this test, so their rights can change.
    let (creator_id, mut creator) = t.member("Clara", "admin").await;
    let created = t.link(&dashboard, json!({}), &creator).await;
    let token = created.ok()["token"].as_str().unwrap().to_string();
    let link_id = created.body["link"]["id"].as_str().unwrap().to_string();
    let page = format!("/dashboards/{token}");
    let query = format!("/dashboards/{token}/panels/p1/query");
    async fn both(t: &TestApp, page: &str, query: &str) -> (Reply, Reply) {
        let a = t.visit(page, None).await;
        let b = t.visit(query, Some(range(T0 - HOUR, T0))).await;
        (a, b)
    }
    let (ok, ran) = both(&t, &page, &query).await;
    assert_eq!((ok.status, ran.status), (StatusCode::OK, StatusCode::OK), "{} {}", ok.body, ran.body);

    // Guessing: an unknown token of the right shape and a malformed one.
    let unknown = t.visit(&format!("/dashboards/{}", "A".repeat(43)), None).await;
    assert_eq!((unknown.status, unknown.reason()), (StatusCode::NOT_FOUND, "sharing.unavailable"));
    let neutral = unknown.body.clone();
    assert_eq!(t.visit("/dashboards/kurz", None).await.body, neutral);
    assert_eq!(
        t.visit(&format!("/dashboards/{}/panels/p1/query", "A".repeat(43)), Some(range(T0 - HOUR, T0))).await.body,
        neutral
    );
    assert_eq!(
        t.visit(&format!("/dashboards/{token}/panels/fehlt/query"), Some(range(T0 - HOUR, T0))).await.body,
        neutral
    );

    let expect_closed = |status: &'static str, reason: Value| (status.to_string(), reason);
    async fn closed(t: &TestApp, page: &str, query: &str, neutral: &Value) {
        let a = t.visit(page, None).await;
        let b = t.visit(query, Some(range(T0 - HOUR, T0))).await;
        assert_eq!((a.status, &a.body), (StatusCode::NOT_FOUND, neutral));
        assert_eq!((b.status, &b.body), (StatusCode::NOT_FOUND, neutral));
    }

    // Each cause suspends the link; undoing it brings the link back.
    t.setting("server", "sharing.public_enabled", json!(false)).await;
    closed(&t, &page, &query, &neutral).await;
    assert_eq!(t.link_status(&link_id).await, expect_closed("suspended", json!("sharingOff")));
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    assert_eq!(both(&t, &page, &query).await.0.status, StatusCode::OK);

    t.setting("org", "sharing.org_public_enabled", json!(false)).await;
    closed(&t, &page, &query, &neutral).await;
    assert_eq!(t.link_status(&link_id).await, expect_closed("suspended", json!("sharingOff")));
    t.setting("org", "sharing.org_public_enabled", json!(true)).await;
    assert_eq!(both(&t, &page, &query).await.0.status, StatusCode::OK);

    // Downgraded to editor: no `dashboards:public` any more.
    t.set_role(&creator_id, "editor").await;
    closed(&t, &page, &query, &neutral).await;
    assert_eq!(t.link_status(&link_id).await, expect_closed("suspended", json!("creatorRights")));
    t.set_role(&creator_id, "admin").await;
    assert_eq!(both(&t, &page, &query).await.0.status, StatusCode::OK);

    // A custom role with `dashboards:public` but without query rights on the source.
    let role = t
        .post(
            "~/roles",
            json!({ "name": "Teilen ohne Abfrage", "description": "",
                                 "permissions": ["dashboards:read", "dashboards:public"] }),
            &t.owner,
        )
        .await;
    let role_id = role.ok()["id"].as_str().unwrap().to_string();
    t.set_role(&creator_id, &role_id).await;
    closed(&t, &page, &query, &neutral).await;
    assert_eq!(t.link_status(&link_id).await, expect_closed("suspended", json!("creatorRights")));
    // Query grants on the sources alone bring it back: one is not enough.
    for (n, source) in [&sql, &docs].into_iter().enumerate() {
        if n == 1 {
            closed(&t, &page, &query, &neutral).await;
        }
        let grant = json!({ "subjectType": "user", "subjectId": creator_id, "resourceType": "datasource",
                            "resourceId": source, "level": "query" });
        let g = t.post("~/grants", grant, &t.owner).await;
        assert!(g.status.is_success(), "{}", g.body);
    }
    assert_eq!(both(&t, &page, &query).await.0.status, StatusCode::OK);
    t.set_role(&creator_id, "admin").await;

    // The dashboard in the trash.
    let trashed = t.send(Method::DELETE, &t.path(&format!("~/dashboards/{dashboard}")), None, Some(&t.owner)).await;
    assert!(trashed.status.is_success(), "{}", trashed.body);
    closed(&t, &page, &query, &neutral).await;
    assert_eq!(t.link_status(&link_id).await, expect_closed("suspended", json!("dashboardTrashed")));
    let restored = t.post(&format!("~/dashboards/{dashboard}/restore"), json!({}), &t.owner).await;
    assert!(restored.status.is_success(), "{}", restored.body);
    assert_eq!(both(&t, &page, &query).await.0.status, StatusCode::OK);

    // The creator leaves the organization.
    sqlx::query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2")
        .bind(&t.org)
        .bind(&creator_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    closed(&t, &page, &query, &neutral).await;
    assert_eq!(t.link_status(&link_id).await, expect_closed("suspended", json!("creatorRemoved")));
    sqlx::query("INSERT INTO org_members (org_id, user_id, role, created_at) VALUES ($1, $2, 'admin', 0)")
        .bind(&t.org)
        .bind(&creator_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert_eq!(both(&t, &page, &query).await.0.status, StatusCode::OK);

    // Expired: answers alike, and nothing brings it back.
    t.clock.advance_ms(30 * DAY);
    // Sessions end while the clock jumps a month ahead; fresh ones.
    let owner_id = t.owner_id.clone();
    t.owner = t.session_for(&owner_id).await;
    creator = t.session_for(&creator_id).await;
    closed(&t, &page, &query, &neutral).await;
    assert_eq!(t.link_status(&link_id).await, expect_closed("expired", Value::Null));

    // Revoked.
    let second = t.link(&dashboard, json!({}), &t.owner).await;
    let token2 = second.ok()["token"].as_str().unwrap().to_string();
    let id2 = second.body["link"]["id"].as_str().unwrap().to_string();
    let r = t.post(&format!("~/public-links/{id2}/revoke"), json!({}), &t.owner).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    closed(&t, &format!("/dashboards/{token2}"), &format!("/dashboards/{token2}/panels/p1/query"), &neutral).await;
    assert_eq!(t.link_status(&id2).await, expect_closed("revoked", Value::Null));

    // The creator's account deleted: the link stays, suspended.
    let third = t.link(&dashboard, json!({}), &creator).await;
    let token3 = third.ok()["token"].as_str().unwrap().to_string();
    let id3 = third.body["link"]["id"].as_str().unwrap().to_string();
    sqlx::query("DELETE FROM users WHERE id = $1").bind(&creator_id).execute(&t.state.db).await.unwrap();
    closed(&t, &format!("/dashboards/{token3}"), &format!("/dashboards/{token3}/panels/p1/query"), &neutral).await;
    assert_eq!(t.link_status(&id3).await, expect_closed("suspended", json!("creatorRemoved")));
}

async fn visitors_choose_only_a_range_within_the_window(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, sql, _) = t.shared_dashboard().await;
    let created = t.link(&dashboard, json!({ "maxWindowMs": DAY }), &t.owner).await;
    let token = created.ok()["token"].as_str().unwrap().to_string();
    let query = format!("/dashboards/{token}/panels/p1/query");
    assert_eq!(t.visit(&query, Some(range(T0 - DAY, T0))).await.status, StatusCode::OK);
    // The whole window as a page names it a moment before the request arrives, or from a browser
    // clock that is a little behind: the start has a minute of slack, like the end.
    assert_eq!(t.visit(&query, Some(range(T0 - DAY - 500, T0 - 500))).await.status, StatusCode::OK);
    assert_eq!(t.visit(&query, Some(range(T0 - DAY - 60_000, T0))).await.status, StatusCode::OK);
    // Older than the window and its slack, or wider than it, or in the future.
    for (from, to) in [(T0 - DAY - 60_001, T0), (T0 - 3 * DAY, T0 - 2 * DAY), (T0 - HOUR, T0 + HOUR)] {
        let r = t.visit(&query, Some(range(from, to))).await;
        assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "sharing.window_exceeded"), "{}", r.body);
    }
    // Variables, limits, cursors and refresh are not the visitor's to choose; free queries cannot
    // be sent at all.
    let time = json!({ "from": T0 - HOUR, "to": T0 });
    for body in [
        json!({ "timeRange": time, "variables": { "region": "Süd" } }),
        json!({ "timeRange": time, "variables": { "geheim": "anders" } }),
        json!({ "timeRange": time, "limit": 100000 }),
        json!({ "timeRange": time, "refresh": true }),
        json!({ "timeRange": time, "cursors": { "A": "x" } }),
        json!({ "timeRange": time, "queries": [ { "refId": "X", "datasourceId": sql, "query": { "sql": "SELECT 2" } } ] }),
    ] {
        let r = t.visit(&query, Some(body.clone())).await;
        assert_eq!(
            (r.status, r.reason()),
            (StatusCode::UNPROCESSABLE_ENTITY, "request.body_invalid"),
            "{body}: {}",
            r.body
        );
    }
    // The stored variable value is the one the panel ran with.
    let page = t.visit(&format!("/dashboards/{token}"), None).await;
    assert_eq!(page.body["dashboard"]["variables"][0]["value"], "Nord");
    // A link's window is at most the longest expiry, its variables must fit the dashboard.
    t.setting("server", "sharing.max_expiry_days", json!(10)).await;
    let r = t.link(&dashboard, json!({ "maxWindowMs": 11 * DAY }), &t.owner).await;
    assert_eq!(r.reason(), "sharing.window_invalid", "{}", r.body);
    let r = t.link(&dashboard, json!({ "variables": { "region": "West" } }), &t.owner).await;
    assert_eq!(r.reason(), "variables.not_an_option", "{}", r.body);
    let r = t.link(&dashboard, json!({ "variables": { "geheim": "x" } }), &t.owner).await;
    assert_eq!(r.reason(), "variables.constant", "{}", r.body);
    // The same answer is reused for a while, even when the source changed meanwhile.
    let first = t.visit(&query, Some(range(T0 - HOUR, T0))).await;
    assert_eq!(first.ok()["results"]["A"]["result"]["shape"], "frame", "{}", first.body);
    t.change_orders("DROP TABLE orders").await;
    let reused = t.visit(&query, Some(range(T0 - HOUR, T0))).await;
    assert_eq!(reused.body, first.body);
    assert!(t.state.sharing.shown_bytes() > 0);
    // Once that time is over (and the source's own query cache has let go of its answer too), the
    // same range runs again: a failing query shows only its code and a generic message.
    let cache_secs = i64::try_from(kalzit::datasources::cache::DEFAULT_TTL_SECS).unwrap();
    t.clock.advance_ms(kalzit::sharing::SHOWN_TTL_MS.max(cache_secs * 1000 + 1));
    let r = t.visit(&query, Some(range(T0 - HOUR, T0))).await;
    let error = &r.ok()["results"]["A"]["error"];
    assert_eq!(error["message"], "the query failed", "{}", r.body);
    assert!(error.get("reason").is_none() && error.get("params").is_none(), "{}", r.body);
    assert!(!r.body.to_string().contains("orders"), "{}", r.body);
}

async fn expiry_changes_and_revocation_are_final_and_audited(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    t.setting("server", "sharing.max_expiry_days", json!(60)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let r = t.link(&dashboard, json!({ "expiresAt": T0 + 61 * DAY }), &t.owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "sharing.expiry_invalid"));
    assert_eq!(t.link(&dashboard, json!({ "expiresAt": T0 }), &t.owner).await.reason(), "sharing.expiry_invalid");
    let (admin_id, mut admin) = t.member("Anna", "admin").await;
    let created = t.link(&dashboard, json!({ "expiresAt": T0 + 20 * DAY }), &admin).await;
    let id = created.ok()["link"]["id"].as_str().unwrap().to_string();

    // The longest expiry counts from today when changed: 60 days from day 10.
    t.clock.advance_ms(10 * DAY);
    // Sessions end while the clock jumps days ahead; a fresh one each time.
    admin = t.session_for(&admin_id).await;
    let beyond = t.patch(&format!("~/public-links/{id}"), json!({ "expiresAt": T0 + 70 * DAY + 1 }), &admin).await;
    assert_eq!((beyond.status, beyond.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "sharing.expiry_invalid"));
    let r = t.patch(&format!("~/public-links/{id}"), json!({ "expiresAt": T0 + 70 * DAY }), &admin).await;
    assert_eq!(r.ok()["expiresAt"], T0 + 70 * DAY);
    assert_eq!(r.body["status"], "active");
    // An expired one cannot be brought back.
    let short = t.link(&dashboard, json!({ "expiresAt": T0 + 11 * DAY }), &admin).await.ok()["link"]["id"].clone();
    t.clock.advance_ms(DAY);
    admin = t.session_for(&admin_id).await;
    let late = t
        .patch(&format!("~/public-links/{}", short.as_str().unwrap()), json!({ "expiresAt": T0 + 20 * DAY }), &admin)
        .await;
    assert_eq!((late.status, late.reason()), (StatusCode::CONFLICT, "sharing.expired"));

    // Someone else's link does not exist for a member; the creator and admins revoke.
    let (_, other_admin_session) = t.member("Otto", "admin").await;
    let (_, editor) = t.member("Erik", "editor").await;
    assert_eq!(t.post(&format!("~/public-links/{id}/revoke"), json!({}), &editor).await.status, StatusCode::NOT_FOUND);
    let listed = t.get("~/public-links", &editor).await;
    assert_eq!(listed.ok()["items"], json!([]));
    let r = t.post(&format!("~/public-links/{id}/revoke"), json!({}), &other_admin_session).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    // Final: no second revoke, no new expiry.
    let again = t.post(&format!("~/public-links/{id}/revoke"), json!({}), &admin).await;
    assert_eq!((again.status, again.reason()), (StatusCode::CONFLICT, "sharing.revoked"));
    let change = t.patch(&format!("~/public-links/{id}"), json!({ "expiresAt": T0 + 30 * DAY }), &admin).await;
    assert_eq!(change.reason(), "sharing.revoked");
    let mine = t.get("~/public-links?mine=true", &admin).await;
    let statuses: Vec<(&str, &str)> = mine.ok()["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| (l["status"].as_str().unwrap(), l["createdBy"].as_str().unwrap()))
        .collect();
    assert_eq!(statuses, [("expired", admin_id.as_str()), ("revoked", admin_id.as_str())]);

    let actions: Vec<(String,)> = sqlx::query_as(
        "SELECT action FROM audit_events WHERE resource_type = 'public_link' ORDER BY created_at, action",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    let actions: Vec<&str> = actions.iter().map(|(a,)| a.as_str()).collect();
    assert_eq!(
        actions,
        ["public_link.created", "public_link.created", "public_link.expiry_changed", "public_link.revoked"]
    );
}

async fn snapshots_freeze_results_in_their_shapes(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let (_, editor) = t.member("Erika", "editor").await;
    let body = json!({ "title": "Oktober", "timeRange": { "from": T0 - DAY, "to": T0 } });
    let created = t.post(&format!("~/dashboards/{dashboard}/snapshots"), body.clone(), &editor).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    assert!(created.body.get("token").is_none());
    let id = created.body["snapshot"]["id"].as_str().unwrap().to_string();
    assert_eq!(created.body["snapshot"]["public"], false);

    // The source changes; the snapshot does not.
    t.change_orders("UPDATE orders SET amount = 1").await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let seen = t.get(&format!("~/snapshots/{id}"), &viewer).await;
    let results = &seen.ok()["results"];
    assert_eq!(results["p1"]["results"]["A"]["result"]["shape"], "frame", "{}", seen.body);
    assert_eq!(results["p1"]["results"]["A"]["result"]["frame"]["fields"][1]["values"], json!(["120", "80"]));
    assert_eq!(results["p2"]["results"]["A"]["result"]["shape"], "documents");
    assert_eq!(results["p2"]["results"]["A"]["result"]["documents"]["documents"][1]["title"], "VPN");
    assert_eq!(seen.body["dashboard"]["title"], "Umsatz");
    assert!(!seen.body.to_string().contains("SELECT"));
    // Readers do not see the status; the creator does.
    assert!(seen.body["snapshot"].get("status").is_none(), "{}", seen.body);
    let listed = t.get(&format!("~/dashboards/{dashboard}/snapshots"), &viewer).await;
    assert_eq!(listed.ok()["items"].as_array().unwrap().len(), 1);
    let mine = t.get("~/snapshots", &editor).await;
    assert_eq!(mine.ok()["items"][0]["status"], "active");

    // A public snapshot is served by token and never runs a query.
    let public = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true }),
            &t.owner,
        )
        .await;
    assert_eq!(public.status, StatusCode::CREATED, "{}", public.body);
    let token = public.body["token"].as_str().unwrap().to_string();
    t.change_orders("DROP TABLE orders").await;
    let page = t.visit(&format!("/snapshots/{token}"), None).await;
    assert_eq!(page.ok()["results"]["p1"]["results"]["A"]["result"]["frame"]["fields"][1]["values"], json!(["1", "1"]));
    assert_eq!(page.body["timeRange"], json!({ "from": T0 - DAY, "to": T0 }));
    for leak in ["SELECT", "db-intern-01", "Bestellungen intern"] {
        assert!(!page.body.to_string().contains(leak), "{leak}");
    }
}

async fn snapshots_respect_rights_switches_and_size(t: TestApp) {
    let (dashboard, _, _) = t.shared_dashboard().await;
    let body = json!({ "timeRange": { "from": T0 - DAY, "to": T0 } });
    let path = format!("~/dashboards/{dashboard}/snapshots");
    // Internal snapshots need `dashboards:share`; viewers lack it.
    let (_, viewer) = t.member("Vera", "viewer").await;
    assert_eq!(t.post(&path, body.clone(), &viewer).await.status, StatusCode::FORBIDDEN);
    // Public ones need `dashboards:public` and the switch.
    let (_, editor) = t.member("Erika", "editor").await;
    let public = json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true });
    assert_eq!(t.post(&path, public.clone(), &editor).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.post(&path, public.clone(), &t.owner).await.reason(), "sharing.public_off");
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let created = t.post(&path, public.clone(), &t.owner).await;
    let token = created.ok()["token"].as_str().unwrap().to_string();
    let id = created.body["snapshot"]["id"].as_str().unwrap().to_string();
    assert_eq!(t.visit(&format!("/snapshots/{token}"), None).await.status, StatusCode::OK);
    let neutral = t.visit(&format!("/snapshots/{}", "B".repeat(43)), None).await;
    assert_eq!(neutral.reason(), "sharing.unavailable");
    t.setting("org", "sharing.org_public_enabled", json!(false)).await;
    assert_eq!(t.visit(&format!("/snapshots/{token}"), None).await.body, neutral.body);
    t.setting("org", "sharing.org_public_enabled", json!(true)).await;
    // Internal snapshots have no token to visit.
    let internal = t.post(&path, body.clone(), &editor).await;
    let internal_id = internal.ok()["snapshot"]["id"].as_str().unwrap().to_string();
    let (hash,): (Option<String>,) = sqlx::query_as("SELECT token_hash FROM snapshots WHERE id = $1")
        .bind(&internal_id)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert!(hash.is_none());
    // Revoking drops the frozen results at once and ends the public page.
    let r = t.post(&format!("~/snapshots/{id}/revoke"), json!({}), &t.owner).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert_eq!(t.visit(&format!("/snapshots/{token}"), None).await.body, neutral.body);
    let (results,): (String,) =
        sqlx::query_as("SELECT results FROM snapshots WHERE id = $1").bind(&id).fetch_one(&t.state.db).await.unwrap();
    assert_eq!(results, "{}");
    assert_eq!(t.get(&format!("~/snapshots/{id}"), &t.owner).await.status, StatusCode::NOT_FOUND);
    // Members who may read the dashboard but did not make a snapshot cannot revoke it.
    assert_eq!(
        t.post(&format!("~/snapshots/{internal_id}/revoke"), json!({}), &viewer).await.status,
        StatusCode::FORBIDDEN
    );

    // The size cap counts the dashboard and the answers together.
    t.change_orders(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) \
         INSERT INTO orders SELECT 'Region mit langem Namen ' || i, i FROM n",
    )
    .await;
    t.setting("server", "sharing.snapshot_max_bytes", json!(64 * 1024)).await;
    let r = t.post(&path, body, &editor).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "sharing.snapshot_too_large"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["max"], "65536");
}

async fn ended_shares_are_deleted_after_30_days(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let expiring = t.link(&dashboard, json!({ "expiresAt": T0 + DAY }), &t.owner).await.ok()["link"]["id"].clone();
    let revoked_link = t.link(&dashboard, json!({}), &t.owner).await;
    let revoked = revoked_link.ok()["link"]["id"].as_str().unwrap().to_string();
    let revoked_token = revoked_link.body["token"].as_str().unwrap().to_string();
    t.post(&format!("~/public-links/{revoked}/revoke"), json!({}), &t.owner).await;
    let kept = t.link(&dashboard, json!({ "expiresAt": T0 + 90 * DAY }), &t.owner).await.ok()["link"]["id"].clone();
    let snapshot = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "expiresAt": T0 + DAY }),
            &t.owner,
        )
        .await;
    assert!(snapshot.status.is_success(), "{}", snapshot.body);
    let purge = |at| kalzit::sharing::purge_ended(&t.state.db, at);
    // 30 days after expiry or revocation, not before.
    assert_eq!(purge(T0 + 30 * DAY).await.unwrap(), 1, "the revoked link");
    assert_eq!(purge(T0 + 31 * DAY).await.unwrap(), 2, "the expired link and snapshot");
    let ids: Vec<(String,)> = sqlx::query_as("SELECT id FROM public_links").fetch_all(&t.state.db).await.unwrap();
    assert_eq!(ids, [(kept.as_str().unwrap().to_string(),)]);
    assert_ne!(expiring, kept);
    // The two deleted links leave their token hashes behind, nothing else (the internal snapshot
    // had no token).
    async fn tombstones(t: &TestApp) -> i64 {
        let (n,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM share_tombstones").fetch_one(&t.state.db).await.unwrap();
        n
    }
    assert_eq!(tombstones(&t).await, 2);
    // A tombstoned token answers like any other that does not work, but never counts against the
    // address as a guess.
    let neutral = t.visit(&format!("/dashboards/{}", "Z".repeat(43)), None).await.body;
    for _ in 0..=kalzit::sharing::MAX_UNKNOWN_PER_ADDRESS {
        let r = t.visit(&format!("/dashboards/{revoked_token}"), None).await;
        assert_eq!((r.status, &r.body), (StatusCode::NOT_FOUND, &neutral));
    }
    // After 90 days those tombstones go too; the one left is the kept link's, deleted by the same
    // run since it has ended meanwhile.
    kalzit::sharing::purge_ended(&t.state.db, T0 + 31 * DAY + kalzit::sharing::KEEP_TOMBSTONES_MS).await.unwrap();
    assert_eq!(tombstones(&t).await, 1);
    let (left,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM public_links").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(left, 0);
}

async fn guessing_costs_only_the_guesser(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let token = t.link(&dashboard, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let page = format!("/dashboards/{token}");
    // Unknown and malformed tokens count against the address that sends them.
    for i in 0..kalzit::sharing::MAX_UNKNOWN_PER_ADDRESS {
        let fake = if i % 2 == 0 { format!("/dashboards/{}", "C".repeat(43)) } else { "/dashboards/kurz".to_string() };
        assert_eq!(t.visit(&fake, None).await.status, StatusCode::NOT_FOUND);
    }
    // Then that address is refused for every token, the real one too: no hint which is real.
    let fake = t.visit(&format!("/dashboards/{}", "D".repeat(43)), None).await;
    assert_eq!((fake.status, fake.reason()), (StatusCode::TOO_MANY_REQUESTS, "sharing.rate_limited"), "{}", fake.body);
    assert_eq!(t.visit(&page, None).await.status, StatusCode::TOO_MANY_REQUESTS);
    // Everyone else still reaches the link, however many fake tokens were sprayed.
    assert_eq!(t.visit_from("192.0.2.7", &page).await.status, StatusCode::OK);
    for i in 0..5 {
        let r = t.visit_from(&format!("198.51.100.{i}"), &format!("/dashboards/{}", "E".repeat(43))).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
    }
    assert_eq!(t.visit_from("192.0.2.8", &page).await.status, StatusCode::OK);
    // The window passes.
    t.clock.advance_ms(61_000);
    assert_eq!(t.visit(&page, None).await.status, StatusCode::OK);
}

async fn one_visitor_cannot_use_up_a_link(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let token = t.link(&dashboard, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let page = format!("/dashboards/{token}");
    for _ in 0..kalzit::sharing::MAX_PER_VISITOR {
        assert_eq!(t.visit(&page, None).await.status, StatusCode::OK);
    }
    let r = t.visit(&page, None).await;
    assert_eq!((r.status, r.reason()), (StatusCode::TOO_MANY_REQUESTS, "sharing.rate_limited"), "{}", r.body);
    assert_eq!(t.visit_from("192.0.2.9", &page).await.status, StatusCode::OK, "another visitor");
}

async fn public_answers_are_neither_kept_nor_indexed(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let token = t.link(&dashboard, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let snapshot = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true }),
            &t.owner,
        )
        .await;
    let snapshot_token = snapshot.ok()["token"].as_str().unwrap().to_string();
    let answers = [
        t.visit(&format!("/dashboards/{token}"), None).await,
        t.visit(&format!("/dashboards/{token}/panels/p1/query"), Some(range(T0 - HOUR, T0))).await,
        t.visit(&format!("/dashboards/{token}/panels/p1/query"), Some(json!({ "variables": {} }))).await,
        t.visit(&format!("/snapshots/{snapshot_token}"), None).await,
        t.visit(&format!("/dashboards/{}", "F".repeat(43)), None).await,
        t.visit(&format!("/snapshots/{}", "F".repeat(43)), None).await,
    ];
    for r in &answers {
        assert_eq!(r.headers.get(header::CACHE_CONTROL).unwrap(), "no-store", "{}: {}", r.status, r.body);
        assert_eq!(r.headers.get(header::REFERRER_POLICY).unwrap(), "no-referrer");
        assert_eq!(r.headers.get("x-robots-tag").unwrap(), "noindex");
    }
    assert_eq!(answers.iter().map(|r| r.status.as_u16()).collect::<Vec<_>>(), [200, 200, 422, 200, 404, 404]);
}

async fn api_tokens_cannot_publish(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let account = t.post("~/service-accounts", json!({ "name": "bot", "role": "admin" }), &t.owner).await;
    let account = account.ok()["id"].as_str().unwrap().to_string();
    let token = t.post(&format!("~/service-accounts/{account}/tokens"), json!({ "name": "ci" }), &t.owner).await;
    let token = token.ok()["token"].as_str().unwrap().to_string();
    let r = t.post_with_token(&format!("~/dashboards/{dashboard}/public-links"), json!({}), &token).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "token.not_for_this_route"), "{}", r.body);
    let path = format!("~/dashboards/{dashboard}/snapshots");
    let range = json!({ "from": T0 - DAY, "to": T0 });
    let r = t.post_with_token(&path, json!({ "timeRange": range, "public": true }), &token).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "token.not_for_this_route"), "{}", r.body);
    // Internal snapshots stay possible for automation.
    let r = t.post_with_token(&path, json!({ "timeRange": range }), &token).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let snapshot = r.body["snapshot"]["id"].as_str().unwrap().to_string();
    let (links,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM public_links").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(links, 0);
    // Keeping a link or snapshot longer, or switching sharing for the organization, is a
    // person's decision too.
    let link = t.link(&dashboard, json!({}), &t.owner).await.ok()["link"]["id"].as_str().unwrap().to_string();
    let later = json!({ "expiresAt": T0 + 40 * DAY });
    for path in [format!("~/public-links/{link}"), format!("~/snapshots/{snapshot}")] {
        let r = t.with_token(Method::PATCH, &path, later.clone(), &token).await;
        assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "token.not_for_this_route"), "{path}: {}", r.body);
    }
    let r = t
        .with_token(
            Method::PATCH,
            "~/settings/sharing.org_public_enabled",
            json!({ "value": false, "version": 0 }),
            &token,
        )
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "token.not_for_this_route"), "{}", r.body);
}

async fn saving_what_a_live_link_shows_needs_the_permission(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let sql = t.sql_source().await;
    let library = t
        .post("~/library-panels", json!({ "name": "Umsatz je Region", "model": {
            "schemaVersion": SCHEMA_VERSION, "type": "table", "title": "Umsatz je Region",
            "targets": [ { "refId": "A", "datasourceId": sql, "query": { "sql": "SELECT region, amount FROM orders" } } ] } }), &t.owner)
        .await;
    let library = library.ok()["id"].as_str().unwrap().to_string();
    let model = json!({
        "schemaVersion": SCHEMA_VERSION, "title": "Live", "timeRange": { "from": "now-6h", "to": "now" },
        "panels": [ { "id": "lp", "type": "table", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 }, "libraryPanelId": library } ]
    });
    let dashboard = t.dashboard(model.clone()).await;
    let (_, editor) = t.member("Erika", "editor").await;
    let mut renamed = model.clone();
    renamed["title"] = json!("Live, umbenannt");
    // Without a live link an editor saves as before.
    let saved = t.put(&format!("~/dashboards/{dashboard}"), json!({ "model": renamed, "version": 1 }), &editor).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    let link = t.link(&dashboard, json!({}), &t.owner).await;
    let link_id = link.ok()["link"]["id"].as_str().unwrap().to_string();
    let token = link.body["token"].as_str().unwrap().to_string();

    renamed["title"] = json!("Live, nochmal");
    let refused = t.put(&format!("~/dashboards/{dashboard}"), json!({ "model": renamed, "version": 2 }), &editor).await;
    assert_eq!(
        (refused.status, refused.reason()),
        (StatusCode::FORBIDDEN, "sharing.public_links_active"),
        "{}",
        refused.body
    );
    assert_eq!(refused.body["error"]["field"], "model");
    assert_eq!(refused.body["error"]["params"]["links"], "1");
    // The dashboard says so to the editor before they edit, and a panel saved from the view is
    // refused the same way; the owner, who may save, and a viewer are not told.
    let read = t.get(&format!("~/dashboards/{dashboard}"), &editor).await;
    assert_eq!(read.body["publicLinksBlockSave"], json!(true), "{}", read.body);
    assert!(t.get(&format!("~/dashboards/{dashboard}"), &t.owner).await.body.get("publicLinksBlockSave").is_none());
    let (_, viewer) = t.member("Vera", "viewer").await;
    assert!(t.get(&format!("~/dashboards/{dashboard}"), &viewer).await.body.get("publicLinksBlockSave").is_none());
    // The list says it per row, for the caller: the editor's row has it, the owner's does not.
    let in_list = |list: &Value| {
        list["items"].as_array().unwrap().iter().find(|d| d["id"] == dashboard.as_str()).unwrap().clone()
    };
    let listed = t.get("~/dashboards", &editor).await;
    assert_eq!(in_list(&listed.body)["publicLinksBlockSave"], json!(true), "{}", listed.body);
    assert!(in_list(&t.get("~/dashboards", &t.owner).await.body).get("publicLinksBlockSave").is_none());
    // Nor does it tell a reader which dashboards are shared publicly.
    let read_only = t.get("~/dashboards", &viewer).await;
    assert!(in_list(&read_only.body).get("publicLinksBlockSave").is_none(), "{}", read_only.body);
    let panel = json!({ "id": "lp", "type": "table", "title": "Neu", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                        "libraryPanelId": library });
    let refused =
        t.put(&format!("~/dashboards/{dashboard}/panels/lp"), json!({ "panel": panel, "version": 2 }), &editor).await;
    assert_eq!(
        (refused.reason(), refused.body["error"]["field"].as_str()),
        ("sharing.public_links_active", Some("panel"))
    );
    // The library panel the dashboard shows is guarded too.
    let lib_body = json!({ "version": 1, "name": "Umsatz je Region", "model": {
        "schemaVersion": SCHEMA_VERSION, "type": "table", "title": "Anders",
        "targets": [ { "refId": "A", "datasourceId": sql, "query": { "sql": "SELECT region, amount FROM orders" } } ] } });
    let refused = t.put(&format!("~/library-panels/{library}"), lib_body.clone(), &editor).await;
    assert_eq!(refused.reason(), "sharing.public_links_active", "{}", refused.body);
    // The link stays live; holders of `dashboards:public` save.
    assert_eq!(t.visit(&format!("/dashboards/{token}"), None).await.status, StatusCode::OK);
    let saved = t.put(&format!("~/dashboards/{dashboard}"), json!({ "model": renamed, "version": 2 }), &t.owner).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    // A revoked link no longer holds anyone back.
    t.post(&format!("~/public-links/{link_id}/revoke"), json!({}), &t.owner).await;
    renamed["title"] = json!("Live, frei");
    let saved = t.put(&format!("~/dashboards/{dashboard}"), json!({ "model": renamed, "version": 3 }), &editor).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    let saved = t.put(&format!("~/library-panels/{library}"), lib_body, &editor).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
}

async fn visitors_get_only_what_the_panel_shows(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let sql = t.sql_source().await;
    let model = json!({
        "schemaVersion": SCHEMA_VERSION, "title": "Gezeigt", "timeRange": { "from": "now-6h", "to": "now" },
        "panels": [ {
            "id": "p1", "type": "table", "title": "Umsatz", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
            "targets": [
                { "refId": "A", "datasourceId": sql, "query": { "sql": "SELECT region, amount FROM orders ORDER BY region" } },
                { "refId": "B", "datasourceId": sql, "query": { "sql": "SELECT 'geheim' AS kennwort" }, "hide": true }
            ],
            // The hidden query runs because a step reads it; its answer still stays on the server.
            "transformations": [ { "id": "s", "type": "calculate", "frame": "A", "name": "brutto", "expression": "amount * 2" },
                                 { "id": "t", "type": "calculate", "frame": "B", "name": "x", "expression": "1" } ]
        } ]
    });
    let dashboard = t.dashboard(model).await;
    let token = t.link(&dashboard, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let page = t.visit(&format!("/dashboards/{token}"), None).await;
    let panel = &page.ok()["dashboard"]["panels"][0];
    assert_eq!(panel["targets"], json!([{ "refId": "A", "hide": false }]), "{}", page.body);
    assert!(panel.get("transformations").is_none(), "{}", page.body);
    let r = t.visit(&format!("/dashboards/{token}/panels/p1/query"), Some(range(T0 - HOUR, T0))).await;
    let results = &r.ok()["results"];
    assert!(results.get("B").is_none(), "{}", r.body);
    assert!(!r.body.to_string().contains("geheim"), "{}", r.body);
    let fields = &results["A"]["result"]["frame"]["fields"];
    assert_eq!(fields[2]["name"], "brutto", "{}", r.body);
    assert_eq!(fields[2]["values"], json!([240.0, 160.0]), "{}", r.body);
    // A public snapshot holds the same.
    let snapshot = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true }),
            &t.owner,
        )
        .await;
    let snapshot_token = snapshot.ok()["token"].as_str().unwrap().to_string();
    let frozen = t.visit(&format!("/snapshots/{snapshot_token}"), None).await;
    assert!(!frozen.ok().to_string().contains("geheim"), "{}", frozen.body);
    assert_eq!(
        frozen.body["results"]["p1"]["results"]["A"]["result"]["frame"]["fields"][2]["values"],
        json!([240.0, 160.0])
    );
}

async fn restores_and_analyses_behind_live_links_need_the_permission(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let sql = t.sql_source().await;
    let analysis_model = |title: &str| {
        json!({ "schemaVersion": 1, "title": title, "timeRange": { "from": "now-7d", "to": "now" },
                "targets": [ { "refId": "A", "datasourceId": sql, "query": { "sql": "SELECT region, amount FROM orders" } } ],
                "steps": [], "visualization": { "type": "table", "options": {} } })
    };
    let analysis = t.post("~/analyses", json!({ "model": analysis_model("Umsatz") }), &t.owner).await;
    let analysis = analysis.ok()["id"].as_str().unwrap().to_string();
    let model = |title: &str| {
        json!({ "schemaVersion": SCHEMA_VERSION, "title": title, "timeRange": { "from": "now-6h", "to": "now" },
                "panels": [ { "id": "a1", "type": "table", "title": "Umsatz", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                              "analysisId": analysis } ] })
    };
    let dashboard = t.dashboard(model("Mit Auswertung")).await;
    // A second version of each, so there is one to go back to.
    let saved =
        t.put(&format!("~/dashboards/{dashboard}"), json!({ "model": model("Zweite"), "version": 1 }), &t.owner).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    let saved = t
        .put(&format!("~/analyses/{analysis}"), json!({ "model": analysis_model("Zweite"), "version": 1 }), &t.owner)
        .await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    let link = t.link(&dashboard, json!({}), &t.owner).await;
    let link_id = link.ok()["link"]["id"].as_str().unwrap().to_string();
    let (_, editor) = t.member("Erika", "editor").await;

    let refused = |r: &Reply, field: &str| {
        assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "sharing.public_links_active"), "{}", r.body);
        assert_eq!(r.body["error"]["field"], field, "{}", r.body);
    };
    let r = t
        .put(&format!("~/analyses/{analysis}"), json!({ "model": analysis_model("Dritte"), "version": 2 }), &editor)
        .await;
    refused(&r, "model");
    let r = t.post(&format!("~/analyses/{analysis}/versions/1/restore"), json!(null), &editor).await;
    refused(&r, "version");
    let r = t.post(&format!("~/dashboards/{dashboard}/versions/1/restore"), json!({}), &editor).await;
    refused(&r, "version");
    // The same with the permission, or once the link is revoked.
    let r = t.post(&format!("~/analyses/{analysis}/versions/1/restore"), json!(null), &t.owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    t.post(&format!("~/public-links/{link_id}/revoke"), json!({}), &t.owner).await;
    let r = t.post(&format!("~/dashboards/{dashboard}/versions/1/restore"), json!({}), &editor).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

/// A panel showing a search template ("Aus Suchvorlage"): one input from a dashboard variable,
/// one from a fixed value of the panel, which the template's own fixed value overrides, as does
/// it a value sent under the same name. Values are converted into the declared types and bound;
/// the same holds on a public link. An input the template does not have is refused at save.
async fn linked_templates_bind_their_inputs_on_dashboards_and_public_links(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let sql = t.sql_source().await;
    let template = json!({
        "schemaVersion": 1, "title": "Umsatz in $gebiet", "timeRange": null,
        "targets": [ { "refId": "A", "datasourceId": sql,
                       "query": { "sql": "SELECT region, amount FROM orders WHERE region = $gebiet AND amount >= $mindest" } } ],
        "steps": [], "visualization": { "type": "table", "options": {} },
        "parameters": [ { "name": "gebiet", "type": "string" },
                        { "name": "mindest", "type": "integer", "fixed": 100 },
                        { "name": "auswahl", "type": "stringList" } ]
    });
    let analysis = t.post("~/analyses", json!({ "model": template }), &t.owner).await;
    let analysis = analysis.ok()["id"].as_str().unwrap().to_string();
    let model = |inputs: Value, current: &str| {
        json!({ "schemaVersion": SCHEMA_VERSION, "title": "Vorlage im Panel", "timeRange": { "from": "now-6h", "to": "now" },
                "variables": [ { "name": "region", "type": "custom", "options": ["Nord", "Süd"], "current": current },
                               { "name": "mindest", "type": "textbox" } ],
                "panels": [ { "id": "p1", "type": "table", "title": "Umsatz", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                              "analysisId": analysis, "templateInputs": inputs } ] })
    };
    let inputs = json!({ "gebiet": { "variable": "region" }, "mindest": { "value": 0 } });
    // An input the template does not have, or a value that does not fit, is refused at save.
    for (bad, wanted) in [
        (json!({ "land": { "value": "Nord" } }), "has no input land"),
        (json!({ "gebiet": { "value": ["Nord", "Süd"] } }), "templateInputs.gebiet.value"),
        // A list no pattern takes holds what any variable may, as every run would refuse more.
        (
            json!({ "auswahl": { "value": (0..1001).map(|i| i.to_string()).collect::<Vec<_>>() } }),
            "templateInputs.auswahl.value",
        ),
    ] {
        let r =
            t.post("~/dashboards", json!({ "folderId": null, "model": model(bad.clone(), "Nord") }), &t.owner).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {}", r.body);
        assert!(r.body["error"]["message"].as_str().unwrap().contains(wanted), "{bad}: {}", r.body);
    }
    let dashboard = t.dashboard(model(inputs, "Nord")).await;
    let app = &t;
    let run = |variables: Value| {
        let path = format!("~/dashboards/{dashboard}/panels/p1/query");
        let body = json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "variables": variables });
        async move { app.post(&path, body, &app.owner).await }
    };
    let values = |r: &Reply| r.body["results"]["A"]["result"]["frame"]["fields"][1]["values"].clone();
    let r = run(json!({ "region": "Nord" })).await;
    assert_eq!(values(&r), json!(["120"]), "{}", r.body);
    // The template's fixed 100 wins over the panel's 0 and the dashboard's own "mindest".
    let r = run(json!({ "region": "Süd", "mindest": "0" })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(values(&r), json!([]), "{}", r.body);
    // The same binding on a public link, with the shared value of the variable.
    let link = t.link(&dashboard, json!({}), &t.owner).await;
    let token = link.ok()["token"].as_str().unwrap().to_string();
    let frame = t.visit(&format!("/dashboards/{token}/panels/p1/query"), Some(range(T0 - HOUR, T0))).await;
    assert_eq!(frame.ok()["results"]["A"]["result"]["frame"]["fields"][1]["values"], json!(["120"]), "{}", frame.body);
}

async fn public_pages_are_not_indexed(t: TestApp) {
    for path in [format!("/public/dashboards/{}", "A".repeat(43)), format!("/public/snapshots/{}", "B".repeat(43))] {
        let r = t.send(Method::GET, &path, None, None).await;
        assert_eq!(r.headers.get("x-robots-tag").map(|v| v.to_str().unwrap()), Some("noindex"), "{path}");
        assert_eq!(r.headers.get(header::REFERRER_POLICY).unwrap(), "no-referrer", "{path}");
    }
    // Other pages keep the server's referrer policy and are not marked.
    let r = t.send(Method::GET, "/dashboards", None, None).await;
    assert!(r.headers.get("x-robots-tag").is_none());
    assert_ne!(r.headers.get(header::REFERRER_POLICY).unwrap(), "no-referrer");
}

async fn a_flood_of_visitors_is_slowed_never_refused(t: TestApp) {
    let hash = "0".repeat(64);
    let info = |i: u32| kalzit::net::RequestInfo {
        client_ip: std::net::IpAddr::from([10, 0, (i / 250) as u8, (i % 250) as u8]),
        https: false,
        host: None,
    };
    let per_visitor = kalzit::sharing::MAX_PER_VISITOR;
    let addresses = kalzit::sharing::SOFT_MAX_PER_TOKEN.div_ceil(per_visitor);
    for i in 0..addresses {
        for _ in 0..per_visitor {
            t.state.sharing.admit_known(&t.state, &info(i), &hash).await.unwrap();
        }
    }
    // Past the soft cap a new visitor still gets in, after a wait.
    let started = std::time::Instant::now();
    t.state.sharing.admit_known(&t.state, &info(addresses), &hash).await.unwrap();
    assert!(started.elapsed() >= kalzit::sharing::TOKEN_THROTTLE, "{:?}", started.elapsed());
}

async fn lists_show_ended_links_without_checking_their_creator(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let revoked = t.link(&dashboard, json!({}), &t.owner).await.ok()["link"]["id"].as_str().unwrap().to_string();
    t.post(&format!("~/public-links/{revoked}/revoke"), json!({}), &t.owner).await;
    let active = t.link(&dashboard, json!({}), &t.owner).await.ok()["link"]["id"].as_str().unwrap().to_string();
    // With sharing off an open link is suspended; an ended one stays what it is.
    t.setting("server", "sharing.public_enabled", json!(false)).await;
    assert_eq!(t.link_status(&revoked).await, ("revoked".to_string(), Value::Null));
    assert_eq!(t.link_status(&active).await, ("suspended".to_string(), json!("sharingOff")));
}

async fn a_busy_server_answer_is_never_reused(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let sql = t.sql_source().await;
    let model = json!({
        "schemaVersion": SCHEMA_VERSION, "title": "Mit Schritt", "timeRange": { "from": "now-6h", "to": "now" },
        "panels": [ {
            "id": "p1", "type": "table", "title": "Umsatz", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
            "targets": [ { "refId": "A", "datasourceId": sql, "query": { "sql": "SELECT region, amount FROM orders" } } ],
            "transformations": [ { "id": "s", "type": "calculate", "frame": "A", "name": "brutto", "expression": "amount * 2" } ]
        } ]
    });
    let dashboard = t.dashboard(model).await;
    let token = t.link(&dashboard, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let query = format!("/dashboards/{token}/panels/p1/query");
    // Every step slot taken: the visitor gets the neutral error after a short wait.
    let slots = t.state.sharing.take_all_step_slots(std::time::Duration::from_millis(50));
    let busy = t.visit(&query, Some(range(T0 - HOUR, T0))).await;
    assert_eq!(busy.ok()["results"]["A"]["error"]["message"], "the query failed", "{}", busy.body);
    assert_eq!(t.state.sharing.shown_count(), 0, "an error is not kept");
    drop(slots);
    // The next visitor of the same range gets the real answer, not the error.
    let r = t.visit(&query, Some(range(T0 - HOUR, T0))).await;
    assert_eq!(r.ok()["results"]["A"]["result"]["frame"]["fields"][2]["name"], "brutto", "{}", r.body);
    assert_eq!(t.state.sharing.shown_count(), 1);
    assert!(t.state.sharing.shown_bytes() >= kalzit::sharing::SHOWN_ENTRY_OVERHEAD);
}

async fn snapshots_are_capped_per_organization_and_person(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let path = format!("~/dashboards/{dashboard}/snapshots");
    let body = json!({ "timeRange": { "from": T0 - DAY, "to": T0 } });
    // Without an expiry an internal snapshot stays a week, a public one 30 days.
    let internal = t.post(&path, body.clone(), &t.owner).await;
    assert_eq!(internal.ok()["snapshot"]["expiresAt"], T0 + 7 * DAY, "{}", internal.body);
    let public = t.post(&path, json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true }), &t.owner).await;
    assert_eq!(public.ok()["snapshot"]["expiresAt"], T0 + 30 * DAY, "{}", public.body);

    // The number of snapshots an organization keeps.
    t.setting("server", "sharing.snapshots_per_org", json!(2)).await;
    let full = t.post(&path, body.clone(), &t.owner).await;
    assert_eq!((full.status, full.reason()), (StatusCode::CONFLICT, "sharing.too_many_snapshots"), "{}", full.body);
    assert_eq!(full.body["error"]["params"]["max"], "2");
    // An expired one still holds its results until it is deleted, so it still counts; revoking
    // frees its place at once.
    let internal_id = internal.body["snapshot"]["id"].as_str().unwrap().to_string();
    sqlx::query("UPDATE snapshots SET expires_at = $1 WHERE id = $2")
        .bind(T0)
        .bind(&internal_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert_eq!(t.post(&path, body.clone(), &t.owner).await.reason(), "sharing.too_many_snapshots");
    let r = t.post(&format!("~/snapshots/{internal_id}/revoke"), json!({}), &t.owner).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    // Revoking drops what the snapshot stored, the dashboard as shared too, not only its place.
    let (model, results): (i64, i64) = sqlx::query_as(
        "SELECT CAST(LENGTH(model) AS BIGINT), CAST(LENGTH(results) AS BIGINT) FROM snapshots WHERE id = $1",
    )
    .bind(&internal_id)
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    assert_eq!((model, results), (2, 2));
    assert_eq!(t.get(&format!("~/snapshots/{internal_id}"), &t.owner).await.status, StatusCode::NOT_FOUND);
    let third = t.post(&path, body.clone(), &t.owner).await;
    assert_eq!(third.status, StatusCode::CREATED, "{}", third.body);

    // The bytes they take together.
    t.setting("server", "sharing.snapshots_per_org", json!(100)).await;
    t.setting("server", "sharing.snapshot_bytes_per_org", json!(1024 * 1024)).await;
    let third_id = third.body["snapshot"]["id"].as_str().unwrap().to_string();
    sqlx::query("UPDATE snapshots SET size_bytes = $1 WHERE id = $2")
        .bind(1024 * 1024 - 100)
        .bind(&third_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.post(&path, body.clone(), &t.owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "sharing.snapshot_storage_full"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["max"], (1024 * 1024).to_string());
    // Nothing was stored for the refused ones.
    let (stored,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM snapshots").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(stored, 3);
    t.setting("server", "sharing.snapshot_bytes_per_org", json!(1024 * 1024 * 1024)).await;

    // One person makes only so many a minute; someone else is not held up by it.
    let (_, editor) = t.member("Erika", "editor").await;
    for _ in 0..kalzit::sharing::MAX_SNAPSHOTS_PER_USER {
        let r = t.post(&path, body.clone(), &editor).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    }
    let r = t.post(&path, body.clone(), &editor).await;
    assert_eq!((r.status, r.reason()), (StatusCode::TOO_MANY_REQUESTS, "sharing.snapshot_rate_limited"), "{}", r.body);
    assert!(r.headers.get(header::RETRY_AFTER).is_some());
    assert_eq!(t.post(&path, body.clone(), &t.owner).await.status, StatusCode::CREATED);
    t.clock.advance_ms(61_000);
    assert_eq!(t.post(&path, body, &editor).await.status, StatusCode::CREATED);
}

async fn visitors_run_in_query_slots_of_their_own(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let token = t.link(&dashboard, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let query = format!("/dashboards/{token}/panels/p1/query");
    // The creator's own query slots all busy: visitors do not wait for them.
    let creator = t.state.datasources.take_all_user_slots(&t.owner_id);
    let started = std::time::Instant::now();
    let r = t.visit(&query, Some(range(T0 - HOUR, T0))).await;
    assert_eq!(r.ok()["results"]["A"]["result"]["shape"], "frame", "{}", r.body);
    assert!(started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
    drop(creator);

    // The organization's public slots all busy: a range that must run waits (shortened here) and
    // is then refused; an answer kept for the link is still served without waiting.
    let busy = t.state.sharing.take_all_public_runs(&t.org, std::time::Duration::from_millis(50));
    let r = t.visit(&query, Some(range(T0 - 2 * HOUR, T0))).await;
    assert_eq!((r.status, r.reason()), (StatusCode::TOO_MANY_REQUESTS, "sharing.busy"), "{}", r.body);
    assert!(r.headers.get(header::RETRY_AFTER).is_some());
    assert_eq!(r.headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
    let kept = t.visit(&query, Some(range(T0 - HOUR, T0))).await;
    assert_eq!(kept.status, StatusCode::OK, "{}", kept.body);
    drop(busy);
    assert_eq!(t.visit(&query, Some(range(T0 - 2 * HOUR, T0))).await.status, StatusCode::OK);

    // A link's visitors run only so many distinct ranges a minute; ranges run already pass.
    let mut ran = 2;
    let mut minute = 3;
    while ran < kalzit::sharing::MAX_RANGES_PER_LINK {
        let r = t.visit(&query, Some(range(T0 - minute * 60_000, T0))).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        ran += 1;
        minute += 1;
    }
    let r = t.visit(&query, Some(range(T0 - minute * 60_000, T0))).await;
    assert_eq!((r.status, r.reason()), (StatusCode::TOO_MANY_REQUESTS, "sharing.rate_limited"), "{}", r.body);
    // The same range on another panel was run in this minute: it passes.
    let docs = t.visit(&format!("/dashboards/{token}/panels/p2/query"), Some(range(T0 - HOUR, T0))).await;
    assert_eq!(docs.status, StatusCode::OK, "{}", docs.body);
    // The next minute it runs.
    t.clock.advance_ms(61_000);
    let r = t.visit(&query, Some(range(T0 - minute * 60_000, T0))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
}

async fn views_are_counted_in_memory_and_written_in_batches(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let created = t.link(&dashboard, json!({}), &t.owner).await;
    let token = created.ok()["token"].as_str().unwrap().to_string();
    let link_id = created.body["link"]["id"].as_str().unwrap().to_string();
    let snapshot = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true }),
            &t.owner,
        )
        .await;
    let snapshot_token = snapshot.ok()["token"].as_str().unwrap().to_string();
    let snapshot_id = snapshot.body["snapshot"]["id"].as_str().unwrap().to_string();
    async fn stored(t: &TestApp, table: &str, id: &str) -> (i64, Option<i64>) {
        sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT views, last_viewed_at FROM {table} WHERE id = $1")))
            .bind(id)
            .fetch_one(&t.state.db)
            .await
            .unwrap()
    }
    for _ in 0..3 {
        assert_eq!(t.visit(&format!("/dashboards/{token}"), None).await.status, StatusCode::OK);
    }
    t.clock.advance_ms(5_000);
    assert_eq!(t.visit(&format!("/snapshots/{snapshot_token}"), None).await.status, StatusCode::OK);
    assert_eq!(t.get(&format!("~/snapshots/{snapshot_id}"), &t.owner).await.status, StatusCode::OK);
    // A page load writes nothing itself.
    assert_eq!(stored(&t, "public_links", &link_id).await, (0, None));
    assert_eq!(stored(&t, "snapshots", &snapshot_id).await, (0, None));
    assert_eq!(t.state.sharing.pending_views(), 5);
    // One batch writes them all, with the latest load.
    assert_eq!(kalzit::sharing::flush_views(&t.state).await.unwrap(), 2);
    assert_eq!(stored(&t, "public_links", &link_id).await, (3, Some(T0)));
    assert_eq!(stored(&t, "snapshots", &snapshot_id).await, (2, Some(T0 + 5_000)));
    assert_eq!(t.state.sharing.pending_views(), 0);
    assert_eq!(kalzit::sharing::flush_views(&t.state).await.unwrap(), 0);
    // A list shows the loads counted so far: it writes them first.
    t.visit(&format!("/dashboards/{token}"), None).await;
    let listed = t.get("~/public-links", &t.owner).await;
    let item = listed.ok()["items"].as_array().unwrap().iter().find(|l| l["id"] == link_id.as_str()).cloned().unwrap();
    assert_eq!(item["views"], 4);
}

async fn snapshot_titles_are_hidden_like_dashboard_titles(t: TestApp) {
    let (dashboard, _, _) = t.shared_dashboard().await;
    let (erika_id, erika) = t.member("Erika", "editor").await;
    let path = format!("~/dashboards/{dashboard}/snapshots");
    // Without a title the snapshot takes the dashboard's.
    let created = t.post(&path, json!({ "timeRange": { "from": T0 - DAY, "to": T0 } }), &erika).await;
    assert_eq!(created.ok()["snapshot"]["title"], "Umsatz");
    let mine = t.get("~/snapshots", &erika).await;
    assert_eq!(mine.ok()["items"][0]["title"], "Umsatz");
    assert_eq!(mine.body["items"][0]["dashboardTitle"], "Umsatz");
    // Erika may no longer read the dashboard: her list names neither the dashboard nor the
    // snapshot, whose title would give the dashboard's away.
    let role = t
        .post("~/roles", json!({ "name": "Ohne Lesen", "description": "", "permissions": ["alerts:read"] }), &t.owner)
        .await;
    t.set_role(&erika_id, role.ok()["id"].as_str().unwrap()).await;
    let hidden = t.get("~/snapshots", &erika).await;
    let item = &hidden.ok()["items"][0];
    assert!(item.get("dashboardTitle").is_none(), "{item}");
    assert!(item.get("title").is_none(), "{item}");
    assert!(!hidden.body.to_string().contains("Umsatz"), "{}", hidden.body);
    // Who may read the dashboard still sees both.
    let all = t.get("~/snapshots", &t.owner).await;
    assert_eq!(all.ok()["items"][0]["title"], "Umsatz");
}

async fn a_page_of_more_panels_than_slots_waits_for_them(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (dashboard, _, _) = t.shared_dashboard().await;
    let token = t.link(&dashboard, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let query = format!("/dashboards/{token}/panels/p1/query");
    // A page asks for all its panels at once, more than the organization has slots for, while
    // every slot is busy for a moment: they wait for a slot instead of being refused.
    let busy = t.state.sharing.take_all_public_runs(&t.org, kalzit::sharing::PUBLIC_SLOT_WAIT);
    let panels = 3 * kalzit::sharing::PUBLIC_RUNS_PER_ORG;
    let asks =
        (1..=panels).map(|minute| t.visit(&query, Some(range(T0 - i64::try_from(minute).unwrap() * 60_000, T0))));
    let release = async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        drop(busy);
    };
    let (answers, ()) = tokio::join!(futures_util::future::join_all(asks), release);
    for r in &answers {
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        assert_eq!(r.body["results"]["A"]["result"]["shape"], "frame", "{}", r.body);
    }
}

async fn only_so_many_visitors_wait_for_a_slot(t: TestApp) {
    use kalzit::sharing::MAX_PUBLIC_WAITERS_PER_ORG;
    // Every slot busy for a while: the first waiters queue, one more is refused at once instead
    // of waiting behind them.
    let busy = t.state.sharing.take_all_public_runs(&t.org, std::time::Duration::from_secs(5));
    let waiters = (0..MAX_PUBLIC_WAITERS_PER_ORG).map(|_| async {
        // Each gives its slot back at once, so the others get theirs.
        t.state.sharing.public_run(&t.org).await.map(drop)
    });
    let one_more = async {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        let started = std::time::Instant::now();
        let refused = t.state.sharing.public_run(&t.org).await.map(drop).unwrap_err();
        assert!(started.elapsed() < std::time::Duration::from_secs(1), "{:?}", started.elapsed());
        drop(busy);
        refused
    };
    let (waited, refused) = tokio::join!(futures_util::future::join_all(waiters), one_more);
    assert_eq!(refused.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(refused.reason.as_ref().map(|r| r.code.as_str()), Some("sharing.busy"));
    for w in waited {
        assert!(w.is_ok(), "a waiter got a slot once they were free");
    }
    // With the queue empty again a request gets its slot.
    drop(t.state.sharing.public_run(&t.org).await.unwrap());
}

/// A query variable at "All" without a custom value, shared without values: the link keeps the
/// marker and every run reads the variable's options anew as the creator, with its order, so the
/// list is never frozen at creation. A failing options query is an error, never an empty list.
async fn a_shared_all_reads_the_values_when_it_runs(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let sql = t.sql_source().await;
    let panel = |id: &str, query: &str| {
        json!({ "id": id, "type": "table", "title": id, "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "targets": [ { "refId": "A", "datasourceId": sql, "query": { "sql": query } } ] })
    };
    let model = json!({
        "schemaVersion": SCHEMA_VERSION, "title": "Alle", "timeRange": { "from": "now-6h", "to": "now" },
        "variables": [
            { "name": "region", "type": "query", "datasourceId": sql, "query": { "sql": "SELECT region FROM orders" },
              "multi": true, "includeAll": true, "current": "$__all", "sort": "alphabeticalDesc" },
            { "name": "kaputt", "type": "query", "datasourceId": sql, "query": { "sql": "SELECT region FROM fehlt" },
              "multi": true, "includeAll": true, "current": "$__all" }
        ],
        "panels": [
            panel("p1", "SELECT region, amount FROM orders WHERE region IN ($region) ORDER BY region"),
            panel("p2", "SELECT COUNT(*) AS n FROM orders WHERE region IN ($kaputt)")
        ]
    });
    let dashboard = t.dashboard(model).await;

    let created = t.link(&dashboard, json!({}), &t.owner).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    assert_eq!(created.body["link"]["variables"], json!({ "region": "$__all", "kaputt": "$__all" }));
    let token = created.body["token"].as_str().unwrap().to_string();
    let rows = |r: &Reply| r.ok()["results"]["A"]["result"]["frame"]["fields"][1]["values"].clone();
    let first = t.visit(&format!("/dashboards/{token}/panels/p1/query"), Some(range(T0 - HOUR, T0))).await;
    assert_eq!(rows(&first), json!(["120", "80"]), "{}", first.body);

    // A new value appears in the source: the next run reads it, the link did not freeze the list.
    t.change_orders("INSERT INTO orders VALUES ('West', 5)").await;
    let later = t.visit(&format!("/dashboards/{token}/panels/p1/query"), Some(range(T0 - 2 * HOUR, T0))).await;
    assert_eq!(rows(&later), json!(["120", "80", "5"]), "{}", later.body);

    // The options query of the other variable fails: no answer with an empty list.
    // Visitors get the one neutral answer: not the variable, not the source's error.
    let broken = t.visit(&format!("/dashboards/{token}/panels/p2/query"), Some(range(T0 - HOUR, T0))).await;
    assert_eq!((broken.status, broken.reason()), (StatusCode::NOT_FOUND, "sharing.unavailable"), "{}", broken.body);
    for leak in ["kaputt", "fehlt", "no such table", "detail", "all_options_failed"] {
        assert!(!broken.body.to_string().contains(leak), "{leak} in {}", broken.body);
    }

    // Signed in, the panel route fills in a sent "All" the same way and names the variable when
    // its options fail.
    let path = format!("~/dashboards/{dashboard}/panels/p2/query");
    let body = json!({ "timeRange": { "from": T0 - HOUR, "to": T0 }, "variables": { "kaputt": "$__all" } });
    let failed = t.post(&path, body, &t.owner).await;
    assert_eq!(failed.reason(), "variables.all_options_failed", "{}", failed.body);
    assert_eq!(failed.body["error"]["params"]["name"], "kaputt");
    let path = format!("~/dashboards/{dashboard}/panels/p1/query");
    // Another range: the query cache keeps the answers of the first visit for a while, as for
    // the dashboard itself.
    let body = json!({ "timeRange": { "from": T0 - 3 * HOUR, "to": T0 }, "variables": { "region": ["$__all"] } });
    assert_eq!(rows(&t.post(&path, body, &t.owner).await), json!(["120", "80", "5"]));

    // The preview of an unsaved variable: "All" of another one needs the saved dashboard.
    let variable = json!({ "name": "menge", "type": "query", "datasourceId": sql,
                            "query": { "sql": "SELECT amount FROM orders WHERE region IN ($region)" } });
    let preview = |extra: Value| {
        let mut body = json!({ "variable": variable, "timeRange": { "from": T0 - 4 * HOUR, "to": T0 },
                               "variables": { "region": "$__all" } });
        body.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        body
    };
    let unresolved = t.post("~/query/variable-options", preview(json!({})), &t.owner).await;
    assert_eq!(unresolved.reason(), "variables.all_unresolved", "{}", unresolved.body);
    let filled = t.post("~/query/variable-options", preview(json!({ "dashboardId": dashboard })), &t.owner).await;
    assert_eq!(filled.ok()["options"].as_array().unwrap().len(), 3, "{}", filled.body);
}

/// The options query of a shared "All" is one of the link's sources: its creator must be able to
/// query it, at creation and on every run; losing that suspends the link before anything runs.
async fn a_shared_all_needs_query_rights_on_the_options_source(t: TestApp) {
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let orders = t.sql_source().await;
    let path = t.sources.path().join("regionen.db");
    let pool = sqlx::SqlitePool::connect(&kalzit::config::sqlite_url(&path)).await.unwrap();
    sqlx::raw_sql("CREATE TABLE regionen (region TEXT); INSERT INTO regionen VALUES ('Nord'), ('Süd');")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    let body = json!({ "name": "Regionen", "kind": "sqlite", "settings": { "path": path.to_string_lossy() } });
    let regions = t.post("~/datasources", body, &t.owner).await.ok()["id"].as_str().unwrap().to_string();
    let dashboard = t
        .dashboard(json!({
            "schemaVersion": SCHEMA_VERSION, "title": "Regionen", "timeRange": { "from": "now-6h", "to": "now" },
            "variables": [
                { "name": "region", "type": "query", "datasourceId": regions,
                  "query": { "sql": "SELECT region FROM regionen" }, "multi": true, "includeAll": true,
                  "current": "$__all" }
            ],
            "panels": [
                { "id": "p1", "type": "table", "title": "Bestellungen", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                  "targets": [ { "refId": "A", "datasourceId": orders,
                                 "query": { "sql": "SELECT region, amount FROM orders WHERE region IN ($region) ORDER BY region" } } ] }
            ]
        }))
        .await;
    // A creator who may share and read, with query rights only through grants.
    let (creator_id, creator) = t.member("Clara", "viewer").await;
    let role = t
        .post(
            "~/roles",
            json!({ "name": "Teilen mit Grants", "description": "", "permissions": ["dashboards:read", "dashboards:public"] }),
            &t.owner,
        )
        .await;
    t.set_role(&creator_id, role.ok()["id"].as_str().unwrap()).await;
    let grant = |source: &str| {
        json!({ "subjectType": "user", "subjectId": creator_id, "resourceType": "datasource",
                "resourceId": source, "level": "query" })
    };
    t.post("~/grants", grant(&orders), &t.owner).await.ok();
    // Query on the panel's source alone is not enough for the link.
    let refused = t.link(&dashboard, json!({}), &creator).await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN, "{}", refused.body);
    let options_grant = t.post("~/grants", grant(&regions), &t.owner).await.ok()["id"].as_str().unwrap().to_string();
    let created = t.link(&dashboard, json!({}), &creator).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    let token = created.body["token"].as_str().unwrap().to_string();
    let link_id = created.body["link"]["id"].as_str().unwrap().to_string();
    let query = format!("/dashboards/{token}/panels/p1/query");
    let ran = t.visit(&query, Some(range(T0 - HOUR, T0))).await;
    assert_eq!(ran.ok()["results"]["A"]["result"]["frame"]["fields"][1]["values"], json!(["120", "80"]));

    // The grant on the options source goes: the link is suspended and nothing runs.
    let gone = t.send(Method::DELETE, &t.path(&format!("~/grants/{options_grant}")), None, Some(&t.owner)).await;
    assert!(gone.status.is_success(), "{}", gone.body);
    let (status, reason) = t.link_status(&link_id).await;
    assert_eq!((status.as_str(), reason), ("suspended", json!("creatorRights")));
    let closed = t.visit(&query, Some(range(T0 - 2 * HOUR, T0))).await;
    assert_eq!((closed.status, closed.reason()), (StatusCode::NOT_FOUND, "sharing.unavailable"), "{}", closed.body);
}

/// The smallest PNG a map service could answer: the signature and an empty header chunk.
const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];

/// A map service on this machine. Images at `/{z}/{x}/{y}.png` (counted in `hits`); every
/// request is logged as `host uri` (a proxy sees the whole address). Below `/denied` it answers
/// 403, `/redirect` 302 to an image, `/html` a web page, `/big` an image of 3 MiB; below `/sparse`
/// it has no image of column 1 (404), below `/flaky` it fails for column 2 (500).
struct Tiles {
    port: u16,
    hits: Arc<std::sync::atomic::AtomicUsize>,
    log: Arc<std::sync::Mutex<Vec<String>>>,
    task: tokio::task::JoinHandle<()>,
}

async fn start_tiles() -> Tiles {
    use axum::response::IntoResponse;
    let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let log = Arc::new(std::sync::Mutex::new(Vec::new()));
    let (counted, logged) = (hits.clone(), log.clone());
    let app = Router::new().fallback(move |req: Request<Body>| {
        let (counted, logged) = (counted.clone(), logged.clone());
        async move {
            let host = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or_default().to_string();
            let path = req.uri().path().to_string();
            logged.lock().unwrap().push(format!("{host} {}", req.uri()));
            let column = path.split('/').rev().nth(1).unwrap_or_default().to_string();
            if path.starts_with("/denied") {
                return StatusCode::FORBIDDEN.into_response();
            }
            if path.starts_with("/redirect") {
                return (StatusCode::FOUND, [(header::LOCATION, "/0/0/0.png")]).into_response();
            }
            if path.starts_with("/html") {
                return ([(header::CONTENT_TYPE, "image/png")], "<html><body>Anmelden</body></html>").into_response();
            }
            if path.starts_with("/big") {
                let mut big = PNG.to_vec();
                big.resize(3 * 1024 * 1024, 0);
                return ([(header::CONTENT_TYPE, "image/png")], big).into_response();
            }
            if path.starts_with("/sparse") && column == "1" {
                return StatusCode::NOT_FOUND.into_response();
            }
            if path.starts_with("/flaky") && column == "2" {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
            counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            ([(header::CONTENT_TYPE, "image/png")], PNG).into_response()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    Tiles { port, hits, log, task }
}

fn map_fields(url: &str) -> Value {
    json!({ "urlTemplate": url, "attribution": "© Beispiel-Kartendienst", "maxZoom": 5,
            "cacheMaxMb": 16, "cacheTtlDays": 1 })
}

/// A dashboard with one panel of `kind` and `options` over a SQL source, for public links.
async fn map_dashboard(t: &TestApp, sql: &str, kind: &str, options: Value) -> String {
    let model = json!({
        "schemaVersion": SCHEMA_VERSION, "title": "Standorte", "timeRange": { "from": "now-6h", "to": "now" },
        "panels": [
            { "id": "m1", "type": kind, "title": "Lager", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
              "options": options,
              "targets": [ { "refId": "A", "datasourceId": sql,
                             "query": { "sql": "SELECT 'Nord' AS name, 53.5 AS lat, 10.0 AS lon" } } ] }
        ]
    });
    t.dashboard(model).await
}

async fn map_images_come_through_kalzit_only(t: TestApp) {
    use std::sync::atomic::Ordering::SeqCst;
    let Tiles { port, hits, task, .. } = start_tiles().await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    // Off after installation: no source, no images, and the panel knows it.
    let view = t.get("/admin/map", &t.owner).await;
    assert_eq!((&view.ok()["source"], &view.body["hasKey"]), (&Value::Null, &json!(false)));
    assert_eq!(t.get("/map", &viewer).await.ok(), &json!({ "tiles": false }));
    assert_eq!(t.get("/map/tiles/0/0/0", &viewer).await.status, StatusCode::NOT_FOUND);
    assert_eq!(hits.load(SeqCst), 0, "nothing is asked while the map images are off");
    // The setting is for server administrators only; the images need a session.
    assert_eq!(t.get("/admin/map", &viewer).await.status, StatusCode::FORBIDDEN);
    let r = t.post("/admin/map/test", json!({ "source": map_fields("https://a.example/{z}/{x}/{y}") }), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = t.put("/admin/map/enabled", json!({ "enabled": true, "version": 0 }), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let anonymous = t.send(Method::GET, "/api/map/tiles/0/0/0", None, None).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    assert_eq!(t.send(Method::GET, "/api/map", None, None).await.status, StatusCode::UNAUTHORIZED);
    // Nothing to switch on before a source was saved.
    let r = t.put("/admin/map/enabled", json!({ "enabled": true, "version": 0 }), &t.owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "map.not_configured"), "{}", r.body);

    let good = format!("http://127.0.0.1:{port}/{{z}}/{{x}}/{{y}}.png");
    // Each problem names its field; nothing is stored without an image loaded.
    let two = format!("http://127.0.0.1:{port}/{{z}}/{{x}}.png");
    let r = t.post("/admin/map/test", json!({ "source": map_fields(&two) }), &t.owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "map.url_placeholders"), "{}", r.body);
    assert_eq!(r.body["error"]["field"], "urlTemplate");
    let plain = "http://karten.example.org/{z}/{x}/{y}.png";
    let r = t.post("/admin/map/test", json!({ "source": map_fields(plain) }), &t.owner).await;
    assert_eq!(r.reason(), "map.url_not_https", "{}", r.body);
    let mut no_attribution = map_fields(&good);
    no_attribution["attribution"] = json!("");
    let r = t.post("/admin/map/test", json!({ "source": no_attribution }), &t.owner).await;
    assert_eq!((r.reason(), &r.body["error"]["field"]), ("map.attribution_required", &json!("attribution")));
    let denied = format!("http://127.0.0.1:{port}/denied/{{z}}/{{x}}/{{y}}.png");
    let r = t.put("/admin/map", json!({ "source": map_fields(&denied), "version": 0 }), &t.owner).await;
    assert_eq!(r.reason(), "map.source_denied", "{}", r.body);
    assert_eq!(t.get("/admin/map", &t.owner).await.ok()["source"], Value::Null);
    let r = t.post("/admin/map/test", json!({ "source": map_fields(&good) }), &t.owner).await;
    assert_eq!(
        (&r.ok()["contentType"], &r.body["z"], &r.body["viaProxy"]),
        (&json!("image/png"), &json!(5), &json!(false))
    );
    let saved = t.put("/admin/map", json!({ "source": map_fields(&good), "version": 0 }), &t.owner).await;
    assert_eq!(saved.ok()["source"]["enabled"], true);
    let version = saved.body["version"].as_i64().unwrap();
    // An older version is a conflict, not an overwrite.
    let r = t.put("/admin/map", json!({ "source": map_fields(&good), "version": 0 }), &t.owner).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);

    assert_eq!(
        t.get("/map", &viewer).await.ok(),
        &json!({ "tiles": true, "attribution": "© Beispiel-Kartendienst", "maxZoom": 5, "available": true })
    );
    let before = hits.load(SeqCst);
    for _ in 0..2 {
        let r = t.get("/map/tiles/3/4/2", &viewer).await;
        assert_eq!(r.status, StatusCode::OK);
        assert_eq!(r.headers[header::CONTENT_TYPE], "image/png");
        assert_eq!(r.headers[header::CACHE_CONTROL], "private, max-age=3600");
    }
    // The second came from the cache in the data directory.
    assert_eq!(hits.load(SeqCst), before + 1);
    let cache = t.get("/admin/map", &t.owner).await;
    assert_eq!(cache.ok()["cache"]["tiles"], 1, "{}", cache.body);
    // Outside the source's images: above the highest zoom, beyond the grid, not a plain number.
    for path in [
        "/map/tiles/6/0/0",
        "/map/tiles/3/8/0",
        "/map/tiles/3/0/8",
        "/map/tiles/3/-1/0",
        "/map/tiles/3/1/1.png",
        "/map/tiles/+3/1/1",
        "/map/tiles/99999999999/0/0",
    ] {
        assert_eq!(t.get(path, &viewer).await.status, StatusCode::NOT_FOUND, "{path}");
    }
    assert_eq!(hits.load(SeqCst), before + 1, "nothing outside the grid reaches the source");

    // A public link reaches the images only when it shows a map: a map panel, or a graph panel
    // laid out as "Karte".
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (without_map, sql, _) = t.shared_dashboard().await;
    let token = t.link(&without_map, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let r = t.visit(&format!("/dashboards/{token}/map/tiles/3/4/2"), None).await;
    assert_eq!((r.status, r.reason()), (StatusCode::NOT_FOUND, "sharing.unavailable"), "{}", r.body);
    assert_eq!(t.visit(&format!("/dashboards/{token}/map"), None).await.status, StatusCode::NOT_FOUND);
    let grid = map_dashboard(&t, &sql, "network", json!({ "layout": "grid" })).await;
    let token = t.link(&grid, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
    let r = t.visit(&format!("/dashboards/{token}/map/tiles/3/4/2"), None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "a graph on another layout shows no map: {}", r.body);
    for (kind, options) in [("map", json!({})), ("network", json!({ "layout": "map" }))] {
        let with_map = map_dashboard(&t, &sql, kind, options).await;
        let token = t.link(&with_map, json!({}), &t.owner).await.ok()["token"].as_str().unwrap().to_string();
        let info = t.visit(&format!("/dashboards/{token}/map"), None).await;
        assert_eq!((&info.ok()["tiles"], &info.body["available"]), (&json!(true), &json!(true)), "{kind}");
        assert_eq!(info.headers[header::CACHE_CONTROL], "no-store");
        let r = t.visit(&format!("/dashboards/{token}/map/tiles/3/4/2"), None).await;
        assert_eq!(r.status, StatusCode::OK, "{kind}: {}", r.body);
        assert_eq!(r.headers[header::CONTENT_TYPE], "image/png");
        assert_eq!(r.headers[header::CACHE_CONTROL], "no-store");
        let r = t.visit(&format!("/dashboards/{token}/map/tiles/9/0/0"), None).await;
        assert_eq!((r.status, r.reason()), (StatusCode::NOT_FOUND, "sharing.unavailable"), "{kind}");
    }
    // A token that does not work answers like every other.
    let r = t.visit("/dashboards/kein-token/map/tiles/3/4/2", None).await;
    assert_eq!((r.status, r.reason()), (StatusCode::NOT_FOUND, "sharing.unavailable"));

    // Off applies at once and leaves nothing of the map service on the server; on again is its
    // undo and needs no new test.
    let off = t.put("/admin/map/enabled", json!({ "enabled": false, "version": version }), &t.owner).await;
    assert_eq!((&off.ok()["source"]["enabled"], &off.body["cache"]["tiles"]), (&json!(false), &json!(0)));
    assert!(!t.state.config.paths.data_dir.join("map-tiles").exists(), "the cache is emptied");
    assert_eq!(t.get("/map", &viewer).await.ok(), &json!({ "tiles": false }));
    assert_eq!(t.get("/map/tiles/3/4/2", &viewer).await.status, StatusCode::NOT_FOUND);
    let version = off.body["version"].as_i64().unwrap();
    let before = hits.load(SeqCst);
    let on = t.put("/admin/map/enabled", json!({ "enabled": true, "version": version }), &t.owner).await;
    assert_eq!(on.ok()["source"]["enabled"], true);
    assert_eq!(hits.load(SeqCst), before, "switching on again loads no test image");
    let audited: Vec<(String,)> = sqlx::query_as("SELECT summary FROM audit_events WHERE action = 'map.tiles_changed'")
        .fetch_all(&t.state.db)
        .await
        .unwrap();
    assert_eq!(audited.len(), 3, "{audited:?}");
    assert!(audited.iter().all(|(s,)| s.contains("127.0.0.1") && !s.contains("{z}")), "{audited:?}");
    task.abort();
}

/// Saves the map image source `template` (with `key`, if any) from whatever version is stored.
async fn save_map_source(t: &TestApp, template: &str, key: Option<&str>) -> Reply {
    let version = t.get("/admin/map", &t.owner).await.ok()["version"].as_i64().unwrap();
    let mut body = json!({ "source": map_fields(template), "version": version });
    if let Some(key) = key {
        body["key"] = json!(key);
    }
    t.put("/admin/map", body, &t.owner).await
}

async fn map_sources_are_checked_and_failures_stay_contained(t: TestApp) {
    use std::sync::atomic::Ordering::SeqCst;
    let tiles = start_tiles().await;
    let port = tiles.port;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let app = &t;
    let test = |template: String| {
        let body = json!({ "source": map_fields(&template) });
        async move { app.post("/admin/map/test", body, &app.owner).await }
    };

    // Metadata addresses and Kalzit itself are refused as targets, at the address field.
    for address in ["https://169.254.169.254/{z}/{x}/{y}.png", "https://[fd00:ec2::254]/{z}/{x}/{y}.png"] {
        let r = test(address.to_string()).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{address}: {}", r.body);
        assert!(r.reason().starts_with("target."), "{address}: {}", r.body);
        assert_eq!(r.body["error"]["field"], "urlTemplate", "{address}");
    }
    let own = t.state.config.http_addr().unwrap().port();
    let r = test(format!("http://127.0.0.1:{own}/{{z}}/{{x}}/{{y}}.png")).await;
    assert_eq!((r.reason(), &r.body["error"]["field"]), ("map.url_kalzit", &json!("urlTemplate")), "{}", r.body);
    // Placeholders stay out of the host.
    let r = test(format!("http://127.0.0.{{z}}:{port}/{{x}}/{{y}}.png")).await;
    assert_eq!(r.reason(), "map.url_placeholders", "{}", r.body);

    // A redirect is not followed; only an image of a bounded size is taken.
    let r = test(format!("http://127.0.0.1:{port}/redirect/{{z}}/{{x}}/{{y}}.png")).await;
    assert_eq!(r.reason(), "map.source_status", "{}", r.body);
    assert!(r.body["error"]["params"]["status"].to_string().contains("302"), "{}", r.body);
    assert!(!tiles.log.lock().unwrap().iter().any(|l| l.ends_with(" /0/0/0.png")), "the redirect was followed");
    let r = test(format!("http://127.0.0.1:{port}/html/{{z}}/{{x}}/{{y}}.png")).await;
    assert_eq!(r.reason(), "map.not_an_image", "{}", r.body);
    let r = test(format!("http://127.0.0.1:{port}/big/{{z}}/{{x}}/{{y}}.png")).await;
    assert_eq!(r.reason(), "map.tile_too_large", "{}", r.body);

    // A stored key goes only to the origin it was saved for, and never back to a browser.
    let keyed = format!("http://127.0.0.1:{port}/{{z}}/{{x}}/{{y}}.png?key={{key}}");
    let saved = save_map_source(&t, &keyed, Some("geheim-1")).await;
    assert!(!saved.ok().to_string().contains("geheim-1"), "{}", saved.body);
    assert_eq!(saved.body["hasKey"], true);
    assert!(tiles.log.lock().unwrap().iter().any(|l| l.contains("key=geheim-1")));
    assert!(!t.get("/map", &viewer).await.ok().to_string().contains("geheim"));
    let before = tiles.log.lock().unwrap().len();
    let moved = format!("http://localhost:{port}/{{z}}/{{x}}/{{y}}.png?key={{key}}");
    let r = test(moved).await;
    assert_eq!((r.reason(), &r.body["error"]["field"]), ("map.key_required", &json!("key")), "{}", r.body);
    assert_eq!(tiles.log.lock().unwrap().len(), before, "nothing was asked with the stored key");
    let audited: Vec<(String,)> = sqlx::query_as("SELECT summary FROM audit_events WHERE action = 'map.tiles_changed'")
        .fetch_all(&t.state.db)
        .await
        .unwrap();
    assert!(audited.iter().all(|(s,)| !s.contains("geheim") && !s.contains("key=")), "{audited:?}");

    // An image the source does not have is an empty place: 404, no failure, no pause.
    save_map_source(&t, &format!("http://127.0.0.1:{port}/sparse/{{z}}/{{x}}/{{y}}.png"), Some("")).await.ok();
    for _ in 0..6 {
        assert_eq!(t.get("/map/tiles/3/1/0", &viewer).await.status, StatusCode::NOT_FOUND);
    }
    assert_eq!(t.get("/admin/map", &t.owner).await.ok()["lastError"], Value::Null);
    assert_eq!(t.get("/map", &viewer).await.ok()["available"], true);
    assert_eq!(t.get("/map/tiles/3/0/0", &viewer).await.status, StatusCode::OK);

    // A failing source pauses only the one who asked; the maps of everyone draw outlines only
    // once the fetches of more than one requester failed.
    save_map_source(&t, &format!("http://127.0.0.1:{port}/flaky/{{z}}/{{x}}/{{y}}.png"), None).await.ok();
    for _ in 0..kalzit::map::FAILURES_BEFORE_PAUSE {
        assert_eq!(t.get("/map/tiles/3/2/0", &viewer).await.status, StatusCode::SERVICE_UNAVAILABLE);
    }
    let failed = t.get("/admin/map", &t.owner).await;
    assert_eq!(failed.ok()["lastError"]["reason"], "map.source_status");
    assert_eq!(t.get("/map", &viewer).await.ok()["available"], false);
    assert_eq!(t.get("/map", &t.owner).await.ok()["available"], true, "one requester alone decides nothing for others");
    let (_, other) = t.member("Otto", "viewer").await;
    assert_eq!(t.get("/map/tiles/3/2/1", &other).await.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(t.get("/map", &t.owner).await.ok()["available"], false);
    let hits = tiles.hits.load(SeqCst);
    assert_eq!(t.get("/map/tiles/3/3/0", &viewer).await.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(tiles.hits.load(SeqCst), hits, "a paused viewer does not reach the source");
    // Anyone else still gets images, and one that loads makes the source available again.
    assert_eq!(t.get("/map/tiles/3/3/0", &t.owner).await.status, StatusCode::OK);
    assert_eq!(t.get("/map", &t.owner).await.ok()["available"], true);
    tiles.task.abort();
}

async fn map_images_go_through_the_proxy_and_are_limited_per_viewer(t: TestApp) {
    use std::sync::atomic::Ordering::SeqCst;
    let source = start_tiles().await;
    let (_, viewer) = t.member("Vera", "viewer").await;
    let good = format!("http://127.0.0.1:{}/{{z}}/{{x}}/{{y}}.png", source.port);
    save_map_source(&t, &good, None).await.ok();

    // With an outbound proxy set, the server fetches through it; the browser still only asks
    // Kalzit, and the test says so.
    let proxy = start_tiles().await;
    t.setting("server", "network.proxy_url", json!(format!("http://127.0.0.1:{}", proxy.port))).await;
    let r = t.post("/admin/map/test", json!({ "source": map_fields(&good) }), &t.owner).await;
    assert_eq!(r.ok()["viaProxy"], true, "{}", r.body);
    let shown = t.get("/admin/map", &t.owner).await;
    assert_eq!(shown.ok()["proxy"], json!(format!("127.0.0.1:{}", proxy.port)));
    let direct = source.hits.load(SeqCst);
    assert_eq!(t.get("/map/tiles/4/7/5", &viewer).await.status, StatusCode::OK);
    assert_eq!(source.hits.load(SeqCst), direct, "nothing went to the source directly");
    let wanted = format!("http://127.0.0.1:{}/4/7/5.png", source.port);
    assert!(proxy.log.lock().unwrap().iter().any(|l| l.ends_with(&wanted)), "{:?}", proxy.log.lock().unwrap());
    // A proxy that cannot be reached is a failure of the fetch: the server never goes around it.
    // (A save of an unreachable proxy is refused, so the stored one goes away instead.)
    proxy.task.abort();
    assert_eq!(t.get("/map/tiles/4/7/6", &viewer).await.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(source.hits.load(SeqCst), direct);
    t.setting("server", "network.proxy_url", json!("")).await;

    // One person makes Kalzit fetch at most so many images a minute; images from the cache are
    // free, and everyone else keeps their own share.
    let (_, viewer) = t.member("Lena", "viewer").await;
    let limit = kalzit::map::MAX_FETCHES_PER_VIEWER as usize;
    let z = 5u32;
    let mut fetched = 0;
    'grid: for x in 0..(1u32 << z) {
        for y in 0..(1u32 << z) {
            if fetched == limit {
                break 'grid;
            }
            let r = t.get(&format!("/map/tiles/{z}/{x}/{y}"), &viewer).await;
            assert_eq!(r.status, StatusCode::OK, "{z}/{x}/{y}: {}", r.body);
            fetched += 1;
        }
    }
    let r = t.get("/map/tiles/5/31/31", &viewer).await;
    assert_eq!(
        (r.status, &r.body["error"]["code"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited")),
        "{}",
        r.body
    );
    assert!(r.headers.contains_key(header::RETRY_AFTER));
    assert_eq!(t.get("/map/tiles/5/0/0", &viewer).await.status, StatusCode::OK, "a cached image is free");
    assert_eq!(t.get("/map/tiles/5/31/31", &t.owner).await.status, StatusCode::OK, "others keep their share");
    source.task.abort();
}

/// Every way a public link stops working stops its map images and map information too, answered
/// like every link that does not work; a snapshot's token is no way to them.
async fn map_images_stop_with_the_link(t: TestApp) {
    let tiles = start_tiles().await;
    save_map_source(&t, &format!("http://127.0.0.1:{}/{{z}}/{{x}}/{{y}}.png", tiles.port), None).await.ok();
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let (_, sql, _) = t.shared_dashboard().await;
    let dashboard = map_dashboard(&t, &sql, "map", json!({})).await;
    let (creator_id, creator) = t.member("Ada", "admin").await;
    let token_of = |body: &Value| body["token"].as_str().unwrap().to_string();
    let gone = |r: &Reply| r.status == StatusCode::NOT_FOUND && r.reason() == "sharing.unavailable";
    // A link found to show a map is taken as such for a few seconds; past them each change shows.
    let later = || t.clock.advance_ms(kalzit::sharing::MAP_LINK_TTL_MS + 1);
    let tile = |token: &str| t.visit_owned(format!("/dashboards/{token}/map/tiles/3/4/2"));
    let info = |token: &str| t.visit_owned(format!("/dashboards/{token}/map"));

    let made = t.link(&dashboard, json!({}), &creator).await;
    let token = token_of(made.ok());
    assert_eq!(tile(&token).await.status, StatusCode::OK);

    // Suspended: the creator lost `dashboards:public`; back with the right.
    t.set_role(&creator_id, "editor").await;
    later();
    let (r, i) = (tile(&token).await, info(&token).await);
    assert!(gone(&r) && gone(&i), "{} {}", r.body, i.body);
    t.set_role(&creator_id, "admin").await;
    later();
    assert_eq!(tile(&token).await.status, StatusCode::OK);

    // Revoked.
    let other = t.link(&dashboard, json!({}), &t.owner).await;
    let other_token = token_of(other.ok());
    let other_id = other.body["link"]["id"].as_str().unwrap().to_string();
    assert_eq!(tile(&other_token).await.status, StatusCode::OK);
    let r = t.post(&format!("~/public-links/{other_id}/revoke"), json!({}), &t.owner).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    later();
    let (r, i) = (tile(&other_token).await, info(&other_token).await);
    assert!(gone(&r) && gone(&i), "{} {}", r.body, i.body);

    // A public snapshot's token is no link: no map images through it.
    let snapshot = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true }),
            &t.owner,
        )
        .await;
    let snapshot_token = token_of(snapshot.ok());
    let (r, i) = (tile(&snapshot_token).await, info(&snapshot_token).await);
    assert!(gone(&r) && gone(&i), "{} {}", r.body, i.body);
    let r = t.visit(&format!("/snapshots/{snapshot_token}/map/tiles/3/4/2"), None).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    // Expired: answers alike.
    t.clock.advance_ms(30 * DAY);
    let (r, i) = (tile(&token).await, info(&token).await);
    assert!(gone(&r) && gone(&i), "{} {}", r.body, i.body);
    tiles.task.abort();
}

/// A graph source for one test: every query answers with `GRAPH_ON_A_MAP`.
struct MapGraphSource;

/// Two warehouses and a customer: places beside data no visitor may see.
fn graph_on_a_map() -> Value {
    json!({ "shape": "graph", "graph": {
        "nodes": [
            { "id": "1", "labels": ["Lager"], "properties": {
                "name": "Nord", "lat": 53.55, "lon": 9.99, "umsatz": 12, "tiefe": 500, "gewicht": 9,
                "pos": { "$type": "point", "srid": 4326, "x": 9.9, "y": 53.5, "notiz": "Tor 3 geheim" },
                "kontakt": { "email": "lager-geheim@example.de", "gruppe": "A" } } },
            { "id": "2", "labels": ["Kunde"], "properties": {
                "name": "Anna", "umsatz": 3, "tiefe": 40,
                "location": { "lat": 52.5, "lon": 13.4, "street": "Hauptstrasse 1", "customer": "Kundin geheim" },
                "kontakt": "B" } }
        ],
        "edges": [ { "id": "e1", "type": "BELIEFERT", "from": "1", "to": "2",
                     "properties": { "rabatt": 5, "vertrag": { "nummer": "V-geheim", "laufzeit": 2 } } } ],
        "schema": { "labels": ["Lager", "Kunde"], "edgeTypes": ["BELIEFERT"],
                    "propertyKeys": { "Lager": ["name", "lat", "lon", "umsatz", "tiefe", "gewicht", "pos", "kontakt"],
                                      "Kunde": ["name", "umsatz", "tiefe", "location", "kontakt"] } } } })
}

#[async_trait::async_trait]
impl kalzit::datasources::DataSourcePlugin for MapGraphSource {
    fn kind(&self) -> &'static str {
        "test-map-graph"
    }
    fn shapes(&self) -> &'static [kalzit::shapes::Shape] {
        &[kalzit::shapes::Shape::Graph]
    }
    fn check_settings(&self, _: &Value) -> Result<(), kalzit::datasources::FieldError> {
        Ok(())
    }
    async fn health(&self, _: &kalzit::datasources::Connection) -> kalzit::datasources::Health {
        kalzit::datasources::Health::connected("Test", "1", false)
    }
    async fn schema(
        &self,
        _: &kalzit::datasources::Connection,
    ) -> Result<kalzit::datasources::SourceSchema, kalzit::datasources::SourceError> {
        Ok(kalzit::datasources::SourceSchema::Metrics { metrics: vec![], labels: vec![] })
    }
    async fn query(
        &self,
        _: &kalzit::datasources::Connection,
        _: kalzit::datasources::SourceQuery,
    ) -> Result<kalzit::shapes::QueryResult, kalzit::datasources::SourceError> {
        Ok(serde_json::from_value(graph_on_a_map()).unwrap())
    }
}

/// Public answers of a graph laid out on the map, without details: a node keeps its caption and
/// the coordinates of its place, never the object around them (a street, a customer's name next
/// to latitude and longitude) and never anything else; on public links and public snapshots alike.
async fn public_graphs_on_the_map_keep_only_coordinates(t: TestApp) {
    let kind = kalzit::datasources::Kind {
        name: "Test graph",
        hint_key: "datasources.kinds.test.hint",
        settings: &[],
        plugin: Arc::new(MapGraphSource),
    };
    let origin = kalzit::datasources::registry::Origin::Plugin { version: "1.0.0".into() };
    t.state.datasources.registry().register(kind, origin).unwrap();
    let created = t
        .post("~/datasources", json!({ "name": "Lieferkette", "kind": "test-map-graph", "settings": {} }), &t.owner)
        .await;
    let source = created.ok()["id"].as_str().unwrap().to_string();
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let network = |id: &str, options: Value| {
        json!({ "id": id, "type": "network", "title": "Lieferkette", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "options": options, "targets": [ { "refId": "A", "datasourceId": source, "query": { "cypher": "MATCH (n) RETURN n" } } ] })
    };
    // A search template on the same source, shown by a panel of its own ("Aus Suchvorlage"):
    // its public answer is cut to what that panel draws, as any other panel's.
    let template = json!({
        "schemaVersion": 1, "title": "Lieferkette von $lager", "timeRange": null,
        "targets": [ { "refId": "A", "datasourceId": source, "query": { "cypher": "MATCH (n) WHERE n.name = $lager RETURN n" } } ],
        "steps": [], "visualization": { "type": "network", "options": {} },
        "parameters": [ { "name": "lager", "type": "string" } ]
    });
    let template = t.post("~/analyses", json!({ "model": template }), &t.owner).await;
    let template = template.ok()["id"].as_str().unwrap().to_string();
    let dashboard = t
        .dashboard(json!({
            "schemaVersion": SCHEMA_VERSION, "title": "Lieferkette", "timeRange": { "from": "now-6h", "to": "now" },
            "panels": [
                { "id": "fromTemplate", "type": "network", "title": "Aus Suchvorlage",
                  "grid": { "x": 0, "y": 8, "w": 12, "h": 8 },
                  "options": { "clickDetails": true, "layout": "map", "nodeLimit": 1 },
                  "analysisId": template, "templateInputs": { "lager": { "value": "Nord" } } },
                network("found", json!({ "clickDetails": false, "layout": "map" })),
                network("named", json!({ "clickDetails": false, "layout": "map", "layoutPoint": "location" })),
                network("point", json!({ "clickDetails": false, "layout": "map", "layoutPoint": "pos" })),
                network("styled", json!({ "clickDetails": false, "layout": "grid", "colorProperty": "kontakt",
                                          "edgeWidthBy": "vertrag" })),
                network("coords", json!({ "clickDetails": false, "layout": "coordinates" })),
                network("sized", json!({ "clickDetails": false, "layout": "coordinates", "sizeBy": "gewicht" })),
                network("limited", json!({ "clickDetails": true, "layout": "map", "nodeLimit": 1 }))
            ]
        }))
        .await;
    let expected = |panel: &str| match panel {
        // Picked by the map layout as in the app: latitude and longitude by their usual names, as
        // bare numbers. A named property that is no point falls back to the same.
        "found" | "named" => json!([{ "name": "Nord", "lat": 53.55, "lon": 9.99 }, { "name": "Anna" }]),
        // Named and a point: its coordinates only.
        "point" => {
            json!([{ "name": "Nord", "pos": { "$type": "point", "srid": 4326, "x": 9.9, "y": 53.5 } }, { "name": "Anna" }])
        }
        // A colour property that holds an object goes out not at all; a text stays.
        "styled" => json!([{ "name": "Nord" }, { "name": "Anna", "kontakt": "B" }]),
        // A size property besides: kept as it is, the pick stays and goes with the answer.
        "sized" => json!([
            { "name": "Nord", "tiefe": 500.0, "umsatz": 12.0, "gewicht": 9 },
            { "name": "Anna", "tiefe": 40.0, "umsatz": 3.0 }
        ]),
        // The coordinates without names: the pair of numbers every node carries, bare.
        _ => {
            json!([{ "name": "Nord", "tiefe": 500.0, "umsatz": 12.0 }, { "name": "Anna", "tiefe": 40.0, "umsatz": 3.0 }])
        }
    };
    // What the server picked goes with the answer, so the page does not pick again.
    let picked = |panel: &str| match panel {
        "found" | "named" => json!({ "layoutPoint": "", "layoutX": "lon", "layoutY": "lat" }),
        "point" => json!({ "layoutPoint": "pos", "layoutX": "", "layoutY": "" }),
        "styled" => Value::Null,
        _ => json!({ "layoutPoint": "", "layoutX": "tiefe", "layoutY": "umsatz" }),
    };
    let check = |panel: &str, answer: &Value| {
        assert_eq!(answer["panelOptions"], picked(panel), "{panel}: {answer}");
        let graph = &answer["results"]["A"]["result"]["graph"];
        let nodes: Vec<Value> = graph["nodes"].as_array().unwrap().iter().map(|n| n["properties"].clone()).collect();
        assert_eq!(Value::Array(nodes), expected(panel), "{panel}: {answer}");
        assert_eq!(graph["edges"][0]["properties"], json!({}), "{panel}: {answer}");
        let text = answer.to_string();
        let mut leaks = vec!["geheim", "Hauptstrasse", "street", "customer", "notiz", "rabatt", "location", "email"];
        if !["coords", "sized"].contains(&panel) {
            leaks.extend(["umsatz", "tiefe"]);
        }
        for leak in leaks {
            assert!(!text.contains(leak), "{panel}: {leak} in {text}");
        }
    };

    let link = t.link(&dashboard, json!({}), &t.owner).await;
    let token = link.ok()["token"].as_str().unwrap().to_string();
    for panel in ["found", "named", "point", "styled", "coords", "sized"] {
        let r = t.visit(&format!("/dashboards/{token}/panels/{panel}/query"), Some(range(T0 - HOUR, T0))).await;
        check(panel, r.ok());
    }
    // Only the nodes the panel draws go out, and the edges between them; with details the page
    // has what it needs to pick a place itself, so the answer sets nothing.
    let limited = |answer: &Value| {
        let graph = &answer["results"]["A"]["result"]["graph"];
        let ids: Vec<&str> = graph["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["1"], "{answer}");
        assert_eq!(graph["edges"], json!([]), "{answer}");
        assert!(!answer.to_string().contains("Anna"), "{answer}");
        assert!(answer.get("panelOptions").is_none(), "{answer}");
    };
    let r = t.visit(&format!("/dashboards/{token}/panels/limited/query"), Some(range(T0 - HOUR, T0))).await;
    limited(r.ok());
    let r = t.visit(&format!("/dashboards/{token}/panels/fromTemplate/query"), Some(range(T0 - HOUR, T0))).await;
    limited(r.ok());

    let snapshot = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": { "from": T0 - DAY, "to": T0 }, "public": true }),
            &t.owner,
        )
        .await;
    let token = snapshot.ok()["token"].as_str().unwrap().to_string();
    let page = t.visit(&format!("/snapshots/{token}"), None).await;
    for panel in ["found", "named", "point", "styled", "coords", "sized"] {
        check(panel, &page.ok()["results"][panel]);
    }
    limited(&page.ok()["results"]["limited"]);
    limited(&page.ok()["results"]["fromTemplate"]);
}
