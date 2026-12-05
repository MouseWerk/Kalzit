//! Organizations in the trash and quotas per organization through the real router
//! (docs/api/access.md, "Deleting an organization" and "Quotas"; board Access084, frames 2 to 4
//! and 16; rights audit RG-6, RG-40, RG-44): a deleted organization is out of reach for everyone
//! and its tokens until a server admin restores it, the purge removes it with everything in it
//! after the trash period, and quotas refuse what would pass them.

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
use kalzit::dashboards::model::SCHEMA_VERSION;
use serde_json::{Value, json};
use tower::ServiceExt;

mod common;

const SETUP_CODE: &str = "test-setup-code-0123456789";
const PASSWORD: &str = "Grün und sicher 2026";
const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;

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

    async fn put(&self, path: &str, body: Value, who: &Session) -> Reply {
        self.send(Method::PUT, path, Some(body), Some(Who::Session(who))).await
    }

    async fn delete(&self, path: &str, body: Value, who: &Session) -> Reply {
        self.send(Method::DELETE, path, Some(body), Some(Who::Session(who))).await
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

    /// An organization the server admin `admin` creates for `owner`, without joining it.
    async fn org_of(&self, admin: &Session, owner: &Session, name: &str) -> String {
        let r = self.post("/api/admin/orgs", json!({ "name": name, "ownerUserId": owner.user_id }), admin).await;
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

    /// A service account token of `org` with the viewer role.
    async fn token(&self, owner: &Session, org: &str) -> Reply {
        let r = self
            .post(&format!("/api/orgs/{org}/service-accounts"), json!({ "name": "bot", "role": "viewer" }), owner)
            .await;
        if r.status != StatusCode::CREATED {
            return r;
        }
        let account = r.body["id"].as_str().unwrap().to_string();
        self.post(&format!("/api/orgs/{org}/service-accounts/{account}/tokens"), json!({ "name": "ci" }), owner).await
    }

    async fn dashboard(&self, who: &Session, org: &str, title: &str) -> Reply {
        let model = json!({ "schemaVersion": SCHEMA_VERSION, "title": title,
                            "timeRange": { "from": "now-6h", "to": "now" }, "panels": [] });
        self.post(&format!("/api/orgs/{org}/dashboards"), json!({ "folderId": null, "model": model }), who).await
    }

    async fn actions(&self, org: &str) -> Vec<String> {
        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT action FROM audit_events WHERE org_id = $1 ORDER BY created_at, id")
                .bind(org)
                .fetch_all(&self.state.db)
                .await
                .unwrap();
        rows.into_iter().map(|(a,)| a).collect()
    }
}

#[tokio::test]
async fn a_deleted_organization_rests_in_the_trash_until_restored_or_purged() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    let org = t.org_of(&admin, &ada, "Werk Nord").await;
    let base = format!("/api/orgs/{org}");
    let r = t.token(&ada, &org).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let token = r.body["token"].as_str().unwrap().to_string();
    assert_eq!(t.send(Method::GET, &base, None, Some(Who::Token(&token))).await.status, StatusCode::OK);
    assert_eq!(t.dashboard(&ada, &org, "Linie 1").await.status, StatusCode::CREATED);

    // What the deletion takes, counted when the dialog opens.
    let r = t.get(&format!("/api/admin/orgs/{org}/deletion"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["name"], "Werk Nord");
    assert_eq!((r.body["dashboards"].as_i64(), r.body["serviceAccounts"].as_i64()), (Some(1), Some(1)), "{}", r.body);
    assert_eq!((r.body["members"].as_i64(), r.body["membersOnlyHere"].as_i64()), (Some(1), Some(1)), "{}", r.body);
    assert_eq!((r.body["tokens"].as_i64(), r.body["trashDays"].as_i64()), (Some(1), Some(30)), "{}", r.body);
    assert_eq!(r.body["lastOrganization"], false);

    // A wrong name, then a session without a fresh confirmation, are refused.
    let path = format!("/api/admin/orgs/{org}");
    let r = t.delete(&path, json!({ "name": "Werk Nor" }), &admin).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "no second factor yet: {}", r.body);
    let secret = t.enroll_totp(&admin).await;
    t.clock.advance_ms(20 * MINUTE);
    let r = t.delete(&path, json!({ "name": "Werk Nord" }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "server_admin.fresh_confirmation"), "{}", r.body);
    t.confirm(&admin, &secret).await;
    let r = t.delete(&path, json!({ "name": "Werk Nor" }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "orgs.name_mismatch"), "{}", r.body);
    // Case and outer spaces do not count.
    let r = t.delete(&path, json!({ "name": "  werk nord " }), &admin).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);

    // Nobody reaches it now: its owner, the server admin, its token; it leaves the owner's list.
    assert_eq!(t.get(&base, &ada).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.get(&base, &admin).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.send(Method::GET, &base, None, Some(Who::Token(&token))).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.get("/api/me", &ada).await.body["orgs"], json!([]));
    assert_eq!(t.delete(&path, json!({ "name": "Werk Nord" }), &admin).await.status, StatusCode::NOT_FOUND);
    assert_eq!(
        t.send(Method::DELETE, &format!("/api/me/orgs/{org}"), None, Some(Who::Session(&ada))).await.status,
        StatusCode::NOT_FOUND
    );

    // Its reports, alert rules and public links are off meanwhile.
    assert!(!kalzit::reports::enabled_for(&t.state, &org).await.unwrap());
    assert!(!kalzit::alerting::limits::switch(&t.state, &org).await.unwrap().enabled());
    assert!(!kalzit::sharing::public_enabled(&t.state, &org).await.unwrap());

    // The server admin's list keeps it at the end, marked, with when it goes for good.
    let r = t.get("/api/admin/orgs", &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!((r.body["total"].as_i64(), r.body["inTrash"].as_i64()), (Some(1), Some(1)), "{}", r.body);
    let items = r.body["items"].as_array().unwrap();
    assert_eq!(items.last().unwrap()["id"], org.as_str());
    assert_eq!(
        items.last().unwrap()["purgeAt"].as_i64().unwrap() - items.last().unwrap()["deletedAt"].as_i64().unwrap(),
        30 * DAY
    );
    let r = t.get("/api/admin/orgs?filter=trash", &admin).await;
    assert_eq!(r.body["items"].as_array().unwrap().len(), 1, "{}", r.body);
    let r = t.get("/api/admin/orgs?filter=active", &admin).await;
    assert!(r.body["items"].as_array().unwrap().iter().all(|o| o["id"] != org.as_str()), "{}", r.body);

    // Restored, everything works again as before.
    let r = t.post(&format!("/api/admin/orgs/{org}/restore"), json!({}), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["deletedAt"], Value::Null);
    assert_eq!(t.get(&base, &ada).await.status, StatusCode::OK);
    assert_eq!(t.send(Method::GET, &base, None, Some(Who::Token(&token))).await.status, StatusCode::OK);
    assert!(kalzit::reports::enabled_for(&t.state, &org).await.unwrap());
    assert!(kalzit::alerting::limits::switch(&t.state, &org).await.unwrap().enabled());
    let restore_again = t.post(&format!("/api/admin/orgs/{org}/restore"), json!({}), &admin).await;
    assert_eq!(restore_again.status, StatusCode::NOT_FOUND);

    // Deleted again, the purge removes it after the trash period, with everything in it.
    let r = t.delete(&path, json!({ "name": "Werk Nord" }), &admin).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert_eq!(kalzit::orgs::purge_due(&t.state).await.unwrap(), 0);
    t.clock.advance_ms(30 * DAY);
    assert_eq!(kalzit::orgs::purge_due(&t.state).await.unwrap(), 1);
    for sql in [
        "SELECT COUNT(*) FROM orgs WHERE id = $1",
        "SELECT COUNT(*) FROM org_members WHERE org_id = $1",
        "SELECT COUNT(*) FROM dashboards WHERE org_id = $1",
        "SELECT COUNT(*) FROM service_accounts WHERE org_id = $1",
        "SELECT COUNT(*) FROM api_tokens WHERE org_id = $1",
    ] {
        let (n,): (i64,) = sqlx::query_as(sql).bind(&org).fetch_one(&t.state.db).await.unwrap();
        assert_eq!(n, 0, "{sql}");
    }
    let actions = t.actions(&org).await;
    for action in ["org.deleted", "org.restored"] {
        assert!(actions.iter().any(|a| a == action), "{action}: {actions:?}");
    }
    // The purge is the server's own entry, outside the organization's log.
    let (purged,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'org.purged' AND resource_id = $1 AND org_id IS NULL",
    )
    .bind(&org)
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    assert_eq!(purged, 1);
    // Ada's account stays; she now belongs to no organization.
    let (accounts,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users WHERE id = $1")
        .bind(&ada.user_id)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(accounts, 1);
    t.finish().await;
}

#[tokio::test]
async fn owners_delete_their_organization_and_nobody_else_in_it_may() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    let bob = t.user(&admin, "Bob", "bob@example.de").await;
    let org = t.org_of(&admin, &ada, "Werk Süd").await;
    let base = format!("/api/orgs/{org}");
    let r = t.post(&format!("{base}/members"), json!({ "email": "bob@example.de", "role": "admin" }), &ada).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);

    // An admin of the organization may not; the owner sees what it takes.
    assert_eq!(t.get(&format!("{base}/deletion"), &bob).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.delete(&base, json!({ "name": "Werk Süd" }), &bob).await.status, StatusCode::FORBIDDEN);
    let r = t.get(&format!("{base}/deletion"), &ada).await;
    assert_eq!((r.status, r.body["members"].as_i64()), (StatusCode::OK, Some(2)), "{}", r.body);

    // An owner with a second factor confirms it first.
    let secret = t.enroll_totp(&ada).await;
    t.clock.advance_ms(20 * MINUTE);
    let r = t.delete(&base, json!({ "name": "Werk Süd" }), &ada).await;
    assert_eq!((r.status, r.code()), (StatusCode::FORBIDDEN, "confirmation_required"), "{}", r.body);
    t.confirm(&ada, &secret).await;
    let r = t.delete(&base, json!({ "name": "werk süd" }), &ada).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert_eq!(t.get(&base, &bob).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.get("/api/me", &bob).await.body["orgs"], json!([]));
    t.finish().await;
}

#[tokio::test]
async fn quotas_refuse_what_would_pass_them_and_organizations_only_lower_them() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de").await;
    t.user(&admin, "Bob", "bob@example.de").await;
    t.user(&admin, "Cem", "cem@example.de").await;
    let org = t.org_of(&admin, &ada, "Werk West").await;
    let base = format!("/api/orgs/{org}");

    // Without limits every quota shows its use only.
    let r = t.get(&format!("{base}/quotas"), &ada).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let members = r.body["quotas"].as_array().unwrap().iter().find(|q| q["kind"] == "members").unwrap().clone();
    assert_eq!((members["used"].as_i64(), &members["limit"]), (Some(1), &Value::Null), "{members}");

    // A server admin allows two members: the third is refused with the numbers.
    let r = t
        .put(&format!("/api/admin/orgs/{org}/quotas"), json!({ "quotas": [{ "kind": "members", "max": 2 }] }), &admin)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.post(&format!("{base}/members"), json!({ "email": "bob@example.de", "role": "viewer" }), &ada).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = t.post(&format!("{base}/members"), json!({ "email": "cem@example.de", "role": "viewer" }), &ada).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "orgs.quota_full"), "{}", r.body);
    assert_eq!(r.body["error"]["params"], json!({ "kind": "members", "limit": "2", "used": "2" }), "{}", r.body);
    // The list shows it near the quota.
    let r = t.get("/api/admin/orgs?filter=nearQuota", &admin).await;
    let items = r.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{}", r.body);
    assert_eq!((items[0]["id"].as_str(), items[0]["memberLimit"].as_i64()), (Some(org.as_str()), Some(2)));

    // The organization lowers its dashboards to one; it may not go above what the server allows.
    let r = t.put(&format!("{base}/quotas"), json!({ "quotas": [{ "kind": "dashboards", "max": 1 }] }), &ada).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.dashboard(&ada, &org, "Eins").await.status, StatusCode::CREATED);
    let r = t.dashboard(&ada, &org, "Zwei").await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "orgs.quota_full"), "{}", r.body);
    let r = t.put(&format!("{base}/quotas"), json!({ "quotas": [{ "kind": "members", "max": 5 }] }), &ada).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "orgs.quota_above_server"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["limit"], "2", "{}", r.body);
    let r = t.put(&format!("{base}/quotas"), json!({ "quotas": [{ "kind": "folders", "max": 5 }] }), &ada).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);

    // Service accounts and their tokens count too.
    let r = t
        .put(
            &format!("/api/admin/orgs/{org}/quotas"),
            json!({ "quotas": [{ "kind": "serviceAccounts", "max": 1 }, { "kind": "tokens", "max": 1 }] }),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.token(&ada, &org).await.status, StatusCode::CREATED);
    let r = t.token(&ada, &org).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "orgs.quota_full"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["kind"], "serviceAccounts");

    // 0 from a server admin lifts the limit, also above the server's default; null puts the
    // default back.
    let r = t
        .put(&format!("/api/admin/orgs/{org}/quotas"), json!({ "quotas": [{ "kind": "members", "max": 0 }] }), &admin)
        .await;
    let members = r.body["quotas"].as_array().unwrap().iter().find(|q| q["kind"] == "members").unwrap().clone();
    assert_eq!((members["serverMax"].as_i64(), &members["limit"]), (Some(0), &Value::Null), "{members}");
    let r = t.post(&format!("{base}/members"), json!({ "email": "cem@example.de", "role": "viewer" }), &ada).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = t
        .put(
            &format!("/api/admin/orgs/{org}/quotas"),
            json!({ "quotas": [{ "kind": "members", "max": null }] }),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // Members, viewers included, may not change quotas; the audit has every change.
    assert!(t.actions(&org).await.iter().any(|a| a == "org.quotas_lowered"));
    assert!(t.actions(&org).await.iter().any(|a| a == "org.quotas_changed"));
    t.finish().await;
}
