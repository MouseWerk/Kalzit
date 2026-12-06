//! Accounts in the server administration through the real router (docs/api/access.md, "Deleting
//! an account", "Technical accounts" and "One organization"; board Access084, frames 3, 8 and 9;
//! rights audit RG-2, RG-7, RG-41): deleting an account with its typed address, a fresh second
//! factor and a person per organization who takes over its content; the protection rules that
//! refuse it; technical accounts left out of pickers; and one organization for server admins.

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

/// The id of the report `TestApp::content` makes for `tag`: report ids are UUIDs.
fn report_id(tag: &str) -> String {
    let hex: String = tag.bytes().map(|b| format!("{b:02x}")).collect();
    format!("0190a000-0000-7000-8000-{hex:0>12}")
}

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
    fn reason(&self) -> &str {
        self.body["error"]["reason"].as_str().unwrap_or("")
    }

    fn field(&self) -> &str {
        self.body["error"]["field"].as_str().unwrap_or("")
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

    async fn send(&self, method: Method, path: &str, body: Option<Value>, who: Option<&Session>) -> Reply {
        let mut req = Request::builder().method(method).uri(path).header(header::HOST, "kalzit.test");
        if let Some(who) = who {
            req = req.header(header::COOKIE, &who.cookie);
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
        self.send(Method::GET, path, None, Some(who)).await
    }

    async fn post(&self, path: &str, body: Value, who: &Session) -> Reply {
        self.send(Method::POST, path, Some(body), Some(who)).await
    }

    async fn patch(&self, path: &str, body: Value, who: &Session) -> Reply {
        self.send(Method::PATCH, path, Some(body), Some(who)).await
    }

    async fn delete(&self, path: &str, body: Value, who: &Session) -> Reply {
        self.send(Method::DELETE, path, Some(body), Some(who)).await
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

    /// An account made through the server administration, signed in; with `org`, a member there.
    async fn user(&self, admin: &Session, name: &str, email: &str, org: Option<(&str, &str)>) -> Session {
        let mut body = json!({ "name": name, "email": email, "password": PASSWORD });
        if let Some((org_id, role)) = org {
            body["orgId"] = json!(org_id);
            body["role"] = json!(role);
        }
        let r = self.post("/api/admin/users", body, admin).await;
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

    /// Sets up an authenticator app for `who`, confirmed in the session; answers its key.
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

    async fn dashboard(&self, who: &Session, org: &str, title: &str) -> String {
        let model = json!({ "schemaVersion": SCHEMA_VERSION, "title": title,
                            "timeRange": { "from": "now-6h", "to": "now" }, "panels": [] });
        let r =
            self.post(&format!("/api/orgs/{org}/dashboards"), json!({ "folderId": null, "model": model }), who).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        r.body["id"].as_str().unwrap().to_string()
    }

    /// One of each other kind of content `user` owns in `org`, ids ending in `tag`: a saved
    /// analysis, a report, a public link and a snapshot of `dashboard`, and a public link and a
    /// snapshot of the analysis.
    async fn content(&self, org: &str, dashboard: &str, user: &str, tag: &str) {
        let now = self.clock.now_ms();
        let later = now + 86_400_000;
        let analysis = format!("an-{tag}");
        let db = &self.state.db;
        sqlx::query(
            "INSERT INTO analyses (id, org_id, title, search_title, body, version, created_by, created_at, \
             updated_at) VALUES ($1, $2, 'Analyse', 'analyse', '{}', 1, $3, $4, $4)",
        )
        .bind(&analysis)
        .bind(org)
        .bind(user)
        .bind(now)
        .execute(db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO reports (id, org_id, name, description, dashboard_id, variables, schedule, time_zone, \
             formats, language, recipients, owner_id, unsubscribe_key, version, created_by, created_at, updated_at) \
             VALUES ($1, $2, 'Bericht', '', $3, '{}', '{}', 'UTC', '[\"pdf\"]', 'de', '[]', $4, 'k', 1, $4, $5, $5)",
        )
        .bind(report_id(tag))
        .bind(org)
        .bind(dashboard)
        .bind(user)
        .bind(now)
        .execute(db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO public_links (id, org_id, dashboard_id, token_hash, created_by, created_at, expires_at, \
             max_window_ms, time_from, time_to, variables) \
             VALUES ($1, $2, $3, $1, $4, $5, $6, 1, 'now-6h', 'now', '{}')",
        )
        .bind(format!("pl-{tag}"))
        .bind(org)
        .bind(dashboard)
        .bind(user)
        .bind(now)
        .bind(later)
        .execute(db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO snapshots (id, org_id, dashboard_id, title, created_by, created_at, expires_at, range_from, \
             range_to, model, results, datasource_ids, size_bytes) \
             VALUES ($1, $2, $3, 'Stand', $4, $5, $6, 0, 1, '{}', '{}', '[]', 1)",
        )
        .bind(format!("sn-{tag}"))
        .bind(org)
        .bind(dashboard)
        .bind(user)
        .bind(now)
        .bind(later)
        .execute(db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO exploration_links (id, org_id, analysis_id, token_hash, created_by, created_at, expires_at) \
             VALUES ($1, $2, $3, $1, $4, $5, $6)",
        )
        .bind(format!("el-{tag}"))
        .bind(org)
        .bind(&analysis)
        .bind(user)
        .bind(now)
        .bind(later)
        .execute(db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO exploration_snapshots (id, org_id, analysis_id, title, created_by, created_at, expires_at, \
             graph, view, size_bytes) VALUES ($1, $2, $3, 'Stand', $4, $5, $6, '{}', '{}', 1)",
        )
        .bind(format!("es-{tag}"))
        .bind(org)
        .bind(&analysis)
        .bind(user)
        .bind(now)
        .bind(later)
        .execute(db)
        .await
        .unwrap();
    }

    /// Who owns each kind of content with ids ending in `tag` (`None` where the column is empty).
    async fn owners(&self, tag: &str) -> Vec<(String, Option<String>)> {
        let mut out = Vec::new();
        for (table, column, prefix) in [
            ("analyses", "created_by", "an"),
            ("reports", "owner_id", "rp"),
            ("public_links", "created_by", "pl"),
            ("snapshots", "created_by", "sn"),
            ("exploration_links", "created_by", "el"),
            ("exploration_snapshots", "created_by", "es"),
        ] {
            let sql = format!("SELECT {column} FROM {table} WHERE id = $1");
            let (owner,): (Option<String>,) = sqlx::query_as(sqlx::AssertSqlSafe(sql))
                .bind(if prefix == "rp" { report_id(tag) } else { format!("{prefix}-{tag}") })
                .fetch_one(&self.state.db)
                .await
                .unwrap();
            out.push((table.to_string(), owner));
        }
        out
    }

    async fn count(&self, sql: &str, id: &str) -> i64 {
        let (n,): (i64,) = sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(id).fetch_one(&self.state.db).await.unwrap();
        n
    }
}

#[tokio::test]
async fn deleting_an_account_hands_its_content_over_and_removes_it_everywhere() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de", None).await;
    let org = t.org_of(&admin, &ada, "Werk Nord").await;
    let bob = t.user(&admin, "Bob", "bob@example.de", Some((&org, "editor"))).await;
    let cleo = t.user(&admin, "Cleo", "cleo@example.de", Some((&org, "viewer"))).await;
    let board = t.dashboard(&ada, &org, "Linie 1").await;
    let path = format!("/api/admin/users/{}", ada.user_id);

    // Only server admins see or delete accounts.
    assert_eq!(t.get(&format!("{path}/deletion"), &bob).await.status, StatusCode::FORBIDDEN);
    let r = t.delete(&path, json!({ "email": "ada@example.de" }), &bob).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);

    // Ada is the only owner of Werk Nord: the deletion names the rule and the organization.
    let r = t.get(&format!("{path}/deletion"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["blocked"]["reason"], "users.last_owner", "{}", r.body);
    assert_eq!(
        (r.body["blocked"]["orgId"].as_str(), r.body["blocked"]["orgName"].as_str()),
        (Some(org.as_str()), Some("Werk Nord"))
    );
    let r = t.delete(&path, json!({ "email": "ada@example.de" }), &admin).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "no second factor yet: {}", r.body);
    let secret = t.enroll_totp(&admin).await;
    t.confirm(&admin, &secret).await;
    let r = t.delete(&path, json!({ "email": "ada@example.de" }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "users.last_owner"), "{}", r.body);

    // With Bob a second owner, the deletion counts what Ada made and who may take it over.
    let r = t.patch(&format!("/api/orgs/{org}/members/{}", bob.user_id), json!({ "role": "owner" }), &ada).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.get(&format!("{path}/deletion"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(r.body.get("blocked").is_none(), "{}", r.body);
    assert_eq!((r.body["name"].as_str(), r.body["email"].as_str()), (Some("Ada"), Some("ada@example.de")));
    let orgs = r.body["orgs"].as_array().unwrap();
    assert_eq!(orgs.len(), 1, "{}", r.body);
    assert_eq!((orgs[0]["orgId"].as_str(), orgs[0]["dashboards"].as_i64()), (Some(org.as_str()), Some(1)));
    let candidates: Vec<&str> =
        orgs[0]["candidates"].as_array().unwrap().iter().map(|c| c["userId"].as_str().unwrap()).collect();
    assert_eq!(candidates, [bob.user_id.as_str(), cleo.user_id.as_str()], "owners first: {}", r.body);

    // The typed address, a person per organization and a fresh second factor.
    let r = t.delete(&path, json!({ "email": "ada@example.com" }), &admin).await;
    assert_eq!((r.status, r.reason(), r.field()), (StatusCode::UNPROCESSABLE_ENTITY, "users.email_mismatch", "email"));
    let r = t.delete(&path, json!({ "email": "ada@example.de" }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "users.transfer_needed"), "{}", r.body);
    let wrong = json!({ "email": "ada@example.de", "transferTo": { org.clone(): admin.user_id } });
    let r = t.delete(&path, wrong, &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "users.transfer_invalid"), "{}", r.body);
    t.clock.advance_ms(20 * 60_000);
    let right = json!({ "email": " ADA@example.de ", "transferTo": { org.clone(): cleo.user_id } });
    let r = t.delete(&path, right.clone(), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "server_admin.fresh_confirmation"), "{}", r.body);
    assert_eq!(t.count("SELECT COUNT(*) FROM users WHERE id = $1", &ada.user_id).await, 1);
    t.confirm(&admin, &secret).await;
    let r = t.delete(&path, right, &admin).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);

    // Gone everywhere: the account, its memberships and sessions; the content is Cleo's.
    for sql in [
        "SELECT COUNT(*) FROM users WHERE id = $1",
        "SELECT COUNT(*) FROM org_members WHERE user_id = $1",
        "SELECT COUNT(*) FROM sessions WHERE user_id = $1",
    ] {
        assert_eq!(t.count(sql, &ada.user_id).await, 0, "{sql}");
    }
    assert_eq!(t.get("/api/me", &ada).await.status, StatusCode::UNAUTHORIZED);
    let (owner,): (String,) = sqlx::query_as("SELECT created_by FROM dashboards WHERE id = $1")
        .bind(&board)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(owner, cleo.user_id);
    assert_eq!(t.get(&path, &admin).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.delete(&path, json!({ "email": "ada@example.de" }), &admin).await.status, StatusCode::NOT_FOUND);

    // The audit keeps the entries, without the name or address of the person.
    let rows: Vec<(String, Option<String>, String)> = sqlx::query_as(
        "SELECT action, org_id, summary FROM audit_events WHERE resource_id = $1 ORDER BY created_at, id",
    )
    .bind(&ada.user_id)
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    let deleted = rows.iter().find(|(a, org_id, _)| a == "user.deleted" && org_id.is_none()).expect("user.deleted");
    assert!(!deleted.2.contains("ada@example.de") && !deleted.2.contains("\"Ada\""), "{}", deleted.2);
    assert!(deleted.2.contains(&cleo.user_id), "{}", deleted.2);
    assert!(rows.iter().any(|(a, org_id, _)| a == "member.removed" && org_id.as_deref() == Some(org.as_str())));
    t.finish().await;
}

#[tokio::test]
async fn the_own_account_is_never_deleted_another_server_admin_is() {
    let t = TestApp::new().await;
    let (admin, home) = t.setup().await;
    let mira = t.user(&admin, "Mira", "mira@example.de", Some((&home, "viewer"))).await;
    let secret = t.enroll_totp(&admin).await;
    t.confirm(&admin, &secret).await;

    // Not one's own account: the deletion says so before anything else.
    let own = format!("/api/admin/users/{}", admin.user_id);
    let r = t.get(&format!("{own}/deletion"), &admin).await;
    assert_eq!(r.body["blocked"]["reason"], "users.delete_self", "{}", r.body);
    let r = t.delete(&own, json!({ "email": "joerg@example.de" }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "users.delete_self"), "{}", r.body);
    assert_eq!(t.count("SELECT COUNT(*) FROM users WHERE id = $1", &admin.user_id).await, 1);

    // Another server admin, with nothing to hand over: deleted, the server-admin role with it.
    let path = format!("/api/admin/users/{}", mira.user_id);
    let r = t.patch(&path, json!({ "isServerAdmin": true }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.get(&format!("{path}/deletion"), &admin).await;
    assert!(r.body.get("blocked").is_none(), "{}", r.body);
    let orgs = r.body["orgs"].as_array().unwrap();
    assert_eq!(orgs.len(), 1, "the membership, without content: {}", r.body);
    assert_eq!((orgs[0]["role"].as_str(), orgs[0]["dashboards"].as_i64()), (Some("viewer"), Some(0)));
    let r = t.delete(&path, json!({ "email": "mira@example.de" }), &admin).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert_eq!(t.count("SELECT COUNT(*) FROM users WHERE id = $1", &mira.user_id).await, 0);
    assert_eq!(t.get("/api/me", &mira).await.status, StatusCode::UNAUTHORIZED);
    t.finish().await;
}

#[tokio::test]
async fn technical_accounts_are_left_out_of_pickers_and_of_lists_for_readers() {
    let t = TestApp::new().await;
    let (admin, home) = t.setup().await;
    let bot = t.user(&admin, "Build-Bot", "bot@example.de", Some((&home, "viewer"))).await;
    let vera = t.user(&admin, "Vera", "vera@example.de", Some((&home, "editor"))).await;

    // Only server admins mark an account; the flag shows on the account.
    let path = format!("/api/admin/users/{}", bot.user_id);
    assert_eq!(t.patch(&path, json!({ "technical": true }), &vera).await.status, StatusCode::FORBIDDEN);
    let r = t.patch(&path, json!({ "technical": true }), &admin).await;
    assert_eq!((r.status, r.body["technical"].as_bool()), (StatusCode::OK, Some(true)), "{}", r.body);
    let r = t.get("/api/admin/users?q=bot", &admin).await;
    assert_eq!(r.body["items"][0]["technical"], true, "{}", r.body);

    let names = |r: &Reply| -> Vec<String> {
        r.body["items"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap().to_string()).collect()
    };
    // Who manages members sees it, marked; a picker and an editor (users:read only) do not.
    let members = format!("/api/orgs/{home}/members");
    let r = t.get(&members, &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(names(&r).contains(&"Build-Bot".to_string()), "{}", r.body);
    let listed = r.body["items"].as_array().unwrap().iter().find(|m| m["name"] == "Build-Bot").unwrap().clone();
    assert_eq!(listed["technical"], true);
    let r = t.get(&format!("{members}?picker=true"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(!names(&r).contains(&"Build-Bot".to_string()), "{}", r.body);
    assert!(names(&r).contains(&"Vera".to_string()), "{}", r.body);
    let r = t.get(&members, &vera).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(!names(&r).contains(&"Build-Bot".to_string()), "{}", r.body);
    assert!(r.body["items"].as_array().unwrap().iter().all(|m| m.get("technical").is_none()), "{}", r.body);
    let r = t.get(&format!("{members}?picker=yes"), &admin).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);

    // The candidates for a team leave it out as well.
    let r = t.post(&format!("/api/orgs/{home}/teams"), json!({ "name": "Linie 1" }), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let team = r.body["id"].as_str().unwrap().to_string();
    let r = t.get(&format!("/api/orgs/{home}/teams/{team}/candidates"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let candidates: Vec<&str> = r.body.as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
    assert!(candidates.contains(&"Vera") && !candidates.contains(&"Build-Bot"), "{}", r.body);

    // Taken back, it is a person again.
    let r = t.patch(&path, json!({ "technical": false }), &admin).await;
    assert_eq!((r.status, r.body["technical"].as_bool()), (StatusCode::OK, Some(false)), "{}", r.body);
    let r = t.get(&format!("{members}?picker=true"), &admin).await;
    assert!(names(&r).contains(&"Build-Bot".to_string()), "{}", r.body);
    t.finish().await;
}

#[tokio::test]
async fn server_admins_see_one_organization_with_its_counts() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de", None).await;
    let org = t.org_of(&admin, &ada, "Werk Nord").await;
    t.dashboard(&ada, &org, "Linie 1").await;
    let path = format!("/api/admin/orgs/{org}");

    assert_eq!(t.get(&path, &ada).await.status, StatusCode::FORBIDDEN);
    let r = t.get(&path, &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!((r.body["id"].as_str(), r.body["name"].as_str()), (Some(org.as_str()), Some("Werk Nord")));
    assert_eq!(r.body["owners"], json!([{ "userId": ada.user_id, "name": "Ada" }]), "{}", r.body);
    assert_eq!((r.body["memberCount"].as_i64(), r.body["dashboards"].as_i64()), (Some(1), Some(1)), "{}", r.body);
    for field in ["alertRules", "reports", "teams", "customRoles", "serviceAccounts", "publicLinks"] {
        assert_eq!(r.body[field].as_i64(), Some(0), "{field}: {}", r.body);
    }
    assert_eq!(r.body["yourRole"], Value::Null, "the server admin is not a member: {}", r.body);
    assert!(r.body["signIn"].is_object(), "{}", r.body);
    assert_eq!(t.get("/api/admin/orgs/nope", &admin).await.status, StatusCode::NOT_FOUND);
    t.finish().await;
}

#[tokio::test]
async fn every_kind_of_content_is_handed_over_and_rests_where_nobody_takes_it() {
    let t = TestApp::new().await;
    let (admin, _home) = t.setup().await;
    let ada = t.user(&admin, "Ada", "ada@example.de", None).await;
    // Werk Nord: Ada and Bob own it, Cleo takes over.
    let nord = t.org_of(&admin, &ada, "Werk Nord").await;
    let bob = t.user(&admin, "Bob", "bob@example.de", Some((&nord, "viewer"))).await;
    let cleo = t.user(&admin, "Cleo", "cleo@example.de", Some((&nord, "viewer"))).await;
    let r = t.patch(&format!("/api/orgs/{nord}/members/{}", bob.user_id), json!({ "role": "owner" }), &ada).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let board = t.dashboard(&ada, &nord, "Linie 1").await;
    let binned = t.dashboard(&ada, &nord, "Alt").await;
    sqlx::query("UPDATE dashboards SET deleted_at = $1 WHERE id = $2")
        .bind(t.clock.now_ms())
        .bind(&binned)
        .execute(&t.state.db)
        .await
        .unwrap();
    t.content(&nord, &board, &ada.user_id, "nord").await;
    // Werk Süd: only a dashboard in the trash, still to be handed over.
    let sued = t.org_of(&admin, &ada, "Werk Süd").await;
    let dora = t.user(&admin, "Dora", "dora@example.de", Some((&sued, "viewer"))).await;
    let r = t.patch(&format!("/api/orgs/{sued}/members/{}", dora.user_id), json!({ "role": "owner" }), &ada).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let old = t.dashboard(&ada, &sued, "Früher").await;
    sqlx::query("UPDATE dashboards SET deleted_at = $1 WHERE id = $2")
        .bind(t.clock.now_ms())
        .bind(&old)
        .execute(&t.state.db)
        .await
        .unwrap();
    // Werk Ost: the other owner is a technical account, so nobody can take over.
    let ost = t.org_of(&admin, &ada, "Werk Ost").await;
    let bot = t.user(&admin, "Build-Bot", "bot@example.de", Some((&ost, "viewer"))).await;
    let r = t.patch(&format!("/api/orgs/{ost}/members/{}", bot.user_id), json!({ "role": "owner" }), &ada).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.patch(&format!("/api/admin/users/{}", bot.user_id), json!({ "technical": true }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let east = t.dashboard(&ada, &ost, "Halle 3").await;
    t.content(&ost, &east, &ada.user_id, "ost").await;

    // The preview counts what still counts, and asks for a person wherever rows are.
    let path = format!("/api/admin/users/{}", ada.user_id);
    let r = t.get(&format!("{path}/deletion"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(r.body.get("blocked").is_none(), "{}", r.body);
    let org = |id: &str| r.body["orgs"].as_array().unwrap().iter().find(|o| o["orgId"] == id).unwrap().clone();
    let n = org(&nord);
    let counts: Vec<i64> = ["dashboards", "analyses", "reports", "publicLinks", "snapshots"]
        .iter()
        .map(|k| n[k].as_i64().unwrap())
        .collect();
    assert_eq!(counts, [1, 1, 1, 2, 2], "the dashboard in the trash is not counted: {n}");
    assert_eq!(n["transfer"], true, "{n}");
    let s = org(&sued);
    assert_eq!((s["dashboards"].as_i64(), s["transfer"].as_bool()), (Some(0), Some(true)), "{s}");
    let o = org(&ost);
    assert_eq!((o["transfer"].as_bool(), o["candidates"].as_array().map(Vec::len)), (Some(false), Some(0)), "{o}");

    let secret = t.enroll_totp(&admin).await;
    t.confirm(&admin, &secret).await;
    let only_nord = json!({ "email": "ada@example.de", "transferTo": { nord.clone(): cleo.user_id } });
    let r = t.delete(&path, only_nord, &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "users.transfer_needed"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["orgId"], sued.as_str(), "{}", r.body);
    let both = json!({ "email": "ada@example.de",
                       "transferTo": { nord.clone(): cleo.user_id, sued.clone(): dora.user_id } });
    let r = t.delete(&path, both, &admin).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);

    // Werk Nord: every kind is Cleo's, the dashboard in the trash too; Werk Süd's is Dora's.
    for (table, owner) in t.owners("nord").await {
        assert_eq!(owner.as_deref(), Some(cleo.user_id.as_str()), "{table}");
    }
    let creator = |id: String| {
        let db = t.state.db.clone();
        async move {
            let (by,): (Option<String>,) = sqlx::query_as("SELECT created_by FROM dashboards WHERE id = $1")
                .bind(id)
                .fetch_one(&db)
                .await
                .unwrap();
            by
        }
    };
    assert_eq!(creator(binned).await.as_deref(), Some(cleo.user_id.as_str()));
    assert_eq!(creator(old).await.as_deref(), Some(dora.user_id.as_str()));

    // Werk Ost: links and snapshots of the dashboard lose their creator and rest; the report keeps
    // the gone owner and stops as "creator gone".
    let ost_owners: std::collections::BTreeMap<String, Option<String>> = t.owners("ost").await.into_iter().collect();
    assert_eq!(ost_owners["public_links"], None);
    assert_eq!(ost_owners["snapshots"], None);
    assert_eq!(ost_owners["exploration_links"], None);
    assert_eq!(ost_owners["reports"].as_deref(), Some(ada.user_id.as_str()));
    let report = kalzit::reports::run::load(&t.state.db, &ost, &report_id("ost")).await.unwrap().expect("report");
    let ctx = kalzit::reports::run::creator_ctx(&t.state, &report).await.unwrap();
    assert_eq!(ctx.err().map(|p| p.code), Some("reports.creator_gone".to_string()));
    t.finish().await;
}

#[tokio::test]
async fn the_break_glass_admin_is_kept() {
    let t = TestApp::new().await;
    let (admin, home) = t.setup().await;
    let mira = t.user(&admin, "Mira", "mira@example.de", Some((&home, "viewer"))).await;
    let path = format!("/api/admin/users/{}", mira.user_id);
    let secret = t.enroll_totp(&admin).await;
    t.confirm(&admin, &secret).await;
    let r = t.patch(&path, json!({ "isServerAdmin": true }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    sqlx::query("DELETE FROM server_settings WHERE key = 'signin.break_glass_user'")
        .execute(&t.state.db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO server_settings (key, value, version, updated_by, updated_at) \
         VALUES ('signin.break_glass_user', $1, 1, $2, $3)",
    )
    .bind(json!(mira.user_id).to_string())
    .bind(&admin.user_id)
    .bind(t.clock.now_ms())
    .execute(&t.state.db)
    .await
    .unwrap();
    kalzit::settings::cache(&t.state).invalidate(None);

    let r = t.get(&format!("{path}/deletion"), &admin).await;
    assert_eq!(r.body["blocked"]["reason"], "sso.break_glass_protected", "{}", r.body);
    let r = t.delete(&path, json!({ "email": "mira@example.de" }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "sso.break_glass_protected"), "{}", r.body);
    assert_eq!(t.count("SELECT COUNT(*) FROM users WHERE id = $1", &mira.user_id).await, 1);
    t.finish().await;
}

#[tokio::test]
async fn technical_accounts_join_no_team_and_get_no_new_reports() {
    let t = TestApp::new().await;
    let (admin, home) = t.setup().await;
    let bot = t.user(&admin, "Build-Bot", "bot@example.de", Some((&home, "viewer"))).await;
    let vera = t.user(&admin, "Vera", "vera@example.de", Some((&home, "editor"))).await;
    let r = t.post(&format!("/api/orgs/{home}/teams"), json!({ "name": "Linie 1" }), &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let team = r.body["id"].as_str().unwrap().to_string();
    let members = format!("/api/orgs/{home}/teams/{team}/members");
    // In the team before it was marked: it stays, visible to those who manage members only.
    let r = t.send(Method::PUT, &format!("{members}/{}", bot.user_id), Some(json!({})), Some(&admin)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.patch(&format!("/api/admin/users/{}", bot.user_id), json!({ "technical": true }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let names = |r: &Reply| -> Vec<String> {
        r.body["items"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap().to_string()).collect()
    };
    let r = t.get(&members, &admin).await;
    assert_eq!(names(&r), ["Build-Bot"], "{}", r.body);
    let r = t.get(&members, &vera).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(names(&r).is_empty(), "{}", r.body);
    // The same in the holders of its role, for someone who reads roles and members but does not
    // manage members.
    let body = json!({ "name": "Prüfer", "permissions": ["roles:read", "users:read"] });
    let r = t.post(&format!("/api/orgs/{home}/roles"), body, &admin).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let reader_role = r.body["id"].as_str().unwrap().to_string();
    let rita = t.user(&admin, "Rita", "rita@example.de", Some((&home, "viewer"))).await;
    let r =
        t.patch(&format!("/api/orgs/{home}/members/{}", rita.user_id), json!({ "role": reader_role }), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let holders = |r: &Reply| -> Vec<String> {
        r.body["members"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap().to_string()).collect()
    };
    let r = t.get(&format!("/api/orgs/{home}/roles/viewer/holders"), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(holders(&r).contains(&"Build-Bot".to_string()), "{}", r.body);
    let r = t.get(&format!("/api/orgs/{home}/roles/viewer/holders"), &rita).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(!holders(&r).contains(&"Build-Bot".to_string()), "{}", r.body);
    assert_eq!(r.body["memberCount"], 0, "{}", r.body);

    // Out of the team, it does not come back in.
    let r = t.send(Method::DELETE, &format!("{members}/{}", bot.user_id), None, Some(&admin)).await;
    assert!(r.status.is_success(), "{}", r.body);
    let r = t.send(Method::PUT, &format!("{members}/{}", bot.user_id), Some(json!({})), Some(&admin)).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "teams.technical_account"), "{}", r.body);

    // No new report goes to it.
    let board = t.dashboard(&admin, &home, "Lager").await;
    let report = json!({ "name": "Lager täglich", "dashboardId": board,
                         "schedule": { "kind": "daily", "time": "10:00" }, "timeZone": "Europe/Berlin",
                         "formats": ["pdf"], "language": "de", "recipients": [{ "userId": bot.user_id }] });
    let r = t.post(&format!("/api/orgs/{home}/reports"), report, &admin).await;
    assert_eq!(
        (r.status, r.reason(), r.field()),
        (StatusCode::UNPROCESSABLE_ENTITY, "reports.recipient_technical", "recipients"),
        "{}",
        r.body
    );
    t.finish().await;
}
