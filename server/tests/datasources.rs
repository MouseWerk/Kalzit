//! Data sources against real databases, through the router. Each test needs its
//! `KALZIT_TEST_<SOURCE>_URL`; the CI job `datasources` sets all of them from service containers
//! together with `KALZIT_TEST_REQUIRE_DATABASES=1`, which turns a missing URL into a failure.
//! Elsewhere a missing URL skips the test with a printed notice.
//!
//! - `KALZIT_TEST_POSTGRES_URL`: `postgres://user[:password]@host:port/database`
//! - `KALZIT_TEST_MYSQL_URL`, `KALZIT_TEST_MARIADB_URL`: `mysql://user[:password]@host:port/database`
//! - `KALZIT_TEST_MSSQL_URL`: `mssql://user:password@host:port/database` (self-signed certificate)
//! - `KALZIT_TEST_PROMETHEUS_URL`: `http://host:port`
//! - `KALZIT_TEST_ELASTICSEARCH_URL`, `KALZIT_TEST_OPENSEARCH_URL`: `http://[user:password@]host:port`
//! - `KALZIT_TEST_NEO4J_URL`, `KALZIT_TEST_MEMGRAPH_URL`: `bolt://[user:password@]host:port`
//! - `KALZIT_TEST_CLICKHOUSE_URL`: `http://user:password@host:port/database` (the HTTP interface)
//! - `KALZIT_TEST_INFLUXDB2_URL`: `http://<org>:<token>@host:port/<bucket>`
//! - `KALZIT_TEST_INFLUXDB3_URL`: `http://host:port/<database>` (3.x Core without authentication)
//! - `KALZIT_TEST_LOKI_URL`: `http://host:port`
//! - `KALZIT_TEST_TEMPO_URL`, `KALZIT_TEST_TEMPO_OTLP_URL`: `http://host:3200` and Tempo's OTLP over
//!   HTTP receiver, `http://host:4318` (the test sends its spans there)
//! - `KALZIT_TEST_JAEGER_URL`, `KALZIT_TEST_JAEGER_OTLP_URL`: the query service, `http://host:16686`,
//!   and the all-in-one's OTLP over HTTP receiver (Jaeger 1.x)
//! - `KALZIT_TEST_JAEGER2_URL`, `KALZIT_TEST_JAEGER2_OTLP_URL`: the same for Jaeger 2.x
//!
//! The CI job runs these on Linux only (service containers); on Windows they are skipped like
//! every test here without its URL.
//!
//! SQLite and a fake Prometheus are tested in `src/datasources/api_tests.rs` on every run, and
//! TigerGraph against a fake server in `src/datasources/tigergraph/tests.rs`.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use kalzit::app::{AppState, router};
use kalzit::clock::ManualClock;
use kalzit::config::Config;
use serde_json::{Value, json};
use tower::ServiceExt;

const SETUP_CODE: &str = "test-setup-code-0123456789";

struct T {
    app: Router,
    org: String,
    cookie: String,
    state: AppState,
    dir: Arc<tempfile::TempDir>,
}

impl T {
    /// Stops the app and deletes its data directory (`common::Finish`).
    async fn finish(self) {
        let finish = self.finisher();
        drop(self);
        finish.finish().await;
    }

    /// What `finish` does, for a test that hands the app on by value.
    fn finisher(&self) -> common::Finish {
        common::Finish::new(self.state.clone(), self.dir.clone())
    }
}

fn env(name: &str) -> Option<String> {
    match std::env::var(name) {
        Ok(v) if !v.trim().is_empty() => Some(v),
        _ if std::env::var("KALZIT_TEST_REQUIRE_DATABASES").is_ok_and(|v| v == "1") => {
            panic!("{name} is not set, but KALZIT_TEST_REQUIRE_DATABASES=1 requires every database")
        }
        _ => {
            eprintln!("{name} not set, test not run");
            None
        }
    }
}

/// Host, port, user, password and database of a test URL.
fn parts(url: &str) -> (String, u16, String, Option<String>, String) {
    let u = reqwest::Url::parse(url).expect("a URL like scheme://user:password@host:port/database");
    let decode = |s: &str| {
        // Percent-decoding by hand keeps the dependency list short; test URLs are simple.
        let mut out = Vec::new();
        let b = s.as_bytes();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'%' && i + 2 < b.len() {
                out.push(u8::from_str_radix(&s[i + 1..i + 3], 16).unwrap());
                i += 3;
            } else {
                out.push(b[i]);
                i += 1;
            }
        }
        String::from_utf8(out).unwrap()
    };
    (
        u.host_str().unwrap().trim_matches(['[', ']']).to_string(),
        u.port().expect("the URL names the port"),
        decode(u.username()),
        u.password().map(decode),
        u.path().trim_start_matches('/').to_string(),
    )
}

impl T {
    async fn new(db_url: Option<String>) -> T {
        let dir = common::private_tempdir();
        let mut config = Config::default();
        config.paths.data_dir = dir.path().to_path_buf();
        config.database.url = db_url;
        let pool = kalzit::db::connect(&config.database_url(), 4).await.unwrap();
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let state = AppState::new(config, pool, clock, Some(SETUP_CODE.into())).await.unwrap();
        let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
        let mut t = T {
            app: router(state.clone()).layer(MockConnectInfo(peer)),
            org: String::new(),
            cookie: String::new(),
            state,
            dir: Arc::new(dir),
        };
        let body = json!({ "token": SETUP_CODE, "orgName": "Test", "name": "Jörg", "email": "joerg@example.de",
                           "password": "Grün und sicher 2026" });
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/setup")
            .header(header::HOST, "kalzit.test")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let res = t.app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let cookie =
            res.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().split(';').next().unwrap().to_string();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let me: Value = serde_json::from_slice(&bytes).unwrap();
        t.org = me["orgs"][0]["id"].as_str().unwrap().to_string();
        t.cookie = cookie;
        t
    }

    async fn send(&self, method: Method, rest: &str, body: Option<Value>) -> (StatusCode, Value) {
        // A data source PATCH names the version it changes, as the edit page does; these tests
        // change the stored one unless they name a version themselves.
        let body = match body {
            Some(Value::Object(mut fields)) if method == Method::PATCH && !fields.contains_key("expectedUpdatedAt") => {
                let id = rest.split_once("/datasources/").map(|(_, id)| id).filter(|id| !id.contains(['/', '?']));
                if let Some(id) = id {
                    let row: Option<(i64,)> = sqlx::query_as("SELECT updated_at FROM datasources WHERE id = $1")
                        .bind(id)
                        .fetch_optional(&self.state.db)
                        .await
                        .unwrap();
                    if let Some((at,)) = row {
                        fields.insert("expectedUpdatedAt".into(), json!(at));
                    }
                }
                Some(Value::Object(fields))
            }
            other => other,
        };
        let req = Request::builder()
            .method(method)
            .uri(format!("/api/orgs/{}{rest}", self.org))
            .header(header::HOST, "kalzit.test")
            .header(header::COOKIE, &self.cookie)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.map_or_else(Body::empty, |b| Body::from(b.to_string())))
            .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn create(&self, kind: &str, settings: Value, secrets: Value) -> String {
        self.create_named(kind, kind, settings, secrets).await
    }

    async fn create_named(&self, name: &str, kind: &str, settings: Value, secrets: Value) -> String {
        let (status, body) = self
            .send(
                Method::POST,
                "/datasources",
                Some(json!({ "name": name, "kind": kind, "settings": settings, "secrets": secrets })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        body["id"].as_str().unwrap().to_string()
    }

    async fn query(&self, id: &str, query: Value) -> Value {
        self.query_with(id, query, json!({ "land": "Österreich" })).await
    }

    async fn query_with(&self, id: &str, query: Value, variables: Value) -> Value {
        let body = json!({
            "queries": [{ "refId": "A", "datasourceId": id, "query": query }],
            "timeRange": { "from": 1_700_000_000_000_i64, "to": 1_800_000_000_000_i64 },
            "variables": variables
        });
        let (status, body) = self.send(Method::POST, "/query", Some(body)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["results"]["A"].clone()
    }

    async fn health(&self, id: &str) -> Value {
        self.send(Method::POST, &format!("/datasources/{id}/health"), Some(json!({}))).await.1
    }
}

fn types(result: &Value) -> Vec<String> {
    result["result"]["frame"]["fields"]
        .as_array()
        .unwrap_or(&Vec::new())
        .iter()
        .map(|f| f["type"].as_str().unwrap().to_string())
        .collect()
}

fn secrets(password: Option<String>) -> Value {
    password.map_or(json!({}), |p| json!({ "password": p }))
}

#[tokio::test]
async fn postgres_reads_in_a_read_only_transaction() {
    let Some(url) = env("KALZIT_TEST_POSTGRES_URL") else { return };
    let (host, port, user, password, database) = parts(&url);
    let t = T::new(None).await;
    let id = t
        .create(
            "postgres",
            json!({ "host": host, "port": port, "database": database, "user": user }),
            secrets(password),
        )
        .await;
    assert_eq!(t.health(&id).await["ok"], true);

    let r = t
        .query(
            &id,
            json!({ "sql": "SELECT 9007199254740993::int8 AS gross, 1.5::numeric AS dezimal, $land::text AS land, \
                    now() AS jetzt, true AS ja, '{\"a\": 1}'::jsonb AS doc, NULL::int4 AS leer, \
                    gen_random_uuid() AS id WHERE now() > $__timeFrom" }),
        )
        .await;
    assert_eq!(types(&r), ["int64", "decimal", "string", "time", "bool", "json", "number", "string"], "{r}");
    let fields = &r["result"]["frame"]["fields"];
    assert_eq!(fields[0]["values"][0], "9007199254740993");
    assert_eq!(fields[1]["values"][0], "1.5");
    assert_eq!(fields[2]["values"][0], "Österreich");
    assert_eq!(fields[5]["values"][0], json!({ "a": 1 }));
    // Decimals keep every digit and their scale, MONEY is a decimal too, and a DATE is a day.
    let exact = t
        .query(
            &id,
            json!({ "sql": "SELECT n, m, d FROM (VALUES \
                    (12345678901234567.8901::numeric(30,4), 1234.56::money, DATE '2026-10-25'), \
                    ((0.1::numeric + 0.2::numeric)::numeric(30,4), (-0.05)::money, DATE '0001-01-01'), \
                    ((-12.5)::numeric(30,4), 0::money, NULL::date), \
                    ('NaN'::numeric(30,4), NULL::money, DATE '9999-12-31')) AS v(n, m, d)" }),
        )
        .await;
    assert_eq!(types(&exact), ["decimal", "decimal", "date"], "{exact}");
    let fields = &exact["result"]["frame"]["fields"];
    assert_eq!(fields[0]["values"], json!(["12345678901234567.8901", "0.3000", "-12.5000", null]), "{exact}");
    assert_eq!(fields[1]["values"], json!(["1234.56", "-0.05", "0.00", null]), "{exact}");
    assert_eq!(
        fields[2]["values"],
        json!([1_792_886_400_000_i64, -62_135_596_800_000_i64, null, 253_402_214_400_000_i64]),
        "{exact}"
    );
    let scs = t.query(&id, json!({ "sql": "SELECT current_setting('standard_conforming_strings') AS s" })).await;
    assert_eq!(scs["result"]["frame"]["fields"][0]["values"][0], "on", "{scs}");
    assert!(fields[6]["values"][0].is_null());

    // The statement check stops writes; a function that writes is stopped by the read-only
    // transaction.
    assert_eq!(t.query(&id, json!({ "sql": "CREATE TABLE x (a int)" })).await["error"]["code"], "query_rejected");
    let seq = t.query(&id, json!({ "sql": "SELECT nextval('kalzit_test_does_not_matter')" })).await;
    assert!(matches!(seq["error"]["code"].as_str(), Some("query_rejected" | "datasource_error")), "{seq}");
    let slow = t.query(&id, json!({ "sql": "SELECT pg_sleep(0.1)" })).await;
    assert!(slow["result"].is_object(), "{slow}");
    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "tables");
    t.finish().await;
}

/// A PostgreSQL source pointing at Kalzit's own database is refused after connecting, whatever
/// host name it uses.
#[tokio::test]
async fn postgres_refuses_kalzits_own_database() {
    let Some(url) = env("KALZIT_TEST_POSTGRES_URL") else { return };
    let (host, port, user, password, database) = parts(&url);
    // Kalzit's tables go into a throwaway schema of the same database, as in tests/api.rs.
    let schema = format!("kalzit_ds_{}", uuid::Uuid::now_v7().simple());
    sqlx::any::install_default_drivers();
    let admin = sqlx::AnyPool::connect(&url).await.unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}"))).execute(&admin).await.unwrap();
    let sep = if url.contains('?') { '&' } else { '?' };
    let t = T::new(Some(format!("{url}{sep}options=-csearch_path%3D{schema}"))).await;
    for alias in [host.as_str(), "127.0.0.1"] {
        let settings = json!({ "host": alias, "port": port, "database": database, "user": user });
        let (status, body) = t
            .send(Method::POST, "/datasources", Some(json!({ "name": format!("Selbst {alias}"), "kind": "postgres", "settings": settings, "secrets": secrets(password.clone()) })))
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let id = body["id"].as_str().unwrap();
        let r = t.query(id, json!({ "sql": "SELECT 1" })).await;
        assert_eq!(r["error"]["code"], "datasource_target_blocked", "{alias}: {r}");
    }
    t.finish().await;
    sqlx::query(sqlx::AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE"))).execute(&admin).await.unwrap();
}

/// The database kills every connection of the source (as a restart does) while all of the pool's
/// connections wait idle: as many panel queries at once as the pool holds still answer, on fresh
/// connections and without waiting for the connect timeout. The pool's check before use finds
/// these; connections that break after it are covered in `postgres.rs`.
#[tokio::test]
async fn postgres_queries_go_on_after_the_connections_were_killed() {
    let Some(url) = env("KALZIT_TEST_POSTGRES_URL") else { return };
    let (host, port, user, password, _) = parts(&url);
    // A database of its own, so only this source's connections are killed, not those of tests
    // running in parallel.
    let database = format!("kalzit_kill_{}", uuid::Uuid::now_v7().simple());
    sqlx::any::install_default_drivers();
    let admin = sqlx::AnyPool::connect(&url).await.unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE {database}"))).execute(&admin).await.unwrap();
    let t = T::new(None).await;
    let settings = json!({ "host": host, "port": port, "database": database, "user": user });
    let id = t.create("postgres", settings, secrets(password)).await;
    // The pool holds four connections; each query keeps one for a moment, so all four open.
    let round = |tag: &'static str| {
        let (t, id) = (&t, id.clone());
        futures_util::future::join_all((0..4).map(move |i| {
            let id = id.clone();
            async move {
                let sql = format!("SELECT {i} AS n, '{tag}' AS round, (SELECT 1 FROM pg_sleep(0.3)) AS slept");
                t.query(&id, json!({ "sql": sql })).await
            }
        }))
    };
    for r in round("before").await {
        assert!(r.get("error").is_none(), "{r}");
    }
    let killed: Vec<(bool,)> = sqlx::query_as(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
    )
    .bind(&database)
    .fetch_all(&admin)
    .await
    .unwrap();
    assert!(!killed.is_empty() && killed.len() <= 4, "the pool's connections: {killed:?}");
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let started = std::time::Instant::now();
    for r in round("after").await {
        assert!(r.get("error").is_none(), "{r}");
    }
    assert!(started.elapsed() < std::time::Duration::from_secs(5), "took {:?}", started.elapsed());
    t.finish().await;
    sqlx::query(sqlx::AssertSqlSafe(format!("DROP DATABASE {database} WITH (FORCE)"))).execute(&admin).await.unwrap();
}

/// A constant, a custom and a textbox variable in one statement: each binds its own numbered
/// parameter, on the panel route as through `/query`.
#[tokio::test]
async fn postgres_panels_bind_mixed_variables() {
    let Some(url) = env("KALZIT_TEST_POSTGRES_URL") else { return };
    let (host, port, user, password, database) = parts(&url);
    let t = T::new(None).await;
    let id = t
        .create(
            "postgres",
            json!({ "host": host, "port": port, "database": database, "user": user }),
            secrets(password),
        )
        .await;
    let sql = "SELECT v FROM (VALUES ('Schweiz'), ('Österreich'), ('Polen'), ('Italien'), ('Spanien')) AS t(v)                WHERE v IN ($k, $wahl, $frei) ORDER BY v";
    let model = json!({
        "schemaVersion": 1, "title": "V", "timeRange": { "from": "now-6h", "to": "now" },
        "variables": [
            { "name": "k", "type": "constant", "current": "Schweiz" },
            { "name": "wahl", "type": "custom", "options": ["Österreich", "Italien"] },
            { "name": "frei", "type": "textbox" }
        ],
        "panels": [{
            "id": "p", "type": "table", "title": "T", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
            "targets": [{ "refId": "A", "datasourceId": id, "query": { "sql": sql } }],
            "transformations": [], "options": {}, "fieldConfig": {}
        }]
    });
    let (status, dashboard) = t.send(Method::POST, "/dashboards", Some(json!({ "model": model }))).await;
    assert_eq!(status, StatusCode::CREATED, "{dashboard}");
    let dashboard = dashboard["id"].as_str().unwrap();
    let range = json!({ "from": 1_700_000_000_000_i64, "to": 1_800_000_000_000_i64 });
    let body = json!({ "timeRange": range, "variables": { "wahl": ["Österreich", "Italien"], "frei": "Polen" } });
    let (status, r) = t.send(Method::POST, &format!("/dashboards/{dashboard}/panels/p/query"), Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{r}");
    let frame = &r["results"]["A"]["result"]["frame"];
    assert_eq!(frame["fields"][0]["values"], json!(["Italien", "Österreich", "Polen", "Schweiz"]), "{r}");
    assert!(frame["meta"]["executedQuery"].as_str().unwrap().contains("IN ($1, $2, $3, $4)"), "{r}");

    let free = json!({
        "queries": [{ "refId": "A", "datasourceId": id, "query": { "sql": sql } }],
        "timeRange": range,
        "variables": { "k": "Schweiz", "wahl": ["Österreich", "Italien"], "frei": "Polen" }
    });
    let (_, r) = t.send(Method::POST, "/query", Some(free)).await;
    assert_eq!(r["results"]["A"]["result"]["frame"], *frame, "the same answer through /query: {r}");
    t.finish().await;
}

/// Variables reach PostgreSQL as text, also where it expects an interval or an integer (an interval
/// variable in `date_bin($bucket::interval, ...)`, `n = $id` on an `integer` column), and the time
/// macros group, fill and filter as written; a value that does not fit is explained in plain words.
#[tokio::test]
async fn postgres_time_macros_and_interval_variables() {
    let Some(url) = env("KALZIT_TEST_POSTGRES_URL") else { return };
    let (host, port, user, password, database) = parts(&url);
    let t = T::new(None).await;
    let id = t
        .create(
            "postgres",
            json!({ "host": host, "port": port, "database": database, "user": user }),
            secrets(password),
        )
        .await;
    // Rows at 00:10, 00:20 and 02:30 UTC on 2023-11-14 (Unix 1699920000 is 00:00).
    let rows = "(VALUES (timestamptz '2023-11-14 00:10:00+00', 1699920600, 1::int), \
                (timestamptz '2023-11-14 00:20:00+00', 1699921200, 2::int), \
                (timestamptz '2023-11-14 02:30:00+00', 1699929000, 3::int)) AS e(created_at, u, n)";
    let hour = 3_600_000_i64;
    let start = 1_699_920_000_000_i64;
    let range = json!({ "from": start, "to": start + 3 * hour });
    let (app, id, range) = (&t, &id, &range);
    let run = |sql: String, variables: Value| {
        let body = json!({
            "queries": [{ "refId": "A", "datasourceId": id, "query": { "sql": sql } }],
            "timeRange": range,
            "variables": variables
        });
        async move {
            let (status, body) = app.send(Method::POST, "/query", Some(body)).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            body["results"]["A"].clone()
        }
    };
    let values = |r: &Value, i: usize| r["result"]["frame"]["fields"][i]["values"].clone();

    // G10: an interval variable as text, cast to an interval in the query.
    let r = run(
        format!(
            "SELECT date_bin($bucket::interval, created_at, timestamptz '2000-01-01') AS t, count(*) AS c \
             FROM {rows} GROUP BY 1 ORDER BY 1"
        ),
        json!({ "bucket": "1h" }),
    )
    .await;
    assert_eq!(values(&r, 0), json!([start, start + 2 * hour]), "{r}");
    assert_eq!(values(&r, 1), json!(["2", "1"]), "{r}");
    assert!(
        r["result"]["frame"]["meta"]["executedQuery"].as_str().unwrap().contains("CAST(CAST($1 AS text) AS interval)"),
        "{r}"
    );

    // A text variable against an integer column, and an integer one against text.
    let r = run(format!("SELECT n FROM {rows} WHERE n = $id ORDER BY n"), json!({ "id": "2" })).await;
    assert_eq!(values(&r, 0), json!([2]), "{r}");
    let r = run(format!("SELECT n FROM {rows} WHERE n::text = $id ORDER BY n"), json!({ "id": 3 })).await;
    assert_eq!(values(&r, 0), json!([3]), "{r}");

    // The time macros, with an interval variable and filled gaps.
    let r = run(
        format!(
            "SELECT $__timeGroupAlias(created_at, $bucket, 0), sum(n)::float8 AS s FROM {rows} \
             WHERE $__timeFilter(created_at) GROUP BY 1 ORDER BY 1"
        ),
        json!({ "bucket": "1h" }),
    )
    .await;
    assert_eq!(r["result"]["frame"]["fields"][0]["name"], "time", "{r}");
    assert_eq!(values(&r, 0), json!([start, start + hour, start + 2 * hour, start + 3 * hour]), "{r}");
    assert_eq!(values(&r, 1), json!([3.0, 0.0, 3.0, 0.0]), "{r}");
    let r = run(
        format!(
            "SELECT $__unixEpochGroupAlias(u, 1h), count(*) AS c FROM {rows} \
             WHERE $__unixEpochFilter(u) AND u >= $__unixEpochFrom() GROUP BY 1 ORDER BY 1"
        ),
        json!({}),
    )
    .await;
    let buckets: Vec<f64> = values(&r, 0).as_array().unwrap().iter().filter_map(Value::as_f64).collect();
    assert_eq!(buckets, [1_699_920_000.0, 1_699_927_200.0], "{r}");
    let r =
        run(format!("SELECT $__time(created_at), $__timeEpoch(created_at) FROM {rows} ORDER BY 1 LIMIT 1"), json!({}))
            .await;
    assert_eq!(values(&r, 0), json!([start + 600_000]), "{r}");

    // A value PostgreSQL cannot read as the type it expects is the database's own error, as before.
    let r = run(format!("SELECT n FROM {rows} WHERE n = $id"), json!({ "id": "zwei" })).await;
    assert_eq!(r["error"]["code"], "datasource_error", "{r}");
    assert_eq!(r["error"]["reason"], "source.error", "{r}");
    t.finish().await;
}

/// A query with far more rows than the row limit answers at once with the cut rows: the server
/// stops producing rows instead of sending all of them, and the source stays usable.
#[tokio::test]
async fn postgres_stops_reading_at_the_row_limit() {
    let Some(url) = env("KALZIT_TEST_POSTGRES_URL") else { return };
    let (host, port, user, password, database) = parts(&url);
    let t = T::new(None).await;
    let id = t
        .create(
            "postgres",
            json!({ "host": host, "port": port, "database": database, "user": user, "maxRows": 10,
                    "queryTimeoutSecs": 30 }),
            secrets(password.clone()),
        )
        .await;
    let started = std::time::Instant::now();
    let r = t.query(&id, json!({ "sql": "SELECT generate_series(1, 100000000) AS kalzit_big_n" })).await;
    let took = started.elapsed();
    let frame = &r["result"]["frame"];
    assert_eq!(frame["fields"][0]["values"].as_array().map(Vec::len), Some(10), "{r}");
    assert_eq!(frame["meta"]["rowsTruncated"], true, "{r}");
    assert_eq!(frame["meta"]["notices"][0]["code"], "frame.row_limit", "{r}");
    assert!(took < std::time::Duration::from_secs(5), "the row limit stops the query: {took:?}");
    // Nothing keeps running on the server.
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let (running,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%kalzit_big_n%'          AND pid <> pg_backend_pid()",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(running, 0);
    pool.close().await;

    // More rows than one fetch batch, but within the limit: all of them, not cut.
    let (status, body) = t
        .send(
            Method::PATCH,
            &format!("/datasources/{id}"),
            Some(json!({ "settings": {
            "host": host, "port": port, "database": database, "user": user, "maxRows": 5000 } })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let r = t.query(&id, json!({ "sql": "SELECT n, $land::text AS land FROM generate_series(1, 2500) AS n" })).await;
    let frame = &r["result"]["frame"];
    assert_eq!(frame["fields"][0]["values"].as_array().map(Vec::len), Some(2500), "{r}");
    assert_eq!(frame["meta"]["rowsTruncated"], false, "{r}");
    t.finish().await;
}

#[tokio::test]
async fn postgres_errors_never_show_the_password() {
    let Some(url) = env("KALZIT_TEST_POSTGRES_URL") else { return };
    let (host, port, user, password, database) = parts(&url);
    let secret = password.expect("the CI database uses a password, so scrubbing is exercised");
    let t = T::new(None).await;
    let id = t
        .create(
            "postgres",
            json!({ "host": host, "port": port, "database": database, "user": user }),
            json!({ "password": secret }),
        )
        .await;
    // The login works; then the database repeats a literal holding the password, case kept.
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");
    assert!(h["reason"].as_str().is_some_and(|r| r.starts_with("health.connected")), "{h}");
    assert_eq!(h["params"]["engine"], "PostgreSQL", "{h}");
    let literal = format!("x{secret}x");
    let r = t.query(&id, json!({ "sql": format!("SELECT CAST('{literal}' AS integer)") })).await;
    assert_eq!(r["error"]["code"], "datasource_error", "{r}");
    assert!(r["error"]["message"].as_str().unwrap().contains("integer"), "{r}");
    assert_eq!(r["error"]["reason"], "source.error", "{r}");
    assert!(r["error"]["params"]["detail"].as_str().unwrap().contains("integer"), "{r}");
    assert!(!r.to_string().contains(&secret), "{r}");
    // A wrong password in an authentication error does not come back either.
    let wrong = format!("{secret}-falsch");
    let bad =
        t.send(Method::PATCH, &format!("/datasources/{id}"), Some(json!({ "secrets": { "password": wrong } }))).await.1;
    assert!(!bad.to_string().contains(&wrong));
    let h = t.health(&id).await;
    assert_eq!(h["ok"], false, "{h}");
    assert_eq!(h["reason"], "source.auth_failed", "SQLSTATE 28P01: {h}");
    assert_eq!(h["code"], "datasource_error", "{h}");
    assert!(!h.to_string().contains(&wrong), "{h}");
    t.finish().await;
}

#[tokio::test]
async fn mysql_reads_read_only_and_never_sends_local_files() {
    let Some(url) = env("KALZIT_TEST_MYSQL_URL") else { return };
    mysql_like(&url).await;
}

#[tokio::test]
async fn mariadb_reads_read_only_and_never_sends_local_files() {
    let Some(url) = env("KALZIT_TEST_MARIADB_URL") else { return };
    mysql_like(&url).await;
}

async fn mysql_like(url: &str) {
    let url = url.to_string();
    let (host, port, user, password, database) = parts(&url);
    let t = T::new(None).await;
    let id = t
        .create(
            "mysql",
            json!({ "host": host, "port": port, "database": database, "user": user }),
            secrets(password.clone()),
        )
        .await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");
    // A wrong password is a refused login (error 1045), without the password.
    let wrong = format!("{}-falsch", password.clone().unwrap_or_default());
    let bad = t
        .create_named(
            "mysql-falsch",
            "mysql",
            json!({ "host": host, "port": port, "database": database, "user": user }),
            json!({ "password": wrong }),
        )
        .await;
    let h = t.health(&bad).await;
    assert_eq!((h["ok"].clone(), h["reason"].clone()), (json!(false), json!("source.auth_failed")), "{h}");
    assert!(!h.to_string().contains(&wrong), "{h}");
    let r = t
        .query(
            &id,
            json!({ "sql": "SELECT CAST(9007199254740993 AS SIGNED) AS gross, CAST(1.5 AS DECIMAL(4,2)) AS d, \
                                    ? AS x FROM DUAL WHERE NOW() > $__timeFrom" }),
        )
        .await;
    assert_eq!(r["error"]["code"], "query_rejected", "hand-written placeholders: {r}");
    let r = t
        .query(
            &id,
            json!({ "sql": "SELECT CAST(9007199254740993 AS SIGNED) AS gross, CAST(1.5 AS DECIMAL(4,2)) AS d, \
                                    $land AS land, NOW() AS jetzt FROM DUAL WHERE NOW() > $__timeFrom" }),
        )
        .await;
    assert_eq!(types(&r), ["int64", "decimal", "string", "time"], "{r}");
    assert_eq!(r["result"]["frame"]["fields"][1]["values"][0], "1.50", "{r}");
    assert_eq!(r["result"]["frame"]["fields"][2]["values"][0], "Österreich");
    // Decimals keep every digit and their scale; a DATE is a day.
    let exact = t
        .query(
            &id,
            json!({ "sql": "SELECT CAST('12345678901234567.8901' AS DECIMAL(30,4)) AS n, \
                    CAST(-0.05 AS DECIMAL(5,3)) AS k, CAST('2026-10-25' AS DATE) AS d FROM DUAL" }),
        )
        .await;
    assert_eq!(types(&exact), ["decimal", "decimal", "date"], "{exact}");
    let fields = &exact["result"]["frame"]["fields"];
    assert_eq!(fields[0]["values"][0], "12345678901234567.8901", "{exact}");
    assert_eq!(fields[1]["values"][0], "-0.050", "{exact}");
    assert_eq!(fields[2]["values"][0], 1_792_886_400_000_i64, "{exact}");
    // Every session runs with exactly the sql_mode the statement checker assumes.
    let mode = t.query(&id, json!({ "sql": "SELECT CAST(@@SESSION.sql_mode AS CHAR) AS m" })).await;
    assert_eq!(mode["result"]["frame"]["fields"][0]["values"][0], "NO_ENGINE_SUBSTITUTION", "{mode}");
    let lock = t.query(&id, json!({ "sql": "SELECT GET_LOCK('kalzit', 0)" })).await;
    assert_eq!(lock["error"]["code"], "query_rejected", "{lock}");
    for sql in [
        "SELECT LOAD_FILE('/etc/passwd')",
        "SELECT 1 INTO OUTFILE '/tmp/x'",
        "SELECT 1 /*!50000 INTO OUTFILE '/tmp/y' */",
    ] {
        assert_eq!(t.query(&id, json!({ "sql": sql })).await["error"]["code"], "query_rejected", "{sql}");
    }

    // The same driver, asked directly: the server cannot get a local file from it.
    let pool = sqlx::MySqlPool::connect(&url).await.unwrap();
    sqlx::raw_sql("CREATE TEMPORARY TABLE kalzit_infile (a TEXT)").execute(&pool).await.ok();
    let load = sqlx::raw_sql("LOAD DATA LOCAL INFILE 'Cargo.toml' INTO TABLE kalzit_infile").execute(&pool).await;
    assert!(load.is_err(), "LOCAL INFILE must not work");
    pool.close().await;

    // A query with far more rows than the row limit answers at once: the connection is closed
    // instead of reading the rest, the server stops the statement, and the source stays usable.
    let (status, body) = t
        .send(
            Method::PATCH,
            &format!("/datasources/{id}"),
            Some(json!({ "settings": {
            "host": host, "port": port, "database": database, "user": user, "maxRows": 10,
            "queryTimeoutSecs": 30 } })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let big = "WITH d AS (SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL                SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL                SELECT 9) SELECT a.n AS kalzit_big_n FROM d a, d b, d c, d e, d f, d g, d h, d i";
    let started = std::time::Instant::now();
    let r = t.query(&id, json!({ "sql": big })).await;
    let took = started.elapsed();
    let frame = &r["result"]["frame"];
    assert_eq!(frame["fields"][0]["values"].as_array().map(Vec::len), Some(10), "{r}");
    assert_eq!(frame["meta"]["rowsTruncated"], true, "{r}");
    assert_eq!(frame["meta"]["notices"][0]["code"], "frame.row_limit", "{r}");
    assert!(took < std::time::Duration::from_secs(5), "the row limit stops the query: {took:?}");
    let pool = sqlx::MySqlPool::connect(&url).await.unwrap();
    let mut running = 1;
    for _ in 0..50 {
        let (n,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE INFO LIKE '%kalzit_big_n%'              AND ID <> CONNECTION_ID()",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        running = n;
        if n == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    pool.close().await;
    assert_eq!(running, 0, "the server stopped the cut statement");
    // The source still answers after a cut result (a text, typed alike on MySQL and MariaDB).
    let again = t.query(&id, json!({ "sql": "SELECT 'ok' AS eins" })).await;
    assert_eq!(types(&again), ["string"], "{again}");
    assert_eq!(again["result"]["frame"]["fields"][0]["values"][0], "ok", "{again}");
    t.finish().await;
}

#[tokio::test]
async fn mssql_reads_and_rolls_back() {
    let Some(url) = env("KALZIT_TEST_MSSQL_URL") else { return };
    let (host, port, user, password, database) = parts(&url);
    let t = T::new(None).await;
    let settings =
        json!({ "host": host, "port": port, "database": database, "user": user, "trustServerCertificate": true });
    let id = t.create("mssql", settings, secrets(password.clone())).await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");
    let r = t
        .query(
            &id,
            json!({ "sql": "SELECT CAST(9007199254740993 AS BIGINT) AS gross, CAST(1.5 AS DECIMAL(4,2)) AS d, \
                                    $land AS land, SYSUTCDATETIME() AS jetzt, CAST(1 AS BIT) AS ja \
                                    WHERE SYSUTCDATETIME() > $__timeFrom" }),
        )
        .await;
    assert_eq!(types(&r), ["int64", "decimal", "string", "time", "bool"], "{r}");
    assert_eq!(r["result"]["frame"]["fields"][1]["values"][0], "1.50", "{r}");
    assert_eq!(r["result"]["frame"]["fields"][2]["values"][0], "Österreich");
    // Decimals keep every digit and their scale; a DATE is a day.
    let exact = t
        .query(
            &id,
            json!({ "sql": "SELECT CAST('12345678901234567.8901' AS DECIMAL(30,4)) AS n, \
                    CAST(-0.05 AS NUMERIC(5,3)) AS k, CAST('2026-10-25' AS DATE) AS d" }),
        )
        .await;
    assert_eq!(types(&exact), ["decimal", "decimal", "date"], "{exact}");
    let fields = &exact["result"]["frame"]["fields"];
    assert_eq!(fields[0]["values"][0], "12345678901234567.8901", "{exact}");
    assert_eq!(fields[1]["values"][0], "-0.050", "{exact}");
    assert_eq!(fields[2]["values"][0], 1_792_886_400_000_i64, "{exact}");
    for sql in [
        "SELECT * INTO neu FROM sys.objects",
        "SELECT * FROM OPENROWSET('SQLNCLI', 'x', 'SELECT 1') AS r",
        "SELECT name FROM sys.objects WITH (TABLOCKX)",
        "SELECT name FROM sys.objects WITH (UPDLOCK, HOLDLOCK)",
        "SELECT o.name FROM sys.objects o JOIN sys.columns c WITH (XLOCK) ON c.object_id = o.object_id",
        "SELECT name FROM sys.objects OPTION (TABLE HINT (sys.objects, TABLOCKX))",
        "SELECT NEXT VALUE FOR dbo.s",
        "SELECT name FROM sys.objects OPTION/**/(TABLE HINT (sys.objects, TABLOCKX))",
        "SELECT o.name FROM sys.objects o (TABLOCKX)",
        "SELECT j.[key] FROM sys.objects o CROSS APPLY OPENJSON('[1]') j OPTION (TABLE HINT (o, TABLOCKX))",
    ] {
        assert_eq!(t.query(&id, json!({ "sql": sql })).await["error"]["code"], "query_rejected", "{sql}");
    }
    for sql in [
        "SELECT TOP 1 name FROM sys.objects WITH (NOLOCK)",
        "SELECT TOP 1 'option (x)' AS a FROM sys.objects WITH (READUNCOMMITTED)",
        "SELECT TOP 1 o.name FROM sys.objects o (NOLOCK)",
        "SELECT TOP 1 [option].name FROM sys.objects AS [option] WITH (NOLOCK)",
    ] {
        let ok = t.query(&id, json!({ "sql": sql })).await;
        assert!(ok["result"].is_object(), "{sql}: {ok}");
    }
    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "tables");

    // A query past its time limit is cancelled on the server, and the source stays usable.
    let (status, body) = t
        .send(Method::PATCH, &format!("/datasources/{id}"), Some(json!({ "settings": { "host": host, "port": port, "database": database, "user": user, "trustServerCertificate": true, "queryTimeoutSecs": 1 } })))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let slow = t
        .query(
            &id,
            json!({ "sql": "SELECT COUNT_BIG(*) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b \
                       CROSS JOIN sys.all_objects c CROSS JOIN sys.all_objects d \
                       WHERE CHECKSUM(a.name, b.name, c.name, d.name) = 42" }),
        )
        .await;
    assert_eq!(slow["error"]["code"], "query_timeout", "{slow}");
    let after = t.query(&id, json!({ "sql": "SELECT 1 AS eins" })).await;
    assert!(after["result"].is_object(), "{after}");

    // More queries at once than the pool holds connections: they wait for a free one and all
    // answer, on connections the pool hands out again.
    let many = (0..10).map(|i| t.query(&id, json!({ "sql": format!("SELECT {i} AS n") })));
    for (i, r) in futures_util::future::join_all(many).await.into_iter().enumerate() {
        assert_eq!(r["result"]["frame"]["fields"][0]["values"][0], i, "{r}");
    }

    // A wrong password is a refused login (error 18456), without the password.
    let wrong = format!("{}-falsch", password.clone().unwrap_or_default());
    let settings =
        json!({ "host": host, "port": port, "database": database, "user": user, "trustServerCertificate": true });
    let bad = t.create_named("mssql-falsch", "mssql", settings, json!({ "password": wrong })).await;
    let h = t.health(&bad).await;
    assert_eq!((h["ok"].clone(), h["reason"].clone()), (json!(false), json!("source.auth_failed")), "{h}");
    assert!(!h.to_string().contains(&wrong), "{h}");
    t.finish().await;
}

#[tokio::test]
async fn prometheus_range_and_instant_queries() {
    let Some(url) = env("KALZIT_TEST_PROMETHEUS_URL") else { return };
    let t = T::new(None).await;
    let id = t.create("prometheus", json!({ "url": url }), json!({})).await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let body = json!({
        "queries": [
            { "refId": "R", "datasourceId": id, "query": { "expr": "vector(1)" } },
            { "refId": "I", "datasourceId": id, "query": { "expr": "time()", "instant": true } }
        ],
        "timeRange": { "from": now - 600_000, "to": now }
    });
    let (status, body) = t.send(Method::POST, "/query", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["results"]["R"]["result"]["frame"]["fields"][0]["type"], "time", "{body}");
    assert_eq!(body["results"]["I"]["result"]["frame"]["fields"][1]["type"], "number", "{body}");
    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "metrics", "{schema}");
    t.finish().await;
}

/// Runs Cypher on the test database directly (auto-commit), to set up data Kalzit then only reads.
async fn bolt_setup(url: &str, statements: &[&str]) {
    let (host, port, user, password, _) = parts(url);
    let policy = kalzit::datasources::targets::TargetPolicy::new(
        &std::env::temp_dir().join("kalzit-none"),
        "sqlite::memory:",
        &[],
        &[],
    );
    let opts = kalzit::datasources::bolt::ConnectOptions {
        host: &host,
        port,
        user: (!user.is_empty()).then_some(user.as_str()),
        password: password.as_deref(),
        tls: None,
        timeout: std::time::Duration::from_secs(10),
    };
    let mut c = kalzit::datasources::bolt::connect(&policy, opts).await.unwrap();
    for s in statements {
        c.run_auto(s, None).await.unwrap_or_else(|e| panic!("{s}: {e}"));
        c.pull(-1, 1 << 20, |_, _| true).await.unwrap();
    }
}

fn graph_settings(url: &str, extra: Value) -> (Value, Value) {
    let (host, port, user, password, _) = parts(url);
    let mut settings = json!({ "host": host, "port": port });
    if !user.is_empty() {
        settings["user"] = json!(user);
    }
    for (k, v) in extra.as_object().unwrap() {
        settings[k] = v.clone();
    }
    (settings, secrets(password))
}

const GRAPH_SETUP: &[&str] = &[
    "MATCH (n:KalzitTest) DETACH DELETE n",
    "CREATE (a:KalzitTest:Person {name: 'Ana', gross: 9007199254740993, seit: date('2024-01-01')})-[:KENNT {seit: 2020, am: datetime('2024-03-01T12:00:00Z')}]->(b:KalzitTest:Person {name: 'Bo'})",
    // More values than a template offers at once (200), and one list a choice leaves out.
    "MATCH (n:KalzitChoice) DETACH DELETE n",
    "UNWIND range(1, 205) AS i CREATE (:KalzitChoice {name: 'Wert ' + toString(1000 + i)})",
    "CREATE (:KalzitChoice {name: ['eine', 'Liste']})",
];

/// The checks both Bolt kinds share: graph and frame answers, native types, refusals, schema.
async fn graph_reads(t: &T, id: &str) {
    let r = t.query(id, json!({ "cypher": "MATCH p = (a:KalzitTest {name: 'Ana'})-[:KENNT]->(b) RETURN p" })).await;
    let graph = &r["result"]["graph"];
    assert_eq!(r["result"]["shape"], "graph", "{r}");
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 2, "{r}");
    assert_eq!(graph["edges"][0]["type"], "KENNT", "{r}");
    assert_eq!(graph["edges"][0]["properties"]["seit"], 2020, "{r}");
    assert_eq!(graph["paths"][0]["nodes"].as_array().unwrap().len(), 2, "{r}");
    let ana = graph["nodes"].as_array().unwrap().iter().find(|n| n["properties"]["name"] == "Ana").unwrap();
    assert_eq!(ana["properties"]["gross"], json!({ "$type": "int64", "value": "9007199254740993" }), "{r}");
    assert_eq!(ana["properties"]["seit"], json!({ "$type": "date", "value": "2024-01-01" }), "{r}");

    let r = t
        .query(
            id,
            json!({ "cypher": "MATCH (n:KalzitTest) WHERE n.name = $land OR n.name IS NOT NULL \
                               RETURN n.name AS name, n.gross AS g, $__timeFrom AS ab ORDER BY name" }),
        )
        .await;
    assert_eq!(types(&r), ["string", "int64", "time"], "{r}");
    let fields = &r["result"]["frame"]["fields"];
    assert_eq!(fields[0]["values"], json!(["Ana", "Bo"]), "{r}");
    assert_eq!(fields[2]["values"][0], 1_700_000_000_000_i64, "{r}");

    for q in [
        "MATCH (n) DETACH DELETE n",
        "CREATE (n:KalzitTest)",
        "MATCH (n:KalzitTest) SET n.x = 1",
        "MATCH (n) CALL { WITH n MERGE (m:KalzitTest) } RETURN n",
        "LOAD CSV FROM 'file:///etc/passwd' AS l RETURN l",
    ] {
        assert_eq!(t.query(id, json!({ "cypher": q })).await["error"]["code"], "query_rejected", "{q}");
    }
    let count = t.query(id, json!({ "cypher": "MATCH (n:KalzitTest) RETURN count(n) AS c" })).await;
    assert_eq!(count["result"]["frame"]["fields"][0]["values"][0], "2", "nothing changed: {count}");
    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "graph", "{schema}");
    assert!(schema["labels"].as_array().unwrap().contains(&json!("KalzitTest")), "{schema}");
    assert!(schema["edgeTypes"].as_array().unwrap().contains(&json!("KENNT")), "{schema}");
    graph_variables(t, id).await;
}

/// The graph schema as a graph, EXPLAIN and PROFILE as plan trees, and patterns: compiled with
/// bound values, run, read back, refused where they are not one, and saved as a search template.
async fn graph_patterns_schema_plans(t: &T, id: &str, kind: &str) {
    // Schema: labels and types with counts and properties, and how they connect.
    let (status, s) = t.send(Method::GET, &format!("/datasources/{id}/graph-schema?refresh=true"), None).await;
    assert_eq!(status, StatusCode::OK, "{s}");
    let expected_sources: &[&str] = if kind == "neo4j" { &["procedures"] } else { &["schemaInfo", "sample"] };
    assert!(expected_sources.contains(&s["source"].as_str().unwrap()), "{s}");
    let label =
        s["labels"].as_array().unwrap().iter().find(|l| l["name"] == "KalzitTest").unwrap_or_else(|| panic!("{s}"));
    assert!(label["count"].as_u64().unwrap() >= 2, "{s}");
    let name =
        label["properties"].as_array().unwrap().iter().find(|p| p["name"] == "name").unwrap_or_else(|| panic!("{s}"));
    assert!(name["types"].as_array().unwrap().contains(&json!("string")), "{s}");
    assert!(s["edgeTypes"].as_array().unwrap().iter().any(|e| e["name"] == "KENNT"), "{s}");
    assert!(s["links"].as_array().unwrap().iter().any(|l| l["type"] == "KENNT" && l["from"] == "KalzitTest"), "{s}");
    let (status, again) = t.send(Method::GET, &format!("/datasources/{id}/graph-schema"), None).await;
    assert_eq!((status, again["readAt"].clone()), (StatusCode::OK, s["readAt"].clone()), "kept for a while");

    // Plans: EXPLAIN reads the plan, PROFILE runs the query and counts.
    let plan_path = format!("/datasources/{id}/plan");
    let plan = |mode: &str, cypher: &str| {
        let body = json!({ "query": { "cypher": cypher }, "mode": mode, "variables": { "n": "Ana" } });
        t.send(Method::POST, &plan_path, Some(body))
    };
    let cypher = "MATCH (a:KalzitTest)-[:KENNT]->(b) WHERE a.name = $n RETURN b";
    for mode in ["explain", "profile"] {
        let (status, p) = plan(mode, cypher).await;
        assert_eq!(status, StatusCode::OK, "{p}");
        assert_eq!((p["available"].clone(), p["mode"].clone()), (json!(true), json!(mode)), "{p}");
        assert!(!p["root"]["operator"].as_str().unwrap().is_empty(), "{p}");
        assert!(!p["root"]["children"].as_array().unwrap().is_empty(), "{p}");
        if mode == "profile" {
            assert!(p["root"]["rows"].is_u64(), "{p}");
        }
    }
    let (status, p) = plan("profile", &format!("PROFILE {cypher}")).await;
    assert_eq!((status, p["query"].clone()), (StatusCode::OK, json!(cypher)), "{p}");
    for write in ["MATCH (n:KalzitTest) DETACH DELETE n", "MATCH (n:KalzitTest) SET n.x = 1", "CREATE (n:KalzitTest)"] {
        let (status, p) = plan("profile", write).await;
        assert_eq!(
            (status, p["error"]["code"].clone()),
            (StatusCode::UNPROCESSABLE_ENTITY, json!("query_rejected")),
            "{write}: {p}"
        );
    }

    // A pattern: values are parameters, also ones written to break out of the query.
    let pattern = json!({
        "nodes": [
            { "id": "a", "labels": ["KalzitTest"], "conditions": [{ "property": "name", "op": "eq", "value": { "param": "wer" } }] },
            { "id": "b", "labels": ["Person"] }
        ],
        "edges": [{ "id": "e", "from": "a", "to": "b", "types": ["KENNT"], "conditions": [
            { "property": "seit", "op": "ge", "value": { "value": 2000 } }
        ] }],
        "parameters": [{ "name": "wer", "type": "string" }]
    });
    let r = t.query_with(id, json!({ "pattern": pattern }), json!({ "wer": "Ana" })).await;
    let graph = &r["result"]["graph"];
    assert_eq!(graph["nodes"].as_array().map(Vec::len), Some(2), "{r}");
    assert_eq!(graph["edges"][0]["type"], "KENNT", "{r}");
    for attack in ["Ana' OR 1=1 //", "Ana\"}) MATCH (m) DETACH DELETE m //", "$wer"] {
        let r = t.query_with(id, json!({ "pattern": pattern }), json!({ "wer": attack })).await;
        assert_eq!(r["result"]["graph"]["nodes"].as_array().map_or(0, Vec::len), 0, "{attack}: {r}");
    }
    let r = t.query_with(id, json!({ "pattern": pattern }), json!({})).await;
    assert_eq!(r["error"]["reason"], "pattern.parameter_missing", "{r}");
    // "Zeitraum des Dashboards": the edge's time lies in the run's range, and not in another one.
    let mut in_range = pattern.clone();
    in_range["edges"][0]["conditions"] = json!([{ "property": "am", "op": "inRange" }]);
    let r = t.query_with(id, json!({ "pattern": in_range }), json!({ "wer": "Ana" })).await;
    assert_eq!(r["result"]["graph"]["edges"].as_array().map(Vec::len), Some(1), "{r}");
    let body = json!({
        "queries": [{ "refId": "A", "datasourceId": id, "query": { "pattern": in_range } }],
        "timeRange": { "from": 1_720_000_000_000_i64, "to": 1_800_000_000_000_i64 },
        "variables": { "wer": "Ana" }
    });
    let (status, later) = t.send(Method::POST, "/query", Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{later}");
    let edges = later["results"]["A"]["result"]["graph"]["edges"].as_array().map_or(0, Vec::len);
    assert_eq!(edges, 0, "{later}");
    // Bulk ids: the database's own, pasted one per line.
    let ana = graph["nodes"].as_array().unwrap().iter().find(|n| n["properties"]["name"] == "Ana").unwrap();
    let by_id = json!({
        "nodes": [{ "id": "a", "ids": { "param": "ids" } }],
        "parameters": [{ "name": "ids", "type": "idList" }]
    });
    let pasted = format!("{}\nunbekannt-1\n", ana["id"].as_str().unwrap());
    let pasted = if kind == "memgraph" { format!("{}\n99999999", ana["id"].as_str().unwrap()) } else { pasted };
    let r = t.query_with(id, json!({ "pattern": by_id }), json!({ "ids": pasted })).await;
    assert_eq!(r["result"]["graph"]["nodes"].as_array().map(Vec::len), Some(1), "{r}");
    // "1 von 2 gefunden": how many of the pasted values the result holds.
    let notice = |r: &Value, code: &str| {
        r["result"]["graph"]["notices"].as_array().and_then(|n| n.iter().find(|n| n["code"] == code).cloned())
    };
    let found = notice(&r, "pattern.values_found").unwrap_or_else(|| panic!("{r}"));
    assert_eq!((found["params"]["found"].clone(), found["params"]["total"].clone()), (json!("1"), json!("2")), "{r}");
    // The limit reached is said, not counted; counting is a query of its own.
    let all = json!({ "nodes": [{ "id": "n", "labels": ["KalzitTest"] }], "limit": 1 });
    let r = t.query_with(id, json!({ "pattern": all }), json!({})).await;
    assert!(notice(&r, "pattern.limit_reached").is_some(), "{r}");
    let mut counted = all.clone();
    counted["count"] = json!(true);
    let r = t.query_with(id, json!({ "pattern": counted }), json!({})).await;
    assert_eq!(r["result"]["frame"]["fields"][0]["values"][0].to_string().trim_matches('"'), "2", "{r}");
    let body = json!({ "label": "KalzitTest" });
    let (status, c) = t.send(Method::POST, &format!("/datasources/{id}/graph-schema/count"), Some(body)).await;
    assert_eq!((status, c["count"].clone()), (StatusCode::OK, json!(2)), "{c}");
    // A path longer than the server allows is refused in plain words.
    let long = json!({ "nodes": [{ "id": "a" }, { "id": "b" }],
                       "edges": [{ "id": "e", "from": "a", "to": "b", "minHops": 1, "maxHops": 7 }] });
    let r = t.query_with(id, json!({ "pattern": long }), json!({})).await;
    assert_eq!(
        (r["error"]["reason"].clone(), r["error"]["params"]["max"].clone()),
        (json!("pattern.hops_invalid"), json!("6")),
        "{r}"
    );
    // A plan of a pattern is the plan of its Cypher.
    let body = json!({ "query": { "pattern": pattern }, "mode": "explain", "variables": { "wer": "Ana" } });
    let (status, p) = t.send(Method::POST, &format!("/datasources/{id}/plan"), Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{p}");
    assert!(p["query"].as_str().unwrap().starts_with("MATCH kz_p0 = "), "{p}");

    // Compile shows the text; the way back reads it, and refuses what is not a pattern.
    let body = json!({ "pattern": pattern, "variables": { "wer": "Ana" } });
    let (status, c) = t.send(Method::POST, &format!("/datasources/{id}/patterns/compile"), Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{c}");
    assert_eq!(c["parameters"], json!({ "wer": "Ana", "kz_v0": 2000 }), "{c}");
    let body = json!({ "text": c["text"], "parameters": c["parameters"] });
    let (status, back) = t.send(Method::POST, &format!("/datasources/{id}/patterns/parse"), Some(body)).await;
    assert_eq!((status, back["representable"].clone()), (StatusCode::OK, json!(true)), "{back}");
    assert_eq!(back["pattern"]["edges"][0]["conditions"][0]["value"], json!({ "value": 2000 }), "{back}");
    let body = json!({ "text": "MATCH (a) WHERE a.x = 1 OR a.y = 2 RETURN a" });
    let (_, back) = t.send(Method::POST, &format!("/datasources/{id}/patterns/parse"), Some(body)).await;
    assert_eq!(
        (back["representable"].clone(), back["reason"].clone()),
        (json!(false), json!("pattern.not_representable"))
    );
    let body = json!({ "pattern": { "nodes": [{ "id": "a" }, { "id": "b" }] } });
    let (status, e) = t.send(Method::POST, &format!("/datasources/{id}/patterns/compile"), Some(body)).await;
    assert_eq!(
        (status, e["error"]["reason"].clone()),
        (StatusCode::UNPROCESSABLE_ENTITY, json!("pattern.not_connected"))
    );

    // Saved as a search template, it runs with a value for its parameter.
    let model = json!({
        "schemaVersion": 1, "title": "Bekannte von $wer",
        "targets": [{ "refId": "A", "datasourceId": id, "query": { "pattern": pattern } }],
        "visualization": { "type": "table" }
    });
    let (status, a) = t.send(Method::POST, "/analyses", Some(json!({ "model": model }))).await;
    assert_eq!(status, StatusCode::CREATED, "{a}");
    let body = json!({ "timeRange": { "from": 1_700_000_000_000_i64, "to": 1_800_000_000_000_i64 }, "variables": { "wer": "Ana" } });
    let (status, r) = t.send(Method::POST, &format!("/analyses/{}/query", a["id"].as_str().unwrap()), Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["results"]["A"]["result"]["graph"]["nodes"].as_array().map(Vec::len), Some(2), "{r}");
    // "Auswahl aus Werten": the template offers the values of one property, searched.
    let mut with_choices = pattern.clone();
    with_choices["parameters"][0]["choices"] = json!({ "label": "KalzitTest", "property": "name" });
    let model = json!({
        "schemaVersion": 1, "title": "Bekannte von $wer",
        "targets": [{ "refId": "A", "datasourceId": id, "query": { "pattern": with_choices } }],
        "visualization": { "type": "table" }
    });
    let (status, a) = t.send(Method::POST, "/analyses", Some(json!({ "model": model }))).await;
    assert_eq!(status, StatusCode::CREATED, "{a}");
    let path = format!("/analyses/{}/parameters/wer/choices", a["id"].as_str().unwrap());
    let (status, c) = t.send(Method::POST, &path, Some(json!({}))).await;
    assert_eq!(
        (status, c["values"].clone(), c["more"].clone()),
        (StatusCode::OK, json!(["Ana", "Bo"]), json!(false)),
        "{c}"
    );
    let (_, c) = t.send(Method::POST, &path, Some(json!({ "search": "b' OR 1=1 //" }))).await;
    assert_eq!(c["values"], json!([]), "{c}");
    let (_, c) = t.send(Method::POST, &path, Some(json!({ "search": "B" }))).await;
    assert_eq!(c["values"], json!(["Bo"]), "{c}");
    // More than 200 values: the first 200 in order, and `more`; a list value is left out.
    let mut many = pattern.clone();
    many["parameters"][0]["choices"] = json!({ "label": "KalzitChoice", "property": "name" });
    let model = json!({
        "schemaVersion": 1, "title": "Werte",
        "targets": [{ "refId": "A", "datasourceId": id, "query": { "pattern": many } }],
        "visualization": { "type": "table" }
    });
    let (_, a) = t.send(Method::POST, "/analyses", Some(json!({ "model": model }))).await;
    let path = format!("/analyses/{}/parameters/wer/choices", a["id"].as_str().unwrap());
    let (status, c) = t.send(Method::POST, &path, Some(json!({}))).await;
    assert_eq!((status, c["more"].clone()), (StatusCode::OK, json!(true)), "{c}");
    let values = c["values"].as_array().unwrap();
    assert_eq!(
        (values.len(), values[0].clone(), values[199].clone()),
        (200, json!("Wert 1001"), json!("Wert 1200")),
        "{c}"
    );
    let (_, c) = t.send(Method::POST, &path, Some(json!({ "search": "wert 12" }))).await;
    assert_eq!((c["values"].as_array().map(Vec::len), c["more"].clone()), (Some(6), json!(false)), "{c}");

    let count = t.query(id, json!({ "cypher": "MATCH (n:KalzitTest) RETURN count(n) AS c" })).await;
    assert_eq!(count["result"]["frame"]["fields"][0]["values"][0], "2", "nothing changed: {count}");
}

/// A dashboard on the graph source: a free (textbox) variable may not name a label or property,
/// a custom one may; a query variable reads its options from the graph through `valuesFrom`.
async fn graph_dashboard_variables(t: &T, id: &str) {
    let panel = |pid: &str, cypher: &str| {
        json!({
            "id": pid, "type": "table", "title": pid, "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
            "targets": [{ "refId": "A", "datasourceId": id, "query": { "cypher": cypher } }],
            "transformations": [], "options": {}, "fieldConfig": {}
        })
    };
    let model = json!({
        "schemaVersion": 1, "title": "Graph-Variablen", "timeRange": { "from": "now-6h", "to": "now" },
        "variables": [
            { "name": "frei", "type": "textbox" },
            { "name": "label", "type": "custom", "options": ["KalzitTest", "Person"] },
            { "name": "person", "type": "query", "datasourceId": id,
              "query": { "cypher": "MATCH (n:KalzitTest) RETURN n ORDER BY n.name" },
              "valuesFrom": { "from": "nodes", "label": "Person", "value": "name", "text": "name" } },
            { "name": "flach", "type": "query", "datasourceId": id,
              "query": { "cypher": "MATCH (n:KalzitTest) RETURN n" } }
        ],
        "panels": [
            panel("frei_label", "MATCH (n:$($frei)) RETURN count(n) AS c"),
            panel("frei_key", "MATCH (n:KalzitTest) RETURN n[$frei] AS v"),
            panel("custom_label", "MATCH (n:$($label)) RETURN count(n) AS c")
        ]
    });
    let (status, dashboard) = t.send(Method::POST, "/dashboards", Some(json!({ "model": model }))).await;
    assert_eq!(status, StatusCode::CREATED, "{dashboard}");
    let dashboard = dashboard["id"].as_str().unwrap();
    let range = json!({ "from": 1_700_000_000_000_i64, "to": 1_800_000_000_000_i64 });
    for (pid, variables) in [("frei_label", json!({ "frei": "KalzitTest" })), ("frei_key", json!({ "frei": "name" }))] {
        let body = json!({ "timeRange": range, "variables": variables });
        let (status, r) =
            t.send(Method::POST, &format!("/dashboards/{dashboard}/panels/{pid}/query"), Some(body)).await;
        assert_eq!(status, StatusCode::OK, "{r}");
        assert_eq!(r["results"]["A"]["error"]["reason"], "cypher.variable_identifier", "{pid}: {r}");
    }
    let body = json!({ "timeRange": range, "variables": { "label": "KalzitTest" } });
    let (status, r) =
        t.send(Method::POST, &format!("/dashboards/{dashboard}/panels/custom_label/query"), Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["results"]["A"]["result"]["frame"]["fields"][0]["values"][0], "2", "{r}");

    let body = json!({ "timeRange": range, "variables": {} });
    let (status, r) =
        t.send(Method::POST, &format!("/dashboards/{dashboard}/variables/person/options"), Some(body.clone())).await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["options"], json!([{ "value": "Ana", "label": "Ana" }, { "value": "Bo", "label": "Bo" }]), "{r}");
    let (status, r) =
        t.send(Method::POST, &format!("/dashboards/{dashboard}/variables/flach/options"), Some(body)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{r}");
    assert_eq!(r["error"]["reason"], "variables.not_a_frame", "{r}");
}

/// Variables reach Cypher as Bolt parameters: a value, a list for a multi-value variable, and text
/// written to break out of a string, which stays one value and matches nothing.
async fn graph_variables(t: &T, id: &str) {
    let names = |r: &Value| r["result"]["frame"]["fields"][0]["values"].clone();
    let by_name = json!({ "cypher": "MATCH (n:KalzitTest) WHERE n.name = $kunde RETURN n.name AS name ORDER BY name" });
    let r = t.query_with(id, by_name.clone(), json!({ "kunde": "Ana" })).await;
    assert_eq!(names(&r), json!(["Ana"]), "{r}");
    for attack in
        ["Ana' OR 1=1 //", "Ana\" OR true //", "x'}) MATCH (m) DETACH DELETE m //", "Ana` OR true //", "$kunde"]
    {
        let r = t.query_with(id, by_name.clone(), json!({ "kunde": attack })).await;
        assert!(r["result"].is_object(), "{attack}: {r}");
        let rows = r["result"]["frame"]["fields"][0]["values"].as_array().map_or(0, Vec::len);
        assert_eq!(rows, 0, "{attack} is one value: {r}");
    }
    let listed =
        json!({ "cypher": "MATCH (n:KalzitTest) WHERE n.name IN $kunden RETURN n.name AS name ORDER BY name" });
    let r = t.query_with(id, listed, json!({ "kunden": ["Bo", "Ana", "Ana' OR 1=1 //"] })).await;
    assert_eq!(names(&r), json!(["Ana", "Bo"]), "{r}");
    let missing = t.query_with(id, by_name, json!({})).await;
    assert_eq!(missing["error"]["reason"], "cypher.variable_missing", "{missing}");
    let count = t.query(id, json!({ "cypher": "MATCH (n:KalzitTest) RETURN count(n) AS c" })).await;
    assert_eq!(count["result"]["frame"]["fields"][0]["values"][0], "2", "nothing changed: {count}");
}

#[tokio::test]
async fn neo4j_reads_graphs_in_read_transactions() {
    let Some(url) = env("KALZIT_TEST_NEO4J_URL") else { return };
    bolt_setup(&url, GRAPH_SETUP).await;
    let t = T::new(None).await;
    let (settings, secrets) = graph_settings(&url, json!({}));
    let id = t.create("neo4j", settings.clone(), secrets).await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");
    assert_eq!(h["reason"], "health.connected", "{h}");
    assert_eq!(h["params"]["engine"], "Neo4j", "{h}");
    graph_reads(&t, &id).await;
    graph_dashboard_variables(&t, &id).await;
    graph_patterns_schema_plans(&t, &id, "neo4j").await;

    // The node limit cuts the graph with a reason.
    let mut limited = settings;
    limited["maxNodes"] = json!(1);
    let (status, body) =
        t.send(Method::PATCH, &format!("/datasources/{id}"), Some(json!({ "settings": limited }))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let r = t.query(&id, json!({ "cypher": "MATCH (n:KalzitTest) RETURN n" })).await;
    assert_eq!(r["result"]["graph"]["truncated"]["reason"], "graph.node_limit", "{r}");

    // A wrong password is a refused login (Neo.ClientError.Security.Unauthorized). Only once:
    // Neo4j locks a login out for a while after several failed attempts.
    let (mut settings, _) = graph_settings(&url, json!({}));
    settings["maxNodes"] = json!(10);
    let bad = t.create_named("neo4j-falsch", "neo4j", settings, json!({ "password": "kalzit-falsch-1" })).await;
    let h = t.health(&bad).await;
    assert_eq!((h["ok"].clone(), h["reason"].clone()), (json!(false), json!("source.auth_failed")), "{h}");
    assert!(!h.to_string().contains("kalzit-falsch-1"), "{h}");
}

#[tokio::test]
async fn memgraph_refuses_users_who_may_write_unless_allowed() {
    let Some(url) = env("KALZIT_TEST_MEMGRAPH_URL") else { return };
    bolt_setup(&url, GRAPH_SETUP).await;
    let t = T::new(None).await;
    // The CI container has no users, so anyone may write: refused by default.
    let (settings, secrets) = graph_settings(&url, json!({}));
    let strict = t.create("memgraph", settings, secrets).await;
    let h = t.health(&strict).await;
    assert_eq!(h["ok"], false, "{h}");
    assert_eq!(h["reason"], "memgraph.user_can_write", "{h}");
    let r = t.query(&strict, json!({ "cypher": "MATCH (n) RETURN n LIMIT 1" })).await;
    assert_eq!(r["error"]["reason"], "memgraph.user_can_write", "{r}");

    let (settings, secrets) = graph_settings(&url, json!({ "allowWriteCapableUser": true }));
    let body = json!({ "name": "Memgraph erlaubt", "kind": "memgraph", "settings": settings, "secrets": secrets });
    let (status, created) = t.send(Method::POST, "/datasources", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id = created["id"].as_str().unwrap().to_string();
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");
    assert_eq!(h["reason"], "health.connected_write_capable", "{h}");
    assert!(h["params"]["privileges"].as_str().unwrap().contains("CREATE"), "{h}");
    graph_reads(&t, &id).await;
    graph_patterns_schema_plans(&t, &id, "memgraph").await;
}

const STEPS_SETUP: &[&str] = &[
    "MATCH (n:KalzitSteps) DETACH DELETE n",
    "CREATE (k1:KalzitSteps:GsKunde {name: 'Anna'}), (k2:KalzitSteps:GsKunde {name: 'Ben'}), \
     (k3:KalzitSteps:GsKunde {name: 'Cem'}), (p1:KalzitSteps:GsProdukt {name: 'Abo'}), \
     (p2:KalzitSteps:GsProdukt {name: 'Dock'}), (p3:KalzitSteps:GsProdukt {nr: 3}), (x:KalzitSteps), \
     (k1)-[:GS_KAUFTE]->(p1), (k1)-[:GS_KAUFTE]->(p2), (k2)-[:GS_KAUFTE]->(p1), (k2)-[:GS_KAUFTE]->(p2), \
     (k3)-[:GS_KAUFTE]->(p1), (k3)-[:GS_KAUFTE]->(p3), (k1)-[:GS_KENNT]->(k2), (k3)-[:GS_MAG]->(k3)",
];

impl T {
    /// One query with graph steps (`QueryItem.steps`), its outcome.
    async fn query_steps(&self, id: &str, cypher: &str, steps: Value) -> Value {
        self.query_steps_limited(id, cypher, steps, None).await
    }

    /// `query_steps` with the row limit `limit`.
    async fn query_steps_limited(&self, id: &str, cypher: &str, steps: Value, limit: Option<u32>) -> Value {
        let mut item = json!({ "refId": "A", "datasourceId": id, "query": { "cypher": cypher }, "steps": steps });
        if let Some(limit) = limit {
            item["limit"] = json!(limit);
        }
        let body = json!({
            "queries": [item],
            "timeRange": { "from": 1_700_000_000_000_i64, "to": 1_800_000_000_000_i64 },
            "variables": {}
        });
        let (status, body) = self.send(Method::POST, "/query", Some(body)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["results"]["A"].clone()
    }
}

/// Values agree; numbers as numbers (the database's counts arrive as 64-bit integers).
fn same_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same_value(a, b)),
        _ => a == b,
    }
}

/// The ids of a graph's nodes or edges, sorted.
fn ids(graph: &Value, what: &str) -> Vec<String> {
    let mut out: Vec<String> =
        graph[what].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap().to_string()).collect();
    out.sort();
    out
}

/// Graph steps run in the database answer what the server's engine answers on the same graph:
/// the query with named columns runs the step in Cypher, the same query with `RETURN *` or an
/// unnamed expression (whose columns Kalzit does not name) runs it on the server. Also for a query
/// that returns only relationships, whose end nodes both count as nodes without labels.
async fn graph_steps(t: &T, id: &str) {
    let named = "MATCH (n:KalzitSteps) OPTIONAL MATCH (n)-[r]->(m:KalzitSteps) RETURN n, r, m";
    let star = "MATCH (n:KalzitSteps) OPTIONAL MATCH (n)-[r]->(m:KalzitSteps) RETURN *";
    let rels = "MATCH (:GsKunde)-[r]->(:KalzitSteps) RETURN r";
    let rels_unnamed = "MATCH (:GsKunde)-[r]->(:KalzitSteps) RETURN [r][0]";
    let one = |step: Value| {
        let mut s = step;
        s["id"] = json!("s");
        s["frame"] = json!("A");
        json!([s])
    };
    for step in [
        json!({ "type": "countLabels" }),
        json!({ "type": "countEdgeTypes" }),
        json!({ "type": "degreeDistribution" }),
        json!({ "type": "degreeDistribution", "direction": "in" }),
        json!({ "type": "topDegree", "n": 3 }),
        json!({ "type": "topDegree", "n": 2, "label": "GsProdukt", "direction": "in" }),
        json!({ "type": "sharedNeighbours", "label": "GsKunde", "via": "GsProdukt", "min": 1, "limit": 10, "name": "name" }),
        json!({ "type": "sharedNeighbours", "label": "GsKunde", "via": "GsProdukt", "edgeType": "GS_KAUFTE",
                "min": 2, "limit": 1 }),
    ]
    .into_iter()
    .flat_map(|step| [(step.clone(), named, star), (step, rels, rels_unnamed)])
    {
        let (step, named, star) = step;
        let db = t.query_steps(id, named, one(step.clone())).await;
        if db["steps"][0]["ranIn"] != "database" {
            // Why the database did not run it: the generated query run as a query says so.
            let kind = kalzit::analysis::parse_step(&one(step.clone())[0]).unwrap().kind;
            for dialect in [kalzit::analysis::pushdown::Dialect::Neo4j, kalzit::analysis::pushdown::Dialect::Memgraph] {
                let q = kalzit::analysis::pushdown::cypher(named, &kind, dialect, 10_000).unwrap();
                eprintln!("{dialect:?}:\n{q}\n=> {}", t.query(id, json!({ "cypher": q })).await);
            }
        }
        let server = t.query_steps(id, star, one(step.clone())).await;
        assert_eq!(db["steps"], json!([{ "id": "s", "ranIn": "database" }]), "{step}: {db}");
        assert_eq!(server["steps"], json!([{ "id": "s", "ranIn": "server" }]), "{step}: {server}");
        let (d, s) = (&db["result"], &server["result"]);
        assert_eq!(d["shape"], s["shape"], "{step}: {db} {server}");
        if d["shape"] == "graph" {
            assert_eq!(ids(&d["graph"], "nodes"), ids(&s["graph"], "nodes"), "{step}: {db} {server}");
            assert_eq!(ids(&d["graph"], "edges"), ids(&s["graph"], "edges"), "{step}: {db} {server}");
            continue;
        }
        let (df, sf) = (d["frame"]["fields"].as_array().unwrap(), s["frame"]["fields"].as_array().unwrap());
        assert_eq!(df.len(), sf.len(), "{step}: {db} {server}");
        for (a, b) in df.iter().zip(sf) {
            assert_eq!((&a["name"], &a["type"]), (&b["name"], &b["type"]), "{step}");
            assert!(same_value(&a["values"], &b["values"]), "{step} {}: {} vs {}", a["name"], a["values"], b["values"]);
        }
        // The inspector shows the Cypher that ran.
        assert!(d["frame"]["meta"]["executedQuery"].as_str().unwrap().contains("CALL"), "{db}");
    }
    let (named, star) = (
        "MATCH (n:KalzitSteps) OPTIONAL MATCH (n)-[r]->(m:KalzitSteps) RETURN n, r, m",
        "MATCH (n:KalzitSteps) OPTIONAL MATCH (n)-[r]->(m:KalzitSteps) RETURN *",
    );
    // The row limit holds in the database too, and a cut is said.
    for query in [named, star] {
        let r = t.query_steps_limited(id, query, one(json!({ "type": "countLabels" })), Some(3)).await;
        assert_eq!(r["result"]["frame"]["meta"]["rowsTruncated"], true, "{query}: {r}");
        let r = t.query_steps_limited(id, query, one(json!({ "type": "topDegree", "n": 2 })), Some(3)).await;
        assert!(r["result"]["graph"]["truncated"].is_object(), "{query}: {r}");
    }
    let r = t.query_steps_limited(id, named, one(json!({ "type": "countLabels" })), Some(1000)).await;
    assert_eq!(r["result"]["frame"]["meta"]["rowsTruncated"], false, "{r}");
    // What the counts are: the loop counts twice, the lone node has no edge.
    let r = t.query_steps(id, named, one(json!({ "type": "degreeDistribution" }))).await;
    let fields = &r["result"]["frame"]["fields"];
    assert!(same_value(&fields[0]["values"], &json!([0, 1, 2, 3, 4])), "{r}");
    assert!(same_value(&fields[1]["values"], &json!([1, 1, 1, 3, 1])), "{r}");
    let r = t.query_steps(id, named, one(json!({ "type": "countLabels" }))).await;
    assert_eq!(r["result"]["frame"]["fields"][0]["values"], json!(["KalzitSteps", "GsKunde", "GsProdukt"]), "{r}");

    // A chain: the first step in the database, the next on the server.
    let chain = json!([
        { "id": "t", "type": "topDegree", "frame": "A", "n": 3 },
        { "id": "c", "type": "countLabels", "frame": "A" },
        { "id": "f", "type": "toFrame", "frame": "A", "rows": "nodes", "columns": [{ "path": "name" }], "disabled": true }
    ]);
    let r = t.query_steps(id, named, chain).await;
    assert_eq!(r["steps"], json!([{ "id": "t", "ranIn": "database" }, { "id": "c", "ranIn": "server" }]), "{r}");
    assert_eq!(r["result"]["shape"], "frame", "{r}");
    // A step that fails keeps the result before it and says why.
    let failing = json!([
        { "id": "c", "type": "countLabels", "frame": "A" },
        { "id": "d", "type": "countLabels", "frame": "A" }
    ]);
    let r = t.query_steps(id, named, failing).await;
    assert_eq!(r["steps"][1]["error"]["reason"], "steps.not_graph", "{r}");
    assert_eq!(r["result"]["frame"]["fields"][0]["name"], "label", "{r}");
    // A query that writes stays refused, with or without its steps in the database.
    let r = t
        .query_steps(id, "MATCH (n:KalzitSteps) DETACH DELETE n RETURN n", one(json!({ "type": "countLabels" })))
        .await;
    assert_eq!(r["error"]["code"], "query_rejected", "{r}");
    // Steps that are no graph steps, or of another query, are refused with the request.
    let body = json!({
        "queries": [{ "refId": "A", "datasourceId": id, "query": { "cypher": named },
                      "steps": [{ "id": "x", "type": "calculate", "frame": "A", "name": "y", "expression": "1" }] }],
        "timeRange": { "from": 1_700_000_000_000_i64, "to": 1_800_000_000_000_i64 },
        "variables": {}
    });
    let (status, body) = t.send(Method::POST, "/query", Some(body)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["error"]["reason"], "query.steps", "{body}");
}

#[tokio::test]
async fn neo4j_runs_graph_steps_in_the_database() {
    let Some(url) = env("KALZIT_TEST_NEO4J_URL") else { return };
    bolt_setup(&url, STEPS_SETUP).await;
    let t = T::new(None).await;
    let (settings, secrets) = graph_settings(&url, json!({}));
    let id = t.create("neo4j", settings, secrets).await;
    graph_steps(&t, &id).await;
    t.finish().await;
}

#[tokio::test]
async fn memgraph_runs_graph_steps_in_the_database() {
    let Some(url) = env("KALZIT_TEST_MEMGRAPH_URL") else { return };
    bolt_setup(&url, STEPS_SETUP).await;
    let t = T::new(None).await;
    let (settings, secrets) = graph_settings(&url, json!({ "allowWriteCapableUser": true }));
    let id = t.create("memgraph", settings, secrets).await;
    graph_steps(&t, &id).await;
    t.finish().await;
}

/// A value of a conformance graph as Cypher text.
fn cypher_literal(v: &Value) -> String {
    match v {
        Value::String(s) => format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'")),
        other => other.to_string(),
    }
}

/// The graphs of the algorithm cases (`conformance.json`, "algorithmGraphs") in the database,
/// each node and edge named by its property `kz` and kept in the order of the file (`kzo`).
fn algorithm_setup(cases: &Value) -> Vec<String> {
    let mut statements = vec!["MATCH (n:KalzitAlgo) DETACH DELETE n".to_string()];
    for (name, graph) in cases["algorithmGraphs"].as_object().unwrap() {
        let mut parts = Vec::new();
        for (i, n) in graph["nodes"].as_array().unwrap().iter().enumerate() {
            let id = n["id"].as_str().unwrap();
            let labels: String =
                n["labels"].as_array().unwrap().iter().map(|l| format!(":{}", l.as_str().unwrap())).collect();
            let mut props = vec![format!("kzg: '{name}'"), format!("kz: '{id}'"), format!("kzo: {i}")];
            for (k, v) in n["properties"].as_object().unwrap() {
                props.push(format!("{k}: {}", cypher_literal(v)));
            }
            parts.push(format!("(n_{id}:KalzitAlgo{labels} {{{}}})", props.join(", ")));
        }
        for e in graph["edges"].as_array().unwrap() {
            let mut props = vec![format!("kz: '{}'", e["id"].as_str().unwrap())];
            for (k, v) in e["properties"].as_object().unwrap() {
                props.push(format!("{k}: {}", cypher_literal(v)));
            }
            parts.push(format!(
                "(n_{})-[:{} {{{}}}]->(n_{})",
                e["from"].as_str().unwrap(),
                e["type"].as_str().unwrap(),
                props.join(", "),
                e["to"].as_str().unwrap()
            ));
        }
        statements.push(format!("CREATE {}", parts.join(", ")));
    }
    statements
}

/// Whether the graph databases of the tests have their algorithm libraries (Neo4j with Graph
/// Data Science, Memgraph with MAGE), as in CI (`KALZIT_TEST_GRAPH_LIBRARIES=1`). Then every
/// step the library takes must run there; without the flag a missing library is no failure.
fn graph_libraries() -> bool {
    std::env::var("KALZIT_TEST_GRAPH_LIBRARIES").is_ok_and(|v| v == "1")
}

/// The algorithm cases of `conformance.json` in the database: where the source has its library
/// (Neo4j GDS, Memgraph MAGE) the step runs there and passes the case's checks for a library;
/// without it, or where the library has no read-only variant limited to the result, it runs on
/// the server and passes them exactly, with the reason in its place. Merging nodes by label is
/// left out: the test nodes carry the label `KalzitAlgo` too. With `graph_libraries()`, every
/// step that `library::route` sends to the library ran there (none fell back to the server),
/// and at least `min_in_database` of them did.
async fn graph_algorithms(t: &T, id: &str, lib: kalzit::analysis::algo::library::Library, min_in_database: usize) {
    use kalzit::analysis::algo::library;
    let cases: Value = serde_json::from_str(include_str!("../src/analysis/conformance.json")).unwrap();
    let required = graph_libraries();
    let mut in_database = 0;
    for case in cases["algorithms"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        if case["step"]["type"] == "mergeNodes" {
            continue;
        }
        let graph = case["graph"].as_str().unwrap();
        let query = format!(
            "MATCH (n:KalzitAlgo {{kzg: '{graph}'}}) WITH n ORDER BY n.kzo \
             OPTIONAL MATCH (n)-[r]->(m:KalzitAlgo) RETURN n, r, m ORDER BY n.kzo, r.kz"
        );
        // The step names nodes by the ids of the database.
        let plain = t.query(id, json!({ "cypher": query })).await;
        let ids: std::collections::BTreeMap<String, String> = plain["result"]["graph"]["nodes"]
            .as_array()
            .unwrap_or_else(|| panic!("{name}: {plain}"))
            .iter()
            .map(|n| (n["properties"]["kz"].as_str().unwrap().to_string(), n["id"].as_str().unwrap().to_string()))
            .collect();
        let mut step = case["step"].clone();
        let real =
            |v: &Value| json!(ids.get(v.as_str().unwrap()).cloned().unwrap_or_else(|| v.as_str().unwrap().to_string()));
        for key in ["from", "to"] {
            match step.get(key).cloned() {
                Some(Value::String(s)) => step[key] = real(&json!(s)),
                Some(Value::Array(list)) => step[key] = Value::Array(list.iter().map(real).collect()),
                _ => {}
            }
        }
        step["id"] = json!("s");
        step["frame"] = json!("A");
        let r = t.query_steps(id, &query, json!([step])).await;
        let place = &r["steps"][0];
        if let Some(want) = case.get("error") {
            assert_eq!(place["error"]["reason"], want["reason"], "{name}: {r}");
            continue;
        }
        assert!(place["error"].is_null(), "{name}: {r}");
        let in_library = place["ranIn"] == "database";
        if in_library {
            in_database += 1;
        } else {
            assert!(place["reason"].is_string(), "{name}: a step on the server says why: {r}");
        }
        if required {
            assert_ne!(place["reason"], library::reason::LIBRARY_FAILED, "{name}: the library failed: {r}");
            let kind = kalzit::analysis::parse_step(&step).unwrap().kind;
            let result: kalzit::shapes::GraphSet = serde_json::from_value(plain["result"]["graph"].clone()).unwrap();
            let routed = library::route(Some(lib), &kind, &result, &Default::default());
            if matches!(routed, Ok(Ok(_))) {
                assert!(in_library, "{name}: the library takes this step, but it ran on the server: {r}");
            }
        }
        let library_answer = in_library;
        let summary: kalzit::shapes::StepSummary = serde_json::from_value(place["summary"].clone()).unwrap();
        let graph: kalzit::shapes::GraphSet = match r["result"]["shape"].as_str() {
            Some("graph") => serde_json::from_value(r["result"]["graph"].clone()).unwrap(),
            _ => kalzit::shapes::GraphSet::default(),
        };
        kalzit::analysis::algo::conformance::check_case(case, &graph, Some(&summary), library_answer).unwrap_or_else(
            |e| panic!("{e} ({}): {r}", if library_answer { "in the database" } else { "on the server" }),
        );
    }
    eprintln!("graph algorithm cases computed in the database: {in_database}");
    if required {
        assert!(
            in_database >= min_in_database,
            "{lib:?}: {in_database} cases ran in the library, at least {min_in_database} expected"
        );
    }
}

/// The fewest conformance cases that must run in each library with `graph_libraries()`; a change
/// that sends fewer steps there lowers these on purpose.
const MIN_IN_GDS: usize = 28;
const MIN_IN_MAGE: usize = 15;

#[tokio::test]
async fn neo4j_runs_graph_algorithms() {
    let Some(url) = env("KALZIT_TEST_NEO4J_URL") else { return };
    let cases: Value = serde_json::from_str(include_str!("../src/analysis/conformance.json")).unwrap();
    let setup = algorithm_setup(&cases);
    bolt_setup(&url, &setup.iter().map(String::as_str).collect::<Vec<_>>()).await;
    let t = T::new(None).await;
    let (settings, secrets) = graph_settings(&url, json!({}));
    let id = t.create("neo4j", settings, secrets).await;
    graph_algorithms(&t, &id, kalzit::analysis::algo::library::Library::Gds, MIN_IN_GDS).await;
    t.finish().await;
}

#[tokio::test]
async fn memgraph_runs_graph_algorithms() {
    let Some(url) = env("KALZIT_TEST_MEMGRAPH_URL") else { return };
    let cases: Value = serde_json::from_str(include_str!("../src/analysis/conformance.json")).unwrap();
    let setup = algorithm_setup(&cases);
    bolt_setup(&url, &setup.iter().map(String::as_str).collect::<Vec<_>>()).await;
    let t = T::new(None).await;
    let (settings, secrets) = graph_settings(&url, json!({ "allowWriteCapableUser": true }));
    let id = t.create("memgraph", settings, secrets).await;
    graph_algorithms(&t, &id, kalzit::analysis::algo::library::Library::Mage, MIN_IN_MAGE).await;
    t.finish().await;
}

/// Whether the server accepts `query` (planned with EXPLAIN, so nothing runs).
async fn bolt_explains(url: &str, query: &str) -> bool {
    let (host, port, user, password, _) = parts(url);
    let policy = kalzit::datasources::targets::TargetPolicy::new(
        &std::env::temp_dir().join("kalzit-none"),
        "sqlite::memory:",
        &[],
        &[],
    );
    let opts = kalzit::datasources::bolt::ConnectOptions {
        host: &host,
        port,
        user: (!user.is_empty()).then_some(user.as_str()),
        password: password.as_deref(),
        tls: None,
        timeout: std::time::Duration::from_secs(10),
    };
    let mut c = kalzit::datasources::bolt::connect(&policy, opts).await.unwrap();
    match c.run_auto(&format!("EXPLAIN {query}"), None).await {
        Ok(_) => c.pull(-1, 1 << 20, |_, _| true).await.is_ok(),
        Err(_) => false,
    }
}

/// Kalzit refuses numbers glued to letters. Where Neo4j accepts such a text, it must read it as
/// the number followed by a word, exactly as with a space: then the refusal is what keeps a
/// hidden keyword out.
#[tokio::test]
async fn neo4j_reads_glued_numbers_as_number_and_word() {
    let Some(url) = env("KALZIT_TEST_NEO4J_URL") else { return };
    let t = T::new(None).await;
    let (settings, secrets) = graph_settings(&url, json!({}));
    let id = t.create("neo4j", settings, secrets).await;
    for (glued, spaced) in [
        ("MATCH (n) WITH n, 1DELETE n", "MATCH (n) WITH n, 1 DELETE n"),
        ("MATCH (n) RETURN n LIMIT 1SET n.x = 1", "MATCH (n) RETURN n LIMIT 1 SET n.x = 1"),
        (
            "MATCH (n) WITH n LIMIT 1CALL dbms.killQueries(['x'])",
            "MATCH (n) WITH n LIMIT 1 CALL dbms.killQueries(['x'])",
        ),
        (
            "MATCH (n) WITH n LIMIT 1LOAD CSV FROM 'file:///x.csv' AS l RETURN l",
            "MATCH (n) WITH n LIMIT 1 LOAD CSV FROM 'file:///x.csv' AS l RETURN l",
        ),
        ("MATCH (n) WHERE n.x = $1DELETE n", "MATCH (n) WHERE n.x = $1 DELETE n"),
    ] {
        let r = t.query(&id, json!({ "cypher": glued })).await;
        assert_eq!(r["error"]["reason"], "cypher.number_followed_by_letters", "{glued}: {r}");
        let server_glued = bolt_explains(&url, glued).await;
        let server_spaced = bolt_explains(&url, spaced).await;
        eprintln!("{glued}: server accepts glued {server_glued}, spaced {server_spaced}");
        assert!(!server_glued || server_spaced, "Neo4j reads {glued:?} in a way Kalzit does not know");
    }
}

/// Sends a request straight to a search cluster, to set up and check test data.
async fn cluster(
    http: &kalzit::http::HttpClient,
    auth: &Option<String>,
    method: reqwest::Method,
    url: String,
    body: Option<(&str, String)>,
) -> Value {
    let mut headers = reqwest::header::HeaderMap::new();
    if let Some(a) = auth {
        headers.insert(reqwest::header::AUTHORIZATION, a.parse().unwrap());
    }
    let body = body.map(|(content_type, text)| {
        headers.insert(reqwest::header::CONTENT_TYPE, content_type.parse().unwrap());
        text.into_bytes()
    });
    let res = http.send_with_body(method, reqwest::Url::parse(&url).unwrap(), headers, body).await.unwrap();
    let status = res.status();
    let bytes = res.bytes().await.unwrap();
    assert!(status.is_success(), "{status}: {}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

/// Elasticsearch or OpenSearch: hits as documents, aggregations as frames, nothing written.
async fn search_cluster(env_name: &str, engine: &str) {
    use base64::Engine as _;
    let Some(url) = env(env_name) else { return };
    let (host, port, user, password, _) = parts(&url);
    let base = format!("http://{host}:{port}");
    let auth = (!user.is_empty()).then(|| {
        let pair = format!("{user}:{}", password.clone().unwrap_or_default());
        format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(pair))
    });
    let policy = kalzit::datasources::targets::TargetPolicy::new(
        &std::env::temp_dir().join("kalzit-none"),
        "sqlite::memory:",
        &[],
        &[],
    );
    let http = kalzit::http::client(kalzit::http::HttpOptions {
        timeout: std::time::Duration::from_secs(60),
        extra_root_pem: None,
        skip_tls_verify: false,
        policy: Arc::new(policy),
    })
    .unwrap();
    let index = format!("kalzit-test-{}", uuid::Uuid::now_v7().simple());
    let json = "application/json";
    let mapping = json!({ "mappings": { "properties": {
        "@timestamp": { "type": "date" }, "land": { "type": "keyword" }, "betrag": { "type": "double" } } } });
    cluster(&http, &auth, reqwest::Method::PUT, format!("{base}/{index}"), Some((json, mapping.to_string()))).await;
    let docs = [
        json!({ "@timestamp": 1_750_000_000_000_i64, "land": "Österreich", "betrag": 12.5 }),
        json!({ "@timestamp": 1_760_000_000_000_i64, "land": "Österreich", "betrag": 7.5 }),
        json!({ "@timestamp": 1_770_000_000_000_i64, "land": "Schweiz", "betrag": 3.0 }),
        // Outside the queried range.
        json!({ "@timestamp": 1_900_000_000_000_i64, "land": "Schweiz", "betrag": 99.0 }),
    ];
    let bulk: String = docs.iter().map(|d| format!("{{\"index\":{{}}}}\n{d}\n")).collect();
    let r = cluster(
        &http,
        &auth,
        reqwest::Method::POST,
        format!("{base}/{index}/_bulk?refresh=true"),
        Some(("application/x-ndjson", bulk)),
    )
    .await;
    assert_eq!(r["errors"], false, "{r}");

    let t = T::new(None).await;
    let mut settings = json!({ "url": base, "index": index });
    if !user.is_empty() {
        settings["basicAuthUser"] = json!(user);
    }
    let secrets = password.map_or(json!({}), |p| json!({ "basicAuthPassword": p }));
    let id = t.create("elasticsearch", settings, secrets).await;
    let h = t.health(&id).await;
    assert_eq!((h["ok"].as_bool(), h["params"]["engine"].as_str()), (Some(true), Some(engine)), "{h}");

    let hits = t.query(&id, json!({ "lucene": "land:$land" })).await;
    let found = &hits["result"]["documents"]["documents"];
    assert_eq!(found.as_array().map(Vec::len), Some(2), "{hits}");
    assert_eq!(found[0]["_index"], index.as_str());
    let all = t.query(&id, json!({})).await;
    assert_eq!(all["result"]["documents"]["documents"].as_array().map(Vec::len), Some(3), "the time filter: {all}");

    let aggs = t
        .query(
            &id,
            json!({ "dsl": { "aggs": { "land": { "terms": { "field": "land" }, "aggs": { "summe": { "sum": { "field": "betrag" } } } } } } }),
        )
        .await;
    let fields = &aggs["result"]["frame"]["fields"];
    assert_eq!(fields[0]["name"], "land", "{aggs}");
    assert_eq!(fields[0]["values"], json!(["Österreich", "Schweiz"]), "{aggs}");
    assert_eq!(fields[1]["name"], "summe", "{aggs}");
    assert_eq!(fields[1]["values"], json!([20.0, 3.0]), "{aggs}");
    let years = t
        .query(&id, json!({ "dsl": { "aggs": { "jahr": { "date_histogram": { "field": "@timestamp", "calendar_interval": "year" } } } } }))
        .await;
    assert_eq!(years["result"]["frame"]["fields"][0]["type"], "time", "{years}");

    let doubled = t
        .query(&id, json!({ "dsl": { "script_fields": { "doppelt": { "script": "doc['betrag'].value * 2" } } } }))
        .await;
    assert!(doubled["result"]["documents"].is_object(), "a read-only script runs: {doubled}");
    for refused in [
        json!({ "dsl": { "script_fields": { "x": { "script": "ctx._source.betrag = 0" } } } }),
        json!({ "lucene": "*", "index": format!("{index}/_delete_by_query") }),
        json!({ "dsl": { "aggs": { "m": { "scripted_metric": { "map_script": "1" } } } } }),
    ] {
        let r = t.query(&id, refused.clone()).await;
        assert_eq!(r["error"]["code"], "query_rejected", "{refused}: {r}");
    }

    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "indices", "{schema}");
    let ours = schema["indices"].as_array().unwrap().iter().find(|i| i["name"] == index.as_str()).unwrap();
    assert!(
        ours["columns"].as_array().unwrap().iter().any(|c| c["name"] == "land" && c["type"] == "keyword"),
        "{schema}"
    );

    let count = cluster(&http, &auth, reqwest::Method::GET, format!("{base}/{index}/_count"), None).await;
    assert_eq!(count["count"], 4, "nothing was written or deleted");
    cluster(&http, &auth, reqwest::Method::DELETE, format!("{base}/{index}"), None).await;
}

#[tokio::test]
async fn elasticsearch_hits_aggregations_and_refusals() {
    search_cluster("KALZIT_TEST_ELASTICSEARCH_URL", "Elasticsearch").await;
}

#[tokio::test]
async fn opensearch_hits_aggregations_and_refusals() {
    search_cluster("KALZIT_TEST_OPENSEARCH_URL", "OpenSearch").await;
}

/// A plain HTTP client for setting up test data in the HTTP sources below.
fn setup_client() -> kalzit::http::HttpClient {
    let policy = kalzit::datasources::targets::TargetPolicy::new(
        &std::env::temp_dir().join("kalzit-none"),
        "sqlite::memory:",
        &[],
        &[],
    );
    kalzit::http::client(kalzit::http::HttpOptions {
        timeout: std::time::Duration::from_secs(60),
        extra_root_pem: None,
        skip_tls_verify: false,
        policy: Arc::new(policy),
    })
    .unwrap()
}

/// Sends a setup request (a write the source itself never sends) and answers the body as text.
async fn setup_request(method: reqwest::Method, url: &str, headers: &[(&str, String)], body: String) -> String {
    let mut map = reqwest::header::HeaderMap::new();
    for (name, value) in headers {
        map.insert(reqwest::header::HeaderName::from_bytes(name.as_bytes()).unwrap(), value.parse().unwrap());
    }
    let res = setup_client()
        .send_with_body(method, reqwest::Url::parse(url).unwrap(), map, Some(body.into_bytes()))
        .await
        .unwrap();
    let status = res.status();
    let text = res.text().await.unwrap();
    assert!(status.is_success(), "{url}: {status}: {text}");
    text
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

impl T {
    /// Runs one query over the last ten minutes.
    async fn query_recent(&self, id: &str, query: Value, variables: Value) -> Value {
        let now = now_ms();
        let body = json!({
            "queries": [{ "refId": "A", "datasourceId": id, "query": query }],
            "timeRange": { "from": now - 600_000, "to": now + 60_000 },
            "variables": variables
        });
        let (status, body) = self.send(Method::POST, "/query", Some(body)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["results"]["A"].clone()
    }
}

/// ClickHouse: macros and variables as query parameters, types, the schema, refused writes.
#[tokio::test]
async fn clickhouse_reads_with_parameters_and_refuses_writes() {
    let Some(url) = env("KALZIT_TEST_CLICKHOUSE_URL") else { return };
    let (host, port, user, password, database) = parts(&url);
    let base = format!("http://{host}:{port}/");
    let auth = [("x-clickhouse-user", user.clone()), ("x-clickhouse-key", password.clone().unwrap_or_default())];
    let now = now_ms();
    for statement in [
        "DROP TABLE IF EXISTS kalzit_events".to_string(),
        "CREATE TABLE kalzit_events (t DateTime64(3, 'UTC'), land LowCardinality(String), n UInt32, big Int64, \
         preis Decimal(10, 2)) ENGINE = MergeTree ORDER BY t"
            .to_string(),
        format!(
            "INSERT INTO kalzit_events VALUES (fromUnixTimestamp64Milli({}), 'Österreich', 3, 9007199254740993, 12.50), \
             (fromUnixTimestamp64Milli({}), 'Schweiz', 4, 1, 7.25)",
            now - 120_000,
            now - 60_000
        ),
    ] {
        setup_request(Method::POST, &format!("{base}?database={database}"), &auth, statement).await;
    }
    let t = T::new(None).await;
    let id = t
        .create("clickhouse", json!({ "url": base, "database": database, "user": user }), secrets(password.clone()))
        .await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");

    let r = t
        .query_recent(
            &id,
            json!({ "sql": "SELECT t, land, n, big, preis FROM kalzit_events WHERE $__timeFilter(t) AND land = $land ORDER BY t" }),
            json!({ "land": "Österreich" }),
        )
        .await;
    assert_eq!(types(&r), ["time", "string", "number", "int64", "decimal"], "{r}");
    let fields = &r["result"]["frame"]["fields"];
    assert_eq!(fields[0]["values"], json!([now - 120_000]), "{r}");
    assert_eq!(fields[3]["values"], json!(["9007199254740993"]), "{r}");
    assert_eq!(fields[4]["values"], json!(["12.50"]), "{r}");
    assert!(r["result"]["frame"]["meta"]["executedQuery"].as_str().unwrap().contains("{p3:String}"), "{r}");

    let r = t
        .query_recent(
            &id,
            json!({ "sql": "SELECT toStartOfInterval(t, $__interval) AS zeit, count() AS anzahl FROM kalzit_events GROUP BY zeit ORDER BY zeit" }),
            json!({}),
        )
        .await;
    assert_eq!(types(&r).len(), 2, "{r}");

    for refused in [
        "INSERT INTO kalzit_events VALUES (now(), 'x', 1, 1, 1)",
        "SELECT * FROM kalzit_events SETTINGS readonly = 0",
        "SELECT * FROM url('http://127.0.0.1:1/', CSV, 'a String')",
    ] {
        let r = t.query_recent(&id, json!({ "sql": refused }), json!({})).await;
        assert_eq!(r["error"]["code"], "query_rejected", "{refused}: {r}");
    }
    let r = t.query_recent(&id, json!({ "sql": "SELECT number FROM numbers(3)" }), json!({})).await;
    assert_eq!(r["result"]["frame"]["fields"][0]["values"], json!(["0", "1", "2"]), "{r}");

    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "tables", "{schema}");
    assert!(schema["tables"].as_array().unwrap().iter().any(|t| t["name"] == "kalzit_events"), "{schema}");
    t.finish().await;
}

/// InfluxDB 2.x: Flux and InfluxQL with the time range and variables, refused writes.
#[tokio::test]
async fn influxdb2_flux_and_influxql() {
    // `http://<org>:<token>@host:port/<bucket>`.
    let Some(url) = env("KALZIT_TEST_INFLUXDB2_URL") else { return };
    let (host, port, org, token, bucket) = parts(&url);
    let token = token.expect("the URL carries the token as its password");
    let base = format!("http://{host}:{port}/");
    let now = now_ms();
    setup_request(
        Method::POST,
        &format!("{base}api/v2/write?org={org}&bucket={bucket}&precision=ms"),
        &[("authorization", format!("Token {token}"))],
        format!(
            "cpu,host=a usage=1.5 {}\ncpu,host=a usage=2.5 {}\ncpu,host=b usage=7 {}",
            now - 120_000,
            now - 60_000,
            now - 60_000
        ),
    )
    .await;
    let t = T::new(None).await;
    let id = t
        .create(
            "influxdb",
            json!({ "url": base, "version": "v2", "organization": org, "database": bucket }),
            json!({ "token": token }),
        )
        .await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");

    let flux = "from(bucket: v.bucket)\n  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)\n  |> filter(fn: (r) => r._measurement == \"cpu\" and r.host == \"$host\")";
    let r = t.query_recent(&id, json!({ "flux": flux }), json!({ "host": "a" })).await;
    assert_eq!(types(&r), ["time", "number"], "{r}");
    assert_eq!(r["result"]["frame"]["fields"][1]["values"], json!([1.5, 2.5]), "{r}");
    assert_eq!(r["result"]["frame"]["fields"][1]["labels"]["host"], "a", "{r}");

    let r = t
        .query_recent(&id, json!({ "influxql": "SELECT usage FROM cpu WHERE $__timeFilter GROUP BY host" }), json!({}))
        .await;
    assert_eq!(types(&r).len(), 3, "a time field and one per host: {r}");

    for (query, reason) in [
        (
            json!({ "flux": "from(bucket: v.bucket) |> range(start: -1h) |> to(bucket: \"kopie\")" }),
            "flux.write_refused",
        ),
        (json!({ "influxql": "DROP MEASUREMENT cpu" }), "influxql.not_read"),
        (json!({ "influxql": "SELECT * INTO kopie FROM cpu" }), "influxql.select_into"),
        (json!({ "sql": "SELECT 1" }), "influxdb.language_unavailable"),
    ] {
        let r = t.query_recent(&id, query.clone(), json!({})).await;
        assert_eq!(r["error"]["reason"], reason, "{query}: {r}");
    }
    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert!(schema["tables"].as_array().unwrap().iter().any(|t| t["name"] == "cpu"), "{schema}");
    t.finish().await;
}

/// InfluxDB 3.x: SQL with named parameters, InfluxQL, the schema.
#[tokio::test]
async fn influxdb3_sql_and_influxql() {
    // `http://host:port/<database>`, without authentication.
    let Some(url) = env("KALZIT_TEST_INFLUXDB3_URL") else { return };
    let (host, port, _, _, database) = parts(&url);
    let base = format!("http://{host}:{port}/");
    let now = now_ms();
    setup_request(
        Method::POST,
        &format!("{base}api/v3/write_lp?db={database}&precision=millisecond"),
        &[],
        format!("cpu,host=a usage=1.5 {}\ncpu,host=b usage=7 {}", now - 120_000, now - 60_000),
    )
    .await;
    let t = T::new(None).await;
    let id = t.create("influxdb", json!({ "url": base, "version": "v3", "database": database }), json!({})).await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");

    let r = t
        .query_recent(
            &id,
            json!({ "sql": "SELECT time, host, usage FROM cpu WHERE $__timeFilter(time) AND host = $host ORDER BY time" }),
            json!({ "host": "a" }),
        )
        .await;
    assert_eq!(types(&r), ["time", "string", "number"], "{r}");
    assert_eq!(r["result"]["frame"]["fields"][2]["values"], json!([1.5]), "{r}");

    let r = t.query_recent(&id, json!({ "influxql": "SELECT usage FROM cpu WHERE $__timeFilter" }), json!({})).await;
    assert!(r["result"].is_object(), "{r}");
    let r = t.query_recent(&id, json!({ "sql": "DELETE FROM cpu" }), json!({})).await;
    assert_eq!(r["error"]["code"], "query_rejected", "{r}");
    let r = t.query_recent(&id, json!({ "flux": "buckets()" }), json!({})).await;
    assert_eq!(r["error"]["reason"], "influxdb.language_unavailable", "{r}");

    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert!(schema["tables"].as_array().unwrap().iter().any(|t| t["name"] == "cpu"), "{schema}");
    t.finish().await;
}

/// Loki: log lines as documents, metric queries as frames, labels and their values.
#[tokio::test]
async fn loki_logs_metrics_and_labels() {
    let Some(url) = env("KALZIT_TEST_LOKI_URL") else { return };
    let base = url.trim_end_matches('/').to_string();
    let now = now_ms();
    let ns = |ms: i64| (i128::from(ms) * 1_000_000).to_string();
    let push = json!({ "streams": [
        { "stream": { "app": "kalzit", "level": "error" },
          "values": [[ns(now - 120_000), "Fehler beim Laden"], [ns(now - 60_000), "Fehler beim Speichern"]] },
        { "stream": { "app": "kalzit", "level": "info" }, "values": [[ns(now - 90_000), "Alles gut"]] }
    ] });
    setup_request(
        Method::POST,
        &format!("{base}/loki/api/v1/push"),
        &[("content-type", "application/json".into())],
        push.to_string(),
    )
    .await;
    let t = T::new(None).await;
    let id = t.create("loki", json!({ "url": base }), json!({})).await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");

    // Loki may take a moment to answer pushed lines.
    let mut r = Value::Null;
    for _ in 0..30 {
        r = t.query_recent(&id, json!({ "logql": "{app=\"$app\"} |= \"Fehler\"" }), json!({ "app": "kalzit" })).await;
        if r["result"]["documents"]["documents"].as_array().is_some_and(|d| d.len() == 2) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    let docs = r["result"]["documents"]["documents"].as_array().unwrap_or_else(|| panic!("{r}"));
    assert_eq!(docs.len(), 2, "{r}");
    assert_eq!(docs[0]["line"], "Fehler beim Speichern", "newest first: {r}");
    assert_eq!(docs[0]["labels"]["level"], "error", "{r}");
    assert_eq!(docs[0]["time"]["value"], (now - 60_000).to_string(), "{r}");

    let r = t
        .query_recent(
            &id,
            json!({ "logql": "sum by (level) (count_over_time({app=\"kalzit\"}[$__interval]))" }),
            json!({}),
        )
        .await;
    assert_eq!(r["result"]["frame"]["fields"][0]["type"], "time", "{r}");

    let r = t.query_recent(&id, json!({ "logql": "{app=$app}" }), json!({ "app": "kalzit" })).await;
    assert_eq!(r["error"]["code"], "query_rejected", "{r}");

    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "labels", "{schema}");
    assert!(schema["values"]["app"].as_array().unwrap().contains(&json!("kalzit")), "{schema}");
    t.finish().await;
}

/// Spans for the trace sources, as OTLP over HTTP (JSON) takes them: one checkout trace through
/// `<prefix>-frontend`, `<prefix>-cart` (with a call inside it) and a failing `<prefix>-payment`.
/// The services carry `prefix`, so a run finds only its own traces.
fn otlp_trace(trace_id: &str, prefix: &str, start_ms: i64) -> Value {
    let ns = |offset_ms: i64| (i128::from(start_ms + offset_ms) * 1_000_000).to_string();
    let span = |id: &str, parent: &str, name: &str, kind: i64, from: i64, to: i64, error: bool| {
        let code = if error { "502" } else { "200" };
        let mut s = json!({
            "traceId": trace_id, "spanId": id, "parentSpanId": parent, "name": name, "kind": kind,
            "startTimeUnixNano": ns(from), "endTimeUnixNano": ns(to),
            "attributes": [{ "key": "http.status_code", "value": { "intValue": code } }]
        });
        if error {
            s["status"] = json!({ "code": 2, "message": "card declined" });
            s["events"] = json!([{ "timeUnixNano": ns(to - 1), "name": "exception",
                                   "attributes": [{ "key": "exception.message", "value": { "stringValue": "declined" } }] }]);
        }
        s
    };
    let resource = |service: &str, spans: Vec<Value>| {
        json!({
            "resource": { "attributes": [
                { "key": "service.name", "value": { "stringValue": format!("{prefix}-{service}") } },
                { "key": "host.name", "value": { "stringValue": "ci" } }
            ] },
            "scopeSpans": [{ "scope": { "name": "kalzit-test" }, "spans": spans }]
        })
    };
    json!({ "resourceSpans": [
        resource("frontend", vec![span("a000000000000001", "", "POST /checkout", 2, 0, 120, false)]),
        resource("cart", vec![
            span("a000000000000002", "a000000000000001", "GetCart", 2, 10, 40, false),
            span("a000000000000003", "a000000000000002", "redis GET", 3, 12, 20, false),
        ]),
        resource("payment", vec![span("a000000000000004", "a000000000000001", "Charge", 2, 50, 110, true)]),
    ] })
}

/// A fresh trace id and service prefix for one run.
fn trace_run() -> (String, String) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    // A full 128-bit id, as OpenTelemetry makes them (random, so the high half is not zero):
    // a source may write an id with a zero high half as its 64-bit form.
    let high = (now as u64) | 0x8000_0000_0000_0000;
    (format!("{high:016x}{:016x}", now as u64), format!("kz{}", now % 1_000_000_000))
}

async fn send_spans(otlp: &str, trace: &Value) {
    setup_request(
        reqwest::Method::POST,
        &format!("{}/v1/traces", otlp.trim_end_matches('/')),
        &[("content-type", "application/json".into())],
        trace.to_string(),
    )
    .await;
}

impl T {
    /// Runs one query over the last ten minutes, with `steps` that run with it.
    async fn query_recent_steps(&self, id: &str, query: Value, steps: Value) -> Value {
        let now = now_ms();
        let body = json!({
            "queries": [{ "refId": "A", "datasourceId": id, "query": query, "steps": steps }],
            "timeRange": { "from": now - 600_000, "to": now + 60_000 },
        });
        let (status, body) = self.send(Method::POST, "/query", Some(body)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["results"]["A"].clone()
    }

    /// Runs `query` until `done` says the source has the spans (ingestion takes a moment).
    async fn query_until(&self, id: &str, query: Value, variables: Value, done: impl Fn(&Value) -> bool) -> Value {
        let mut r = Value::Null;
        for _ in 0..60 {
            r = self.query_recent(id, query.clone(), variables.clone()).await;
            if done(&r) {
                return r;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        panic!("the source did not answer as expected in time: {r}");
    }
}

/// What both trace kinds answer for the trace of `otlp_trace`, and the steps on it.
async fn check_trace_answers(t: &T, id: &str, trace_id: &str, prefix: &str) {
    let spans = |r: &Value| r["result"]["trace"]["spans"].as_array().map_or(0, Vec::len);
    let r = t.query_until(id, json!({ "traceId": "$trace" }), json!({ "trace": trace_id }), |r| spans(r) == 4).await;
    assert_eq!(r["result"]["shape"], "trace", "{r}");
    let all = r["result"]["trace"]["spans"].as_array().unwrap();
    assert!(all.iter().all(|s| s["traceId"] == trace_id), "{r}");
    let root = &all[0];
    assert_eq!(root["spanId"], "a000000000000001", "ordered by start: {r}");
    assert!(root.get("parentSpanId").is_none(), "{r}");
    assert_eq!(root["service"], format!("{prefix}-frontend"), "{r}");
    assert_eq!(root["kind"], "server", "{r}");
    assert_eq!(root["attributes"]["http.status_code"], 200, "{r}");
    assert_eq!(root["resource"]["host.name"], "ci", "{r}");
    assert!((root["duration"].as_f64().unwrap() - 120_000.0).abs() < 1.0, "{r}");
    let pay = all.iter().find(|s| s["spanId"] == "a000000000000004").unwrap();
    assert_eq!(pay["status"], "error", "{r}");
    assert_eq!(pay["statusMessage"], "card declined", "{r}");
    assert_eq!(pay["events"][0]["name"], "exception", "{r}");
    assert_eq!(pay["parentSpanId"], "a000000000000001", "{r}");

    // The projections run with the query, on the server.
    let r = t
        .query_recent_steps(
            id,
            json!({ "traceId": trace_id }),
            json!([{ "id": "s1", "type": "spanTable", "frame": "A", "attributes": ["http.status_code"] }]),
        )
        .await;
    assert_eq!(r["result"]["shape"], "frame", "{r}");
    assert_eq!(r["steps"][0]["ranIn"], "server", "{r}");
    let fields = r["result"]["frame"]["fields"].as_array().unwrap();
    assert_eq!(fields[0]["values"].as_array().unwrap().len(), 4, "{r}");
    assert!(fields.iter().any(|f| f["name"] == "http.status_code" && f["type"] == "number"), "{r}");
    let r = t
        .query_recent_steps(
            id,
            json!({ "traceId": trace_id }),
            json!([{ "id": "s1", "type": "serviceMap", "frame": "A" }]),
        )
        .await;
    assert_eq!(r["result"]["shape"], "graph", "{r}");
    let edges: Vec<(String, String)> = r["result"]["graph"]["edges"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| (e["from"].as_str().unwrap().to_string(), e["to"].as_str().unwrap().to_string()))
        .collect();
    let named = |s: &str| format!("{prefix}-{s}");
    assert_eq!(edges, [(named("frontend"), named("cart")), (named("frontend"), named("payment"))], "{r}");
    assert_eq!(r["result"]["graph"]["nodes"].as_array().unwrap().len(), 3, "{r}");
    // Trace to trace, then trace to table.
    let r = t
        .query_recent_steps(
            id,
            json!({ "traceId": trace_id }),
            json!([{ "id": "s1", "type": "filterSpans", "frame": "A", "status": "error" },
                   { "id": "s2", "type": "traceTable", "frame": "A" }]),
        )
        .await;
    let fields = r["result"]["frame"]["fields"].as_array().unwrap_or_else(|| panic!("{r}"));
    let spans = fields.iter().find(|f| f["name"] == "spans").unwrap();
    assert_eq!(spans["values"], json!([1]), "only the error span: {r}");

    // Ids are hex only; a trace the source does not hold says so.
    let r = t.query_recent(id, json!({ "traceId": "../admin" }), json!({})).await;
    assert_eq!(r["error"]["reason"], "trace.id_invalid", "{r}");
    let r = t.query_recent(id, json!({ "traceId": "00000000000000000000000000000abc" }), json!({})).await;
    assert_eq!(r["error"]["reason"], "trace.not_found", "{r}");
}

/// Tempo: a trace by id in the `trace` shape, TraceQL searches and tag values as frames, the
/// projections as steps, the schema. Seeded with spans through Tempo's OTLP receiver.
#[tokio::test]
async fn tempo_traces_searches_and_projections() {
    let Some(url) = env("KALZIT_TEST_TEMPO_URL") else { return };
    let Some(otlp) = env("KALZIT_TEST_TEMPO_OTLP_URL") else { return };
    let (trace_id, prefix) = trace_run();
    send_spans(&otlp, &otlp_trace(&trace_id, &prefix, now_ms() - 60_000)).await;
    let t = T::new(None).await;
    let id = t.create("tempo", json!({ "url": url.trim_end_matches('/') }), json!({})).await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");

    check_trace_answers(&t, &id, &trace_id, &prefix).await;

    let rows = |r: &Value| r["result"]["frame"]["fields"][0]["values"].as_array().map_or(0, Vec::len);
    let search = json!({ "traceql": "{ resource.service.name = \"$svc\" && status = error }", "limit": 5 });
    let r = t.query_until(&id, search, json!({ "svc": format!("{prefix}-payment") }), |r| rows(r) == 1).await;
    let fields = r["result"]["frame"]["fields"].as_array().unwrap();
    let names: Vec<&str> = fields.iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["traceId", "rootService", "rootOperation", "start", "duration", "matchedSpans"], "{r}");
    assert_eq!(fields[0]["values"][0], trace_id, "{r}");
    assert_eq!(fields[1]["values"][0], format!("{prefix}-frontend"), "{r}");
    assert_eq!(fields[4]["unit"], "ms", "{r}");

    // The same search without TraceQL: Kalzit writes it and shows it.
    let search = json!({ "service": "$svc", "status": "error" });
    let r = t.query_until(&id, search, json!({ "svc": format!("{prefix}-payment") }), |r| rows(r) == 1).await;
    let written = format!("{{ resource.service.name = \"{prefix}-payment\" && status = error }}");
    assert_eq!(r["result"]["frame"]["meta"]["executedQuery"], written, "{r}");

    let r = t.query_recent(&id, json!({ "traceql": "{ resource.service.name = $svc }" }), json!({ "svc": "x" })).await;
    assert_eq!(r["error"]["code"], "query_rejected", "variables only in strings: {r}");
    let r = t.query_recent(&id, json!({ "traceql": "{ status = " }), json!({})).await;
    assert_eq!(r["error"]["reason"], "tempo.error", "{r}");
    let r = t.query_recent(&id, json!({ "traceql": "{}", "traceId": trace_id }), json!({})).await;
    assert_eq!(r["error"]["reason"], "query.invalid_form", "{r}");

    let r = t
        .query_until(&id, json!({ "tagValues": "resource.service.name" }), json!({}), |r| {
            r["result"]["frame"]["fields"][0]["values"]
                .as_array()
                .is_some_and(|v| v.contains(&json!(format!("{prefix}-cart"))))
        })
        .await;
    assert_eq!(r["result"]["frame"]["fields"][0]["name"], "value", "{r}");

    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "labels", "{schema}");
    assert!(schema["labels"].as_array().unwrap().contains(&json!("resource.service.name")), "{schema}");
    t.finish().await;
}

/// Jaeger v1 (all-in-one 1.x, end of life but still run): a trace by id in the `trace` shape,
/// searches, services and operations as frames, the projections as steps, the schema. Seeded with
/// spans through its OTLP receiver.
#[tokio::test]
async fn jaeger_traces_searches_and_lists() {
    let Some(url) = env("KALZIT_TEST_JAEGER_URL") else { return };
    let Some(otlp) = env("KALZIT_TEST_JAEGER_OTLP_URL") else { return };
    check_jaeger(&url, &otlp).await;
}

/// Jaeger v2 (`jaegertracing/jaeger`), which serves the same query API: the same checks.
#[tokio::test]
async fn jaeger_v2_traces_searches_and_lists() {
    let Some(url) = env("KALZIT_TEST_JAEGER2_URL") else { return };
    let Some(otlp) = env("KALZIT_TEST_JAEGER2_OTLP_URL") else { return };
    check_jaeger(&url, &otlp).await;
}

async fn check_jaeger(url: &str, otlp: &str) {
    let (trace_id, prefix) = trace_run();
    send_spans(otlp, &otlp_trace(&trace_id, &prefix, now_ms() - 60_000)).await;
    let t = T::new(None).await;
    let id = t.create("jaeger", json!({ "url": url.trim_end_matches('/') }), json!({})).await;
    let h = t.health(&id).await;
    assert_eq!(h["ok"], true, "{h}");

    check_trace_answers(&t, &id, &trace_id, &prefix).await;

    let rows = |r: &Value| r["result"]["frame"]["fields"][0]["values"].as_array().map_or(0, Vec::len);
    let search = json!({ "service": "$svc", "tags": { "http.status_code": "502" }, "status": "error",
                         "minDuration": "1ms", "limit": 5 });
    let r = t.query_until(&id, search, json!({ "svc": format!("{prefix}-payment") }), |r| rows(r) == 1).await;
    let fields = r["result"]["frame"]["fields"].as_array().unwrap();
    let names: Vec<&str> = fields.iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(
        names,
        ["traceId", "rootService", "rootOperation", "start", "duration", "spans", "errors", "services"],
        "{r}"
    );
    assert_eq!(fields[0]["values"][0], trace_id, "{r}");
    assert_eq!(fields[2]["values"][0], "POST /checkout", "{r}");
    assert_eq!(fields[5]["values"][0], 4, "{r}");
    assert_eq!(fields[6]["values"][0], 1, "{r}");
    assert_eq!(fields[7]["values"][0], 3, "{r}");

    let r = t.query_recent(&id, json!({ "list": "services" }), json!({})).await;
    let services = r["result"]["frame"]["fields"][0]["values"].as_array().unwrap();
    assert!(services.contains(&json!(format!("{prefix}-cart"))), "{r}");
    let r = t.query_recent(&id, json!({ "list": "operations", "service": format!("{prefix}-cart") }), json!({})).await;
    assert_eq!(r["result"]["frame"]["fields"][0]["values"], json!(["GetCart", "redis GET"]), "{r}");
    let r = t.query_recent(&id, json!({ "service": "shop", "minDuration": "soon" }), json!({})).await;
    assert_eq!(r["error"]["reason"], "query.invalid_form", "{r}");
    let r = t.query_recent(&id, json!({ "operation": "Charge" }), json!({})).await;
    assert_eq!(r["error"]["reason"], "query.invalid_form", "Jaeger needs a service: {r}");

    let schema = t.send(Method::GET, &format!("/datasources/{id}/schema"), None).await.1;
    assert_eq!(schema["kind"], "labels", "{schema}");
    let ops = &schema["values"][format!("{prefix}-cart")];
    assert!(ops.as_array().is_some_and(|o| o.contains(&json!("GetCart"))), "{schema}");
    t.finish().await;
}
