//! Outbound network profiles (board Network086, docs/api/network.md): the proxy is handed the
//! address Kalzit checked, never the name (HTTP `CONNECT` and SOCKS5 alike), unless the profile
//! lets the proxy resolve names; the proxy's sign-in, its certificate authority and pin; the
//! check the server runs on every save of new connection values; routes with undo, also to
//! profiles of `kalzit.toml`; the release to organizations and what organizations may pick; the
//! trusted certificate of data sources and contact points (D12); and the refusals (a profile in
//! use with what uses it, locked profiles and routes, driver kinds, metadata targets). Every flow
//! runs on SQLite and, with `KALZIT_TEST_POSTGRES_URL`, on PostgreSQL.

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
use kalzit::config::{Config, NetworkProfileConfig};
use rustls::pki_types::pem::PemObject;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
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

async fn test_app(db_url: Option<String>) -> TestApp {
    test_app_with(db_url, |_| {}).await
}

async fn test_app_with(db_url: Option<String>, adjust: impl FnOnce(&mut Config)) -> TestApp {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = common::private_tempdir();
    let mut config = Config::default();
    config.paths.data_dir = dir.path().to_path_buf();
    config.server.http_addr = "127.0.0.1:3999".into();
    config.database.url = db_url;
    adjust(&mut config);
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

    /// Creates a profile (the server checks the proxy itself); answers its id.
    async fn profile(&self, body: Value) -> String {
        let r = self.send(Method::POST, "/admin/network/profiles", Some(body)).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        r.body["id"].as_str().unwrap().to_string()
    }

    async fn route(&self, route: &str, profile: &str) -> Reply {
        self.send(Method::PUT, &format!("/admin/network/routes/{route}"), Some(json!({ "profile": profile }))).await
    }

    async fn release_to_all(&self, id: &str) {
        let r = self
            .send(Method::PUT, &format!("/admin/network/profiles/{id}/release"), Some(json!({ "shared": "all" })))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }

    async fn audit_actions(&self) -> Vec<String> {
        let rows: Vec<(String,)> = sqlx::query_as("SELECT action FROM audit_events ORDER BY created_at, id")
            .fetch_all(&self.state.db)
            .await
            .unwrap();
        rows.into_iter().map(|(a,)| a).collect()
    }

    async fn audit_text(&self) -> String {
        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT action, summary FROM audit_events").fetch_all(&self.state.db).await.unwrap();
        rows.into_iter().map(|(a, s)| format!("{a} {s}\n")).collect()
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

/// A self-signed certificate for `localhost`: PEM, key PEM and its SHA-256 in hex.
fn certificate() -> (String, String, String) {
    let ck = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let sha = kalzit::network::tunnel::hex_lower(&kalzit::network::tunnel::sha256(ck.cert.der()));
    (ck.cert.pem(), ck.signing_key.serialize_pem(), sha)
}

/// A TLS target for `localhost` with its own CA (a self-signed certificate): `sicher` for any
/// request, or `{"ok":true}` with `json`. Answers the address, the PEM and its SHA-256.
#[expect(clippy::disallowed_methods, reason = "a test target, not an API route")]
async fn tls_target(json: bool) -> (SocketAddr, String, String) {
    let (cert, key, sha) = certificate();
    let app = if json {
        Router::new().fallback(axum::routing::any(|| async { axum::Json(json!({ "ok": true })) }))
    } else {
        Router::new().route("/{*path}", axum::routing::any(|| async { "sicher" }))
    };
    let tls =
        axum_server::tls_rustls::RustlsConfig::from_pem(cert.clone().into_bytes(), key.into_bytes()).await.unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(
        async move { axum_server::from_tcp_rustls(listener, tls).unwrap().serve(app.into_make_service()).await },
    );
    (addr, cert, sha)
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

/// One proxy connection: `CONNECT` opens a tunnel, any other request is forwarded as it came
/// (absolute form). With `auth`, a request without that `Proxy-Authorization` gets `407`.
async fn proxy_connection<S: AsyncRead + AsyncWrite + Unpin>(mut client: S, auth: Option<&'static str>, log: Seen) {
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
        let Ok(url) = url::Url::parse(target) else { return };
        let to = format!("{}:{}", url.host_str().unwrap(), url.port_or_known_default().unwrap());
        let Ok(mut upstream) = tokio::net::TcpStream::connect(to).await else { return };
        let _ = upstream.write_all(&head).await;
        let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
    }
}

/// An HTTP proxy (`proxy_connection`).
async fn http_proxy(auth: Option<&'static str>) -> (SocketAddr, Seen) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = Seen::default();
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((client, _)) = listener.accept().await {
            tokio::spawn(proxy_connection(client, auth, log.clone()));
        }
    });
    (addr, seen)
}

/// An `https://` proxy for `localhost` with a self-signed certificate; `swap` puts another
/// certificate in for the connections after it. Answers the address, the certificate's SHA-256
/// and the switch.
async fn https_proxy() -> (SocketAddr, String, Seen, Arc<dyn Fn() + Send + Sync>) {
    let config = |(cert, key, _): &(String, String, String)| {
        let certs = rustls_pemfile_certs(cert);
        let key = rustls::pki_types::PrivateKeyDer::from_pem_slice(key.as_bytes()).unwrap();
        Arc::new(
            rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_no_client_auth()
                .with_single_cert(certs, key)
                .unwrap(),
        )
    };
    let first = certificate();
    let second = certificate();
    let current = Arc::new(Mutex::new(config(&first)));
    let next = config(&second);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = Seen::default();
    let log = seen.clone();
    let serving = current.clone();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let acceptor = tokio_rustls::TlsAcceptor::from(serving.lock().unwrap().clone());
            let log = log.clone();
            tokio::spawn(async move {
                if let Ok(tls) = acceptor.accept(tcp).await {
                    proxy_connection(tls, None, log).await;
                }
            });
        }
    });
    let swap: Arc<dyn Fn() + Send + Sync> = Arc::new(move || *current.lock().unwrap() = next.clone());
    (addr, first.2, seen, swap)
}

fn rustls_pemfile_certs(pem: &str) -> Vec<rustls::pki_types::CertificateDer<'static>> {
    rustls::pki_types::CertificateDer::pem_slice_iter(pem.as_bytes()).map(Result::unwrap).collect()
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
async fn client_of(t: &TestApp, route: &str, ca: Option<String>, skip_verify: bool) -> kalzit::http::HttpClient {
    let proxy = kalzit::network::proxy_for(&t.state, route).await.unwrap();
    let policy = t.state.datasources.policy(&t.state).await.unwrap();
    kalzit::http::client_proxied(
        kalzit::http::HttpOptions {
            timeout: Duration::from_secs(10),
            extra_root_pem: ca,
            skip_tls_verify: skip_verify,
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

macro_rules! on_both_databases {
    ($($flow:ident,)*) => {
        mod sqlite {
            $(
                #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
                async fn $flow() {
                    super::$flow(None).await
                }
            )*
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn postgres_flows() {
            let Some(base) = common::postgres_url("PostgreSQL flows") else { return };
            $(
                let schema = common::postgres_schema(&base).await;
                $flow(Some(schema.url.clone())).await;
                schema.drop_now().await;
            )*
        }
    };
}

on_both_databases! {
    the_built_in_profiles_exist_and_standard_is_set_on_its_profile,
    the_old_proxy_settings_need_the_same_check,
    https_goes_through_connect_to_the_checked_address_with_the_profiles_ca,
    socks5_gets_the_address_and_names_only_when_the_proxy_resolves_them,
    a_pinned_https_proxy_resolving_names_goes_through_the_bridge,
    every_save_of_new_connection_values_runs_the_check,
    routes_change_at_once_and_a_profile_in_use_names_what_uses_it,
    profiles_and_routes_of_the_configuration_are_used_and_locked,
    organizations_pick_only_released_profiles_and_driver_kinds_go_directly,
    a_data_source_queries_through_its_profile,
    sign_in_to_openid_connect_goes_through_its_route,
    a_data_source_trusts_one_certificate_after_a_failed_test,
    a_contact_point_trusts_one_certificate_after_a_failed_test,
    the_certificate_of_kalzit_itself_is_never_offered,
    no_password_leaves_in_the_overview_or_the_audit,
}

async fn the_built_in_profiles_exist_and_standard_is_set_on_its_profile(db: Option<String>) {
    let t = test_app(db).await;
    let r = t.send(Method::GET, "/admin/network", None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let ids: Vec<&str> = r.body["profiles"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&"direct") && ids.contains(&"standard"), "{ids:?}");
    let route = |key: &str| r.body["routes"].as_array().unwrap().iter().find(|x| x["route"] == key).cloned().unwrap();
    assert_eq!(route("catalog")["profile"], "standard");
    assert_eq!(route("oidc")["profile"], "direct");
    assert_eq!(route("alerting")["origin"], "default");

    // "Standard" is set on its profile; the services that follow it use its proxy.
    let (proxy, seen) = http_proxy(None).await;
    let body = json!({ "name": "Standard", "mode": "manual", "proxyUrl": format!("http://{proxy}") });
    let r = t.send(Method::PUT, "/admin/network/profiles/standard", Some(body)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let addr = target().await;
    let c = client_of(&t, "map", None, false).await;
    assert_eq!(get(&c, &format!("http://localhost:{}/x", addr.port())).await.unwrap(), "fertig");
    assert!(seen.lines().iter().any(|l| l.starts_with("GET http://127.0.0.1:")), "{:?}", seen.lines());
    let shown = t.send(Method::GET, "/admin/network", None).await;
    let standard = shown.body["profiles"].as_array().unwrap().iter().find(|p| p["id"] == "standard").unwrap().clone();
    assert_eq!(standard["proxyUrl"], format!("http://{proxy}"));
    assert_eq!(standard["usage"]["routes"].as_array().unwrap().len(), 7, "{standard}");
    t.finish().await;
}

/// The settings of earlier versions (`network.proxy_url`, the proxy password) change the profile
/// "Standard" and run the same check before anything is stored (L2).
async fn the_old_proxy_settings_need_the_same_check(db: Option<String>) {
    let t = test_app(db).await;
    let version = |list: &Reply, key: &str| {
        list.body["items"].as_array().unwrap().iter().find(|s| s["key"] == key).unwrap()["version"].clone()
    };
    let list = t.send(Method::GET, "/admin/settings", None).await;
    let r = t
        .send(
            Method::PATCH,
            "/admin/settings/network.proxy_url",
            Some(json!({ "value": "http://127.0.0.1:9", "version": version(&list, "network.proxy_url") })),
        )
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert!(r.reason().starts_with("proxy."), "{}", r.body);

    let (proxy, _) = http_proxy(Some("Basic a2Fseml0OmdlaGVpbQ==")).await;
    let body = json!({ "name": "Standard", "mode": "manual", "proxyUrl": format!("http://{proxy}"),
                       "username": "kalzit", "password": "geheim" });
    let r = t.send(Method::PUT, "/admin/network/profiles/standard", Some(body)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.send(Method::PUT, "/admin/network/proxy-password", Some(json!({ "password": "falsch" }))).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "proxy.auth_refused", "{}", r.body);
    let r = t.send(Method::PUT, "/admin/network/proxy-password", Some(json!({ "password": "geheim" }))).await;
    assert!(r.status.is_success(), "{}", r.body);
    t.finish().await;
}

async fn https_goes_through_connect_to_the_checked_address_with_the_profiles_ca(db: Option<String>) {
    let t = test_app(db).await;
    let (proxy, seen) = http_proxy(Some("Basic a2Fseml0OmdlaGVpbQ==")).await;
    let (addr, ca, _) = tls_target(false).await;
    let id = t
        .profile(json!({ "name": "Firmen-Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}"),
                         "username": "kalzit", "password": "geheim", "caPem": ca }))
        .await;
    assert_eq!(t.route("map", &id).await.status, StatusCode::OK);
    let c = client_of(&t, "map", None, false).await;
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

async fn socks5_gets_the_address_and_names_only_when_the_proxy_resolves_them(db: Option<String>) {
    let t = test_app(db).await;
    let (proxy, seen) = socks_proxy(Some(("kalzit", "g:h@im"))).await;
    let addr = target().await;
    let id = t
        .profile(json!({ "name": "SOCKS", "mode": "manual", "proxyUrl": format!("socks5://{proxy}"),
                         "username": "kalzit", "password": "g:h@im" }))
        .await;
    t.route("backups", &id).await;
    let c = client_of(&t, "backups", None, false).await;
    assert_eq!(get(&c, &format!("http://localhost:{}/z", addr.port())).await.unwrap(), "fertig");
    assert!(seen.lines().contains(&format!("socks 127.0.0.1:{}", addr.port())), "{:?}", seen.lines());

    // Resolved by the proxy: the name goes to it (and the switch is audited).
    let names = t
        .profile(json!({ "name": "SOCKS mit Namen", "mode": "manual", "proxyUrl": format!("socks5://{proxy}"),
                         "username": "kalzit", "password": "g:h@im", "resolveByProxy": true }))
        .await;
    t.route("backups", &names).await;
    let c = client_of(&t, "backups", None, false).await;
    assert_eq!(get(&c, &format!("http://localhost:{}/z", addr.port())).await.unwrap(), "fertig");
    assert!(seen.lines().contains(&format!("socks localhost:{}", addr.port())), "{:?}", seen.lines());
    assert!(t.audit_actions().await.iter().any(|a| a == "network.profile.resolve_by_proxy"));
    t.finish().await;
}

/// M2: an `https://` proxy with a pin that resolves names. The TLS to the proxy is the bridge's,
/// so the pin holds; "don't verify certificate" of a client reaches only the target, never the
/// proxy; and a proxy that shows another certificate is refused.
async fn a_pinned_https_proxy_resolving_names_goes_through_the_bridge(db: Option<String>) {
    let t = test_app(db).await;
    let (proxy, pin, seen, swap) = https_proxy().await;
    let addr = target().await;
    let (tls_addr, _, _) = tls_target(false).await;
    // A wrong pin fails the check: nothing is saved.
    let (_, _, other) = certificate();
    let wrong = json!({ "name": "Falsch", "mode": "manual", "proxyUrl": format!("https://localhost:{}", proxy.port()),
                        "resolveByProxy": true, "proxyPinSha256": other });
    let r = t.send(Method::POST, "/admin/network/profiles", Some(wrong)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["field"], "proxyUrl", "{}", r.body);
    assert!(r.reason().starts_with("proxy."), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["proxyCertSha256"], pin, "{}", r.body);

    let id = t
        .profile(json!({ "name": "TLS-Proxy", "mode": "manual",
                         "proxyUrl": format!("https://localhost:{}", proxy.port()),
                         "resolveByProxy": true, "proxyPinSha256": pin }))
        .await;
    t.route("map", &id).await;
    let c = client_of(&t, "map", None, false).await;
    assert_eq!(get(&c, &format!("http://localhost:{}/p", addr.port())).await.unwrap(), "fertig");
    assert!(
        seen.lines().iter().any(|l| *l == format!("CONNECT localhost:{} HTTP/1.1", addr.port())),
        "the bridge asked the proxy for the name: {:?}",
        seen.lines()
    );
    // "Don't verify certificate" accepts the target's own certificate ...
    let skip = client_of(&t, "map", None, true).await;
    assert_eq!(get(&skip, &format!("https://localhost:{}/s", tls_addr.port())).await.unwrap(), "sicher");
    // ... but the proxy is still checked: with another certificate it is refused.
    swap();
    let skip = client_of(&t, "map", None, true).await;
    assert!(get(&skip, &format!("https://localhost:{}/s", tls_addr.port())).await.is_err());
    let plain = client_of(&t, "map", None, false).await;
    assert!(get(&plain, &format!("http://localhost:{}/p", addr.port())).await.is_err());
    t.finish().await;
}

/// D13: the server runs the proxy steps on create, and on update when connection values
/// changed; nothing is remembered between a test and a save.
async fn every_save_of_new_connection_values_runs_the_check(db: Option<String>) {
    let t = test_app(db).await;
    let (proxy, seen) = http_proxy(Some("Basic a2Fseml0OmdlaGVpbQ==")).await;
    let body = json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}"),
                       "username": "kalzit", "password": "falsch" });
    let r = t.send(Method::POST, "/admin/network/profiles", Some(body.clone())).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "proxy.auth_refused", "{}", r.body);
    assert_eq!(r.body["error"]["field"], "password", "{}", r.body);
    let r = t.send(Method::POST, "/admin/network/test", Some(json!({ "profile": body }))).await;
    assert_eq!(r.body["ok"], false, "{}", r.body);
    assert_eq!(r.body["reason"], "proxy.auth_refused", "{}", r.body);
    let steps: Vec<&str> = r.body["steps"].as_array().unwrap().iter().map(|s| s["step"].as_str().unwrap()).collect();
    assert_eq!(steps.first(), Some(&"connect"), "{steps:?}");

    // With the right password it saves; name and exceptions change without a check, a new
    // address is checked again.
    let mut good = body.clone();
    good["password"] = json!("geheim");
    let id = t.profile(good.clone()).await;
    let mut renamed = good.clone();
    renamed["name"] = json!("Proxy Berlin");
    renamed["noProxy"] = json!([".corp.example"]);
    renamed.as_object_mut().unwrap().remove("password");
    let before = seen.lines().len();
    let r = t.send(Method::PUT, &format!("/admin/network/profiles/{id}"), Some(renamed.clone())).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["hasPassword"], true, "{}", r.body);
    assert_eq!(seen.lines().len(), before, "a rename does not reach the proxy");
    let mut moved = renamed.clone();
    moved["proxyUrl"] = json!("http://127.0.0.1:9");
    let r = t.send(Method::PUT, &format!("/admin/network/profiles/{id}"), Some(moved)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["error"]["field"], "proxyUrl", "{}", r.body);
    assert!(r.reason().starts_with("proxy."), "{}", r.body);
    let shown = t.send(Method::GET, "/admin/network", None).await;
    let p = shown.body["profiles"].as_array().unwrap().iter().find(|p| p["id"] == id).unwrap().clone();
    assert_eq!(p["proxyUrl"], format!("http://{proxy}"), "the refused address was not stored");

    // Kalzit's own listener is never a proxy, and never the test target.
    let own = json!({ "name": "Ich", "mode": "manual", "proxyUrl": "http://127.0.0.1:3999" });
    let r = t.send(Method::POST, "/admin/network/test", Some(json!({ "profile": own }))).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "network.proxy_url_own", "{}", r.body);
    let r = t
        .send(
            Method::POST,
            "/admin/network/test",
            Some(json!({ "profile": good, "id": id, "target": "http://localhost:3999/api/health" })),
        )
        .await;
    assert_eq!(r.body["ok"], false, "{}", r.body);
    assert_eq!(r.body["reason"], "network.target_kalzit", "{}", r.body);
    t.finish().await;
}

async fn routes_change_at_once_and_a_profile_in_use_names_what_uses_it(db: Option<String>) {
    let t = test_app(db).await;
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
    assert_eq!(r.body["current"]["routes"], json!(["ai"]), "{}", r.body);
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

/// M4 and L9: a route may name a profile of `kalzit.toml` (no row in `network_profiles`), on
/// both databases; such profiles cannot be changed, released or deleted in the UI, and a route
/// set by a variable cannot be changed either.
async fn profiles_and_routes_of_the_configuration_are_used_and_locked(db: Option<String>) {
    let (proxy, seen) = http_proxy(None).await;
    let t = test_app_with(db, |config| {
        config.network.profile.push(NetworkProfileConfig {
            id: "datei".into(),
            name: "Aus der Datei".into(),
            mode: "manual".into(),
            proxy: format!("http://{proxy}"),
            orgs: vec!["*".into()],
            ..Default::default()
        });
        config.network.routes.insert("catalog".into(), "direct".into());
        config.env_keys.insert("network.routes.catalog".into());
    })
    .await;
    let r = t.route("map", "datei").await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let addr = target().await;
    let c = client_of(&t, "map", None, false).await;
    assert_eq!(get(&c, &format!("http://localhost:{}/d", addr.port())).await.unwrap(), "fertig");
    assert!(!seen.lines().is_empty());
    let r = t.send(Method::DELETE, "/admin/network/routes/map", None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    let body = json!({ "name": "Anders", "mode": "direct" });
    let r = t.send(Method::PUT, "/admin/network/profiles/datei", Some(body)).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "network.profile_locked"), "{}", r.body);
    let r = t.send(Method::DELETE, "/admin/network/profiles/datei", None).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "network.profile_locked"), "{}", r.body);
    let r = t.send(Method::PUT, "/admin/network/profiles/datei/release", Some(json!({ "shared": "server" }))).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "network.profile_locked"), "{}", r.body);
    let r = t.route("catalog", "standard").await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "network.route_locked"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["by"], "KALZIT_NETWORK_ROUTE_CATALOG", "{}", r.body);
    t.finish().await;
}

async fn organizations_pick_only_released_profiles_and_driver_kinds_go_directly(db: Option<String>) {
    let t = test_app(db).await;
    let (proxy, _) = http_proxy(None).await;
    let id = t.profile(json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}") })).await;
    let listed = t.send(Method::GET, &format!("/orgs/{}/network/profiles", t.org), None).await;
    let ids: Vec<&str> =
        listed.body["profiles"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["direct"], "not released yet: {}", listed.body);
    assert_eq!(listed.body["alertingDefault"], "standard", "{}", listed.body);
    // N5: alerting's profile is named only to organizations it is released for.
    assert_eq!(t.route("alerting", &id).await.status, StatusCode::OK);
    let listed = t.send(Method::GET, &format!("/orgs/{}/network/profiles", t.org), None).await;
    assert_eq!(listed.body["alertingDefault"], id, "{}", listed.body);
    assert!(listed.body.get("alertingDefaultName").is_none(), "{}", listed.body);
    assert!(!listed.body.to_string().contains("Proxy"), "{}", listed.body);
    let source = |profile: &str| {
        json!({ "name": format!("Prometheus {profile}"), "kind": "prometheus",
                "settings": { "url": "http://localhost:9090", "networkProfile": profile } })
    };
    let r = t.send(Method::POST, &format!("/orgs/{}/datasources", t.org), Some(source(&id))).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "network.profile_not_shared", "{}", r.body);
    let hook = json!({ "name": "Hook", "kind": "webhook", "url": "https://hooks.lager.example/k",
                       "networkProfile": id });
    let r = t.send(Method::POST, &format!("/orgs/{}/alerting/contact-points", t.org), Some(hook.clone())).await;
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
    assert_eq!(listed.body["alertingDefaultName"], "Proxy", "{}", listed.body);
    assert!(listed.body["profiles"][0].get("username").is_none(), "no sign-in leaves");
    let r = t.send(Method::POST, &format!("/orgs/{}/datasources", t.org), Some(source(&id))).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let ds = r.body["id"].as_str().unwrap().to_string();
    let r = t.send(Method::POST, &format!("/orgs/{}/alerting/contact-points", t.org), Some(hook)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let cp = r.body["id"].as_str().unwrap().to_string();

    // D14: the refusal names each user with its organization, so each can be switched.
    let r = t.send(Method::DELETE, &format!("/admin/network/profiles/{id}"), None).await;
    assert_eq!(r.reason(), "network.profile_in_use", "{}", r.body);
    assert_eq!(r.body["error"]["params"]["datasources"].to_string().trim_matches('"'), "1", "{}", r.body);
    let users = &r.body["current"];
    assert_eq!(users["datasources"][0]["id"], ds, "{}", r.body);
    assert_eq!(users["datasources"][0]["name"], format!("Prometheus {id}"), "{}", r.body);
    assert_eq!(users["datasources"][0]["orgId"], t.org, "{}", r.body);
    assert_eq!(users["datasources"][0]["orgName"], "Müller & Söhne", "{}", r.body);
    assert_eq!(users["contactPoints"][0]["id"], cp, "{}", r.body);
    assert_eq!(users["contactPoints"][0]["name"], "Hook", "{}", r.body);

    // Taken back from the organization: what still names it fails closed at runtime.
    let r = t
        .send(Method::PUT, &format!("/admin/network/profiles/{id}/release"), Some(json!({ "shared": "server" })))
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let e = kalzit::network::proxy_for_item(&t.state, &t.org, Some(&id), None).await.unwrap_err();
    assert_eq!(e.code, "network_profile_unavailable", "{}", e.message);
    let stored = kalzit::datasources::Datasource {
        id: ds.clone(),
        org_id: t.org.clone(),
        name: format!("Prometheus {id}"),
        kind: "prometheus".into(),
        settings: json!({ "url": "http://localhost:9090", "networkProfile": id }),
        created_at: 0,
        updated_at: 1,
        deleted_at: None,
    };
    assert!(t.state.datasources.connection(&t.state, &stored).await.is_err(), "no direct connection instead");

    // A kind with its own driver refuses a profile.
    let pg = json!({ "name": "PG", "kind": "postgres",
                     "settings": { "host": "localhost", "database": "d", "user": "u", "networkProfile": "direct" } });
    let r = t.send(Method::POST, &format!("/orgs/{}/datasources", t.org), Some(pg)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "settings.network_profile_unsupported", "{}", r.body);
    assert!(t.audit_actions().await.iter().any(|a| a == "network.profile.released"));
    t.finish().await;
}

async fn a_data_source_queries_through_its_profile(db: Option<String>) {
    let t = test_app(db).await;
    let (proxy, seen) = http_proxy(None).await;
    let addr = target().await;
    let id = t.profile(json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}") })).await;
    t.release_to_all(&id).await;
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

/// M1: the OpenID Connect client goes out through the route `oidc`.
async fn sign_in_to_openid_connect_goes_through_its_route(db: Option<String>) {
    let t = test_app(db).await;
    let (proxy, seen) = http_proxy(None).await;
    let addr = target().await;
    let id = t.profile(json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}") })).await;
    assert_eq!(t.route("oidc", &id).await.status, StatusCode::OK);
    let policy = t.state.datasources.policy(&t.state).await.unwrap();
    let fetcher = kalzit::sso::oidc::Fetcher::new(t.state.clone(), policy, vec![3999], Duration::from_secs(5));
    let url = url::Url::parse(&format!("http://localhost:{}/.well-known/openid-configuration", addr.port())).unwrap();
    let answer = fetcher.get(url, Default::default()).await.unwrap();
    assert_eq!(answer.text().await.unwrap(), "fertig");
    assert!(
        seen.lines().iter().any(|l| l.starts_with("GET http://127.0.0.1:") && l.contains("openid-configuration")),
        "{:?}",
        seen.lines()
    );
    t.finish().await;
}

/// D12: a failed test of a data source offers the server's certificate; trusting it lets that
/// certificate (and no other) pass, and is audited.
async fn a_data_source_trusts_one_certificate_after_a_failed_test(db: Option<String>) {
    let t = test_app(db).await;
    let (addr, _, sha) = tls_target(true).await;
    let url = format!("https://localhost:{}/", addr.port());
    let test = |settings: Value| {
        let t = &t;
        async move {
            t.send(
                Method::POST,
                &format!("/orgs/{}/datasources/test", t.org),
                Some(json!({ "kind": "http_json", "settings": settings })),
            )
            .await
        }
    };
    let r = test(json!({ "url": url })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["ok"], false, "{}", r.body);
    assert_eq!(r.body["certificate"]["sha256"], sha, "{}", r.body);
    assert_eq!(r.body["certificate"]["server"], format!("localhost:{}", addr.port()), "{}", r.body);
    assert!(r.body["certificate"]["notAfterMs"].is_i64(), "{}", r.body);

    let r = test(json!({ "url": url, "tlsPinSha256": sha.to_uppercase() })).await;
    assert_eq!(r.body["ok"], true, "{}", r.body);
    assert!(r.body.get("certificate").is_none(), "{}", r.body);
    let (_, _, other) = certificate();
    let r = test(json!({ "url": url, "tlsPinSha256": other })).await;
    assert_eq!(r.body["ok"], false, "the pin is enforced: {}", r.body);
    let r = test(json!({ "url": url, "tlsPinSha256": "nicht-hex" })).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.reason(), "settings.tls_pin_invalid", "{}", r.body);

    let r = t
        .send(
            Method::POST,
            &format!("/orgs/{}/datasources", t.org),
            Some(json!({ "name": "Lager-API", "kind": "http_json", "settings": { "url": url, "tlsPinSha256": sha } })),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["settings"]["tlsPinSha256"], sha, "{}", r.body);
    assert!(t.audit_actions().await.iter().any(|a| a == "datasource.tls_pin_set"));
    // A kind with its own driver cannot trust one certificate.
    let pg = json!({ "name": "PG", "kind": "postgres",
                     "settings": { "host": "localhost", "database": "d", "user": "u", "tlsPinSha256": sha } });
    let r = t.send(Method::POST, &format!("/orgs/{}/datasources", t.org), Some(pg)).await;
    assert_eq!(r.reason(), "settings.tls_pin_unsupported", "{}", r.body);
    t.finish().await;
}

/// D12 for contact points: the test send offers the receiver's certificate; the pin set on the
/// contact point lets the next test arrive, and is audited.
async fn a_contact_point_trusts_one_certificate_after_a_failed_test(db: Option<String>) {
    let t = test_app(db).await;
    let (addr, _, sha) = tls_target(true).await;
    let base = format!("/orgs/{}/alerting/contact-points", t.org);
    let hook =
        json!({ "name": "Lager-Hook", "kind": "webhook", "url": format!("https://localhost:{}/hook", addr.port()) });
    let r = t.send(Method::POST, &base, Some(hook.clone())).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let id = r.body["id"].as_str().unwrap().to_string();
    let r = t.send(Method::POST, &format!("{base}/{id}/test"), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["ok"], false, "{}", r.body);
    assert_eq!(r.body["certificate"]["sha256"], sha, "{}", r.body);

    let mut pinned = hook.clone();
    pinned["tlsPinSha256"] = json!(sha);
    pinned["version"] = json!(1);
    let r = t.send(Method::PUT, &format!("{base}/{id}"), Some(pinned.clone())).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["tlsPinSha256"], sha, "{}", r.body);
    let r = t.send(Method::POST, &format!("{base}/{id}/test"), None).await;
    assert_eq!(r.body["ok"], true, "{}", r.body);
    assert!(r.body.get("certificate").is_none(), "{}", r.body);
    let actions = t.audit_actions().await;
    assert!(actions.iter().any(|a| a == "alert_contact_point.tls_pin_set"), "{actions:?}");

    let mut bad = hook;
    bad["tlsPinSha256"] = json!("zz");
    bad["version"] = json!(2);
    let r = t.send(Method::PUT, &format!("{base}/{id}"), Some(bad)).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "alerts.tls_pin_invalid"), "{}", r.body);
    t.finish().await;
}

/// N3: Kalzit never reads and offers its own certificate. A contact point saved while its target
/// was another port gets no offer once that port is Kalzit's own (its test is refused); a data
/// source there gets none either, a new contact point there is refused when it is saved, and
/// `trust::offer` itself reads nothing from Kalzit's own port of this computer.
async fn the_certificate_of_kalzit_itself_is_never_offered(db: Option<String>) {
    let (addr, _, sha) = tls_target(true).await;
    let mut t = test_app(db).await;
    let url = format!("https://localhost:{}/", addr.port());
    let base = format!("/orgs/{}/alerting/contact-points", t.org);
    let hook = json!({ "name": "Lager-Hook", "kind": "webhook", "url": format!("{url}hook") });
    let r = t.send(Method::POST, &base, Some(hook)).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let saved = r.body["id"].as_str().unwrap().to_string();
    let r = t.send(Method::POST, &format!("{base}/{saved}/test"), None).await;
    assert_eq!(r.body["certificate"]["sha256"], sha, "offered while the port is not Kalzit's: {}", r.body);

    // The same server now listens on that port.
    let mut config = (*t.state.config).clone();
    config.server.http_addr = format!("127.0.0.1:{}", addr.port());
    t.state.config = Arc::new(config);
    let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
    t.app = router(t.state.clone()).layer(MockConnectInfo(peer));
    let r = t.send(Method::POST, &format!("{base}/{saved}/test"), None).await;
    assert_eq!((r.body["ok"].as_bool(), r.body["result"].as_str()), (Some(false), Some("blocked")), "{}", r.body);
    assert!(r.body.get("certificate").is_none(), "{}", r.body);

    let policy = t.state.datasources.policy(&t.state).await.unwrap();
    let own = kalzit::network::trust::own_ports(&t.state.config);
    assert_eq!(own, [addr.port()]);
    let timeout = Duration::from_secs(5);
    let offer = |own: Vec<u16>| {
        let policy = policy.clone();
        async move { kalzit::network::trust::offer(&policy, None, "localhost", addr.port(), &own, None, timeout).await }
    };
    assert_eq!(offer(Vec::new()).await.map(|o| o.sha256), Some(sha.clone()), "read from any other port");
    assert!(offer(own).await.is_none(), "never from Kalzit's own port");
    let r = t
        .send(
            Method::POST,
            &format!("/orgs/{}/datasources/test", t.org),
            Some(json!({ "kind": "http_json", "settings": { "url": url } })),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["ok"], false, "{}", r.body);
    assert!(r.body.get("certificate").is_none(), "{}", r.body);

    let hook = json!({ "name": "Eigener Hook", "kind": "webhook", "url": format!("{url}hook") });
    let r = t.send(Method::POST, &base, Some(hook)).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "alerts.webhook_url_kalzit"), "{}", r.body);
    t.finish().await;
}

/// L9: the proxy password never leaves: not in the overview, not in the org list, not in the
/// audit log.
async fn no_password_leaves_in_the_overview_or_the_audit(db: Option<String>) {
    let t = test_app(db).await;
    let secret = "Kennwort-7f3a9";
    let (proxy, _) = http_proxy(Some("Basic a2Fseml0Oktlbm53b3J0LTdmM2E5")).await;
    let id = t
        .profile(json!({ "name": "Proxy", "mode": "manual", "proxyUrl": format!("http://{proxy}"),
                         "username": "kalzit", "password": secret }))
        .await;
    t.release_to_all(&id).await;
    let overview = t.send(Method::GET, "/admin/network", None).await;
    assert!(!overview.body.to_string().contains(secret), "{}", overview.body);
    let listed = t.send(Method::GET, &format!("/orgs/{}/network/profiles", t.org), None).await;
    assert!(!listed.body.to_string().contains(secret), "{}", listed.body);
    let audit = t.audit_text().await;
    assert!(audit.contains("network.profile.created"), "{audit}");
    assert!(!audit.contains(secret), "{audit}");
    t.finish().await;
}
