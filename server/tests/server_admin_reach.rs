//! Server-admin reach through the real router (docs/api/access.md, "Server admins in every
//! organization"): a server admin works in every organization without joining it, only from a
//! session with a proved second factor, audited as server admin, with a fresh confirmation for
//! changes of rights; API tokens and service accounts never reach. Also the read-only members and
//! teams answers for editors and viewers, and `rights:automate` for API tokens.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use kalzit::app::{AppState, router};
use kalzit::auth::totp;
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
    schema: Option<common::PgSchema>,
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Value,
}

impl Reply {
    fn code(&self) -> &str {
        self.body["error"]["code"].as_str().unwrap_or("")
    }

    fn reason(&self) -> &str {
        self.body["error"]["reason"].as_str().unwrap_or("")
    }

    fn session_cookie(&self) -> String {
        let set = self.headers.get(header::SET_COOKIE).expect("Set-Cookie").to_str().unwrap();
        set.split(';').next().unwrap().to_string()
    }
}

/// The cookie `name` the answer sets, as `name=value`.
fn cookie(r: &Reply, name: &str) -> Option<String> {
    r.headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap().to_string())
        .find(|pair| pair.starts_with(&format!("{name}=")) && pair.len() > name.len() + 1)
}

#[derive(Clone)]
struct Session {
    cookie: String,
    user_id: String,
}

enum Who<'a> {
    Session(&'a Session),
    Token(&'a str),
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
        TestApp { app, clock, state, dir: Arc::new(dir), schema }
    }

    async fn finish(mut self) {
        let finish = common::Finish::new(self.state.clone(), self.dir.clone()).with_schema(self.schema.take());
        drop(self);
        finish.finish().await;
    }

    async fn send(&self, method: Method, path: &str, body: Option<Value>, who: Option<Who<'_>>) -> Reply {
        let mut req = Request::builder().method(method).uri(path).header(header::HOST, "kalzit.test");
        match who {
            Some(Who::Session(s)) => req = req.header(header::COOKIE, &s.cookie),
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
        let headers = res.headers().clone();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        self.clock.advance_ms(1);
        Reply { status, headers, body }
    }

    async fn get(&self, path: &str, who: &Session) -> Reply {
        self.send(Method::GET, path, None, Some(Who::Session(who))).await
    }

    async fn post(&self, path: &str, body: Value, who: &Session) -> Reply {
        self.send(Method::POST, path, Some(body), Some(Who::Session(who))).await
    }

    async fn patch(&self, path: &str, body: Value, who: &Session) -> Reply {
        self.send(Method::PATCH, path, Some(body), Some(Who::Session(who))).await
    }

    async fn put(&self, path: &str, body: Value, who: &Session) -> Reply {
        self.send(Method::PUT, path, Some(body), Some(Who::Session(who))).await
    }

    async fn with_token(&self, method: Method, path: &str, body: Option<Value>, token: &str) -> Reply {
        self.send(method, path, body, Some(Who::Token(token))).await
    }

    /// The first account (owner of the first organization and server admin) and that organization.
    async fn setup(&self) -> (Session, String) {
        let body = json!({ "token": SETUP_CODE, "orgName": "Müller & Söhne", "name": "Jörg Müller",
                           "email": "joerg@example.de", "password": PASSWORD });
        let r = self.send(Method::POST, "/api/setup", Some(body), None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let session = Session { cookie: r.session_cookie(), user_id: r.body["id"].as_str().unwrap().into() };
        (session, r.body["orgs"][0]["id"].as_str().unwrap().into())
    }

    async fn login(&self, email: &str) -> Session {
        let body = json!({ "email": email, "password": PASSWORD });
        let r = self.send(Method::POST, "/api/auth/login", Some(body), None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        Session { cookie: r.session_cookie(), user_id: r.body["id"].as_str().unwrap().into() }
    }

    /// An account made through the server administration, signed in.
    async fn user(&self, admin: &Session, name: &str, email: &str) -> Session {
        let r =
            self.post("/api/admin/users", json!({ "name": name, "email": email, "password": PASSWORD }), admin).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        self.login(email).await
    }

    async fn member(&self, owner: &Session, org: &str, name: &str, email: &str, role: &str) -> Session {
        let s = self.user(owner, name, email).await;
        let r = self.post(&format!("/api/orgs/{org}/members"), json!({ "email": email, "role": role }), owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        s
    }

    /// A second organization the server admin `admin` creates for `owner`, without joining it.
    async fn foreign_org(&self, admin: &Session, owner: &Session) -> String {
        let body = json!({ "name": "Zweite GmbH", "ownerUserId": owner.user_id });
        let r = self.post("/api/admin/orgs", body, admin).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        r.body["id"].as_str().unwrap().to_string()
    }

    fn code(&self, secret: &[u8]) -> String {
        totp::code_at(secret, totp::step_at(self.clock.now_ms()))
    }

    /// Sets up an authenticator app for `who`; answers its key.
    async fn enroll_totp(&self, who: &Session) -> Vec<u8> {
        let r = self.post("/api/me/security/confirm/password", json!({ "password": PASSWORD }), who).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let r = self.post("/api/me/security/totp/setup", json!({}), who).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let secret = totp::decode_secret(&r.body["secret"].as_str().unwrap().replace(' ', "")).unwrap();
        let r = self.post("/api/me/security/totp", json!({ "code": self.code(&secret) }), who).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        self.clock.advance_ms(totp::STEP_SECS * 1000);
        secret
    }

    /// Confirms the second factor in the session `who`.
    async fn confirm(&self, who: &Session, secret: &[u8]) {
        let r =
            self.post("/api/me/security/confirm", json!({ "method": "totp", "code": self.code(secret) }), who).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        self.clock.advance_ms(totp::STEP_SECS * 1000);
    }

    /// `(action, via_server_admin, summary)` of the organization's audit entries, oldest first.
    async fn audit(&self, org: &str) -> Vec<(String, i64, Value)> {
        let rows: Vec<(String, i64, String)> = sqlx::query_as(
            "SELECT action, via_server_admin, summary FROM audit_events WHERE org_id = $1 ORDER BY created_at, id",
        )
        .bind(org)
        .fetch_all(&self.state.db)
        .await
        .unwrap();
        rows.into_iter().map(|(a, v, s)| (a, v, serde_json::from_str(&s).unwrap())).collect()
    }

    async fn count(&self, org: &str, action: &str) -> usize {
        self.audit(org).await.iter().filter(|(a, ..)| a == action).count()
    }

    /// A service account of `org` with `role` and one token of it.
    async fn service_token(&self, owner: &Session, org: &str, role: &str) -> (String, String) {
        let r = self
            .post(&format!("/api/orgs/{org}/service-accounts"), json!({ "name": "bot", "role": role }), owner)
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        let account = r.body["id"].as_str().unwrap().to_string();
        let r = self
            .post(&format!("/api/orgs/{org}/service-accounts/{account}/tokens"), json!({ "name": "ci" }), owner)
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        (account, r.body["token"].as_str().unwrap().to_string())
    }
}

#[tokio::test]
async fn a_server_admin_reaches_every_organization_with_a_second_factor_audited() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    let bob = t.user(&admin, "Bob", "bob@example.de").await;
    let org = t.foreign_org(&admin, &ada).await;
    let base = format!("/api/orgs/{org}");

    // Without a second factor there is no reach; an unknown organization stays unknown.
    let r = t.get(&base, &admin).await;
    assert_eq!((r.status, r.code()), (StatusCode::FORBIDDEN, "server_admin_second_factor_required"), "{}", r.body);
    assert_eq!(r.reason(), "server_admin.set_up_second_factor");
    let unknown = uuid::Uuid::now_v7();
    assert_eq!(t.get(&format!("/api/orgs/{unknown}"), &admin).await.status, StatusCode::NOT_FOUND);
    // Someone who is no server admin sees nothing of it.
    assert_eq!(t.get(&base, &bob).await.status, StatusCode::NOT_FOUND);

    // With a factor confirmed in this session the server admin works there with full access.
    let secret = t.enroll_totp(&admin).await;
    t.confirm(&admin, &secret).await;
    let r = t.get(&base, &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!((r.body["via"].as_str(), r.body["member"].as_bool()), (Some("serverAdmin"), Some(false)), "{}", r.body);
    assert_eq!(r.body["role"], "owner");
    assert!(r.body["permissions"].as_array().unwrap().iter().any(|p| p == "rights:automate"));
    // The owner sees their membership as before.
    let r = t.get(&base, &ada).await;
    assert_eq!((r.body["via"].as_str(), r.body["member"].as_bool()), (Some("member"), Some(true)), "{}", r.body);

    // Reading members and teams; the server admin is no member and is not listed.
    let r = t.get(&format!("{base}/members"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let ids: Vec<&str> = r.body["items"].as_array().unwrap().iter().map(|m| m["userId"].as_str().unwrap()).collect();
    assert_eq!(ids, [ada.user_id.as_str()]);
    assert_eq!(t.get(&format!("{base}/teams"), &admin).await.status, StatusCode::OK);

    // The organization's settings, then editing: a team, and people from elsewhere added
    // directly (RG-8).
    let r = t.get(&format!("{base}/settings"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.post(&format!("{base}/teams"), json!({ "name": "Betrieb" }), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let team = format!("{base}/teams/{}", r.body["id"].as_str().unwrap());
    let r = t.post(&format!("{base}/members"), json!({ "email": "bob@example.de", "role": "viewer" }), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let (joined_by,): (String,) =
        sqlx::query_as("SELECT joined_by FROM org_members WHERE org_id = $1 AND user_id = $2")
            .bind(&org)
            .bind(&bob.user_id)
            .fetch_one(&t.state.db)
            .await
            .unwrap();
    assert_eq!(joined_by, "server_admin");
    let r = t.put(&format!("{team}/members/{}", bob.user_id), json!({ "role": "maintainer" }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // The team's candidates by name, as its Team-Admins see them (RG-24).
    let r = t.get(&format!("{team}/candidates"), &admin).await;
    assert_eq!((r.status, &r.body), (StatusCode::OK, &json!([{ "userId": ada.user_id, "name": "Ada" }])), "{}", r.body);

    // Every entry written through the reach is marked, opening is recorded once per session.
    let audit = t.audit(&org).await;
    assert_eq!(t.count(&org, "org.server_admin_access").await, 1, "{audit:?}");
    assert_eq!(t.count(&org, "org.server_admin_read").await, 0, "{audit:?}");
    for action in ["org.server_admin_access", "member.added", "team.created"] {
        let (_, via, summary) =
            audit.iter().find(|(a, ..)| a == action).unwrap_or_else(|| panic!("{action}: {audit:?}"));
        assert_eq!(*via, 1, "{action}");
        if action != "org.server_admin_access" {
            assert_eq!(summary["viaServerAdmin"], true, "{action}: {summary}");
        }
    }
    let (_, via, _) = audit.iter().find(|(a, ..)| a == "org.created").unwrap();
    assert_eq!(*via, 0, "the server administration's own entries are not reach");
    // The organization's owner reads them, filtered.
    let r = t.get(&format!("{base}/audit?viaServerAdmin=true"), &ada).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let items = r.body["items"].as_array().unwrap();
    assert!(!items.is_empty() && items.iter().all(|e| e["viaServerAdmin"] == true), "{}", r.body);
    let r = t.get(&format!("{base}/audit?viaServerAdmin=false"), &ada).await;
    assert!(r.body["items"].as_array().unwrap().iter().all(|e| e["viaServerAdmin"] == false), "{}", r.body);

    // The organization shows among the server admin's recent ones, not among their memberships.
    let me = t.get("/api/me", &admin).await;
    assert_eq!(me.body["serverAdminOrgs"][0]["id"], org.as_str(), "{}", me.body);
    assert!(me.body["orgs"].as_array().unwrap().iter().all(|o| o["id"] != org.as_str()));
    assert_eq!(t.get("/api/me", &ada).await.body["serverAdminOrgs"], json!([]));

    // Later activity is recorded at most every ten minutes.
    t.clock.advance_ms(11 * MINUTE);
    assert_eq!(t.get(&base, &admin).await.status, StatusCode::OK);
    assert_eq!(t.get(&base, &admin).await.status, StatusCode::OK);
    assert_eq!(t.count(&org, "org.server_admin_read").await, 1);
    assert_eq!(t.count(&org, "org.server_admin_access").await, 1);

    // A change of rights needs a confirmation of at most ten minutes; other changes do not.
    let bob_path = format!("{base}/members/{}", bob.user_id);
    let r = t.patch(&bob_path, json!({ "role": "editor" }), &admin).await;
    assert_eq!((r.status, r.code()), (StatusCode::FORBIDDEN, "confirmation_required"), "{}", r.body);
    assert_eq!(r.reason(), "server_admin.fresh_confirmation");
    assert_eq!(r.body["error"]["params"]["maxAgeMinutes"], "10", "{}", r.body);
    assert_eq!(t.patch(&team, json!({ "name": "Betrieb Nord" }), &admin).await.status, StatusCode::OK);
    t.confirm(&admin, &secret).await;
    let r = t.patch(&bob_path, json!({ "role": "editor" }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    // The reach ends with the flag.
    sqlx::query("UPDATE users SET is_server_admin = 0 WHERE id = $1")
        .bind(&admin.user_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert_eq!(t.get(&base, &admin).await.status, StatusCode::NOT_FOUND);
    t.finish().await;
}

#[tokio::test]
async fn a_new_session_confirms_its_factor_before_reaching() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    let org = t.foreign_org(&admin, &ada).await;
    let secret = t.enroll_totp(&admin).await;

    // A second session signed in with the factor reaches; one whose factor is unproved does not.
    let body = json!({ "email": "joerg@example.de", "password": PASSWORD });
    let other = t.send(Method::POST, "/api/auth/login", Some(body), None).await;
    assert_eq!(other.status, StatusCode::OK, "{}", other.body);
    let pending =
        Session { cookie: cookie(&other, "kalzit_pending").expect("pending"), user_id: admin.user_id.clone() };
    let r = t.post("/api/auth/second-factor", json!({ "method": "totp", "code": t.code(&secret) }), &pending).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let second = Session { cookie: cookie(&r, "kalzit_session").expect("session"), user_id: admin.user_id.clone() };
    t.clock.advance_ms(totp::STEP_SECS * 1000);
    let r = t.get(&format!("/api/orgs/{org}"), &second).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.count(&org, "org.server_admin_access").await, 1);

    // The session that set the factor up proved it with the setup code.
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &admin).await.status, StatusCode::OK);
    assert_eq!(t.count(&org, "org.server_admin_access").await, 2);

    // A session that never proved the factor (signed in before it existed) confirms it first.
    let token = admin.cookie.trim_start_matches("kalzit_session=");
    sqlx::query("UPDATE sessions SET second_factor_at = NULL, sign_in_second_factor = NULL WHERE token_hash = $1")
        .bind(kalzit::auth::session::hash_token(token))
        .execute(&t.state.db)
        .await
        .unwrap();
    sqlx::query("DELETE FROM server_admin_visits").execute(&t.state.db).await.unwrap();
    let r = t.get(&format!("/api/orgs/{org}"), &admin).await;
    assert_eq!((r.status, r.code()), (StatusCode::FORBIDDEN, "server_admin_confirm_required"), "{}", r.body);
    assert_eq!(r.reason(), "server_admin.confirm_second_factor");
    t.confirm(&admin, &secret).await;
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &admin).await.status, StatusCode::OK);
    // Each session opening the organization is recorded once.
    assert_eq!(t.count(&org, "org.server_admin_access").await, 3);
    t.finish().await;
}

#[tokio::test]
async fn api_tokens_and_service_accounts_never_reach_and_change_rights_only_with_rights_automate() {
    let t = TestApp::new().await;
    let (admin, home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    let foreign = t.foreign_org(&admin, &ada).await;
    t.user(&admin, "Bob", "bob@example.de").await;
    let (account, token) = t.service_token(&admin, &home, "admin").await;

    // A token acts in its own organization only, also when its account's row says server admin.
    let r = t.with_token(Method::GET, &format!("/api/orgs/{foreign}"), None, &token).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    sqlx::query("UPDATE users SET is_server_admin = 1 WHERE id = $1")
        .bind(&account)
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.with_token(Method::GET, &format!("/api/orgs/{foreign}"), None, &token).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    let r = t.with_token(Method::GET, &format!("/api/orgs/{home}"), None, &token).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["via"], "member");
    // Nor does the background reach treat it as a server admin.
    assert!(kalzit::auth::server_admin::background_ctx(&t.state, &foreign, &account).await.unwrap().is_none());

    // A server admin's own token would be a service account too; the people routes refuse it.
    let members = format!("/api/orgs/{home}/members");
    let r = t
        .with_token(Method::POST, &members, Some(json!({ "email": "bob@example.de", "role": "viewer" })), &token)
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "token.rights_automate"), "{}", r.body);
    let r = t
        .with_token(
            Method::POST,
            &format!("/api/orgs/{home}/roles"),
            Some(json!({ "name": "X", "permissions": [] })),
            &token,
        )
        .await;
    assert_eq!(r.reason(), "token.rights_automate", "{}", r.body);
    // Other changes and reading stay as they were.
    let r = t
        .with_token(Method::POST, &format!("/api/orgs/{home}/teams"), Some(json!({ "name": "Betrieb" })), &token)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(t.with_token(Method::GET, &members, None, &token).await.status, StatusCode::OK);
    // Service accounts stay for people only, whatever the token holds.
    let r = t
        .with_token(
            Method::POST,
            &format!("/api/orgs/{home}/service-accounts"),
            Some(json!({ "name": "x", "role": "viewer" })),
            &token,
        )
        .await;
    assert_eq!(r.reason(), "token.not_for_this_route", "{}", r.body);

    // Only the owner hands out rights:automate; with it the token manages members.
    let body = json!({ "name": "Automatisierung", "permissions": ["dashboards:read", "folders:read", "analyses:read", "alerts:read",
        "teams:read", "users:read", "users:invite", "users:write", "rights:automate"] });
    let r = t.post(&format!("/api/orgs/{home}/roles"), body, &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let role = r.body["id"].as_str().unwrap().to_string();
    let r = t.patch(&format!("/api/orgs/{home}/service-accounts/{account}"), json!({ "role": role }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t
        .with_token(Method::POST, &members, Some(json!({ "email": "bob@example.de", "role": "viewer" })), &token)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    t.finish().await;
}

#[tokio::test]
async fn work_a_server_admin_started_runs_while_they_stay_an_enabled_server_admin() {
    let t = TestApp::new().await;
    let (admin, home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    let org = t.foreign_org(&admin, &ada).await;
    let ctx = |org: String, user: String| {
        let state = t.state.clone();
        async move { kalzit::auth::server_admin::background_ctx(&state, &org, &user).await.unwrap() }
    };

    // A member runs with their membership; a non-member server admin through the reach.
    let own = ctx(home.clone(), admin.user_id.clone()).await.expect("member");
    assert!(!own.via_server_admin());
    let reach = ctx(org.clone(), admin.user_id.clone()).await.expect("server admin");
    assert!(reach.via_server_admin());
    assert!(ctx(org.clone(), ada.user_id.clone()).await.is_some());
    let bob = t.user(&admin, "Bob", "bob@example.de").await;
    assert!(ctx(org.clone(), bob.user_id.clone()).await.is_none(), "no member, no server admin");

    // Losing the flag or being disabled suspends it; the flag back resumes it.
    sqlx::query("UPDATE users SET is_server_admin = 0 WHERE id = $1")
        .bind(&admin.user_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert!(ctx(org.clone(), admin.user_id.clone()).await.is_none());
    sqlx::query("UPDATE users SET is_server_admin = 1, disabled = 1 WHERE id = $1")
        .bind(&admin.user_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert!(ctx(org.clone(), admin.user_id.clone()).await.is_none());
    sqlx::query("UPDATE users SET disabled = 0 WHERE id = $1").bind(&admin.user_id).execute(&t.state.db).await.unwrap();
    assert!(ctx(org.clone(), admin.user_id.clone()).await.is_some());
    t.finish().await;
}

#[tokio::test]
async fn editors_and_viewers_read_members_and_teams_without_private_details() {
    let t = TestApp::new().await;
    let (owner, org) = t.setup().await;
    let base = format!("/api/orgs/{org}");
    let editor = t.member(&owner, &org, "Ed", "ed@example.de", "editor").await;
    let viewer = t.member(&owner, &org, "Vi", "vi@example.de", "viewer").await;

    // Admins see the whole row, editors the list without sign-in details.
    let full = t.get(&format!("{base}/members"), &owner).await;
    assert_eq!(full.status, StatusCode::OK, "{}", full.body);
    let row =
        |body: &Value, id: &str| body["items"].as_array().unwrap().iter().find(|m| m["userId"] == id).cloned().unwrap();
    let mine = row(&full.body, &owner.user_id);
    assert!(mine.get("secondFactor").is_some() && mine.get("joinedBy").is_some(), "{mine}");
    assert_eq!(mine["serverAdmin"], true);
    assert_eq!(mine["roleName"], "owner");
    let read = t.get(&format!("{base}/members"), &editor).await;
    assert_eq!(read.status, StatusCode::OK, "{}", read.body);
    let seen = row(&read.body, &owner.user_id);
    for hidden in ["secondFactor", "joinedBy", "lastActiveAt", "serverAdmin", "idpManaged"] {
        assert!(seen.get(hidden).is_none_or(Value::is_null), "{hidden} in {seen}");
    }
    assert_eq!((seen["name"].as_str(), seen["role"].as_str()), (Some("Jörg Müller"), Some("owner")));
    // Viewers have no users:read and read teams only.
    assert_eq!(t.get(&format!("{base}/members"), &viewer).await.status, StatusCode::FORBIDDEN);
    let r = t.post(&format!("{base}/teams"), json!({ "name": "Betrieb" }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let team = format!("{base}/teams/{}", r.body["id"].as_str().unwrap());
    let r = t.put(&format!("{team}/members/{}", editor.user_id), json!({ "role": "maintainer" }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.get(&team, &viewer).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["admins"][0]["userId"], editor.user_id.as_str(), "{}", r.body);
    assert_eq!(r.body["callerRole"], Value::Null);
    assert_eq!(t.get(&team, &editor).await.body["callerRole"], "maintainer");
    // A team's member list: for people with users:read and for the team's own members.
    let r = t.get(&format!("{team}/members"), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let r = t.put(&format!("{team}/members/{}", viewer.user_id), json!({}), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.get(&format!("{team}/members"), &viewer).await.status, StatusCode::OK);
    assert_eq!(t.get(&format!("{team}/members"), &editor).await.status, StatusCode::OK);
    t.finish().await;
}

#[tokio::test]
async fn group_mappings_leave_a_server_admins_memberships_alone() {
    use kalzit::sso::mapping::{OrgOutcome, Outcome, apply};
    let t = TestApp::new().await;
    let (owner, org) = t.setup().await;
    let sam = t.member(&owner, &org, "Sam", "sam@example.de", "viewer").await;
    let bob = t.member(&owner, &org, "Bob", "bob@example.de", "viewer").await;
    let secret = t.enroll_totp(&owner).await;
    t.confirm(&owner, &secret).await;
    let r = t.patch(&format!("/api/admin/users/{}", sam.user_id), json!({ "isServerAdmin": true }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let outcome = Outcome {
        refused: false,
        orgs: vec![OrgOutcome {
            org_id: org.clone(),
            role: "editor".into(),
            group: Some("analysten".into()),
            teams: Default::default(),
            idp_decides: false,
            default: false,
            groups: ["analysten".to_string()].into(),
            team_groups: Default::default(),
        }],
        team_links: Default::default(),
    };
    let mut conn = t.state.db.acquire().await.unwrap();
    let (changes, _) =
        apply(&mut conn, "provider", &sam.user_id, &outcome, &kalzit::orgs::Defaults::default(), 0).await.unwrap();
    assert!(changes.is_empty(), "{changes:?}");
    let (changes, _) =
        apply(&mut conn, "provider", &bob.user_id, &outcome, &kalzit::orgs::Defaults::default(), 0).await.unwrap();
    assert_eq!(changes.len(), 1, "{changes:?}");
    drop(conn);
    for (user, want) in [(&sam, "viewer"), (&bob, "editor")] {
        let (role,): (String,) = sqlx::query_as("SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2")
            .bind(&org)
            .bind(&user.user_id)
            .fetch_one(&t.state.db)
            .await
            .unwrap();
        assert_eq!(role, want);
    }
    // The grant of the flag has its own audit entry.
    let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM audit_events WHERE action = 'user.server_admin_granted'")
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(n, 1);
    t.finish().await;
}

/// A stolen session must not make a server admin of its own (RG-13, board Access084 "Frische
/// Bestätigung"): creating one, giving or taking the flag and setting a password need the admin's
/// second factor confirmed within ten minutes; an admin without one sets one up first.
#[tokio::test]
async fn the_strongest_server_administration_changes_need_a_fresh_second_factor() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let users = "/api/admin/users";
    let eve = json!({ "name": "Eve", "email": "eve@example.de", "password": PASSWORD, "isServerAdmin": true });
    let needs_factor = |r: &Reply| {
        assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "second_factor.admin_needs_factor"), "{}", r.body);
    };
    needs_factor(&t.post(users, eve.clone(), &admin).await);
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    let ada_path = format!("{users}/{}", ada.user_id);
    for body in [json!({ "isServerAdmin": true }), json!({ "password": "Ein neues Passwort 2026" })] {
        needs_factor(&t.patch(&ada_path, body, &admin).await);
    }
    // Other changes, and a flag that stays as it is, need none.
    let r = t.patch(&ada_path, json!({ "name": "Ada L.", "isServerAdmin": false }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let admins = || async {
        let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users WHERE is_server_admin = 1")
            .fetch_one(&t.state.db)
            .await
            .unwrap();
        n
    };
    assert_eq!(admins().await, 1);

    // A factor set up but not confirmed in this session does not count; a confirmation does.
    let secret = t.enroll_totp(&admin).await;
    let r = t.post(users, eve.clone(), &admin).await;
    assert_eq!(
        (r.status, r.code(), r.reason()),
        (StatusCode::FORBIDDEN, "confirmation_required", "server_admin.fresh_confirmation"),
        "{}",
        r.body
    );
    t.confirm(&admin, &secret).await;
    let r = t.post(users, eve, &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = t.patch(&ada_path, json!({ "isServerAdmin": true }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(admins().await, 3);

    // At most ten minutes old.
    t.clock.advance_ms(11 * MINUTE);
    let r = t.patch(&ada_path, json!({ "isServerAdmin": false }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "server_admin.fresh_confirmation"), "{}", r.body);
    let r = t.patch(&ada_path, json!({ "password": "Ein neues Passwort 2026" }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "server_admin.fresh_confirmation"), "{}", r.body);
    t.confirm(&admin, &secret).await;
    let r = t.patch(&ada_path, json!({ "isServerAdmin": false, "password": "Ein neues Passwort 2026" }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(admins().await, 2);
    t.finish().await;
}

/// A server admin who is also a member below owner gets no less than the reach: with the factor
/// proved every right, people from elsewhere added directly, their background work run with it,
/// and opening the organization outside its routes (the start dashboard) recorded too. As a member
/// (also an owner) they add nobody from elsewhere.
#[tokio::test]
async fn a_server_admin_who_is_a_weak_member_gets_the_reach() {
    let t = TestApp::new().await;
    let (admin, home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    let org = t.foreign_org(&admin, &ada).await;
    let base = format!("/api/orgs/{org}");
    sqlx::query(
        "INSERT INTO org_members (org_id, user_id, role, created_at, joined_by) VALUES ($1, $2, 'viewer', 0, 'direct')",
    )
    .bind(&org)
    .bind(&admin.user_id)
    .execute(&t.state.db)
    .await
    .unwrap();

    // As a member, also as owner at home, a server admin is bound like everyone else: a person of
    // another organization is invited, not added (the membership path proves no second factor).
    let invite_instead = |r: &Reply| {
        assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "members.invite_instead"), "{}", r.body);
    };
    let ada_home = json!({ "email": "ada@example.de", "role": "viewer" });
    invite_instead(&t.post(&format!("/api/orgs/{home}/members"), ada_home.clone(), &admin).await);

    // Without a proved factor the membership holds; what it lacks answers with the reach's refusal.
    let r = t.get(&base, &admin).await;
    assert_eq!(
        (r.status, r.body["via"].as_str(), r.body["role"].as_str()),
        (StatusCode::OK, Some("member"), Some("viewer")),
        "{}",
        r.body
    );
    let r = t.post(&format!("{base}/teams"), json!({ "name": "Betrieb" }), &admin).await;
    assert_eq!((r.status, r.code()), (StatusCode::FORBIDDEN, "server_admin_second_factor_required"), "{}", r.body);

    // With the factor: the reach, every right, the membership noted.
    let secret = t.enroll_totp(&admin).await;
    t.confirm(&admin, &secret).await;
    let r = t.get(&base, &admin).await;
    assert_eq!(
        (r.body["via"].as_str(), r.body["member"].as_bool(), r.body["role"].as_str()),
        (Some("serverAdmin"), Some(true), Some("owner")),
        "{}",
        r.body
    );
    let r = t.post(&format!("{base}/teams"), json!({ "name": "Betrieb" }), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);

    // People of other organizations go in directly through the reach; at home, where the owner
    // membership is used, still not, with the factor proved or not.
    t.member(&admin, &home, "Cara", "cara@example.de", "viewer").await;
    let r = t.post(&format!("{base}/members"), json!({ "email": "cara@example.de", "role": "viewer" }), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["joinedBy"], "server_admin", "{}", r.body);
    invite_instead(&t.post(&format!("/api/orgs/{home}/members"), ada_home, &admin).await);

    // Work they started runs with the reach there, with their membership at home.
    let ctx = kalzit::auth::server_admin::background_ctx(&t.state, &org, &admin.user_id).await.unwrap().unwrap();
    assert!(ctx.via_server_admin() && ctx.member);
    let own = kalzit::auth::server_admin::background_ctx(&t.state, &home, &admin.user_id).await.unwrap().unwrap();
    assert!(!own.via_server_admin());

    // The start dashboard in the organization opens it as well, recorded like a request.
    let model = json!({ "schemaVersion": 1, "title": "Lager", "timeRange": { "from": "now-6h", "to": "now" },
                        "panels": [] });
    let r = t.post(&format!("{base}/dashboards"), json!({ "folderId": null, "model": model }), &admin).await;
    assert!(r.status.is_success(), "{}", r.body);
    let dashboard = r.body["id"].as_str().unwrap().to_string();
    let start = json!({ "startDashboard": { "orgId": org, "dashboardId": dashboard } });
    let r = t.patch("/api/me/preferences", start, &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    sqlx::query("DELETE FROM server_admin_visits").execute(&t.state.db).await.unwrap();
    let opened = t.count(&org, "org.server_admin_access").await;
    let r = t.get("/api/me/preferences", &admin).await;
    assert_eq!(r.body["startDashboard"]["title"], "Lager", "{}", r.body);
    assert_eq!(t.count(&org, "org.server_admin_access").await, opened + 1);
    t.finish().await;
}

/// New accounts made in the server administration join the organization the admin picks, else
/// the server's rule for new accounts (RG-8, RG-38); the members list says per row what the caller
/// may do (RG-18).
#[tokio::test]
async fn new_accounts_join_the_picked_or_the_default_organization() {
    let t = TestApp::new().await;
    let (admin, org) = t.setup().await;
    let members = format!("/api/orgs/{org}/members");
    let role_of = |body: &Value, id: &str| {
        body["items"].as_array().unwrap().iter().find(|m| m["userId"] == id).map(|m| m["role"].clone())
    };

    // Picked: the organization and role given here, as a server admin's add.
    let body =
        json!({ "name": "Ada", "email": "ada@example.de", "password": PASSWORD, "orgId": org, "role": "editor" });
    let r = t.post("/api/admin/users", body, &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let ada = r.body["id"].as_str().unwrap().to_string();
    let list = t.get(&members, &admin).await;
    assert_eq!(role_of(&list.body, &ada), Some(json!("editor")));
    let row = list.body["items"].as_array().unwrap().iter().find(|m| m["userId"] == ada.as_str()).unwrap().clone();
    assert_eq!(row["joinedBy"], "server_admin");
    assert_eq!((row["canChange"].as_bool(), row["canRemove"].as_bool()), (Some(true), Some(true)));
    // The last owner can be changed by an owner, but not removed.
    let me =
        list.body["items"].as_array().unwrap().iter().find(|m| m["userId"] == admin.user_id.as_str()).unwrap().clone();
    assert_eq!((me["canChange"].as_bool(), me["canRemove"].as_bool()), (Some(true), Some(false)));
    assert!(t.count(&org, "member.added").await >= 1);

    // Owners are made by owners; a role needs an organization; an unknown organization is refused.
    for (body, field) in [
        (json!({ "name": "B", "email": "b@example.de", "password": PASSWORD, "orgId": org, "role": "owner" }), "role"),
        (json!({ "name": "B", "email": "b@example.de", "password": PASSWORD, "role": "viewer" }), "orgId"),
        (json!({ "name": "B", "email": "b@example.de", "password": PASSWORD, "orgId": "nope" }), "orgId"),
    ] {
        let r = t.post("/api/admin/users", body, &admin).await;
        assert_eq!((r.status, r.body["error"]["field"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some(field)));
    }

    // Without a pick, the rule for new accounts places them, as viewer or editor.
    let set = |key: &'static str, value: Value| {
        let t = &t;
        let admin = &admin;
        async move {
            let current = t.get("/api/admin/settings", admin).await;
            let version =
                current.body["items"].as_array().unwrap().iter().find(|s| s["key"] == key).unwrap()["version"]
                    .as_i64()
                    .unwrap();
            let r = t
                .patch(&format!("/api/admin/settings/{key}"), json!({ "value": value, "version": version }), admin)
                .await;
            assert_eq!(r.status, StatusCode::OK, "{key}: {}", r.body);
        }
    };
    let r = t
        .post("/api/admin/users", json!({ "name": "Cem", "email": "cem@example.de", "password": PASSWORD }), &admin)
        .await;
    let cem = r.body["id"].as_str().unwrap().to_string();
    assert_eq!(role_of(&t.get(&members, &admin).await.body, &cem), None, "no rule, no organization");
    set("accounts.default_org", json!(org)).await;
    set("accounts.default_role", json!("editor")).await;
    let r = t
        .post("/api/admin/users", json!({ "name": "Dana", "email": "dana@example.de", "password": PASSWORD }), &admin)
        .await;
    let dana = r.body["id"].as_str().unwrap().to_string();
    assert_eq!(role_of(&t.get(&members, &admin).await.body, &dana), Some(json!("editor")));
    let r =
        t.patch("/api/admin/settings/accounts.default_role", json!({ "value": "admin", "version": 1 }), &admin).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    // The rule's organization full: the account is made without it, and the answer says so; a
    // picked organization that is full refuses the create.
    let count = t.get(&members, &admin).await.body["items"].as_array().unwrap().len();
    let quotas = json!({ "quotas": [{ "kind": "members", "max": count }] });
    let r = t.put(&format!("/api/admin/orgs/{org}/quotas"), quotas, &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t
        .post("/api/admin/users", json!({ "name": "Fay", "email": "fay@example.de", "password": PASSWORD }), &admin)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["notJoined"]["orgId"], org.as_str(), "{}", r.body);
    assert_eq!(r.body["notJoined"]["reason"], "orgs.quota_full", "{}", r.body);
    let fay = r.body["id"].as_str().unwrap().to_string();
    assert_eq!(role_of(&t.get(&members, &admin).await.body, &fay), None);
    let body = json!({ "name": "Gil", "email": "gil@example.de", "password": PASSWORD, "orgId": org });
    let r = t.post("/api/admin/users", body, &admin).await;
    assert_eq!(
        (r.status, r.body["error"]["reason"].as_str()),
        (StatusCode::CONFLICT, Some("orgs.quota_full")),
        "{}",
        r.body
    );
    // The rule's organization gone: the account is still made, in no organization.
    set("accounts.default_org", json!("0000-gone")).await;
    let r = t
        .post("/api/admin/users", json!({ "name": "Eli", "email": "eli@example.de", "password": PASSWORD }), &admin)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    t.finish().await;
}
