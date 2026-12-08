//! Outbound network profiles (board Network086, docs/api/network.md): the proxy is handed the
//! address Kalzit checked, never the name (HTTP `CONNECT` and SOCKS5 alike), unless the profile
//! lets the proxy resolve names; the proxy's sign-in, its certificate authority and pin; the test
//! that gates a save; routes with undo; the release to organizations and what organizations may
//! pick; and the refusals (a profile in use, driver kinds, metadata targets).

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use kalzit::app::{AppState, router};
use kalzit::clock::ManualClock;
use kalzit::config::Config;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tower::ServiceExt;

mod common;

const SETUP_CODE: &str = "test-setup-code-0123456789";
const PASSWORD: &str = "Grün und sicher 2026";
const NOW_MS: i64 = 1_800_000_000_000;

struct TestApp {
    app: Router,
    state: AppState,
    dir: Arc<tempfile::TempDir>,
    cookie: String,
    org: String,
}

struct Reply {
    status: StatusCode,
    body: Value,
}

impl Reply {
    /// The reason code of a refusal.
    fn reason(&self) -> &str {
        self.body["error"]["reason"].as_str().unwrap_or("")
    }
}

async fn test_app() -> TestApp {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = common::private_tempdir();
    let mut config = Config::default();
    config.paths.data_dir = dir.path().to_path_buf();
    config.server.http_addr = "127.0.0.1:3999".into();
    let pool = kalzit::db::connect(&config.database_url(), 4).await.unwrap();
    let clock = Arc::new(ManualClock::new(NOW_MS));
    let state = AppState::new(config, pool, clock, Some(SETUP_CODE.into())).await.unwrap();
    let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
    let app = router(state.clone()).layer(MockConnectInfo(peer));
    let mut t = TestApp { app, state, dir: Arc::new(dir), cookie: String::new(), org: String::new() };
    let body = json!({ "token": SETUP_CODE, "orgName": "Müller & Söhne", "name": "Jörg Müller",
                       "email": "joerg@example.de", "password": PASSWORD });
    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/setup")
        .header(header::HOST, "kalzit.test")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = t.app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    t.cookie = res.headers()[header::SET_COOKIE].to_str().unwrap().split(';').next().unwrap().to_string();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let answer: Value = serde_json::from_slice(&bytes).unwrap();
    t.org = answer["orgs"][0]["id"].as_str().unwrap().to_string();
    t
}

impl TestApp {
    async fn finish(self) {
        let finish = common::Finish::new(self.state.clone(), self.dir.clone());
        drop(self);
        finish.finish().await;
    }

    async fn send(&self, method: Method, path: &str, body: Option<Value>) -> Reply {
        let req = Request::builder()
            .method(method)
            .uri(format!("/api{path}"))
            .header(header::HOST, "kalzit.test")
            .header(header::COOKIE, &self.cookie)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.map_or_else(Body::empty, |b| Body::from(b.to_string())))
            .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        Reply { status, body: serde_json::from_slice(&bytes).unwrap_or(Value::Null) }
    }

    /// Tests and then creates a profile; answers its id.
    async fn profile(&self, body: Value) -> String {
        let tested = self.send(Method::POST, "/admin/network/test", Some(json!({ "profile": body }))).await;
        assert_eq!(tested.status, StatusCode::OK, "{}", tested.body);
        assert_eq!(tested.body["ok"], true, "{}", tested.body);
        let r = self.send(Method::POST, "/admin/network/profiles", Some(body)).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        r.body["id"].as_str().unwrap().to_string()
    }

    async fn route(&self, route: &str, profile: &str) -> Reply {
        self.send(Method::PUT, &format!("/admin/network/routes/{route}"), Some(json!({ "profile": profile }))).await
    }

    async fn audit_actions(&self) -> Vec<String> {
        let rows: Vec<(String,)> = sqlx::query_as("SELECT action FROM audit_events ORDER BY created_at, id")
            .fetch_all(&self.state.db)
            .await
            .unwrap();
        rows.into_iter().map(|(a,)| a).collect()
    }
}

/// A target that answers every request with `fertig`.
#[expect(clippy::disallowed_methods, reason = "a test target, not an API route")]
async fn target() -> SocketAddr {
    let app = Router::new().route("/{*path}", axum::routing::get(|| async { "fertig" }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    addr
}

/// A TLS target for `localhost` with its own CA (a self-signed certificate), answering `sicher`.
#[expect(clippy::disallowed_methods, reason = "a test target, not an API route")]
async fn tls_target() -> (SocketAddr, String) {
    let ck = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let (cert, key) = (ck.cert.pem(), ck.signing_key.serialize_pem());
    let app = Router::new().route("/{*path}", axum::routing::get(|| async { "sicher" }));
    let tls =
        axum_server::tls_rustls::RustlsConfig::from_pem(cert.clone().into_bytes(), key.into_bytes()).await.unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(
        async move { axum_server::from_tcp_rustls(listener, tls).unwrap().serve(app.into_make_service()).await },
    );
    (addr, cert)
}

/// What a mock proxy saw: each request's first line (`CONNECT 127.0.0.1:443 HTTP/1.1`, or for
/// SOCKS5 `socks <address>`), and the sign-in it got.
#[derive(Clone, Default)]
struct Seen(Arc<Mutex<Vec<String>>>);

impl Seen {
    fn lines(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }
}

/// An HTTP proxy: `CONNECT` opens a tunnel, any other request is forwarded as it came (absolute
/// form). With `auth`, a request without that `Proxy-Authorization` gets `407`.
async fn http_proxy(auth: Option<&'static str>) -> (SocketAddr, Seen) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = Seen::default();
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            let log = log.clone();
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if client.read(&mut byte).await.unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let text = String::from_utf8_lossy(&head).into_owned();
                let first = text.lines().next().unwrap_or_default().to_string();
                log.0.lock().unwrap().push(first.clone());
                if let Some(expected) = auth {
                    let ok = text.lines().any(|l| {
                        l.to_ascii_lowercase().starts_with("proxy-authorization:")
                            && l.split_once(':').is_some_and(|(_, v)| v.trim() == expected)
                    });
                    if !ok {
                        let _ = client.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n").await;
                        return;
                    }
                }
                let mut parts = first.split(' ');
                let (method, target) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
                if method == "CONNECT" {
                    let Ok(mut upstream) = tokio::net::TcpStream::connect(target).await else {
                        let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n").await;
                        return;
                    };
                    let _ = client.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n").await;
                    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                } else {
                    let url = url::Url::parse(target).unwrap();
                    let to = format!("{}:{}", url.host_str().unwrap(), url.port_or_known_default().unwrap());
                    let Ok(mut upstream) = tokio::net::TcpStream::connect(to).await else { return };
                    let _ = upstream.write_all(&head).await;
                    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                }
            });
        }
    });
    (addr, seen)
}

/// A SOCKS5 proxy (RFC 1928/1929) that wants `user`/`pass` when given and notes each address.
async fn socks_proxy(login: Option<(&'static str, &'static str)>) -> (SocketAddr, Seen) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = Seen::default();
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut c, _)) = listener.accept().await {
            let log = log.clone();
            tokio::spawn(async move {
                let mut hello = [0u8; 2];
                if c.read_exact(&mut hello).await.is_err() {
                    return;
                }
                let mut methods = vec![0u8; hello[1] as usize];
                c.read_exact(&mut methods).await.unwrap();
                if let Some((user, pass)) = login {
                    c.write_all(&[5, 2]).await.unwrap();
                    let mut v = [0u8; 2];
                    c.read_exact(&mut v).await.unwrap();
                    let mut u = vec![0u8; v[1] as usize];
                    c.read_exact(&mut u).await.unwrap();
                    let mut pl = [0u8; 1];
                    c.read_exact(&mut pl).await.unwrap();
                    let mut p = vec![0u8; pl[0] as usize];
                    c.read_exact(&mut p).await.unwrap();
                    let ok = u == user.as_bytes() && p == pass.as_bytes();
                    c.write_all(&[1, if ok { 0 } else { 1 }]).await.unwrap();
                    if !ok {
                        return;
                    }
                } else {
                    c.write_all(&[5, 0]).await.unwrap();
                }
                let mut req = [0u8; 4];
                if c.read_exact(&mut req).await.is_err() {
                    return;
                }
                let target = match req[3] {
                    1 => {
                        let mut a = [0u8; 6];
                        c.read_exact(&mut a).await.unwrap();
                        format!("{}.{}.{}.{}:{}", a[0], a[1], a[2], a[3], u16::from_be_bytes([a[4], a[5]]))
                    }
                    3 => {
                        let mut l = [0u8; 1];
                        c.read_exact(&mut l).await.unwrap();
                        let mut name = vec![0u8; l[0] as usize + 2];
                        c.read_exact(&mut name).await.unwrap();
                        let port = u16::from_be_bytes([name[l[0] as usize], name[l[0] as usize + 1]]);
                        format!("{}:{port}", String::from_utf8_lossy(&name[..l[0] as usize]))
                    }
                    _ => return,
                };
                log.0.lock().unwrap().push(format!("socks {target}"));
                let Ok(mut upstream) = tokio::net::TcpStream::connect(&target).await else {
                    let _ = c.write_all(&[5, 5, 0, 1, 0, 0, 0, 0, 0, 0]).await;
                    return;
                };
                c.write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 0]).await.unwrap();
                let _ = tokio::io::copy_bidirectional(&mut c, &mut upstream).await;
            });
        }
    });
    (addr, seen)
}

/// A client of a route, as the services build theirs.
async fn client_of(t: &TestApp, route: &str, ca: Option<String>) -> kalzit::http::HttpClient {
    let proxy = kalzit::network::proxy_for(&t.state, route).await.unwrap();
    let policy = t.state.datasources.policy(&t.state).await.unwrap();
    kalzit::http::client_proxied(
        kalzit::http::HttpOptions {
            timeout: Duration::from_secs(10),
            extra_root_pem: ca,
            skip_tls_verify: false,
            policy,
        },
        None,
        proxy,
    )
    .unwrap()
}

async fn get(client: &kalzit::http::HttpClient, url: &str) -> Result<String, kalzit::http::HttpError> {
    let r = client.send(Method::GET, url::Url::parse(url).unwrap(), Default::default()).await?;
    Ok(r.text().await.unwrap())
}

#[tokio::test]
async fn the_built_in_profiles_exist_and_standard_keeps_the_old_proxy_setting() {
    let t = test_app().await;
    let r = t.send(Method::GET, "/admin/network", None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let ids: Vec<&str> = r.body["profiles"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&"direct") && ids.contains(&"standard"), "{ids:?}");
    let route = |key: &str| r.body["routes"].as_array().unwrap().iter().find(|x| x["route"] == key).cloned().unwrap();
    assert_eq!(route("catalog")["profile"], "standard");
    assert_eq!(route("oidc")["profile"], "direct");
    assert_eq!(route("alerting")["origin"], "default");

    // The proxy of earlier versions, set through the settings API, is the proxy of "Standard".
    let (proxy, seen) = http_proxy(None).await;
    let list = t.send(Method::GET, "/admin/settings", None).await;
    let version =
        list.body["items"].as_array().unwrap().iter().find(|s| s["key"] == "network.proxy_url").unwrap()["version"]
            .clone();
    let r = t
        .send(
            Method::PATCH,
            "/admin/settings/network.proxy_url",
            Some(json!({ "value": format!("http://{proxy}"), "version": version })),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let addr = target().await;
    let c = client_of(&t, "map", None).await;
    assert_eq!(get(&c, &format!("http://localhost:{}/x", addr.port())).await.unwrap(), "fertig");
    assert!(seen.lines().iter().any(|l| l.starts_with("GET http://127.0.0.1:")), "{:?}", seen.lines());
    let shown = t.send(Method::GET, "/admin/network", None).await;
    let standard = shown.body["profiles"].as_array().unwrap().iter().find(|p| p["id"] == "standard").unwrap().clone();
    assert_eq!(standard["proxyUrl"], format!("http://{proxy}"));
    assert_eq!(standard["usage"]["routes"].as_array().unwrap().len(), 7, "{standard}");
    t.finish().await;
}

#[tokio::test]
async fn https_goes_through_connect_to_the_checked_address_with_the_profiles_ca() {
    let t = test_app().await;
    let (proxy, seen) = http_proxy(Some("Basic a2Fseml0OmdlaGVpbQ==")).await;
    let (addr, ca) = tls_target().await;
    let id = t
        .profile(json!({ "name": "Firmen-Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}"),
                         "username": "kalzit", "password": "geheim", "caPem": ca }))
        .await;
    assert_eq!(t.route("map", &id).await.status, StatusCode::OK);
    let c = client_of(&t, "map", None).await;
    // The name is checked and resolved here; the proxy is asked for the address, TLS still
    // checks the name, and the profile's CA is trusted for the target.
    assert_eq!(get(&c, &format!("https://localhost:{}/y", addr.port())).await.unwrap(), "sicher");
    let lines = seen.lines();
    assert!(
        lines.iter().any(|l| *l == format!("CONNECT 127.0.0.1:{} HTTP/1.1", addr.port())),
        "the proxy got the checked address, not the name: {lines:?}"
    );
    assert!(!lines.iter().any(|l| l.contains("localhost")), "{lines:?}");
    // A metadata address is refused before the proxy is asked.
    let before = seen.lines().len();
    let e = get(&c, "http://169.254.169.254/latest/meta-data").await.unwrap_err();
    assert_eq!(e.detail().reason, "target.metadata_address", "{e}");
    assert_eq!(seen.lines().len(), before);
    t.finish().await;
}

#[tokio::test]
async fn socks5_gets_the_address_and_names_only_when_the_proxy_resolves_them() {
    let t = test_app().await;
    let (proxy, seen) = socks_proxy(Some(("kalzit", "g:h@im"))).await;
    let addr = target().await;
    let id = t
        .profile(json!({ "name": "SOCKS", "mode": "manual", "proxyUrl": format!("socks5://{proxy}"),
                         "username": "kalzit", "password": "g:h@im" }))
        .await;
    t.route("backups", &id).await;
    let c = client_of(&t, "backups", None).await;
    assert_eq!(get(&c, &format!("http://localhost:{}/z", addr.port())).await.unwrap(), "fertig");
    assert!(seen.lines().contains(&format!("socks 127.0.0.1:{}", addr.port())), "{:?}", seen.lines());

    // Resolved by the proxy: the name goes to it (and the switch is audited).
    let names = t
        .profile(json!({ "name": "SOCKS mit Namen", "mode": "manual", "proxyUrl": format!("socks5://{proxy}"),
                         "username": "kalzit", "password": "g:h@im", "resolveByProxy": true }))
        .await;
    t.route("backups", &names).await;
    let c = client_of(&t, "backups", None).await;
    assert_eq!(get(&c, &format!("http://localhost:{}/z", addr.port())).await.unwrap(), "fertig");
    assert!(seen.lines().contains(&format!("socks localhost:{}", addr.port())), "{:?}", seen.lines());
    assert!(t.audit_actions().await.iter().any(|a| a == "network.profile.resolve_by_proxy"));
    t.finish().await;
}

#[tokio::test]
async fn a_save_needs_a_passed_test_and_a_refused_sign_in_fails_the_test() {
    let t = test_app().await;
    let (proxy, _) = http_proxy(Some("Basic a2Fseml0OmdlaGVpbQ==")).await;
    let body = json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}"),
                       "username": "kalzit", "password": "falsch" });
    let r = t.send(Method::POST, "/admin/network/profiles", Some(body.clone())).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.reason(), "network.test_required", "{}", r.body);
    let r = t.send(Method::POST, "/admin/network/test", Some(json!({ "profile": body }))).await;
    assert_eq!(r.body["ok"], false, "{}", r.body);
    assert_eq!(r.body["reason"], "proxy.auth_refused", "{}", r.body);
    let steps: Vec<&str> = r.body["steps"].as_array().unwrap().iter().map(|s| s["step"].as_str().unwrap()).collect();
    assert_eq!(steps.first(), Some(&"connect"), "{steps:?}");

    // With the right password it passes and saves; name and exceptions change without a test,
    // a new address needs one.
    let mut good = body.clone();
    good["password"] = json!("geheim");
    let id = t.profile(good.clone()).await;
    let mut renamed = good.clone();
    renamed["name"] = json!("Proxy Berlin");
    renamed["noProxy"] = json!([".corp.example"]);
    renamed.as_object_mut().unwrap().remove("password");
    let r = t.send(Method::PUT, &format!("/admin/network/profiles/{id}"), Some(renamed.clone())).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["hasPassword"], true, "{}", r.body);
    let mut moved = renamed.clone();
    moved["proxyUrl"] = json!("http://127.0.0.1:9");
    let r = t.send(Method::PUT, &format!("/admin/network/profiles/{id}"), Some(moved)).await;
    assert_eq!(r.reason(), "network.test_required", "{}", r.body);

    // Kalzit's own listener is never a proxy.
    let own = json!({ "name": "Ich", "mode": "manual", "proxyUrl": "http://127.0.0.1:3999" });
    let r = t.send(Method::POST, "/admin/network/test", Some(json!({ "profile": own }))).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "network.proxy_url_own", "{}", r.body);
    t.finish().await;
}

#[tokio::test]
async fn routes_change_at_once_and_a_profile_in_use_stays() {
    let t = test_app().await;
    let (proxy, _) = http_proxy(None).await;
    let id = t.profile(json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}") })).await;
    let r = t.route("ai", &id).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["previousProfile"], "standard");
    assert_eq!(r.body["previousStored"], false);
    // An AI provider follows the route of AI unless it has its own.
    let snap = kalzit::network::snapshot(&t.state).await.unwrap();
    assert_eq!(snap.route("ai:p1").profile, id);
    let r = t.send(Method::DELETE, &format!("/admin/network/profiles/{id}"), None).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(r.reason(), "network.profile_in_use", "{}", r.body);
    // Undo brings the default back; then it can go.
    let r = t.send(Method::DELETE, "/admin/network/routes/ai", None).await;
    assert_eq!(r.body["route"]["profile"], "standard", "{}", r.body);
    let r = t.send(Method::DELETE, &format!("/admin/network/profiles/{id}"), None).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert_eq!(t.route("mail", "direct").await.status, StatusCode::NOT_FOUND, "mail always goes directly");
    assert_eq!(t.send(Method::DELETE, "/admin/network/profiles/standard", None).await.status, StatusCode::CONFLICT);
    let actions = t.audit_actions().await;
    for a in ["network.profile.created", "network.route.changed", "network.profile.deleted"] {
        assert!(actions.iter().any(|x| x == a), "{a}: {actions:?}");
    }
    t.finish().await;
}

#[tokio::test]
async fn organizations_pick_only_released_profiles_and_driver_kinds_go_directly() {
    let t = test_app().await;
    let (proxy, _) = http_proxy(None).await;
    let id = t.profile(json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}") })).await;
    let listed = t.send(Method::GET, &format!("/orgs/{}/network/profiles", t.org), None).await;
    let ids: Vec<&str> =
        listed.body["profiles"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["direct"], "not released yet: {}", listed.body);
    let source = |profile: &str| {
        json!({ "name": format!("Prometheus {profile}"), "kind": "prometheus",
                "settings": { "url": "http://localhost:9090", "networkProfile": profile } })
    };
    let r = t.send(Method::POST, &format!("/orgs/{}/datasources", t.org), Some(source(&id))).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "network.profile_not_shared", "{}", r.body);

    let r = t
        .send(
            Method::PUT,
            &format!("/admin/network/profiles/{id}/release"),
            Some(json!({ "shared": "some", "orgs": [t.org] })),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let listed = t.send(Method::GET, &format!("/orgs/{}/network/profiles", t.org), None).await;
    assert!(listed.body["profiles"].as_array().unwrap().iter().any(|p| p["id"] == id), "{}", listed.body);
    assert!(listed.body["profiles"][0].get("username").is_none(), "no sign-in leaves");
    let r = t.send(Method::POST, &format!("/orgs/{}/datasources", t.org), Some(source(&id))).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = t.send(Method::DELETE, &format!("/admin/network/profiles/{id}"), None).await;
    assert_eq!(r.reason(), "network.profile_in_use", "{}", r.body);
    assert_eq!(r.body["error"]["params"]["datasources"].to_string().trim_matches('"'), "1", "{}", r.body);

    // A kind with its own driver refuses a profile.
    let pg = json!({ "name": "PG", "kind": "postgres",
                     "settings": { "host": "localhost", "database": "d", "user": "u", "networkProfile": id } });
    let r = t.send(Method::POST, &format!("/orgs/{}/datasources", t.org), Some(pg)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "settings.network_profile_unsupported", "{}", r.body);
    assert!(t.audit_actions().await.iter().any(|a| a == "network.profile.released"));
    t.finish().await;
}

#[tokio::test]
async fn a_data_source_queries_through_its_profile() {
    let t = test_app().await;
    let (proxy, seen) = http_proxy(None).await;
    let addr = target().await;
    let id = t.profile(json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}") })).await;
    t.send(Method::PUT, &format!("/admin/network/profiles/{id}/release"), Some(json!({ "shared": "all" }))).await;
    let ds = kalzit::datasources::Datasource {
        id: "ds1".into(),
        org_id: t.org.clone(),
        name: "JSON".into(),
        kind: "http_json".into(),
        settings: json!({ "url": format!("http://localhost:{}/", addr.port()), "networkProfile": id }),
        created_at: 0,
        updated_at: 1,
        deleted_at: None,
    };
    let conn = t.state.datasources.connection(&t.state, &ds).await.unwrap();
    assert!(conn.proxy().is_some());
    let client = conn
        .http(kalzit::http::HttpOptions {
            timeout: Duration::from_secs(5),
            extra_root_pem: None,
            skip_tls_verify: false,
            policy: conn.policy_arc(),
        })
        .unwrap();
    assert_eq!(get(&client, &format!("http://localhost:{}/q", addr.port())).await.unwrap(), "fertig");
    assert!(seen.lines().iter().any(|l| l.starts_with("GET http://127.0.0.1:")), "{:?}", seen.lines());
    t.finish().await;
}
