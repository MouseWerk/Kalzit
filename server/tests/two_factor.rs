//! The second factor through the real router: sign-in with each factor, the half-signed-in state
//! that reaches no API, lockout, forced setup, policies of the server and organizations, fresh
//! confirmations and an admin's reset. Passkeys run against a software authenticator (P-256,
//! "none" attestation) built here.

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
const HOST: &str = "kalzit.test";
const ORIGIN: &str = "http://kalzit.test";

struct TestApp {
    app: Router,
    clock: Arc<ManualClock>,
    state: AppState,
    dir: Arc<tempfile::TempDir>,
    /// Its PostgreSQL schema, dropped at `finish` (or with the app).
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

    /// The `name=value` of the cookie `name` this answer sets, if any.
    fn cookie(&self, name: &str) -> Option<String> {
        self.headers
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .map(|v| v.split(';').next().unwrap().to_string())
            .find(|pair| pair.starts_with(&format!("{name}=")) && pair.len() > name.len() + 1)
    }
}

/// The cookies of one browser.
#[derive(Clone, Default)]
struct Browser {
    session: Option<String>,
    pending: Option<String>,
}

impl Browser {
    fn header(&self) -> String {
        [self.session.clone(), self.pending.clone()].into_iter().flatten().collect::<Vec<_>>().join("; ")
    }
}

async fn test_app() -> TestApp {
    test_app_on(None).await
}

/// An app on a schema of its own in the PostgreSQL database at `base`.
async fn postgres_app(base: &str) -> TestApp {
    test_app_on(Some(common::postgres_schema(base).await)).await
}

async fn test_app_on(schema: Option<common::PgSchema>) -> TestApp {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::default();
    config.paths.data_dir = dir.path().to_path_buf();
    config.database.url = schema.as_ref().map(|s| s.url.clone());
    let pool = kalzit::db::connect(&config.database_url(), 4).await.unwrap();
    // A moment 15 seconds into a TOTP step, so a few requests stay within it.
    let clock = Arc::new(ManualClock::new(1_800_000_015_000));
    let state = AppState::new(config, pool, clock.clone(), Some(SETUP_CODE.into())).await.unwrap();
    let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
    TestApp { app: router(state.clone()).layer(MockConnectInfo(peer)), clock, state, dir: Arc::new(dir), schema }
}

impl TestApp {
    async fn finish(mut self) {
        let finish = common::Finish::new(self.state.clone(), self.dir.clone()).with_schema(self.schema.take());
        drop(self);
        finish.finish().await;
    }

    async fn send(&self, method: Method, path: &str, body: Option<Value>, who: &Browser) -> Reply {
        self.send_on(HOST, ORIGIN, method, path, body, who).await
    }

    /// `send` to another host the person opened Kalzit by (such as an IP address).
    async fn send_on(
        &self,
        host: &str,
        origin: &str,
        method: Method,
        path: &str,
        body: Option<Value>,
        who: &Browser,
    ) -> Reply {
        let mut req =
            Request::builder().method(method).uri(path).header(header::HOST, host).header("origin", origin).header(
                header::USER_AGENT,
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:142.0) Gecko/20100101 Firefox/142.0",
            );
        let cookies = who.header();
        if !cookies.is_empty() {
            req = req.header(header::COOKIE, cookies);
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

    async fn get(&self, path: &str, who: &Browser) -> Reply {
        self.send(Method::GET, path, None, who).await
    }

    async fn post(&self, path: &str, body: Value, who: &Browser) -> Reply {
        self.send(Method::POST, path, Some(body), who).await
    }

    /// The owner (also server admin) and the id of their organization.
    async fn setup(&self) -> (Browser, String) {
        let body = json!({ "token": SETUP_CODE, "orgName": "Müller & Söhne", "name": "Jörg Müller",
                           "email": "joerg@example.de", "password": PASSWORD });
        let r = self.post("/api/setup", body, &Browser::default()).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let browser = Browser { session: r.cookie("kalzit_session"), pending: None };
        (browser, r.body["orgs"][0]["id"].as_str().unwrap().into())
    }

    /// The first step of a sign-in: a session, or the half-signed-in state with its prompt.
    async fn password(&self, email: &str) -> (Browser, Reply) {
        let r =
            self.post("/api/auth/login", json!({ "email": email, "password": PASSWORD }), &Browser::default()).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let browser = Browser { session: r.cookie("kalzit_session"), pending: r.cookie("kalzit_pending") };
        (browser, r)
    }

    async fn member(&self, owner: &Browser, org: &str, email: &str, role: &str) -> Browser {
        let r =
            self.post("/api/admin/users", json!({ "name": email, "email": email, "password": PASSWORD }), owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        let r = self.post(&format!("/api/orgs/{org}/members"), json!({ "email": email, "role": role }), owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        // As if the person had accepted an invitation: the organization's rules apply at the
        // sign-in only to members who joined by consent (docs/api/access.md, "Members").
        sqlx::query("UPDATE org_members SET joined_by = 'invitation' WHERE org_id = $1 AND user_id = $2")
            .bind(org)
            .bind(r.body["userId"].as_str().unwrap())
            .execute(&self.state.db)
            .await
            .unwrap();
        let (browser, r) = self.password(email).await;
        assert!(r.body["id"].is_string(), "{}", r.body);
        browser
    }

    /// Confirms the account's password in the session of `who`, which the first second factor
    /// of an account with a password needs.
    async fn confirm_password(&self, who: &Browser) {
        let r = self.post("/api/me/security/confirm/password", json!({ "password": PASSWORD }), who).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }

    /// Sets up the app for the signed-in `who`; answers the key and the recovery codes. The first
    /// factor of an account confirms its password first.
    async fn enroll_totp(&self, who: &Browser) -> (Vec<u8>, Vec<String>) {
        let status = self.get("/api/me/security", who).await;
        if status.body["totp"].is_null() && status.body["passkeys"] == json!([]) && status.body["hasPassword"] == true {
            self.confirm_password(who).await;
        }
        let r = self.post("/api/me/security/totp/setup", json!({}), who).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let secret = totp::decode_secret(&r.body["secret"].as_str().unwrap().replace(' ', "")).unwrap();
        assert!(r.body["uri"].as_str().unwrap().starts_with("otpauth://totp/"));
        assert!(r.body["qr"]["path"].as_str().unwrap().starts_with('M'));
        let r = self.post("/api/me/security/totp", json!({ "code": self.code(&secret) }), who).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let codes =
            r.body["recoveryCodes"].as_array().map(|a| a.iter().map(|c| c.as_str().unwrap().to_string()).collect());
        // The code that confirmed the key is used; the next sign-in needs the next step.
        self.next_step();
        (secret, codes.unwrap_or_default())
    }

    fn code(&self, secret: &[u8]) -> String {
        totp::code_at(secret, totp::step_at(self.clock.now_ms()))
    }

    fn next_step(&self) {
        self.clock.advance_ms(totp::STEP_SECS * 1000);
    }

    async fn put_setting(&self, admin: &Browser, path: &str, value: Value) -> Reply {
        self.send(Method::PATCH, path, Some(json!({ "value": value, "version": 0 })), admin).await
    }

    async fn audit_actions(&self) -> Vec<String> {
        let rows: Vec<(String,)> = sqlx::query_as("SELECT action FROM audit_events ORDER BY created_at, id")
            .fetch_all(&self.state.db)
            .await
            .unwrap();
        rows.into_iter().map(|(a,)| a).collect()
    }
}

/// Completes a sign-in's second step; answers the signed-in browser.
async fn second_step(t: &TestApp, pending: &Browser, proof: Value) -> (Browser, Reply) {
    let r = t.post("/api/auth/second-factor", proof, pending).await;
    let browser = Browser { session: r.cookie("kalzit_session"), pending: None };
    (browser, r)
}

async fn check_totp_sign_in_and_the_half_signed_in_state_reaches_no_api(t: TestApp) {
    let (owner, org) = t.setup().await;
    let status = t.get("/api/me/security", &owner).await;
    assert_eq!(status.status, StatusCode::OK, "{}", status.body);
    assert_eq!((status.body["required"].as_bool(), status.body["totp"].is_null()), (Some(false), true));
    assert_eq!(status.body["linked"], json!([]), "a password account is linked to no provider");
    let (secret, codes) = t.enroll_totp(&owner).await;
    assert_eq!(codes.len(), 10, "the first factor comes with recovery codes");

    // The password alone opens no session.
    let (pending, r) = t.password("joerg@example.de").await;
    assert!(pending.session.is_none(), "no session before the second factor");
    assert!(pending.pending.is_some());
    assert_eq!(r.body["secondFactor"]["methods"], json!(["totp", "recovery"]));
    assert_eq!(r.body["secondFactor"]["setup"], false);
    for path in ["/api/me", &format!("/api/orgs/{org}"), "/api/me/security", "/api/admin/users"] {
        let r = t.get(path, &pending).await;
        assert_eq!((r.status, r.code()), (StatusCode::UNAUTHORIZED, "unauthenticated"), "{path}");
    }
    let r = t.get("/api/auth/second-factor", &pending).await;
    assert_eq!(r.body["email"], "joerg@example.de");

    // A wrong code, then the right one.
    let wrong_code = if t.code(&secret) == "000000" { "111111" } else { "000000" };
    let (_, wrong) = second_step(&t, &pending, json!({ "method": "totp", "code": wrong_code })).await;
    assert_eq!((wrong.status, wrong.code()), (StatusCode::UNPROCESSABLE_ENTITY, "invalid_code"), "{}", wrong.body);
    let (signed_in, r) = second_step(&t, &pending, json!({ "method": "totp", "code": t.code(&secret) })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["me"]["email"], "joerg@example.de");
    assert!(r.cookie("kalzit_device").is_some(), "the browser becomes a known device");
    assert_eq!(t.get("/api/me", &signed_in).await.status, StatusCode::OK);
    // The half-signed-in state is used up.
    assert_eq!(t.get("/api/auth/second-factor", &pending).await.status, StatusCode::UNAUTHORIZED);

    // The same code does not sign in a second time within its step.
    let (pending, _) = t.password("joerg@example.de").await;
    let (_, replay) = second_step(&t, &pending, json!({ "method": "totp", "code": t.code(&secret) })).await;
    assert_eq!(replay.code(), "invalid_code", "{}", replay.body);
    t.next_step();
    let (_, r) = second_step(&t, &pending, json!({ "method": "totp", "code": t.code(&secret) })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    // The state lives five minutes.
    let (pending, _) = t.password("joerg@example.de").await;
    t.clock.advance_ms(5 * 60_000);
    t.next_step();
    let (_, late) = second_step(&t, &pending, json!({ "method": "totp", "code": t.code(&secret) })).await;
    assert_eq!((late.status, late.reason()), (StatusCode::UNAUTHORIZED, "second_factor.pending_expired"));

    let actions = t.audit_actions().await;
    assert!(actions.contains(&"user.second_factor_enrolled".to_string()));
    assert!(actions.contains(&"auth.second_factor_failed".to_string()));
    let summaries: Vec<(String,)> =
        sqlx::query_as("SELECT summary FROM audit_events").fetch_all(&t.state.db).await.unwrap();
    let secret_text = totp::encode_secret(&secret);
    assert!(summaries.iter().all(|(s,)| !s.contains(&secret_text) && !codes.iter().any(|c| s.contains(c))));
    t.finish().await;
}

async fn check_recovery_codes_work_once_and_regenerating_needs_a_fresh_confirmation(t: TestApp) {
    let (owner, _) = t.setup().await;
    let (secret, codes) = t.enroll_totp(&owner).await;
    let (pending, _) = t.password("joerg@example.de").await;
    let (browser, r) =
        second_step(&t, &pending, json!({ "method": "recovery", "code": codes[0].to_uppercase() })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["recoveryCodesRemaining"], 9);
    let (pending, _) = t.password("joerg@example.de").await;
    let (_, again) = second_step(&t, &pending, json!({ "method": "recovery", "code": codes[0] })).await;
    assert_eq!(again.code(), "invalid_code", "a code works once");

    // Right after the sign-in the session counts as confirmed; five minutes later it does not.
    let r = t.post("/api/me/security/recovery-codes", json!({}), &browser).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let fresh: Vec<String> =
        r.body["recoveryCodes"].as_array().unwrap().iter().map(|c| c.as_str().unwrap().to_string()).collect();
    t.clock.advance_ms(6 * 60_000);
    let r = t.post("/api/me/security/recovery-codes", json!({}), &browser).await;
    assert_eq!((r.status, r.code()), (StatusCode::FORBIDDEN, "confirmation_required"));
    let r = t.post("/api/me/security/confirm", json!({ "method": "totp", "code": t.code(&secret) }), &browser).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.post("/api/me/security/recovery-codes", json!({}), &browser).await.status, StatusCode::OK);
    // The set before is gone.
    let (pending, _) = t.password("joerg@example.de").await;
    let (_, old) = second_step(&t, &pending, json!({ "method": "recovery", "code": fresh[1] })).await;
    assert_eq!(old.code(), "invalid_code");
    t.finish().await;
}

async fn check_five_wrong_codes_lock_the_second_step_for_fifteen_minutes(t: TestApp) {
    let (owner, _) = t.setup().await;
    let (secret, _) = t.enroll_totp(&owner).await;
    let (pending, _) = t.password("joerg@example.de").await;
    let right = t.code(&secret);
    let wrong = if right == "123456" { "654321" } else { "123456" };
    for attempt in 1..=4 {
        let (_, r) = second_step(&t, &pending, json!({ "method": "totp", "code": wrong })).await;
        assert_eq!(r.code(), "invalid_code", "attempt {attempt}");
    }
    let (_, r) = second_step(&t, &pending, json!({ "method": "totp", "code": wrong })).await;
    assert_eq!((r.code(), r.reason()), ("rate_limited", "second_factor.locked"), "{}", r.body);
    let until: i64 = r.body["error"]["params"]["until"].as_str().unwrap().parse().unwrap();
    assert!(until > t.clock.now_ms() + 14 * 60_000);
    // Locked: the right code is refused too, from any browser.
    let (_, r) = second_step(&t, &pending, json!({ "method": "totp", "code": right })).await;
    assert_eq!(r.reason(), "second_factor.locked");
    assert!(t.get("/api/auth/second-factor", &pending).await.body["lockedUntil"].is_i64());
    assert!(t.audit_actions().await.contains(&"auth.second_factor_locked".to_string()));
    t.clock.advance_ms(15 * 60_000);
    let (pending, _) = t.password("joerg@example.de").await;
    let (_, r) = second_step(&t, &pending, json!({ "method": "totp", "code": t.code(&secret) })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    t.finish().await;
}

async fn check_parallel_guesses_cannot_pass_the_lockout(t: TestApp) {
    let (owner, _) = t.setup().await;
    let (secret, _) = t.enroll_totp(&owner).await;
    let (pending, _) = t.password("joerg@example.de").await;
    let right = t.code(&secret);
    let wrong = if right == "123456" { "654321" } else { "123456" };
    let mut tasks = Vec::new();
    for _ in 0..12 {
        let app = t.app.clone();
        let cookie = pending.header();
        tasks.push(tokio::spawn(async move {
            let req = Request::post("/api/auth/second-factor")
                .header(header::HOST, HOST)
                .header("origin", ORIGIN)
                .header(header::COOKIE, cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "method": "totp", "code": wrong }).to_string()))
                .unwrap();
            app.oneshot(req).await.unwrap().status()
        }));
    }
    let mut checked = 0;
    for task in tasks {
        if task.await.unwrap() == StatusCode::UNPROCESSABLE_ENTITY {
            checked += 1;
        }
    }
    assert!(checked < 5, "at most four wrong codes are checked before the lock ({checked})");
    let (_, r) = second_step(&t, &pending, json!({ "method": "totp", "code": right })).await;
    assert_eq!(r.reason(), "second_factor.locked", "{}", r.body);
    t.finish().await;
}

async fn check_a_required_second_factor_is_set_up_at_the_next_sign_in(t: TestApp) {
    let (owner, org) = t.setup().await;
    t.member(&owner, &org, "vera@example.de", "viewer").await;
    let r = t.put_setting(&owner, "/api/admin/settings/security.two_factor_required", json!("everyone")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    let (pending, r) = t.password("vera@example.de").await;
    assert!(pending.session.is_none());
    let prompt = &r.body["secondFactor"];
    assert_eq!((prompt["setup"].as_bool(), prompt["requiredBy"]["kind"].as_str()), (Some(true), Some("server")));
    // Nothing to confirm with yet.
    let (_, r) = second_step(&t, &pending, json!({ "method": "totp", "code": "123456" })).await;
    assert_eq!(r.reason(), "second_factor.setup_needed");
    let r = t.post("/api/auth/second-factor/setup/totp", json!({}), &pending).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let secret = totp::decode_secret(&r.body["secret"].as_str().unwrap().replace(' ', "")).unwrap();
    let r = t.post("/api/auth/second-factor/setup", json!({ "method": "totp", "code": "000001" }), &pending).await;
    assert_eq!(r.code(), "invalid_code", "a wrong first code keeps the setup open");
    let r =
        t.post("/api/auth/second-factor/setup", json!({ "method": "totp", "code": t.code(&secret) }), &pending).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["recoveryCodes"].as_array().unwrap().len(), 10);
    let signed_in = Browser { session: r.cookie("kalzit_session"), pending: None };
    let status = t.get("/api/me/security", &signed_in).await;
    assert_eq!((status.body["required"].as_bool(), status.body["totp"].is_object()), (Some(true), true));

    // The last method cannot go while it is required, even confirmed.
    let r = t.send(Method::DELETE, "/api/me/security/totp", None, &signed_in).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "second_factor.last_method"), "{}", r.body);
    // With the method turned off, it cannot be set up any more.
    let r = t.put_setting(&owner, "/api/admin/settings/security.two_factor_methods", json!("passkey")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.post("/api/me/security/totp/setup", json!({}), &signed_in).await;
    assert_eq!(r.reason(), "second_factor.method_off");
    t.finish().await;
}

async fn check_organizations_can_only_be_stricter_than_the_server(t: TestApp) {
    let (owner, org) = t.setup().await;
    let _admin = t.member(&owner, &org, "ada@example.de", "admin").await;
    let _viewer = t.member(&owner, &org, "vera@example.de", "viewer").await;
    let path = format!("/api/orgs/{org}/settings/security.two_factor_required");
    let r = t.put_setting(&owner, &path, json!("off")).await;
    assert_eq!(r.code(), "validation", "an organization cannot turn the server's rule off");
    // The owner has no second factor, so the rule is not saved through the API (it would shut
    // them out); stored as if another admin with a second factor had set it.
    let r = t.put_setting(&owner, &path, json!("admins")).await;
    assert_eq!(r.reason(), "second_factor.setup_first", "{}", r.body);
    store_org_setting(&t, &org, "security.two_factor_required", json!("admins")).await;

    let (_, r) = t.password("ada@example.de").await;
    assert_eq!(r.body["secondFactor"]["requiredBy"]["kind"], "org", "{}", r.body);
    let (viewer, r) = t.password("vera@example.de").await;
    assert!(r.body["id"].is_string() && viewer.session.is_some(), "viewers need none here");

    let overview = t.get("/api/admin/security/two-factor", &owner).await;
    assert_eq!(overview.status, StatusCode::OK, "{}", overview.body);
    assert_eq!(overview.body["orgs"][0]["effective"], "admins");
    // The owner (also a server admin) and Ada.
    assert_eq!(overview.body["orgs"][0]["missing"], 2);
    // The owner has none either: the organization lets them in only once they set one up.
    let r = t.get(&format!("/api/orgs/{org}/members"), &owner).await;
    assert_eq!(r.code(), "org_second_factor_required", "{}", r.body);
    t.enroll_totp(&owner).await;

    // The members list shows who must set one up.
    let r = t.get(&format!("/api/orgs/{org}/members"), &owner).await;
    let ada = r.body["items"].as_array().unwrap().iter().find(|m| m["email"] == "ada@example.de").unwrap();
    assert_eq!(
        (ada["secondFactor"]["required"].as_bool(), ada["secondFactor"]["methods"].clone()),
        (Some(true), json!([]))
    );
    t.finish().await;
}

async fn check_an_admin_resets_a_second_factor_after_confirming_their_own(t: TestApp) {
    let (owner, org) = t.setup().await;
    let editor = t.member(&owner, &org, "eda@example.de", "editor").await;
    let (_, _) = t.enroll_totp(&editor).await;
    let reset = format!("/api/orgs/{org}/members/{}/second-factor/reset", member_id(&t, "eda@example.de").await);

    // The admin needs a second factor of their own, confirmed just before.
    let r = t.post(&reset, json!({ "reason": "Telefon verloren" }), &owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "second_factor.admin_needs_factor"), "{}", r.body);
    let (owner_secret, _) = t.enroll_totp(&owner).await;
    t.clock.advance_ms(6 * 60_000);
    let r = t.post(&reset, json!({ "reason": "Telefon verloren" }), &owner).await;
    assert_eq!(r.code(), "confirmation_required", "{}", r.body);
    let r =
        t.post("/api/me/security/confirm", json!({ "method": "totp", "code": t.code(&owner_secret) }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // Never one's own.
    let own = format!("/api/orgs/{org}/members/{}/second-factor/reset", member_id(&t, "joerg@example.de").await);
    assert_eq!(t.post(&own, json!({}), &owner).await.reason(), "second_factor.reset_self");
    // Others cannot reset.
    assert_eq!(t.post(&reset, json!({}), &editor).await.status, StatusCode::FORBIDDEN);

    let r = t.post(&reset, json!({ "reason": "Telefon verloren" }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["removed"]["totp"], true);
    assert_eq!(t.get("/api/me", &editor).await.status, StatusCode::UNAUTHORIZED, "the person is signed out");
    let (fresh, r) = t.password("eda@example.de").await;
    assert!(fresh.session.is_some() && r.body["id"].is_string(), "no second factor any more: {}", r.body);
    let summaries: Vec<(String,)> =
        sqlx::query_as("SELECT summary FROM audit_events WHERE action = 'user.second_factor_reset'")
            .fetch_all(&t.state.db)
            .await
            .unwrap();
    assert!(summaries[0].0.contains("Telefon verloren"));

    // A member of another organization too needs a server admin.
    let other: Value = t
        .post(
            "/api/admin/orgs",
            json!({ "name": "Partner", "ownerUserId": member_id(&t, "eda@example.de").await }),
            &owner,
        )
        .await
        .body;
    assert!(other["id"].is_string(), "{other}");
    let r = t.post(&reset, json!({}), &owner).await;
    assert_eq!(r.reason(), "second_factor.reset_needs_server_admin", "{}", r.body);
    let admin_reset = format!("/api/admin/users/{}/second-factor/reset", member_id(&t, "eda@example.de").await);
    assert_eq!(t.post(&admin_reset, json!({}), &owner).await.status, StatusCode::OK);
    t.finish().await;
}

async fn check_a_new_password_needs_a_fresh_confirmation_with_a_second_factor(t: TestApp) {
    let (owner, _) = t.setup().await;
    let (secret, _) = t.enroll_totp(&owner).await;
    t.clock.advance_ms(6 * 60_000);
    let change = json!({ "current": PASSWORD, "new": "Ein anderes langes Passwort" });
    let r = t.post("/api/me/password", change.clone(), &owner).await;
    assert_eq!(r.code(), "confirmation_required", "{}", r.body);
    t.post("/api/me/security/confirm", json!({ "method": "totp", "code": t.code(&secret) }), &owner).await;
    assert_eq!(t.post("/api/me/password", change, &owner).await.status, StatusCode::NO_CONTENT);
    t.finish().await;
}

async fn member_id(t: &TestApp, email: &str) -> String {
    let (id,): (String,) =
        sqlx::query_as("SELECT id FROM users WHERE email = $1").bind(email).fetch_one(&t.state.db).await.unwrap();
    id
}

async fn check_the_last_method_cannot_go_in_a_race(t: TestApp) {
    use authenticator::Authenticator;
    let (owner, _) = t.setup().await;
    let (secret, _) = t.enroll_totp(&owner).await;
    let r = t.post("/api/me/security/confirm", json!({ "method": "totp", "code": t.code(&secret) }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let key = Authenticator::new();
    let options = t.post("/api/me/security/passkeys/setup", json!({}), &owner).await;
    let r =
        t.post("/api/me/security/passkeys", json!({ "credential": key.register(&options.body, ORIGIN) }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let passkey = format!("/api/me/security/passkeys/{}", r.body["passkey"]["id"].as_str().unwrap());
    let r = t.put_setting(&owner, "/api/admin/settings/security.two_factor_required", json!("everyone")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    // Both removals pass the check before either deletes; inside its transaction the second finds
    // nothing would be left and is refused.
    let (a, b) = tokio::join!(
        t.send(Method::DELETE, "/api/me/security/totp", None, &owner),
        t.send(Method::DELETE, &passkey, None, &owner),
    );
    let removed = [a.status, b.status].iter().filter(|s| **s == StatusCode::NO_CONTENT).count();
    assert_eq!(removed, 1, "{} / {}", a.body, b.body);
    assert!([a.reason(), b.reason()].contains(&"second_factor.last_method"));
    let status = t.get("/api/me/security", &owner).await;
    let left = usize::from(status.body["totp"].is_object()) + status.body["passkeys"].as_array().unwrap().len();
    assert_eq!(left, 1, "{}", status.body);
    assert!(status.body["recoveryCodes"].is_object(), "the codes stay with the remaining method");
    t.finish().await;
}

async fn check_a_forced_setup_never_replaces_a_factor_set_up_meanwhile(t: TestApp) {
    let (owner, org) = t.setup().await;
    let member = t.member(&owner, &org, "vera@example.de", "viewer").await;
    let r = t.put_setting(&owner, "/api/admin/settings/security.two_factor_required", json!("everyone")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let (pending, r) = t.password("vera@example.de").await;
    assert_eq!(r.body["secondFactor"]["setup"], true);
    let r = t.post("/api/auth/second-factor/setup/totp", json!({}), &pending).await;
    let forced = totp::decode_secret(&r.body["secret"].as_str().unwrap().replace(' ', "")).unwrap();
    // Meanwhile, in a session from before the rule, the person sets up an app.
    let (kept, codes) = t.enroll_totp(&member).await;
    let r =
        t.post("/api/auth/second-factor/setup", json!({ "method": "totp", "code": t.code(&forced) }), &pending).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "second_factor.setup_done"), "{}", r.body);
    // The app and the codes set up meanwhile are untouched.
    let (pending, r) = t.password("vera@example.de").await;
    assert_eq!(r.body["secondFactor"]["setup"], false, "{}", r.body);
    let (_, r) = second_step(&t, &pending, json!({ "method": "recovery", "code": codes[0] })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let _ = kept;
    t.finish().await;
}

async fn check_passkeys_need_a_host_name_and_the_app_is_offered_instead(t: TestApp) {
    let (owner, org) = t.setup().await;
    t.member(&owner, &org, "vera@example.de", "viewer").await;
    for (key, value) in [("security.two_factor_methods", "passkey"), ("security.two_factor_required", "everyone")] {
        let r = t.put_setting(&owner, &format!("/api/admin/settings/{key}"), json!(value)).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    }
    let login = json!({ "email": "vera@example.de", "password": PASSWORD });
    // By its name: passkeys only, as the server says.
    let r = t.post("/api/auth/login", login.clone(), &Browser::default()).await;
    assert_eq!(r.body["secondFactor"]["allowed"], json!({ "passkey": true, "totp": false }), "{}", r.body);
    // By an IP address, where browsers refuse passkeys: the app instead, so the setup can finish.
    let (ip, ip_origin) = ("10.0.0.5:3000", "http://10.0.0.5:3000");
    let r = t.send_on(ip, ip_origin, Method::POST, "/api/auth/login", Some(login), &Browser::default()).await;
    assert_eq!(r.body["secondFactor"]["allowed"], json!({ "passkey": false, "totp": true }), "{}", r.body);
    let pending = Browser { session: None, pending: r.cookie("kalzit_pending") };
    let r =
        t.send_on(ip, ip_origin, Method::POST, "/api/auth/second-factor/setup/totp", Some(json!({})), &pending).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let secret = totp::decode_secret(&r.body["secret"].as_str().unwrap().replace(' ', "")).unwrap();
    let body = json!({ "method": "totp", "code": t.code(&secret) });
    let r = t.send_on(ip, ip_origin, Method::POST, "/api/auth/second-factor/setup", Some(body), &pending).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    t.finish().await;
}

async fn check_the_rule_changes_only_with_a_fresh_confirmation(t: TestApp) {
    let (owner, org) = t.setup().await;
    let (secret, _) = t.enroll_totp(&owner).await;
    t.clock.advance_ms(6 * 60_000);
    for path in [
        "/api/admin/settings/security.two_factor_required".to_string(),
        "/api/admin/settings/security.two_factor_methods".to_string(),
        format!("/api/orgs/{org}/settings/security.two_factor_required"),
    ] {
        let value = if path.ends_with("methods") { "totp" } else { "admins" };
        let r = t.put_setting(&owner, &path, json!(value)).await;
        assert_eq!(r.code(), "confirmation_required", "{path}: {}", r.body);
    }
    let batch = json!({ "changes": [{ "key": "security.two_factor_required", "reset": true, "version": 0 }] });
    assert_eq!(t.post("/api/admin/settings/batch", batch, &owner).await.code(), "confirmation_required");
    // Other settings need none.
    let r = t.put_setting(&owner, "/api/admin/settings/audit.retention_days", json!(30)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    let r = t.post("/api/me/security/confirm", json!({ "method": "totp", "code": t.code(&secret) }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.put_setting(&owner, "/api/admin/settings/security.two_factor_required", json!("admins")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let actions = t.audit_actions().await;
    assert!(actions.contains(&"user.second_factor_confirmed".to_string()), "{actions:?}");
    t.finish().await;
}
/// An account of `email` with the test password, added to `org` directly by `owner` (joined
/// `direct`); answers its id.
async fn direct_member(t: &TestApp, owner: &Browser, org: &str, email: &str) -> String {
    let r = t.post("/api/admin/users", json!({ "name": email, "email": email, "password": PASSWORD }), owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let r = t.post(&format!("/api/orgs/{org}/members"), json!({ "email": email, "role": "viewer" }), owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    r.body["userId"].as_str().unwrap().to_string()
}

/// An organization's sign-in rules apply to every member on entering it (docs/api/access.md,
/// "Organization sign-in rules"), whether they joined before 0.5.1 (`legacy`) or were added
/// directly: their other organizations, their account and leaving stay open.
async fn check_organization_rules_apply_to_every_member_on_entering_it(t: TestApp) {
    let (owner, org) = t.setup().await;
    let owner_id = member_id(&t, "joerg@example.de").await;
    let (secret, _) = t.enroll_totp(&owner).await;
    let r = t.post("/api/me/security/confirm", json!({ "method": "totp", "code": t.code(&secret) }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.post("/api/admin/orgs", json!({ "name": "Zweite GmbH", "ownerUserId": owner_id }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let other = r.body["id"].as_str().unwrap().to_string();
    let legacy_id = direct_member(&t, &owner, &org, "lea@example.de").await;
    let direct_id = direct_member(&t, &owner, &org, "dirk@example.de").await;
    // Lea's membership is from before 0.5.1; both are in the second organization too.
    sqlx::query("UPDATE org_members SET joined_by = 'legacy' WHERE org_id = $1 AND user_id = $2")
        .bind(&org)
        .bind(&legacy_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    for id in [&legacy_id, &direct_id] {
        sqlx::query(
            "INSERT INTO org_members (org_id, user_id, role, created_at, joined_by) VALUES ($1, $2, 'viewer', 0, 'legacy')",
        )
        .bind(&other)
        .bind(id)
        .execute(&t.state.db)
        .await
        .unwrap();
    }
    let r = t
        .put_setting(&owner, &format!("/api/orgs/{org}/settings/security.two_factor_required"), json!("everyone"))
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    // Neither consented, so the sign-in itself asks for nothing; the organization refuses them.
    let (lea, r) = t.password("lea@example.de").await;
    assert!(r.body["id"].is_string() && lea.session.is_some(), "{}", r.body);
    let (dirk, _) = t.password("dirk@example.de").await;
    for who in [&lea, &dirk] {
        let r = t.get(&format!("/api/orgs/{org}"), who).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
        assert_eq!((r.code(), r.reason()), ("org_second_factor_required", "second_factor.org_required"));
        assert_eq!(r.body["error"]["params"]["orgId"], json!(org));
        // The other organization, the account and its security stay open.
        assert_eq!(t.get(&format!("/api/orgs/{other}"), who).await.status, StatusCode::OK);
        assert_eq!(t.get("/api/me", who).await.status, StatusCode::OK);
        assert_eq!(t.get("/api/me/security", who).await.status, StatusCode::OK);
    }
    // The owner has a second factor and gets in; the lists count both as missing one.
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &owner).await.status, StatusCode::OK);
    let r = t.get(&format!("/api/orgs/{org}/members"), &owner).await;
    for email in ["lea@example.de", "dirk@example.de"] {
        let m = r.body["items"].as_array().unwrap().iter().find(|m| m["email"] == email).unwrap();
        assert_eq!(m["secondFactor"]["required"], json!(true), "{email}");
    }
    let overview = t.get("/api/admin/security/two-factor", &owner).await;
    let row = overview.body["orgs"].as_array().unwrap().iter().find(|o| o["id"] == json!(org)).unwrap().clone();
    assert_eq!(row["missing"], 2, "{}", overview.body);

    // Dirk leaves; Lea sets up a second factor and is let in.
    let r = t.send(Method::DELETE, &format!("/api/me/orgs/{org}"), None, &dirk).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &dirk).await.status, StatusCode::NOT_FOUND);
    t.enroll_totp(&lea).await;
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &lea).await.status, StatusCode::OK);

    // Password sign-in off in the second organization: sessions signed in with a password are
    // refused there, however the members joined; the first organization stays open to Lea.
    // (Stored directly: the API takes "off" only from a session signed in through a provider.)
    store_org_setting(&t, &other, "signin.local_password", json!("off")).await;
    for who in [&lea, &dirk] {
        let r = t.get(&format!("/api/orgs/{other}/members"), who).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
        assert_eq!((r.code(), r.reason()), ("org_provider_sign_in_required", "sso.org_password_off"));
    }
    // The owner is a server admin whose session confirmed a second factor: server-admin reach
    // gets in, and the organization's rules do not apply on top (docs/api/access.md, "Server
    // admins in every organization").
    assert_eq!(t.get(&format!("/api/orgs/{other}/members"), &owner).await.status, StatusCode::OK);
    let r = t.get(&format!("/api/orgs/{other}"), &owner).await;
    assert_eq!(
        (r.status, &r.body["via"], &r.body["member"]),
        (StatusCode::OK, &json!("serverAdmin"), &json!(true)),
        "{}",
        r.body
    );
    // Without the flag the owner is a member like the others, and the rules refuse the session.
    sqlx::query("UPDATE users SET is_server_admin = 0 WHERE id = $1")
        .bind(&owner_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.get(&format!("/api/orgs/{other}/members"), &owner).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    assert_eq!((r.code(), r.reason()), ("org_provider_sign_in_required", "sso.org_password_off"));
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &lea).await.status, StatusCode::OK);
    let r = t.send(Method::DELETE, &format!("/api/me/orgs/{other}"), None, &lea).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    t.finish().await;
}

/// Sets an organization setting the way an admin signed in through a provider would, past the
/// checks that refuse a password session (the rules apply from the next request on).
async fn store_org_setting(t: &TestApp, org: &str, key: &str, value: Value) {
    sqlx::query(
        "INSERT INTO org_settings (org_id, key, value, version, updated_by, updated_at) VALUES ($1, $2, $3, 1, NULL, 0)          ON CONFLICT (org_id, key) DO UPDATE SET value = excluded.value, version = org_settings.version + 1",
    )
    .bind(org)
    .bind(key)
    .bind(value.to_string())
    .execute(&t.state.db)
    .await
    .unwrap();
    kalzit::settings::cache(&t.state).invalidate(Some(org));
}

/// How the session of `who` was signed in, as the sign-in records it (`sessions.sign_in_method`).
async fn set_session_method(t: &TestApp, who: &Browser, method: &str) {
    let token = who.session.as_deref().unwrap().split_once('=').unwrap().1;
    sqlx::query("UPDATE sessions SET sign_in_method = $1 WHERE token_hash = $2")
        .bind(method)
        .bind(kalzit::auth::session::hash_token(token))
        .execute(&t.state.db)
        .await
        .unwrap();
}

/// An organization's rules never lock out the admin who saves them or everyone at once; the
/// break-glass admin passes a password "off"; a server admin puts the rules back when they shut
/// everyone out (docs/api/access.md, "Organization sign-in rules").
async fn check_organization_rules_never_lock_everyone_out(t: TestApp) {
    let (owner, org) = t.setup().await;
    let path = |key: &str| format!("/api/orgs/{org}/settings/{key}");

    // The owner has no second factor: a rule that would refuse them is not saved.
    let r = t.put_setting(&owner, &path("security.two_factor_required"), json!("admins")).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "second_factor.setup_first"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["setupPath"], "/settings/account-security");
    let batch = json!({ "changes": [{ "key": "security.two_factor_required", "value": "everyone", "version": 0 }] });
    let r = t.post(&format!("/api/orgs/{org}/settings/batch"), batch, &owner).await;
    assert_eq!(r.reason(), "second_factor.setup_first", "{}", r.body);

    // Password sign-in off: not without a provider that leads into the organization, and not from
    // a session signed in with a password, a passkey alone or as the break-glass admin.
    let r = t.put_setting(&owner, &path("signin.local_password"), json!("off")).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "sso.org_local_off_blocked"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["check"], "providerReady");
    sqlx::query(
        "INSERT INTO sso_providers (id, slug, kind, name, position, enabled, config, created_at, updated_at)          VALUES ('p-1', 'firma', 'oidc', 'Firma', 1, 1, '{}', 0, 0)",
    )
    .execute(&t.state.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO sso_group_mappings (id, provider_id, group_name, org_id, role, idp_decides, created_at, updated_at)          VALUES ('m-1', 'p-1', 'alle', $1, 'viewer', 0, 0, 0)",
    )
    .bind(&org)
    .execute(&t.state.db)
    .await
    .unwrap();
    for method in ["password", "passkey", "break_glass"] {
        set_session_method(&t, &owner, method).await;
        let r = t.put_setting(&owner, &path("signin.local_password"), json!("off")).await;
        assert_eq!(r.reason(), "sso.org_local_off_blocked", "{method}: {}", r.body);
        assert_eq!(r.body["error"]["params"]["check"], "selfViaProvider", "{method}");
    }
    set_session_method(&t, &owner, "provider").await;
    let r = t.put_setting(&owner, &path("signin.local_password"), json!("off")).await;
    assert_eq!(r.status, StatusCode::OK, "signed in through the provider: {}", r.body);

    // The break-glass admin's session passes the organization's "off"; a password session not.
    set_session_method(&t, &owner, "break_glass").await;
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &owner).await.status, StatusCode::OK);
    set_session_method(&t, &owner, "password").await;
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &owner).await.code(), "org_provider_sign_in_required");

    // Everyone is shut out now (and a second factor rule on top): a server admin puts the rules
    // back, with their own second factor confirmed.
    store_org_setting(&t, &org, "security.two_factor_required", json!("everyone")).await;
    let reset = format!("/api/admin/orgs/{org}/sign-in-rules");
    let both = json!({ "localPassword": "inherit", "twoFactorRequired": "inherit" });
    let r = t.send(Method::PATCH, &reset, Some(both.clone()), &owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "second_factor.admin_needs_factor"), "{}", r.body);
    let (secret, _) = t.enroll_totp(&owner).await;
    t.clock.advance_ms(6 * 60_000);
    let r = t.send(Method::PATCH, &reset, Some(both.clone()), &owner).await;
    assert_eq!(r.code(), "confirmation_required", "{}", r.body);
    let r = t.send(Method::PATCH, &reset, Some(json!({ "localPassword": "off" })), &owner).await;
    assert_eq!(r.code(), "validation", "{}", r.body);
    let r = t.post("/api/me/security/confirm", json!({ "method": "totp", "code": t.code(&secret) }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.send(Method::PATCH, &reset, Some(both.clone()), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body, json!({ "localPassword": "inherit", "twoFactorRequired": "inherit" }));
    assert!(t.audit_actions().await.contains(&"org.sign_in_rules_reset".to_string()));
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &owner).await.status, StatusCode::OK);
    let unknown = "/api/admin/orgs/00000000-0000-0000-0000-000000000000/sign-in-rules";
    assert_eq!(t.send(Method::PATCH, unknown, Some(both), &owner).await.status, StatusCode::NOT_FOUND);
    t.finish().await;
}

// ---------------------------------------------------------------------------------------------
// A software authenticator: one P-256 key, "none" attestation, user present and (unless told
// otherwise) verified; with a user handle it answers like a discoverable passkey.

mod authenticator {
    use data_encoding::BASE64URL_NOPAD as B64;
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::{DerSignature, SigningKey};
    use serde_json::{Value, json};
    use sha2::{Digest, Sha256};

    pub struct Authenticator {
        key: SigningKey,
        pub credential_id: Vec<u8>,
        pub counter: u32,
        /// The account's id the passkey keeps (discoverable), sent back with every assertion.
        pub user_handle: Option<Vec<u8>>,
        /// Whether the person is verified on the device (PIN, fingerprint).
        pub verified: bool,
    }

    /// The parts of CBOR this needs: unsigned and negative integers, byte and text strings, maps.
    fn head(major: u8, len: u64, out: &mut Vec<u8>) {
        let m = major << 5;
        match len {
            0..=23 => out.push(m | len as u8),
            24..=0xff => out.extend([m | 24, len as u8]),
            0x100..=0xffff => {
                out.push(m | 25);
                out.extend((len as u16).to_be_bytes());
            }
            _ => {
                out.push(m | 26);
                out.extend((len as u32).to_be_bytes());
            }
        }
    }

    fn int(v: i64, out: &mut Vec<u8>) {
        if v >= 0 { head(0, v as u64, out) } else { head(1, (-1 - v) as u64, out) }
    }

    fn bytes(b: &[u8], out: &mut Vec<u8>) {
        head(2, b.len() as u64, out);
        out.extend(b);
    }

    fn text(s: &str, out: &mut Vec<u8>) {
        head(3, s.len() as u64, out);
        out.extend(s.as_bytes());
    }

    impl Authenticator {
        pub fn new() -> Self {
            let key = loop {
                if let Ok(key) = SigningKey::from_slice(&rand::random::<[u8; 32]>()) {
                    break key;
                }
            };
            Self {
                key,
                credential_id: rand::random::<[u8; 16]>().to_vec(),
                counter: 0,
                user_handle: None,
                verified: true,
            }
        }

        fn cose_key(&self) -> Vec<u8> {
            let point = self.key.verifying_key().to_sec1_point(false);
            let mut out = Vec::new();
            head(5, 5, &mut out);
            int(1, &mut out);
            int(2, &mut out); // kty: EC2
            int(3, &mut out);
            int(-7, &mut out); // alg: ES256
            int(-1, &mut out);
            int(1, &mut out); // crv: P-256
            int(-2, &mut out);
            bytes(point.x().unwrap(), &mut out);
            int(-3, &mut out);
            bytes(point.y().unwrap(), &mut out);
            out
        }

        fn auth_data(&self, rp_id: &str, attested: bool) -> Vec<u8> {
            let mut out = Sha256::digest(rp_id.as_bytes()).to_vec();
            // User present and verified; attested credential data on registration.
            out.push(0x01 | if self.verified { 0x04 } else { 0 } | if attested { 0x40 } else { 0 });
            out.extend(self.counter.to_be_bytes());
            if attested {
                out.extend([0u8; 16]);
                out.extend((self.credential_id.len() as u16).to_be_bytes());
                out.extend(&self.credential_id);
                out.extend(self.cose_key());
            }
            out
        }

        fn client_data(kind: &str, challenge: &str, origin: &str) -> Vec<u8> {
            json!({ "type": kind, "challenge": challenge, "origin": origin, "crossOrigin": false })
                .to_string()
                .into_bytes()
        }

        /// Keeps the account's id of a registration's `options` as the passkey's user handle.
        pub fn discoverable(&mut self, options: &Value) {
            let id = options["publicKey"]["user"]["id"].as_str().unwrap();
            self.user_handle = Some(B64.decode(id.as_bytes()).unwrap());
        }

        /// The answer of `navigator.credentials.create` to `options` (`{"publicKey": ...}`).
        pub fn register(&self, options: &Value, origin: &str) -> Value {
            let public_key = &options["publicKey"];
            let rp_id = public_key["rp"]["id"].as_str().unwrap();
            let client = Self::client_data("webauthn.create", public_key["challenge"].as_str().unwrap(), origin);
            let mut attestation = Vec::new();
            head(5, 3, &mut attestation);
            text("fmt", &mut attestation);
            text("none", &mut attestation);
            text("attStmt", &mut attestation);
            head(5, 0, &mut attestation);
            text("authData", &mut attestation);
            bytes(&self.auth_data(rp_id, true), &mut attestation);
            json!({
                "id": B64.encode(&self.credential_id),
                "rawId": B64.encode(&self.credential_id),
                "type": "public-key",
                "response": { "attestationObject": B64.encode(&attestation), "clientDataJSON": B64.encode(&client) },
                "extensions": {}
            })
        }

        /// The answer of `navigator.credentials.get` to `options`; the counter goes up first.
        pub fn assert(&mut self, options: &Value, origin: &str) -> Value {
            self.counter += 1;
            let public_key = &options["publicKey"];
            let rp_id = public_key["rpId"].as_str().unwrap();
            let client = Self::client_data("webauthn.get", public_key["challenge"].as_str().unwrap(), origin);
            let auth_data = self.auth_data(rp_id, false);
            let signed = [auth_data.as_slice(), Sha256::digest(&client).as_slice()].concat();
            let signature: DerSignature = self.key.sign(&signed);
            json!({
                "id": B64.encode(&self.credential_id),
                "rawId": B64.encode(&self.credential_id),
                "type": "public-key",
                "response": {
                    "authenticatorData": B64.encode(&auth_data),
                    "clientDataJSON": B64.encode(&client),
                    "signature": B64.encode(signature.as_bytes()),
                    "userHandle": self.user_handle.as_ref().map(|h| B64.encode(h))
                },
                "extensions": {}
            })
        }
    }
}

async fn check_passkeys_sign_in_and_a_cloned_authenticator_is_refused(t: TestApp) {
    use authenticator::Authenticator;
    let (owner, _) = t.setup().await;
    let mut key = Authenticator::new();
    t.confirm_password(&owner).await;
    let options = t.post("/api/me/security/passkeys/setup", json!({}), &owner).await;
    assert_eq!(options.status, StatusCode::OK, "{}", options.body);
    assert_eq!(options.body["publicKey"]["rp"]["id"], HOST);
    assert!(options.body["publicKey"].get("hints").is_none(), "no hint for hardware keys only");
    assert_eq!(options.body["publicKey"]["attestation"], "none");
    let answer = key.register(&options.body, ORIGIN);
    let r = t.post("/api/me/security/passkeys", json!({ "name": "Laptop Büro", "credential": answer }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["recoveryCodes"].as_array().unwrap().len(), 10);
    let passkey_id = r.body["passkey"]["id"].as_str().unwrap().to_string();
    // A second one needs a fresh confirmation first.
    let r = t.post("/api/me/security/passkeys/setup", json!({}), &owner).await;
    assert_eq!(r.code(), "confirmation_required");

    let (pending, r) = t.password("joerg@example.de").await;
    assert_eq!(r.body["secondFactor"]["methods"][0], "passkey");
    let options = t.post("/api/auth/second-factor/passkey", json!({}), &pending).await;
    assert_eq!(options.status, StatusCode::OK, "{}", options.body);
    // An answer for another origin is refused.
    let foreign = key.assert(&options.body, "http://evil.test");
    let (_, r) = second_step(&t, &pending, json!({ "method": "passkey", "credential": foreign })).await;
    assert_eq!(r.code(), "invalid_code", "{}", r.body);
    let options = t.post("/api/auth/second-factor/passkey", json!({}), &pending).await;
    let answer = key.assert(&options.body, ORIGIN);
    let (browser, r) = second_step(&t, &pending, json!({ "method": "passkey", "credential": answer })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // The same authenticator again is refused (the browser excludes it; the server too).
    let options = t.post("/api/me/security/passkeys/setup", json!({}), &browser).await;
    let r = t
        .post("/api/me/security/passkeys", json!({ "credential": key.register(&options.body, ORIGIN) }), &browser)
        .await;
    assert_eq!(r.reason(), "second_factor.passkey_refused", "{}", r.body);
    assert_eq!(t.get("/api/me/security", &browser).await.body["passkeys"].as_array().unwrap().len(), 1);

    // A copy of the authenticator with an older counter: refused.
    let (pending, _) = t.password("joerg@example.de").await;
    let options = t.post("/api/auth/second-factor/passkey", json!({}), &pending).await;
    key.counter = 0;
    let answer = key.assert(&options.body, ORIGIN);
    let (_, r) = second_step(&t, &pending, json!({ "method": "passkey", "credential": answer })).await;
    assert_eq!(r.code(), "invalid_code", "{}", r.body);

    // Rename and remove, with a fresh confirmation by passkey.
    let r = t
        .send(
            Method::PATCH,
            &format!("/api/me/security/passkeys/{passkey_id}"),
            Some(json!({ "name": "Laptop" })),
            &browser,
        )
        .await;
    assert_eq!(r.body["name"], "Laptop");
    t.clock.advance_ms(6 * 60_000);
    let remove = format!("/api/me/security/passkeys/{passkey_id}");
    assert_eq!(t.send(Method::DELETE, &remove, None, &browser).await.code(), "confirmation_required");
    let options = t.post("/api/me/security/confirm/passkey", json!({}), &browser).await;
    key.counter = 10;
    let answer = key.assert(&options.body, ORIGIN);
    let r = t.post("/api/me/security/confirm", json!({ "method": "passkey", "credential": answer }), &browser).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.send(Method::DELETE, &remove, None, &browser).await.status, StatusCode::NO_CONTENT);
    // The last method gone: the recovery codes go with it, and the next sign-in has no second step.
    let status = t.get("/api/me/security", &browser).await;
    assert!(status.body["recoveryCodes"].is_null(), "{}", status.body);
    let (_, r) = t.password("joerg@example.de").await;
    assert!(r.body["id"].is_string());
    t.finish().await;
}

/// The `Set-Cookie` header of the answer for the cookie `name`, whole.
fn set_cookie_header(r: &Reply, name: &str) -> String {
    r.headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find(|v| v.starts_with(&format!("{name}=")))
        .unwrap_or_else(|| panic!("no cookie {name}"))
        .to_string()
}

/// Registers a discoverable passkey for the signed-in `who` (its first factor confirmed first
/// when `confirm`).
async fn enroll_passkey(t: &TestApp, who: &Browser, key: &mut authenticator::Authenticator, confirm: bool) {
    if confirm {
        t.confirm_password(who).await;
    }
    let options = t.post("/api/me/security/passkeys/setup", json!({}), who).await;
    assert_eq!(options.status, StatusCode::OK, "{}", options.body);
    key.discoverable(&options.body);
    let r =
        t.post("/api/me/security/passkeys", json!({ "credential": key.register(&options.body, ORIGIN) }), who).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
}

/// One sign-in with a passkey alone: the dialog, then the answer (`answer` makes it from the
/// options); answers the dialog's cookie and the reply.
async fn passkey_sign_in(
    t: &TestApp,
    key: &mut authenticator::Authenticator,
    origin: &str,
    forget_browser: bool,
) -> (Browser, Reply) {
    let options = t.post("/api/auth/passkey/options", json!({}), &Browser::default()).await;
    assert_eq!(options.status, StatusCode::OK, "{}", options.body);
    let dialog = Browser { session: options.cookie("kalzit_passkey"), pending: None };
    assert!(dialog.session.is_some(), "the dialog has a cookie of its own");
    let answer = key.assert(&options.body, origin);
    let r =
        t.post("/api/auth/passkey", json!({ "credential": answer, "forgetBrowser": forget_browser }), &dialog).await;
    (dialog, r)
}

/// The latest `auth.sign_in_failed` entry's summary.
async fn last_refusal(t: &TestApp) -> Value {
    let (summary,): (String,) = sqlx::query_as(
        "SELECT summary FROM audit_events WHERE action = 'auth.sign_in_failed' ORDER BY created_at DESC, id DESC",
    )
    .fetch_one(&t.state.db)
    .await
    .unwrap();
    serde_json::from_str(&summary).unwrap()
}

async fn check_a_passkey_alone_signs_in_as_both_factors(t: TestApp) {
    use authenticator::Authenticator;
    let (owner, org) = t.setup().await;
    // Without a passkey dialog started, the sign-in page offers it already: it depends on the
    // server, not on the account.
    let r = t.get("/api/auth/providers", &Browser::default()).await;
    assert_eq!(r.body["passkeySignIn"], true, "{}", r.body);
    let mut key = Authenticator::new();
    t.confirm_password(&owner).await;
    let setup = t.post("/api/me/security/passkeys/setup", json!({}), &owner).await;
    // New passkeys are asked to be discoverable, so they can sign in without a password later.
    assert_eq!(setup.body["publicKey"]["authenticatorSelection"]["residentKey"], "preferred", "{}", setup.body);
    // The credProtect level Chromium accepts next to a preferred user verification: a security key
    // names the passkey to a request without an account only after its PIN.
    let extensions = &setup.body["publicKey"]["extensions"];
    assert_eq!(
        (&extensions["credentialProtectionPolicy"], &extensions["enforceCredentialProtectionPolicy"]),
        (&json!("userVerificationOptionalWithCredentialIDList"), &json!(false)),
        "{}",
        setup.body
    );
    key.discoverable(&setup.body);
    let r =
        t.post("/api/me/security/passkeys", json!({ "credential": key.register(&setup.body, ORIGIN) }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);

    // The dialog names no account, needs the person verified and leaves the mediation to the page.
    let options = t.post("/api/auth/passkey/options", json!({}), &Browser::default()).await;
    assert_eq!(options.status, StatusCode::OK, "{}", options.body);
    assert!(options.body.get("mediation").is_none(), "{}", options.body);
    assert_eq!(options.body["publicKey"]["userVerification"], "required");
    assert_eq!(options.body["publicKey"]["rpId"], HOST);
    let allowed = &options.body["publicKey"]["allowCredentials"];
    assert!(allowed.is_null() || allowed == &json!([]), "{}", options.body);
    let cookie = set_cookie_header(&options, "kalzit_passkey");
    assert!(cookie.contains("HttpOnly") && cookie.contains("Max-Age=300"), "{cookie}");
    // An answer without the dialog's cookie answers nothing about the passkey.
    let answer = key.assert(&options.body, ORIGIN);
    let r = t.post("/api/auth/passkey", json!({ "credential": answer }), &Browser::default()).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNAUTHORIZED, "passkey_sign_in.expired"), "{}", r.body);

    // The passkey alone opens the session: no second step, the session counts as confirmed.
    let (dialog, r) = passkey_sign_in(&t, &mut key, ORIGIN, false).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["email"], "joerg@example.de");
    assert!(r.cookie("kalzit_pending").is_none() && r.body.get("secondFactor").is_none());
    assert!(r.cookie("kalzit_device").is_none(), "the device cookie belongs to a password");
    assert!(set_cookie_header(&r, "kalzit_session").contains("Max-Age="), "a normal session outlives the browser");
    assert!(set_cookie_header(&r, "kalzit_passkey").contains("Max-Age=0"), "the dialog's cookie goes");
    let signed_in = Browser { session: r.cookie("kalzit_session"), pending: None };
    assert_eq!(t.get("/api/me", &signed_in).await.status, StatusCode::OK);
    let r = t.post("/api/me/security/recovery-codes", json!({}), &signed_in).await;
    assert_eq!(r.status, StatusCode::OK, "a fresh confirmation: {}", r.body);
    let first = &t.get("/api/me/sign-ins", &signed_in).await.body["items"][0];
    assert_eq!(
        (&first["method"], &first["secondFactor"], &first["current"]),
        (&json!("passkey"), &json!("passkey"), &json!(true))
    );
    let (method,): (String,) = sqlx::query_as("SELECT sign_in_method FROM sessions WHERE token_hash = $1")
        .bind(kalzit::auth::session::hash_token(signed_in.session.as_deref().unwrap().split_once('=').unwrap().1))
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(method, "passkey");
    // The dialog is used up: the same answer again is refused.
    let replay = key.assert(&options.body, ORIGIN);
    let r = t.post("/api/auth/passkey", json!({ "credential": replay }), &dialog).await;
    assert_eq!(r.reason(), "passkey_sign_in.expired", "{}", r.body);

    // Refused: not verified on the device, another origin, a cloned authenticator. One answer for
    // all, and the reason only in the account's own entries.
    key.verified = false;
    let (_, r) = passkey_sign_in(&t, &mut key, ORIGIN, false).await;
    assert_eq!(
        (r.status, r.code(), r.reason()),
        (StatusCode::UNAUTHORIZED, "invalid_credentials", "passkey_sign_in.refused")
    );
    key.verified = true;
    let (_, r) = passkey_sign_in(&t, &mut key, "http://evil.test", false).await;
    assert_eq!(r.reason(), "passkey_sign_in.refused", "{}", r.body);
    let owner_id = member_id(&t, "joerg@example.de").await;
    let refusal = last_refusal(&t).await;
    assert_eq!(
        (&refusal["method"], &refusal["reason"], &refusal["userId"]),
        (&json!("passkey"), &json!("credentials"), &json!(owner_id))
    );
    let counter = key.counter;
    key.counter = 0;
    let (_, r) = passkey_sign_in(&t, &mut key, ORIGIN, false).await;
    assert_eq!(r.reason(), "passkey_sign_in.refused", "a cloned authenticator: {}", r.body);
    key.counter = counter + 1;
    // A passkey the server does not know names no account.
    let mut stranger = Authenticator::new();
    stranger.user_handle = key.user_handle.clone();
    let (_, r) = passkey_sign_in(&t, &mut stranger, ORIGIN, false).await;
    assert_eq!(r.reason(), "passkey_sign_in.refused", "{}", r.body);

    // A disabled account: refused alike, the reason recorded for the account.
    sqlx::query("UPDATE users SET disabled = 1 WHERE id = $1").bind(&owner_id).execute(&t.state.db).await.unwrap();
    let (_, r) = passkey_sign_in(&t, &mut key, ORIGIN, false).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNAUTHORIZED, "passkey_sign_in.refused"), "{}", r.body);
    assert_eq!(last_refusal(&t).await["reason"], "disabled");
    sqlx::query("UPDATE users SET disabled = 0 WHERE id = $1").bind(&owner_id).execute(&t.state.db).await.unwrap();

    // An account without a password of its own (made by an identity provider or a directory):
    // the passkey would pass the provider by, so it is refused, the reason recorded.
    let (hash,): (Option<String>,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1")
        .bind(&owner_id)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    sqlx::query("UPDATE users SET password_hash = NULL WHERE id = $1")
        .bind(&owner_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    let (_, r) = passkey_sign_in(&t, &mut key, ORIGIN, false).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNAUTHORIZED, "passkey_sign_in.refused"), "{}", r.body);
    assert_eq!(last_refusal(&t).await["reason"], "password_off");
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
        .bind(&hash)
        .bind(&owner_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    // A service account signs in only with its tokens: a passkey stored for one names no account.
    sqlx::query("UPDATE users SET service_account = 1 WHERE id = $1")
        .bind(&owner_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    let (_, r) = passkey_sign_in(&t, &mut key, ORIGIN, false).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNAUTHORIZED, "passkey_sign_in.refused"), "{}", r.body);
    assert!(last_refusal(&t).await.get("userId").is_none(), "no account is named");
    sqlx::query("UPDATE users SET service_account = 0 WHERE id = $1")
        .bind(&owner_id)
        .execute(&t.state.db)
        .await
        .unwrap();

    // A member while the server requires a second factor of everyone: the passkey is both, and
    // her organization lets the session in.
    let eda = t.member(&owner, &org, "eda@example.de", "viewer").await;
    let mut eda_key = Authenticator::new();
    enroll_passkey(&t, &eda, &mut eda_key, true).await;
    // The owner's session from the passkey counts as freshly confirmed for such changes.
    let r = t.put_setting(&signed_in, "/api/admin/settings/security.two_factor_required", json!("everyone")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let (_, r) = passkey_sign_in(&t, &mut eda_key, ORIGIN, false).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let eda = Browser { session: r.cookie("kalzit_session"), pending: None };
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &eda).await.status, StatusCode::OK);
    // Password sign-in off in her organization: the passkey takes the password's place and is
    // refused too, the reason recorded for her.
    sqlx::query(
        "INSERT INTO org_settings (org_id, key, value, version, updated_by, updated_at)          VALUES ($1, 'signin.local_password', '\"off\"', 1, NULL, 0)",
    )
    .bind(&org)
    .execute(&t.state.db)
    .await
    .unwrap();
    kalzit::settings::cache(&t.state).invalidate(Some(&org));
    let (_, r) = passkey_sign_in(&t, &mut eda_key, ORIGIN, false).await;
    assert_eq!(r.reason(), "passkey_sign_in.refused", "{}", r.body);
    assert_eq!(last_refusal(&t).await["reason"], "password_off");
    // A session signed in with a passkey counts as a password session at the organization's gate.
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &eda).await.code(), "org_provider_sign_in_required");

    // Passkeys turned off on the server: no dialog, and the sign-in page offers none.
    let r = t.put_setting(&signed_in, "/api/admin/settings/security.two_factor_methods", json!("totp")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.post("/api/auth/passkey/options", json!({}), &Browser::default()).await;
    assert_eq!((r.status, r.reason()), (StatusCode::FORBIDDEN, "passkey_sign_in.off"), "{}", r.body);
    assert_eq!(t.get("/api/auth/providers", &Browser::default()).await.body["passkeySignIn"], false);
    // Opened by an IP address, where browsers refuse passkeys: off as well.
    let all = json!({ "value": "all", "version": 1 });
    let r = t.send(Method::PATCH, "/api/admin/settings/security.two_factor_methods", Some(all), &signed_in).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t
        .send_on(
            "10.0.0.5",
            "http://10.0.0.5",
            Method::POST,
            "/api/auth/passkey/options",
            Some(json!({})),
            &Browser::default(),
        )
        .await;
    assert_eq!(r.reason(), "passkey_sign_in.off", "{}", r.body);

    let actions = t.audit_actions().await;
    assert!(actions.iter().filter(|a| *a == "auth.signed_in").count() >= 3);
    t.finish().await;
}

/// "Geteilter oder fremder Computer": the session cookie ends with the browser and the session
/// itself after at most 12 hours, with a password and with a passkey.
async fn check_a_shared_computer_gets_a_short_session(t: TestApp) {
    use authenticator::Authenticator;
    let (owner, _) = t.setup().await;
    let mut key = Authenticator::new();
    enroll_passkey(&t, &owner, &mut key, true).await;

    let body = json!({ "email": "joerg@example.de", "password": PASSWORD, "forgetBrowser": true });
    // The password, then the passkey as the second step: the box travels with the second step.
    let first = t.post("/api/auth/login", body, &Browser::default()).await;
    assert_eq!(first.status, StatusCode::OK, "{}", first.body);
    let pending = Browser { session: None, pending: first.cookie("kalzit_pending") };
    let options = t.post("/api/auth/second-factor/passkey", json!({}), &pending).await;
    let answer = key.assert(&options.body, ORIGIN);
    let (_, password) = second_step(&t, &pending, json!({ "method": "passkey", "credential": answer })).await;
    assert_eq!(password.status, StatusCode::OK, "{}", password.body);
    let (_, passkey) = passkey_sign_in(&t, &mut key, ORIGIN, true).await;
    assert_eq!(passkey.status, StatusCode::OK, "{}", passkey.body);
    // Without the box: a session of the configured lifetime.
    let (_, normal) = passkey_sign_in(&t, &mut key, ORIGIN, false).await;
    assert_eq!(normal.status, StatusCode::OK, "{}", normal.body);
    let lifetime = t.state.config.sessions.lifetime_hours as i64;
    assert!(lifetime > 12, "the default lifetime is longer than a shared computer's");

    let mut shared = Vec::new();
    for (r, short) in [(&password, true), (&passkey, true), (&normal, false)] {
        let cookie = set_cookie_header(r, "kalzit_session");
        assert_eq!(!cookie.contains("Max-Age") && !cookie.contains("Expires"), short, "{cookie}");
        assert!(cookie.contains("HttpOnly"), "{cookie}");
        let token = r.cookie("kalzit_session").unwrap();
        let (created, expires): (i64, i64) =
            sqlx::query_as("SELECT created_at, expires_at FROM sessions WHERE token_hash = $1")
                .bind(kalzit::auth::session::hash_token(token.split_once('=').unwrap().1))
                .fetch_one(&t.state.db)
                .await
                .unwrap();
        let hours = if short { 12 } else { lifetime };
        assert_eq!(expires - created, hours * 3_600_000);
        if short {
            assert!(r.cookie("kalzit_device").is_none(), "no known device on a shared computer");
            shared.push(Browser { session: Some(token), pending: None });
        }
    }
    // Twelve hours later the shared sessions are gone, even when used all along.
    for _ in 0..12 {
        t.clock.advance_ms(3_600_000);
        let browser = Browser { session: normal.cookie("kalzit_session"), pending: None };
        t.get("/api/me", &browser).await;
    }
    for browser in &shared {
        assert_eq!(t.get("/api/me", browser).await.status, StatusCode::UNAUTHORIZED);
    }
    let browser = Browser { session: normal.cookie("kalzit_session"), pending: None };
    assert_eq!(t.get("/api/me", &browser).await.status, StatusCode::OK);
    t.finish().await;
}

/// Starting dialogs and failing answers each have a budget per address.
async fn check_passkey_sign_ins_are_rate_limited(t: TestApp) {
    use authenticator::Authenticator;
    t.setup().await;
    let mut key = Authenticator::new();
    key.user_handle = Some(vec![0; 16]);
    // Two starts at once with one live dialog's cookie: the delete decides, so exactly one replaces
    // the dialog uncounted and the other is a new dialog, counted and kept as a row of its own.
    let first = t.post("/api/auth/passkey/options", json!({}), &Browser::default()).await;
    let dialog = Browser { session: first.cookie("kalzit_passkey"), pending: None };
    let (a, b) = tokio::join!(
        t.post("/api/auth/passkey/options", json!({}), &dialog),
        t.post("/api/auth/passkey/options", json!({}), &dialog)
    );
    assert_eq!((a.status, b.status), (StatusCode::OK, StatusCode::OK), "{} {}", a.body, b.body);
    let (rows,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM passkey_sign_ins").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(rows, 2, "one replaced the first dialog, one is new");
    // Counted so far: the first start and the one new dialog of the pair.
    let counted_before = 2;
    // Failing answers use up the address's budget of failed sign-ins, shared with passwords.
    let mut refused = 0;
    let limited = loop {
        let (_, r) = passkey_sign_in(&t, &mut key, ORIGIN, false).await;
        if r.status == StatusCode::TOO_MANY_REQUESTS {
            break r;
        }
        assert_eq!(r.reason(), "passkey_sign_in.refused", "{}", r.body);
        refused += 1;
        assert!(refused < 100, "the failures are never limited");
    };
    assert_eq!(limited.code(), "rate_limited");
    assert!(limited.headers.contains_key(header::RETRY_AFTER));
    let wrong = json!({ "email": "joerg@example.de", "password": "not the password" });
    let r = t.post("/api/auth/login", wrong, &Browser::default()).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "the password shares the budget: {}", r.body);
    // New dialogs: each keeps a row, so they have a budget of their own.
    let mut started = counted_before + refused + 1;
    let mut last = Browser::default();
    let busy = loop {
        let r = t.post("/api/auth/passkey/options", json!({}), &Browser::default()).await;
        if r.status == StatusCode::TOO_MANY_REQUESTS {
            break r;
        }
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        last = Browser { session: r.cookie("kalzit_passkey"), pending: None };
        started += 1;
        assert!(started < 1000, "the starts are never limited");
    };
    assert_eq!(started, kalzit::routes::passkey_sign_in::STARTS_PER_ADDRESS);
    assert_eq!(busy.reason(), "passkey_sign_in.busy", "{}", busy.body);
    // A browser renewing its own dialog (the suggestion in the address field) adds no row and is
    // not counted, also once the address's budget is used up.
    let (rows,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM passkey_sign_ins").fetch_one(&t.state.db).await.unwrap();
    for _ in 0..3 {
        let r = t.post("/api/auth/passkey/options", json!({}), &last).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        last = Browser { session: r.cookie("kalzit_passkey"), pending: None };
    }
    let (after,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM passkey_sign_ins").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(after, rows);
    // Unanswered dialogs end and are cleaned up with the sessions.
    t.clock.advance_ms(kalzit::routes::passkey_sign_in::CEREMONY_TTL_MS);
    kalzit::auth::session::delete_ended(&t.state.db, &t.state.config.sessions, t.clock.now_ms()).await.unwrap();
    let (left,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM passkey_sign_ins").fetch_one(&t.state.db).await.unwrap();
    assert_eq!(left, 0);
    t.finish().await;
}

async fn check_recent_sign_ins_are_listed_for_their_owner_and_server_admins(t: TestApp) {
    let (owner, org) = t.setup().await;
    // Setup signs the owner in; that session is the first sign-in on the list.
    let r = t.get("/api/me/sign-ins", &owner).await;
    let first = &r.body["items"][0];
    assert_eq!(
        (r.body["items"].as_array().unwrap().len(), &first["method"], &first["current"]),
        (1, &json!("password"), &json!(true)),
        "{}",
        r.body
    );
    let ana = t.member(&owner, &org, "ana@example.de", "viewer").await;
    let wrong = json!({ "email": "ana@example.de", "password": "not the password" });
    assert_eq!(t.post("/api/auth/login", wrong, &Browser::default()).await.status, StatusCode::UNAUTHORIZED);
    let (secret, _) = t.enroll_totp(&ana).await;
    let (pending, _) = t.password("ana@example.de").await;
    let bad = if t.code(&secret) == "000000" { "111111" } else { "000000" };
    second_step(&t, &pending, json!({ "method": "totp", "code": bad })).await;
    let (ana, r) = second_step(&t, &pending, json!({ "method": "totp", "code": t.code(&secret) })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    // Newest first: the sign-in of this session, the wrong code, the wrong password, the first one.
    let r = t.get("/api/me/sign-ins", &ana).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let items = r.body["items"].as_array().unwrap().clone();
    let summary: Vec<(&str, &str, &str, &str, bool)> = items
        .iter()
        .map(|i| {
            (
                i["result"].as_str().unwrap(),
                i["method"].as_str().unwrap_or(""),
                i["reason"].as_str().unwrap_or(""),
                i["secondFactor"].as_str().unwrap_or(""),
                i["current"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        summary,
        [
            ("success", "password", "", "totp", true),
            ("refused", "", "second_factor", "totp", false),
            ("refused", "password", "credentials", "", false),
            ("success", "password", "", "", false),
        ]
    );
    assert_eq!(items[0]["address"], "127.0.0.1");
    assert!(items[0]["userAgent"].as_str().unwrap().contains("Firefox/142.0"));
    assert!(items[2]["userAgent"].as_str().unwrap().contains("Firefox/142.0"), "a refused attempt names the browser");
    // Pages.
    let r = t.get("/api/me/sign-ins?limit=3", &ana).await;
    assert_eq!(r.body["items"].as_array().unwrap().len(), 3);
    let cursor = r.body["nextCursor"].as_str().unwrap().to_string();
    let r = t.get(&format!("/api/me/sign-ins?limit=3&cursor={cursor}"), &ana).await;
    assert_eq!(r.body["items"][0]["id"], items[3]["id"]);
    assert!(r.body["nextCursor"].is_null());

    // Everyone sees only their own: the owner's list does not have Ana's.
    let (owner_again, _) = t.password("joerg@example.de").await;
    let r = t.get("/api/me/sign-ins", &owner_again).await;
    let current: Vec<bool> =
        r.body["items"].as_array().unwrap().iter().map(|i| i["current"].as_bool().unwrap()).collect();
    assert_eq!(current, [true, false], "this sign-in and the one of setup: {}", r.body);
    // Server admins see a person's on the user page, never marked as their session; others not.
    let ana_id = member_id(&t, "ana@example.de").await;
    let owner_id = member_id(&t, "joerg@example.de").await;
    let r = t.get(&format!("/api/admin/users/{ana_id}/sign-ins"), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let listed = r.body["items"].as_array().unwrap();
    assert_eq!(listed.len(), 4);
    assert!(listed.iter().all(|i| i["current"] == false));
    let r = t.get(&format!("/api/admin/users/{owner_id}/sign-ins"), &ana).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    assert_eq!(t.get("/api/admin/users/nobody/sign-ins", &owner).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.get("/api/me/sign-ins", &Browser::default()).await.status, StatusCode::UNAUTHORIZED);
    // The half-signed-in state reaches no list.
    let (pending, _) = t.password("ana@example.de").await;
    assert_eq!(t.get("/api/me/sign-ins", &pending).await.status, StatusCode::UNAUTHORIZED);
    t.finish().await;
}

// ---------------------------------------------------------------------------------------------
// Each check on SQLite, and all of them on PostgreSQL when `KALZIT_TEST_POSTGRES_URL` is set.

#[tokio::test]
async fn totp_sign_in_and_the_half_signed_in_state_reaches_no_api() {
    check_totp_sign_in_and_the_half_signed_in_state_reaches_no_api(test_app().await).await;
}

#[tokio::test]
async fn recovery_codes_work_once_and_regenerating_needs_a_fresh_confirmation() {
    check_recovery_codes_work_once_and_regenerating_needs_a_fresh_confirmation(test_app().await).await;
}

#[tokio::test]
async fn five_wrong_codes_lock_the_second_step_for_fifteen_minutes() {
    check_five_wrong_codes_lock_the_second_step_for_fifteen_minutes(test_app().await).await;
}

#[tokio::test]
async fn parallel_guesses_cannot_pass_the_lockout() {
    check_parallel_guesses_cannot_pass_the_lockout(test_app().await).await;
}

#[tokio::test]
async fn a_required_second_factor_is_set_up_at_the_next_sign_in() {
    check_a_required_second_factor_is_set_up_at_the_next_sign_in(test_app().await).await;
}

#[tokio::test]
async fn organizations_can_only_be_stricter_than_the_server() {
    check_organizations_can_only_be_stricter_than_the_server(test_app().await).await;
}

#[tokio::test]
async fn an_admin_resets_a_second_factor_after_confirming_their_own() {
    check_an_admin_resets_a_second_factor_after_confirming_their_own(test_app().await).await;
}

#[tokio::test]
async fn a_new_password_needs_a_fresh_confirmation_with_a_second_factor() {
    check_a_new_password_needs_a_fresh_confirmation_with_a_second_factor(test_app().await).await;
}

#[tokio::test]
async fn passkeys_sign_in_and_a_cloned_authenticator_is_refused() {
    check_passkeys_sign_in_and_a_cloned_authenticator_is_refused(test_app().await).await;
}

#[tokio::test]
async fn the_last_method_cannot_go_in_a_race() {
    check_the_last_method_cannot_go_in_a_race(test_app().await).await;
}

#[tokio::test]
async fn a_forced_setup_never_replaces_a_factor_set_up_meanwhile() {
    check_a_forced_setup_never_replaces_a_factor_set_up_meanwhile(test_app().await).await;
}

#[tokio::test]
async fn passkeys_need_a_host_name_and_the_app_is_offered_instead() {
    check_passkeys_need_a_host_name_and_the_app_is_offered_instead(test_app().await).await;
}

#[tokio::test]
async fn the_rule_changes_only_with_a_fresh_confirmation() {
    check_the_rule_changes_only_with_a_fresh_confirmation(test_app().await).await;
}

#[tokio::test]
async fn a_passkey_alone_signs_in_as_both_factors() {
    check_a_passkey_alone_signs_in_as_both_factors(test_app().await).await;
}

#[tokio::test]
async fn a_shared_computer_gets_a_short_session() {
    check_a_shared_computer_gets_a_short_session(test_app().await).await;
}

#[tokio::test]
async fn passkey_sign_ins_are_rate_limited() {
    check_passkey_sign_ins_are_rate_limited(test_app().await).await;
}

#[tokio::test]
async fn recent_sign_ins_are_listed_for_their_owner_and_server_admins() {
    check_recent_sign_ins_are_listed_for_their_owner_and_server_admins(test_app().await).await;
}

#[tokio::test]
async fn organization_rules_apply_to_every_member_on_entering_it() {
    check_organization_rules_apply_to_every_member_on_entering_it(test_app().await).await;
}

#[tokio::test]
async fn organization_rules_never_lock_everyone_out() {
    check_organization_rules_never_lock_everyone_out(test_app().await).await;
}

/// How the session of `who` was signed in and what it proved, as the sign-in records it.
async fn set_session_proof(t: &TestApp, who: &Browser, factor: Option<&str>, provider: Option<&str>) {
    let token = who.session.as_deref().unwrap().split_once('=').unwrap().1;
    sqlx::query(
        "UPDATE sessions SET sign_in_second_factor = $1, sign_in_provider_id = $2, second_factor_at = NULL \
         WHERE token_hash = $3",
    )
    .bind(factor)
    .bind(provider)
    .bind(kalzit::auth::session::hash_token(token))
    .execute(&t.state.db)
    .await
    .unwrap();
}

/// A provider row for the tests of the gate; `trusted` is its `trustProviderMfa`.
async fn insert_provider(t: &TestApp, trusted: bool) {
    sqlx::query(
        "INSERT INTO sso_providers (id, slug, kind, name, position, enabled, config, create_accounts, \
         trust_provider_mfa, version, created_at, updated_at) VALUES ('idp', 'idp', 'oidc', 'IdP', 0, 1, '{}', 0, $1, 1, 0, 0)",
    )
    .bind(i64::from(trusted))
    .execute(&t.state.db)
    .await
    .unwrap();
}

/// A stolen session with only the password never gets a second factor of its own, and an
/// organization that requires one lets in only sessions that proved one (docs/api/access.md,
/// "Organization sign-in rules"): the sign-in, a confirmation or the setup in this very session.
async fn check_a_stolen_password_session_never_passes_a_required_second_factor(t: TestApp) {
    let (owner, org) = t.setup().await;
    direct_member(&t, &owner, &org, "vera@example.de").await;
    store_org_setting(&t, &org, "security.two_factor_required", json!("everyone")).await;
    // Vera's own session, and a copy of her session cookie an attacker took.
    let (own, _) = t.password("vera@example.de").await;
    let (stolen, _) = t.password("vera@example.de").await;
    for who in [&own, &stolen] {
        let r = t.get(&format!("/api/orgs/{org}"), who).await;
        assert_eq!(r.code(), "org_second_factor_required", "{}", r.body);
    }

    // The stolen session cannot plant a factor: the first one needs the password, fresh.
    for path in ["/api/me/security/totp/setup", "/api/me/security/passkeys/setup"] {
        let r = t.post(path, json!({}), &stolen).await;
        assert_eq!(
            (r.status, r.code(), r.reason()),
            (StatusCode::FORBIDDEN, "confirmation_required", "second_factor.confirm_password"),
            "{path}: {}",
            r.body
        );
    }
    let r = t.post("/api/me/security/totp", json!({ "code": "123456" }), &stolen).await;
    assert_eq!(r.reason(), "second_factor.confirm_password", "{}", r.body);
    let r = t.post("/api/me/security/confirm/password", json!({ "password": "geraten" }), &stolen).await;
    assert_eq!(
        (r.status, r.body["error"]["field"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("password")),
        "{}",
        r.body
    );
    let r = t.get("/api/me/security", &stolen).await;
    assert_eq!(r.body["passwordConfirmedUntil"], Value::Null, "{}", r.body);

    // Vera sets one up in her own session, which passes from now on; every other session of the
    // account ends, the stolen one with them.
    let (secret, codes) = t.enroll_totp(&own).await;
    assert_eq!(codes.len(), 10);
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &own).await.status, StatusCode::OK);
    assert_eq!(t.get("/api/me", &stolen).await.status, StatusCode::UNAUTHORIZED);
    let enrolled: Vec<(String,)> = sqlx::query_as(
        "SELECT summary FROM audit_events WHERE action = 'user.second_factor_enrolled' ORDER BY created_at DESC",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    assert_eq!(serde_json::from_str::<Value>(&enrolled[0].0).unwrap()["sessionsEnded"], json!(1));

    // A password session that never proved the factor (as one from before 0.5.3 can be) stays
    // out, also now that the account has one, until it confirms the factor.
    set_session_proof(&t, &own, None, None).await;
    let r = t.get(&format!("/api/orgs/{org}"), &own).await;
    assert_eq!(r.code(), "org_second_factor_required", "{}", r.body);
    let r = t.post("/api/me/security/confirm", json!({ "method": "totp", "code": t.code(&secret) }), &own).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &own).await.status, StatusCode::OK);
    // A new sign-in asks for the factor and passes with it.
    t.next_step();
    let (pending, _) = t.password("vera@example.de").await;
    let (signed_in, r) = second_step(&t, &pending, json!({ "method": "totp", "code": t.code(&secret) })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(t.get(&format!("/api/orgs/{org}"), &signed_in).await.status, StatusCode::OK);
    t.finish().await;
}

/// An account without a password (it signs in through a provider or a directory) sets up its
/// first second factor only in a session signed in within the last minutes: a stolen session that
/// is older cannot plant one.
async fn check_a_passwordless_account_enrolls_only_right_after_a_sign_in(t: TestApp) {
    let (owner, org) = t.setup().await;
    let sina_id = direct_member(&t, &owner, &org, "sina@example.de").await;
    let (stolen, _) = t.password("sina@example.de").await;
    let (own, _) = t.password("sina@example.de").await;
    // From here on the account signs in only through its provider.
    sqlx::query("UPDATE users SET password_hash = NULL WHERE id = $1")
        .bind(&sina_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    t.clock.advance_ms(kalzit::auth::second_factor::CONFIRMATION_TTL_MS + 1_000);
    for path in ["/api/me/security/totp/setup", "/api/me/security/passkeys/setup"] {
        let r = t.post(path, json!({}), &stolen).await;
        assert_eq!(
            (r.status, r.code(), r.reason()),
            (StatusCode::FORBIDDEN, "confirmation_required", "second_factor.sign_in_again"),
            "{path}: {}",
            r.body
        );
    }
    let r = t.get("/api/me/security", &stolen).await;
    assert_eq!((r.body["hasPassword"].clone(), r.body["freshSignInUntil"].clone()), (json!(false), Value::Null));
    // As if Sina had just signed in again through the provider.
    let token = own.session.as_deref().unwrap().split_once('=').unwrap().1;
    sqlx::query("UPDATE sessions SET created_at = $1 WHERE token_hash = $2")
        .bind(t.clock.now_ms())
        .bind(kalzit::auth::session::hash_token(token))
        .execute(&t.state.db)
        .await
        .unwrap();
    let r = t.get("/api/me/security", &own).await;
    assert!(r.body["freshSignInUntil"].is_number(), "{}", r.body);
    let (_, codes) = t.enroll_totp(&own).await;
    assert_eq!(codes.len(), 10);
    assert_eq!(t.get("/api/me", &stolen).await.status, StatusCode::UNAUTHORIZED, "the older session ended");
    t.finish().await;
}

#[tokio::test]
async fn a_passwordless_account_enrolls_only_right_after_a_sign_in() {
    check_a_passwordless_account_enrolls_only_right_after_a_sign_in(test_app().await).await;
}

/// A provider's word for a second factor counts only while that provider is enabled and Kalzit
/// still takes its word for one.
async fn check_a_providers_second_factor_counts_while_it_is_trusted(t: TestApp) {
    let (owner, org) = t.setup().await;
    direct_member(&t, &owner, &org, "vera@example.de").await;
    store_org_setting(&t, &org, "security.two_factor_required", json!("everyone")).await;
    insert_provider(&t, true).await;
    let (vera, _) = t.password("vera@example.de").await;
    set_session_method(&t, &vera, "provider").await;
    set_session_proof(&t, &vera, Some("provider"), Some("idp")).await;
    let org_path = format!("/api/orgs/{org}");
    assert_eq!(t.get(&org_path, &vera).await.status, StatusCode::OK);
    // The switch turned off: the session's earlier word counts no more.
    sqlx::query("UPDATE sso_providers SET trust_provider_mfa = 0").execute(&t.state.db).await.unwrap();
    assert_eq!(t.get(&org_path, &vera).await.code(), "org_second_factor_required");
    // Trusted again, but the provider paused.
    sqlx::query("UPDATE sso_providers SET trust_provider_mfa = 1, enabled = 0").execute(&t.state.db).await.unwrap();
    assert_eq!(t.get(&org_path, &vera).await.code(), "org_second_factor_required");
    sqlx::query("UPDATE sso_providers SET enabled = 1").execute(&t.state.db).await.unwrap();
    assert_eq!(t.get(&org_path, &vera).await.status, StatusCode::OK);
    // A session from before 0.5.3 names no provider: its word counts for nothing.
    set_session_proof(&t, &vera, Some("provider"), None).await;
    assert_eq!(t.get(&org_path, &vera).await.code(), "org_second_factor_required");
    t.finish().await;
}

/// Before an organization turns password sign-in off, its admins see who of its owners and
/// administrators has no other way in (docs/api/access.md, "Organization sign-in rules").
async fn check_the_owners_without_a_provider_sign_in_are_listed(t: TestApp) {
    let (owner, org) = t.setup().await;
    let owner_id = member_id(&t, "joerg@example.de").await;
    let ada = t.member(&owner, &org, "ada@example.de", "admin").await;
    t.member(&owner, &org, "vera@example.de", "editor").await;
    let path = format!("/api/orgs/{org}/sign-in/password-only");
    let emails = |r: &Reply| -> Vec<String> {
        r.body["people"].as_array().unwrap().iter().map(|p| p["email"].as_str().unwrap().to_string()).collect()
    };
    let r = t.get(&path, &ada).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(emails(&r), ["ada@example.de", "joerg@example.de"], "editors are not listed: {}", r.body);
    assert_eq!(r.body["count"], 2, "{}", r.body);
    // The owner signs in through a provider whose rule for people without a group leads here.
    insert_provider(&t, false).await;
    sqlx::query(
        "INSERT INTO sso_identities (provider_id, subject, issuer, user_id, created_at, last_sign_in_at, confirmed) \
         VALUES ('idp', 'sub-joerg', 'https://idp.example', $1, 0, 0, 1)",
    )
    .bind(&owner_id)
    .execute(&t.state.db)
    .await
    .unwrap();
    let unmapped = json!({ "rule": "default", "defaultOrgId": org, "defaultRole": "viewer" });
    let r = t.send(Method::PUT, "/api/admin/sign-in/unmapped", Some(unmapped), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.get(&path, &ada).await;
    assert_eq!(emails(&r), ["ada@example.de"], "{}", r.body);
    // Only who may change the organization's settings reads it, not an editor.
    let (editor, _) = t.password("vera@example.de").await;
    assert_eq!(t.get(&path, &editor).await.status, StatusCode::FORBIDDEN);
    // Who may change the settings but not read the members learns how many, not who.
    let role = t
        .post(
            &format!("/api/orgs/{org}/roles"),
            json!({ "name": "Einstellungen", "permissions": ["settings:write"] }),
            &owner,
        )
        .await;
    assert_eq!(role.status, StatusCode::CREATED, "{}", role.body);
    let r = t
        .send(
            Method::PATCH,
            &format!("/api/orgs/{org}/members/{}", member_id(&t, "vera@example.de").await),
            Some(json!({ "role": role.body["id"] })),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = t.get(&path, &editor).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // Ada and Vera herself, whose role now holds `settings:write`.
    assert_eq!((r.body["count"].as_i64(), &r.body["people"]), (Some(2), &Value::Null), "{}", r.body);
    t.finish().await;
}

#[tokio::test]
async fn a_stolen_password_session_never_passes_a_required_second_factor() {
    check_a_stolen_password_session_never_passes_a_required_second_factor(test_app().await).await;
}

#[tokio::test]
async fn a_providers_second_factor_counts_while_it_is_trusted() {
    check_a_providers_second_factor_counts_while_it_is_trusted(test_app().await).await;
}

#[tokio::test]
async fn the_owners_without_a_provider_sign_in_are_listed() {
    check_the_owners_without_a_provider_sign_in_are_listed(test_app().await).await;
}

#[tokio::test]
async fn postgres_two_factor() {
    let Some(base) = common::postgres_url("PostgreSQL test") else { return };
    check_totp_sign_in_and_the_half_signed_in_state_reaches_no_api(postgres_app(&base).await).await;
    check_recovery_codes_work_once_and_regenerating_needs_a_fresh_confirmation(postgres_app(&base).await).await;
    check_five_wrong_codes_lock_the_second_step_for_fifteen_minutes(postgres_app(&base).await).await;
    check_parallel_guesses_cannot_pass_the_lockout(postgres_app(&base).await).await;
    check_a_required_second_factor_is_set_up_at_the_next_sign_in(postgres_app(&base).await).await;
    check_organizations_can_only_be_stricter_than_the_server(postgres_app(&base).await).await;
    check_an_admin_resets_a_second_factor_after_confirming_their_own(postgres_app(&base).await).await;
    check_a_new_password_needs_a_fresh_confirmation_with_a_second_factor(postgres_app(&base).await).await;
    check_passkeys_sign_in_and_a_cloned_authenticator_is_refused(postgres_app(&base).await).await;
    check_the_last_method_cannot_go_in_a_race(postgres_app(&base).await).await;
    check_a_forced_setup_never_replaces_a_factor_set_up_meanwhile(postgres_app(&base).await).await;
    check_passkeys_need_a_host_name_and_the_app_is_offered_instead(postgres_app(&base).await).await;
    check_the_rule_changes_only_with_a_fresh_confirmation(postgres_app(&base).await).await;
    check_recent_sign_ins_are_listed_for_their_owner_and_server_admins(postgres_app(&base).await).await;
    check_organization_rules_apply_to_every_member_on_entering_it(postgres_app(&base).await).await;
    check_organization_rules_never_lock_everyone_out(postgres_app(&base).await).await;
    check_a_stolen_password_session_never_passes_a_required_second_factor(postgres_app(&base).await).await;
    check_a_providers_second_factor_counts_while_it_is_trusted(postgres_app(&base).await).await;
    check_the_owners_without_a_provider_sign_in_are_listed(postgres_app(&base).await).await;
    check_a_passwordless_account_enrolls_only_right_after_a_sign_in(postgres_app(&base).await).await;
}

/// The password confirmation is for the first factor of an account with a password only: an
/// account with a factor confirms with it, an account without a password is answered at once, and
/// wrong guesses use up the session's own budget, never the account's sign-ins, so a stolen
/// session cannot lock the owner out of a new device.
async fn check_the_password_confirmation_is_only_for_a_first_factor(t: TestApp) {
    let (owner, org) = t.setup().await;
    let sina = direct_member(&t, &owner, &org, "sina@example.de").await;
    direct_member(&t, &owner, &org, "vera@example.de").await;
    let path = "/api/me/security/confirm/password";
    t.enroll_totp(&owner).await;
    let r = t.post(path, json!({ "password": PASSWORD }), &owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "second_factor.has_factor"), "{}", r.body);
    let r = t.post(path, json!({ "password": "geraten" }), &owner).await;
    assert_eq!(r.reason(), "second_factor.has_factor", "no guess is checked: {}", r.body);

    let (sina_session, _) = t.password("sina@example.de").await;
    sqlx::query("UPDATE users SET password_hash = NULL WHERE id = $1").bind(&sina).execute(&t.state.db).await.unwrap();
    let r = t.post(path, json!({ "password": "geraten" }), &sina_session).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "second_factor.no_password"), "{}", r.body);

    let (stolen, _) = t.password("vera@example.de").await;
    let limit = t.state.config.security.login_max_failures;
    for _ in 0..limit {
        let r = t.post(path, json!({ "password": "geraten" }), &stolen).await;
        assert_eq!(r.body["error"]["field"], "password", "{}", r.body);
    }
    let r = t.post(path, json!({ "password": PASSWORD }), &stolen).await;
    assert_eq!(r.code(), "rate_limited", "the session's budget is used up: {}", r.body);
    // Vera still signs in in a new browser.
    let (fresh, r) = t.password("vera@example.de").await;
    assert!(r.body["id"].is_string() && fresh.session.is_some(), "{}", r.body);
    t.finish().await;
}

#[tokio::test]
async fn the_password_confirmation_is_only_for_a_first_factor() {
    check_the_password_confirmation_is_only_for_a_first_factor(test_app().await).await;
}

/// An account with a password that signs in through a provider sets up its first second factor
/// right after a sign-in through it, without its password: only through a provider that is
/// enabled and where the account's identity is confirmed, and only for the first minutes.
async fn check_a_fresh_provider_sign_in_confirms_the_first_factor(t: TestApp) {
    let (owner, org) = t.setup().await;
    let lea = direct_member(&t, &owner, &org, "lea@example.de").await;
    insert_provider(&t, false).await;
    // Linked by its address and not proved yet.
    sqlx::query(
        "INSERT INTO sso_identities (provider_id, subject, issuer, user_id, created_at, last_sign_in_at, confirmed) \
         VALUES ('idp', 'sub-lea', 'https://idp.example', $1, 0, 0, 0)",
    )
    .bind(&lea)
    .execute(&t.state.db)
    .await
    .unwrap();
    let (session, _) = t.password("lea@example.de").await;
    set_session_method(&t, &session, "provider").await;
    set_session_proof(&t, &session, None, Some("idp")).await;
    let setup = "/api/me/security/totp/setup";
    let needs_password = |r: &Reply| r.reason() == "second_factor.confirm_password";
    assert!(needs_password(&t.post(setup, json!({}), &session).await), "an unconfirmed link does not count");

    sqlx::query("UPDATE sso_identities SET confirmed = 1").execute(&t.state.db).await.unwrap();
    sqlx::query("UPDATE sso_providers SET enabled = 0").execute(&t.state.db).await.unwrap();
    assert!(needs_password(&t.post(setup, json!({}), &session).await), "a paused provider does not count");
    sqlx::query("UPDATE sso_providers SET enabled = 1").execute(&t.state.db).await.unwrap();
    let status = t.get("/api/me/security", &session).await;
    assert!(status.body["providerSignInUntil"].is_number(), "{}", status.body);
    let r = t.post(setup, json!({}), &session).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);

    // A sign-in with the password does not count, nor one older than five minutes.
    let (by_password, _) = t.password("lea@example.de").await;
    assert!(needs_password(&t.post(setup, json!({}), &by_password).await));
    t.clock.advance_ms(kalzit::auth::second_factor::CONFIRMATION_TTL_MS + 1_000);
    let status = t.get("/api/me/security", &session).await;
    assert_eq!(status.body["providerSignInUntil"], Value::Null, "{}", status.body);
    assert!(needs_password(&t.post(setup, json!({}), &session).await));
    t.finish().await;
}

#[tokio::test]
async fn a_fresh_provider_sign_in_confirms_the_first_factor() {
    check_a_fresh_provider_sign_in_confirms_the_first_factor(test_app().await).await;
}

/// A wrong password confirmed in the session of `who`.
async fn wrong_password(t: &TestApp, who: &Browser) {
    let r = t.post("/api/me/security/confirm/password", json!({ "password": "geraten" }), who).await;
    assert_eq!(r.body["error"]["field"], "password", "{}", r.body);
}

/// The audit entries of repeated wrong passwords: actor and summary.
async fn repeated_wrong_passwords(t: &TestApp) -> Vec<(Option<String>, String)> {
    sqlx::query_as("SELECT actor_user_id, summary FROM audit_events WHERE action = 'user.password_wrong_repeated'")
        .fetch_all(&t.state.db)
        .await
        .unwrap()
}

/// Wrong passwords in one signed-in session (changing the password, confirming it for a first
/// factor) are counted: the third in a row is audited once as `user.password_wrong_repeated`
/// with the session, further ones are not, a right password starts the count again, and another
/// session of the account counts on its own.
async fn check_repeated_wrong_passwords_in_a_session_are_audited_once(t: TestApp) {
    let (owner, org) = t.setup().await;
    let vera_id = direct_member(&t, &owner, &org, "vera@example.de").await;
    let (vera, _) = t.password("vera@example.de").await;
    let (other, _) = t.password("vera@example.de").await;
    let confirm = "/api/me/security/confirm/password";
    // Two wrong ones, then the right one: nothing to record, and the count starts again.
    wrong_password(&t, &vera).await;
    wrong_password(&t, &vera).await;
    let r = t.post(confirm, json!({ "password": PASSWORD }), &vera).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    wrong_password(&t, &vera).await;
    wrong_password(&t, &vera).await;
    assert!(repeated_wrong_passwords(&t).await.is_empty());

    // The third in a row, here when changing the password, is recorded once with the session.
    let change = json!({ "current": "auch geraten", "new": "Ein ganz neues Passwort 2026" });
    let r = t.post("/api/me/password", change, &vera).await;
    assert_eq!(r.body["error"]["field"], "current", "{}", r.body);
    let rows = repeated_wrong_passwords(&t).await;
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].0.as_deref(), Some(vera_id.as_str()));
    let summary: Value = serde_json::from_str(&rows[0].1).unwrap();
    let token = vera.session.as_deref().unwrap().split_once('=').unwrap().1;
    let (session_id,): (String,) = sqlx::query_as("SELECT id FROM sessions WHERE token_hash = $1")
        .bind(kalzit::auth::session::hash_token(token))
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    assert_eq!(summary["sessionId"], json!(session_id), "{summary}");
    assert_eq!(summary["attempts"], json!(3), "{summary}");
    assert!(!rows[0].1.contains("geraten"), "the guess is never recorded");
    // A fourth in the same series is not recorded again.
    wrong_password(&t, &vera).await;
    assert_eq!(repeated_wrong_passwords(&t).await.len(), 1);

    // Another session of the account counts on its own.
    wrong_password(&t, &other).await;
    assert_eq!(repeated_wrong_passwords(&t).await.len(), 1);
    t.finish().await;
}

#[tokio::test]
async fn repeated_wrong_passwords_in_a_session_are_audited_once() {
    check_repeated_wrong_passwords_in_a_session_are_audited_once(test_app().await).await;
}
