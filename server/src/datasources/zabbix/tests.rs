use std::sync::Mutex;
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use serde_json::{Value, json};

use super::*;
use crate::datasources::Limits;
use crate::datasources::frame::ResponseBudget;
use crate::datasources::json_documents::test_connection;
use crate::datasources::targets::TargetPolicy;
use crate::shapes::TimeRange;

const TOKEN: &str = "good-token-0123456789";

fn policy() -> TargetPolicy {
    TargetPolicy::new(&std::env::temp_dir().join("kalzit-none"), "sqlite::memory:", &[], &[])
}

fn req(query: Value, vars: Value) -> SourceQuery {
    SourceQuery {
        ref_id: "A".into(),
        query,
        range: TimeRange { from: 1_800_000_000_000, to: 1_800_003_600_000 },
        interval_ms: 60_000,
        max_data_points: None,
        variables: serde_json::from_value(vars).unwrap(),
        identifier_variables: None,
        limits: Limits {
            timeout: Duration::from_secs(5),
            max_rows: 1000,
            budget: ResponseBudget::new(1 << 20),
            pattern: Default::default(),
        },
        cursor: None,
        filters: Vec::new(),
    }
}

type Seen = Arc<Mutex<Vec<(String, Option<String>, Value)>>>;

/// The items of the fake: a float, an unsigned counter beyond 2^53, a text item, a binary item,
/// an unsigned counter beyond 2^63 and a float without history.
fn items() -> Value {
    json!([
        { "itemid": "23296", "name": "CPU load", "key_": "system.cpu.load[all,avg1]", "value_type": "0",
          "units": "", "hosts": [{ "host": "web-01" }] },
        { "itemid": "23300", "name": "Bytes in", "key_": "net.if.in[eth0]", "value_type": "3",
          "units": "B", "hosts": [{ "host": "web-01" }] },
        { "itemid": "23310", "name": "OS", "key_": "system.sw.os", "value_type": "4",
          "units": "", "hosts": [{ "host": "web-01" }] },
        { "itemid": "23320", "name": "Image", "key_": "web.image", "value_type": "5",
          "units": "", "hosts": [{ "host": "web-01" }] },
        { "itemid": "23330", "name": "Bytes total", "key_": "net.if.total[eth0]", "value_type": "3",
          "units": "B", "hosts": [{ "host": "web-01" }] },
        { "itemid": "23340", "name": "Idle", "key_": "system.cpu.idle", "value_type": "0",
          "units": "%", "hosts": [{ "host": "db-01" }] }
    ])
}

fn history(t: u64, ids: &[String], latest: bool) -> Vec<Value> {
    let rows: Vec<Value> = match t {
        0 => vec![
            json!({ "itemid": "23296", "clock": "1800000060", "value": "0.5", "ns": "250000000" }),
            json!({ "itemid": "23296", "clock": "1800000120", "value": "1.25", "ns": "0" }),
        ],
        3 => vec![
            json!({ "itemid": "23300", "clock": "1800000120", "value": "9007199254740993", "ns": "0" }),
            json!({ "itemid": "23330", "clock": "1800000060", "value": "12", "ns": "0" }),
            json!({ "itemid": "23330", "clock": "1800000120", "value": "18446744073709551615", "ns": "0" }),
        ],
        4 => vec![json!({ "itemid": "23310", "clock": "1800000060", "value": "Linux 6.1", "ns": "0" })],
        _ => vec![],
    };
    let mut rows: Vec<Value> = rows.into_iter().filter(|r| ids.iter().any(|id| r["itemid"] == **id)).collect();
    if latest {
        rows.reverse();
        rows.truncate(1);
    }
    rows
}

/// Zabbix's answer to one JSON-RPC request, as 7.0 gives it.
fn answer(body: &Value, auth: Option<&str>) -> Value {
    let id = body["id"].clone();
    let ok = |result: Value| json!({ "jsonrpc": "2.0", "result": result, "id": id });
    let method = body["method"].as_str().unwrap_or_default();
    if method == "apiinfo.version" {
        if auth.is_some() {
            return json!({ "jsonrpc": "2.0", "error": { "code": -32602, "message": "Invalid params.",
                "data": "The \"apiinfo.version\" method must be called without authorization." }, "id": id });
        }
        return ok(json!("7.0.5"));
    }
    if auth != Some(&format!("Bearer {TOKEN}")) {
        return json!({ "jsonrpc": "2.0", "error": { "code": -32602, "message": "Invalid params.",
            "data": "Not authorized." }, "id": id });
    }
    let p = &body["params"];
    match method {
        "item.get" => {
            let all = items();
            let list: Vec<Value> = all
                .as_array()
                .unwrap()
                .iter()
                .filter(|i| {
                    p["itemids"].as_array().is_none_or(|ids| ids.contains(&i["itemid"]))
                        && p["filter"]["key_"].as_array().is_none_or(|keys| keys.contains(&i["key_"]))
                        && p["host"].as_str().is_none_or(|h| i["hosts"][0]["host"] == h)
                })
                .cloned()
                .collect();
            let limit = p["limit"].as_u64().unwrap_or(u64::MAX) as usize;
            ok(json!(list.into_iter().take(limit).collect::<Vec<_>>()))
        }
        "history.get" => {
            let ids: Vec<String> =
                p["itemids"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().into()).collect();
            ok(json!(history(p["history"].as_u64().unwrap(), &ids, p["sortorder"] == "DESC")))
        }
        _ => json!({ "jsonrpc": "2.0", "error": { "code": -32601, "message": "Method not found." }, "id": id }),
    }
}

#[expect(clippy::disallowed_methods, reason = "a fake Zabbix API, not an API route")]
fn app(seen: Seen) -> Router {
    let log = seen.clone();
    Router::new()
        .route(
            "/zabbix/api_jsonrpc.php",
            axum::routing::post(move |headers: HeaderMap, body: Bytes| {
                let log = log.clone();
                async move {
                    let auth = headers.get("authorization").map(|v| v.to_str().unwrap().to_string());
                    let body: Value = serde_json::from_slice(&body).unwrap();
                    let ct = headers.get("content-type").map(|v| v.to_str().unwrap().to_string());
                    assert_eq!(ct.as_deref(), Some("application/json-rpc"));
                    log.lock().unwrap().push((
                        body["method"].as_str().unwrap().to_string(),
                        auth.clone(),
                        body.clone(),
                    ));
                    axum::Json(answer(&body, auth.as_deref()))
                }
            }),
        )
        .route(
            "/slow/api_jsonrpc.php",
            axum::routing::post(|| async {
                tokio::time::sleep(Duration::from_secs(30)).await;
                "late"
            }),
        )
        .route(
            "/moved/api_jsonrpc.php",
            axum::routing::post(|| async {
                (axum::http::StatusCode::TEMPORARY_REDIRECT, [("location", "/other/api_jsonrpc.php")]).into_response()
            }),
        )
        .route("/html/api_jsonrpc.php", axum::routing::post(|| async { "<html>login</html>" }))
        .route(
            "/broken/api_jsonrpc.php",
            axum::routing::post(|body: Bytes| async move {
                let body: Value = serde_json::from_slice(&body).unwrap();
                axum::Json(json!({ "jsonrpc": "2.0", "error": { "code": -32500, "message": "Application error.",
                    "data": "Database error." }, "id": body["id"] }))
            }),
        )
        .route(
            "/down/api_jsonrpc.php",
            axum::routing::post(|| async { (axum::http::StatusCode::SERVICE_UNAVAILABLE, "maintenance") }),
        )
}

/// A fake Zabbix over HTTP: its base URL and the requests it saw (method, Authorization, body).
async fn fake() -> (String, Seen) {
    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = app(seen.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen)
}

/// The same fake over HTTPS with a certificate of its own: the base URL and that certificate.
async fn fake_tls() -> (String, String) {
    crate::http::ensure_crypto_provider();
    let ck = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let (cert, key) = (ck.cert.pem(), ck.signing_key.serialize_pem());
    let tls =
        axum_server::tls_rustls::RustlsConfig::from_pem(cert.clone().into_bytes(), key.into_bytes()).await.unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = app(Arc::new(Mutex::new(Vec::new())));
    tokio::spawn(
        async move { axum_server::from_tcp_rustls(listener, tls).unwrap().serve(app.into_make_service()).await },
    );
    (format!("https://localhost:{port}"), cert)
}

async fn conn(url: &str, token: &str, ca: Option<&str>) -> Connection {
    let mut settings = json!({ "url": url });
    if let Some(ca) = ca {
        settings["caCert"] = json!(ca);
    }
    test_connection(settings, &[("apiToken", token)], policy()).await
}

fn frame_of(r: QueryResult) -> crate::shapes::Frame {
    match r {
        QueryResult::Frame { frame } => frame,
        _ => panic!("frame"),
    }
}

#[tokio::test]
async fn an_item_by_id_becomes_a_time_series_frame() {
    let (url, seen) = fake().await;
    let c = conn(&format!("{url}/zabbix/"), TOKEN, None).await;
    let r = Zabbix.query(&c, req(json!({ "itemid": "23296" }), json!({}))).await.unwrap();
    let frame = frame_of(r);
    let f = frame.fields();
    assert_eq!(f.len(), 2);
    assert_eq!(f[0].values, [json!(1_800_000_060_250_i64), json!(1_800_000_120_000_i64)]);
    assert_eq!(f[1].name, "CPU load");
    assert_eq!(f[1].values, [json!(0.5), json!(1.25)]);
    let labels = f[1].labels.as_ref().unwrap();
    assert_eq!((labels["host"].as_str(), labels["key"].as_str()), ("web-01", "system.cpu.load[all,avg1]"));
    let frame_json = serde_json::to_value(&frame).unwrap();
    let executed = frame_json["meta"]["executedQuery"].as_str().unwrap();
    assert!(executed.contains("item.get") && executed.contains("history.get"), "{executed}");
    assert!(!executed.contains(TOKEN), "{executed}");
    let seen = seen.lock().unwrap();
    let methods: Vec<&str> = seen.iter().map(|(m, _, _)| m.as_str()).collect();
    assert_eq!(methods, ["item.get", "history.get"]);
    let history = &seen[1].2["params"];
    assert_eq!(history["history"], 0);
    assert_eq!(
        (history["time_from"].clone(), history["time_till"].clone()),
        (json!(1_800_000_000), json!(1_800_003_600))
    );
    assert_eq!(seen[1].1.as_deref(), Some(format!("Bearer {TOKEN}").as_str()));
}

#[tokio::test]
async fn a_key_on_a_host_reads_the_latest_value_with_variables() {
    let (url, seen) = fake().await;
    let c = conn(&format!("{url}/zabbix/api_jsonrpc.php"), TOKEN, None).await;
    let q = json!({ "key": "system.cpu.load[all,$mode]", "host": "$host", "latest": true });
    let r = Zabbix.query(&c, req(q, json!({ "host": "web-01", "mode": "avg1" }))).await.unwrap();
    let f = frame_of(r);
    assert_eq!(f.fields()[1].values, [json!(1.25)]);
    let seen = seen.lock().unwrap();
    assert_eq!(seen[0].2["params"]["filter"]["key_"], json!(["system.cpu.load[all,avg1]"]));
    assert_eq!(seen[0].2["params"]["host"], "web-01");
    let h = &seen[1].2["params"];
    assert_eq!((h["sortorder"].as_str(), h["limit"].as_u64()), (Some("DESC"), Some(1)));
    assert!(h.get("time_from").is_none(), "the latest value is read whatever its time");
}

#[tokio::test]
async fn each_history_type_keeps_its_values() {
    let (url, _) = fake().await;
    let c = conn(&format!("{url}/zabbix"), TOKEN, None).await;
    let q = json!({ "itemid": "$items" });
    let vars = json!({ "items": ["23296", "23300", "23310", "23320"] });
    let frame = frame_of(Zabbix.query(&c, req(q, vars)).await.unwrap());
    let f = frame.fields();
    let names: Vec<&str> = f.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["time", "CPU load", "Bytes in", "OS"]);
    // An unsigned value beyond 2^53 is kept as int64 text; text items stay text.
    let json = serde_json::to_value(&frame).unwrap();
    assert_eq!(json["fields"][2]["type"], "int64", "{json}");
    assert!(f[2].values.contains(&json!("9007199254740993")));
    assert_eq!(json["fields"][3]["type"], "string");
    assert!(f[3].values.contains(&json!("Linux 6.1")));
    assert_eq!(f[2].labels.as_ref().unwrap()["unit"], "B");
    let notices = json["meta"]["notices"].to_string();
    assert!(notices.contains("zabbix.binary_skipped"), "{notices}");
}

#[tokio::test]
async fn no_matching_item_is_a_notice() {
    let (url, _) = fake().await;
    let c = conn(&format!("{url}/zabbix"), TOKEN, None).await;
    let frame = frame_of(Zabbix.query(&c, req(json!({ "key": "nope" }), json!({}))).await.unwrap());
    assert_eq!(serde_json::to_value(&frame).unwrap()["meta"]["notices"][0]["code"], "zabbix.no_items");
}

#[tokio::test]
async fn the_connection_test_reads_the_version_without_the_token_and_checks_it() {
    let (url, seen) = fake().await;
    let c = conn(&format!("{url}/zabbix"), TOKEN, None).await;
    let h = Zabbix.health(&c).await;
    assert!(h.ok, "{:?}", h.detail);
    assert_eq!(h.detail.params["version"], "7.0.5");
    {
        // Released before the next call: the fake takes the same lock for each request.
        let seen = seen.lock().unwrap();
        assert_eq!((seen[0].0.as_str(), seen[0].1.as_deref()), ("apiinfo.version", None));
        assert_eq!(seen[1].0, "item.get");
    }
    let SourceSchema::Metrics { metrics, .. } = Zabbix.schema(&c).await.unwrap() else { panic!("metrics") };
    assert!(metrics.contains(&"system.sw.os".to_string()));
}

#[tokio::test]
async fn a_bad_token_is_a_refused_login_without_the_token_in_it() {
    let (url, _) = fake().await;
    let c = conn(&format!("{url}/zabbix"), "wrong-token-abcdef", None).await;
    let h = Zabbix.health(&c).await;
    assert!(!h.ok);
    assert_eq!(h.detail.reason, "source.auth_failed");
    let e = Zabbix.query(&c, req(json!({ "itemid": "23296" }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "source.auth_failed");
    assert!(!format!("{:?}", e.detail()).contains("wrong-token-abcdef"));
}

#[tokio::test]
async fn write_methods_are_refused_before_anything_is_sent() {
    let (url, seen) = fake().await;
    let c = conn(&format!("{url}/zabbix"), TOKEN, None).await;
    let client = client(&c).await.unwrap();
    for method in ["item.create", "item.delete", "host.update", "history.clear", "script.execute", "user.login"] {
        let e = client.call(method, json!({}), 1024, None).await.unwrap_err();
        assert!(matches!(&e, SourceError::Rejected(d) if d.reason == "zabbix.method_refused"), "{method}");
    }
    assert!(seen.lock().unwrap().is_empty(), "no request left the server");
    // The query form has no method to choose.
    let e = Zabbix.query(&c, req(json!({ "itemid": "1", "method": "item.delete" }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "query.invalid_form");
}

#[tokio::test]
async fn a_private_ca_is_trusted_only_when_given() {
    let (url, cert) = fake_tls().await;
    let untrusted = Zabbix.health(&conn(&format!("{url}/zabbix"), TOKEN, None).await).await;
    assert!(!untrusted.ok, "a certificate of an unknown CA is refused");
    let text = format!("{:?}", untrusted.detail).to_lowercase();
    assert!(text.contains("certificate") || text.contains("issuer"), "{text}");
    let trusted = Zabbix.health(&conn(&format!("{url}/zabbix"), TOKEN, Some(&cert)).await).await;
    assert!(trusted.ok, "{:?}", trusted.detail);
    // Text that is no certificate is refused when the settings are saved.
    let e = Zabbix.check_settings(&json!({ "url": url, "caCert": "not a certificate" })).unwrap_err();
    assert_eq!((e.field, e.detail.reason), ("caCert", "settings.pem_invalid"));
}

/// "Don't verify certificate" accepts the self-signed server without its certificate; over plain
/// http:// there is nothing to skip, and the switch is refused.
#[tokio::test]
async fn the_certificate_check_is_skipped_only_when_told() {
    let (url, _) = fake_tls().await;
    let settings = json!({ "url": format!("{url}/zabbix"), "tlsSkipVerify": true });
    let skipped = Zabbix.health(&test_connection(settings, &[("apiToken", TOKEN)], policy()).await).await;
    assert!(skipped.ok, "{:?}", skipped.detail);
    let kind = super::kind();
    let targets: Vec<&str> = kind.all_settings().filter(|f| f.target).map(|f| f.name).collect();
    assert_eq!(targets, ["url", "caCert", "tlsSkipVerify", "tlsPinSha256"]);
    let e = kind.validate_settings(&json!({ "url": "http://zabbix.intern.test", "tlsSkipVerify": true })).unwrap_err();
    assert_eq!((e.field, e.detail.reason), ("tlsSkipVerify", "settings.tls_skip_needs_tls"));
    assert!(
        kind.validate_settings(&json!({ "url": "http://zabbix.intern.test" })).is_ok(),
        "plain http itself is allowed"
    );
}

#[tokio::test]
async fn a_slow_server_ends_at_the_query_time_limit() {
    let (url, _) = fake().await;
    let c = conn(&format!("{url}/slow"), TOKEN, None).await;
    let mut r = req(json!({ "itemid": "23296" }), json!({}));
    r.limits.timeout = Duration::from_secs(1);
    let started = std::time::Instant::now();
    let e = Zabbix.query(&c, r).await.unwrap_err();
    assert!(matches!(e, SourceError::Timeout(1)), "{e:?}");
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[tokio::test]
async fn redirects_and_other_answers_are_refused() {
    let (url, _) = fake().await;
    let moved = conn(&format!("{url}/moved"), TOKEN, None).await;
    let e = Zabbix.query(&moved, req(json!({ "itemid": "1" }), json!({}))).await.unwrap_err();
    assert_eq!(e.detail().reason, "zabbix.redirect_refused");
    let h = Zabbix.health(&conn(&format!("{url}/html"), TOKEN, None).await).await;
    assert_eq!(h.detail.reason, "zabbix.not_zabbix");
}

#[tokio::test]
async fn an_unsigned_value_beyond_int64_is_string_text() {
    let (url, _) = fake().await;
    let c = conn(&format!("{url}/zabbix"), TOKEN, None).await;
    let frame = frame_of(Zabbix.query(&c, req(json!({ "itemid": "23330" }), json!({}))).await.unwrap());
    let json = serde_json::to_value(&frame).unwrap();
    assert_eq!(json["fields"][1]["type"], "string", "{json}");
    assert_eq!(frame.fields()[1].values, [json!("12"), json!("18446744073709551615")]);
}

#[tokio::test]
async fn an_item_without_history_gives_an_empty_field() {
    let (url, _) = fake().await;
    let c = conn(&format!("{url}/zabbix"), TOKEN, None).await;
    let frame = frame_of(Zabbix.query(&c, req(json!({ "key": "system.cpu.idle" }), json!({}))).await.unwrap());
    let f = frame.fields();
    let names: Vec<&str> = f.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["time", "Idle"]);
    assert!(f.iter().all(|f| f.values.is_empty()), "{f:?}");
    let notices = serde_json::to_value(&frame).unwrap()["meta"]["notices"].to_string();
    assert!(!notices.contains("zabbix.no_items"), "the item exists: {notices}");
}

#[tokio::test]
async fn a_refused_target_is_never_asked() {
    let meta = conn("http://169.254.169.254/zabbix", TOKEN, None).await;
    let e = Zabbix.query(&meta, req(json!({ "itemid": "23296" }), json!({}))).await.unwrap_err();
    assert!(matches!(e, SourceError::Blocked(_)), "{e:?}");
    assert_eq!(e.detail().reason, "target.metadata_address");
    let h = Zabbix.health(&meta).await;
    assert!(!h.ok);
    assert_eq!(h.detail.reason, "target.metadata_address");
}

#[tokio::test]
async fn errors_of_zabbix_and_of_the_web_server_keep_their_reasons() {
    let (url, _) = fake().await;
    let broken = conn(&format!("{url}/broken"), TOKEN, None).await;
    let e = Zabbix.query(&broken, req(json!({ "itemid": "23296" }), json!({}))).await.unwrap_err();
    let d = e.detail();
    assert_eq!((d.reason, d.params["code"].as_str()), ("zabbix.error", "-32500"));
    assert!(d.params["detail"].contains("Database error."), "{d:?}");
    let down = conn(&format!("{url}/down"), TOKEN, None).await;
    let e = Zabbix.query(&down, req(json!({ "itemid": "23296" }), json!({}))).await.unwrap_err();
    let d = e.detail();
    assert_eq!((d.reason, d.params["status"].as_str()), ("zabbix.http_error", "503"));
    assert_eq!(Zabbix.health(&down).await.detail.reason, "zabbix.http_error");
}

#[test]
fn queries_are_checked_before_they_run() {
    let reason = |q: Value, vars: Value| {
        let q: ZabbixQuery = serde_json::from_value(q).unwrap();
        prepare(&q, &req(json!({}), vars)).unwrap_err().detail().reason
    };
    assert_eq!(reason(json!({}), json!({})), "zabbix.no_item");
    assert_eq!(reason(json!({ "itemid": " ", "key": "" }), json!({})), "zabbix.no_item");
    assert_eq!(reason(json!({ "itemid": "1", "key": "k" }), json!({})), "zabbix.item_ambiguous");
    assert_eq!(reason(json!({ "itemid": "12a" }), json!({})), "zabbix.itemid_invalid");
    assert_eq!(reason(json!({ "itemid": "1", "history": 5 }), json!({})), "zabbix.history_invalid");
    assert_eq!(reason(json!({ "key": "k", "host": "$h" }), json!({ "h": ["a", "b"] })), "zabbix.host_list");
    assert_eq!(reason(json!({ "key": "k[$x]" }), json!({ "x": ["a", "b"] })), "zabbix.variable_list");
    assert_eq!(reason(json!({ "key": "$fehlt" }), json!({})), "zabbix.variable_missing");
    assert_eq!(reason(json!({ "key": "$o" }), json!({ "o": { "a": 1 } })), "zabbix.variable_type");

    let ok = |q: Value, vars: Value| {
        let q: ZabbixQuery = serde_json::from_value(q).unwrap();
        prepare(&q, &req(json!({}), vars)).unwrap()
    };
    let p = ok(json!({ "itemid": "$ids" }), json!({ "ids": ["1", 2] }));
    assert_eq!(p.items, ItemFilter::Ids(vec!["1".into(), "2".into()]));
    // `$1` in a key is Zabbix's own and stays as written.
    let p = ok(json!({ "key": "vfs.fs.size[${fs},pfree] $1", "host": "${h}" }), json!({ "fs": "/", "h": "db" }));
    assert_eq!(p.items, ItemFilter::Keys(vec!["vfs.fs.size[/,pfree] $1".into()]));
    assert_eq!(p.host.as_deref(), Some("db"));
}
