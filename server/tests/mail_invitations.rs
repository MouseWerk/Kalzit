//! Invitations, password reset and the mail server settings through the real router, with a
//! fake mail server on this machine (SQLite; PostgreSQL when `KALZIT_TEST_POSTGRES_URL` is set).

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use base64::Engine;
use http_body_util::BodyExt;
use kalzit::app::{AppState, router};
use kalzit::clock::{Clock, ManualClock};
use kalzit::config::Config;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tower::ServiceExt;

mod common;

const SETUP_CODE: &str = "test-setup-code-0123456789";
const PASSWORD: &str = "Grün und sicher 2026";
const NEW_PASSWORD: &str = "Ein ganz neues Passwort 2026";
const PUBLIC_URL: &str = "https://kalzit.example.com";
const WEEK_MS: i64 = 7 * 24 * 3_600_000;

// --- A mail server on this machine: plain SMTP, refuses recipients with "bounce" in them. ---

#[derive(Clone, Debug)]
struct Mail {
    to: String,
    data: String,
}

impl Mail {
    /// The decoded text part.
    fn text(&self) -> String {
        let start = self.data.find("Content-Type: text/plain").expect("a text part");
        let body = &self.data[start..];
        let body = &body[body.find("\r\n\r\n").unwrap() + 4..];
        let encoded: String = body.lines().take_while(|l| !l.starts_with("--")).collect();
        String::from_utf8(base64::engine::general_purpose::STANDARD.decode(encoded).unwrap()).unwrap()
    }

    fn subject(&self) -> String {
        self.data.lines().find_map(|l| l.strip_prefix("Subject: ")).unwrap_or_default().to_string()
    }

    /// The token of the link to `page`.
    fn token(&self, page: &str) -> String {
        let text = self.text();
        let marker = format!("{PUBLIC_URL}/{page}#");
        let at = text.find(&marker).unwrap_or_else(|| panic!("no {page} link in {text}"));
        text[at + marker.len()..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect()
    }
}

struct FakeSmtp {
    port: u16,
    mails: Arc<Mutex<Vec<Mail>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for FakeSmtp {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl FakeSmtp {
    async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mails = Arc::new(Mutex::new(Vec::new()));
        let log = mails.clone();
        let task = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let log = log.clone();
                tokio::spawn(async move {
                    let _ = serve(socket, log).await;
                });
            }
        });
        Self { port, mails, task }
    }

    fn mails(&self) -> Vec<Mail> {
        self.mails.lock().unwrap().clone()
    }
}

async fn serve(socket: tokio::net::TcpStream, log: Arc<Mutex<Vec<Mail>>>) -> std::io::Result<()> {
    let mut io = BufReader::new(socket);
    io.write_all(b"220 fake ESMTP\r\n").await?;
    let mut to = String::new();
    loop {
        let mut line = String::new();
        if io.read_line(&mut line).await? == 0 {
            return Ok(());
        }
        let upper = line.trim_end().to_ascii_uppercase();
        if upper.starts_with("EHLO") {
            io.write_all(b"250-fake\r\n250 SMTPUTF8\r\n").await?;
        } else if upper.starts_with("RCPT TO:") {
            if upper.contains("BOUNCE") {
                io.write_all(b"550 5.1.1 mailbox unknown\r\n").await?;
            } else {
                to = line.trim_end()[8..].trim_matches(['<', '>']).to_string();
                io.write_all(b"250 ok\r\n").await?;
            }
        } else if upper == "DATA" {
            io.write_all(b"354 go\r\n").await?;
            let mut data = String::new();
            loop {
                let mut l = String::new();
                if io.read_line(&mut l).await? == 0 || l == ".\r\n" {
                    break;
                }
                data.push_str(l.strip_prefix('.').unwrap_or(&l));
            }
            log.lock().unwrap().push(Mail { to: std::mem::take(&mut to), data });
            io.write_all(b"250 2.0.0 queued\r\n").await?;
        } else if upper == "QUIT" {
            io.write_all(b"221 bye\r\n").await?;
            return Ok(());
        } else {
            io.write_all(b"250 ok\r\n").await?;
        }
    }
}

// --- The app ---

struct TestApp {
    app: Router,
    clock: Arc<ManualClock>,
    state: AppState,
    dir: Arc<tempfile::TempDir>,
    smtp: Option<FakeSmtp>,
    /// Its PostgreSQL schema, dropped at `finish` (or with the app).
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
}

/// How the app reaches mail: through the fake server set in the configuration, or not at all.
#[derive(Clone, Copy, PartialEq)]
enum Setup {
    Mail,
    NoMail,
    NoPublicUrl,
}

async fn test_app(setup: Setup) -> TestApp {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::default();
    config.paths.data_dir = dir.path().to_path_buf();
    let schema = common::database().await;
    config.database.url = schema.as_ref().map(|s| s.url.clone());
    if setup != Setup::NoPublicUrl {
        config.server.public_url = Some(PUBLIC_URL.into());
    }
    let smtp = if setup == Setup::Mail { Some(FakeSmtp::start().await) } else { None };
    if let Some(smtp) = &smtp {
        // A plain relay without encryption, set in the file.
        config.smtp.host = "127.0.0.1".into();
        config.smtp.port = smtp.port;
        config.smtp.security = "none".into();
        config.smtp.from_name = "Kalzit".into();
        config.smtp.from_address = "kalzit@example.com".into();
        config.file_keys.insert("smtp.host".into());
    }
    let pool = kalzit::db::connect(&config.database_url(), 4).await.unwrap();
    let clock = Arc::new(ManualClock::new(1_800_000_000_000));
    let state = AppState::new(config, pool, clock.clone(), Some(SETUP_CODE.into())).await.unwrap();
    let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
    TestApp { app: router(state.clone()).layer(MockConnectInfo(peer)), clock, state, dir: Arc::new(dir), smtp, schema }
}

impl TestApp {
    async fn finish(mut self) {
        let finish = common::Finish::new(self.state.clone(), self.dir.clone()).with_schema(self.schema.take());
        drop(self);
        finish.finish().await;
    }

    async fn send(&self, method: Method, path: &str, body: Option<Value>, who: Option<&Session>) -> Reply {
        self.send_from(method, path, body, who, "127.0.0.1:50000").await
    }

    async fn send_from(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        who: Option<&Session>,
        peer: &str,
    ) -> Reply {
        let mut req = Request::builder().method(method).uri(path).header(header::HOST, "kalzit.test");
        if let Some(who) = who {
            req = req.header(header::COOKIE, &who.cookie);
        }
        let mut req = match body {
            Some(b) => req.header(header::CONTENT_TYPE, "application/json").body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .unwrap();
        let peer: SocketAddr = peer.parse().unwrap();
        req.extensions_mut().insert(axum::extract::ConnectInfo(peer));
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

    async fn public(&self, path: &str, body: Value) -> Reply {
        self.send(Method::POST, path, Some(body), None).await
    }

    async fn setup(&self) -> (Session, String) {
        let body = json!({ "token": SETUP_CODE, "orgName": "Müller & Söhne", "name": "Jonas Albers",
                           "email": "jonas@example.com", "password": PASSWORD });
        let r = self.send(Method::POST, "/api/setup", Some(body), None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        (Session { cookie: r.session_cookie() }, r.body["orgs"][0]["id"].as_str().unwrap().into())
    }

    async fn login(&self, email: &str, password: &str) -> Reply {
        self.public("/api/auth/login", json!({ "email": email, "password": password })).await
    }

    async fn user(&self, admin: &Session, name: &str, email: &str) -> Session {
        let r =
            self.post("/api/admin/users", json!({ "name": name, "email": email, "password": PASSWORD }), admin).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        let r = self.login(email, PASSWORD).await;
        Session { cookie: r.session_cookie() }
    }

    fn mails(&self) -> Vec<Mail> {
        self.smtp.as_ref().map(FakeSmtp::mails).unwrap_or_default()
    }

    async fn audit(&self) -> Vec<(String, String)> {
        sqlx::query_as("SELECT action, summary FROM audit_events ORDER BY created_at, id")
            .fetch_all(&self.state.db)
            .await
            .unwrap()
    }

    async fn invite(&self, org: &str, emails: &[&str], role: &str, who: &Session) -> Reply {
        self.post(&format!("/api/orgs/{org}/invitations"), json!({ "emails": emails, "role": role }), who).await
    }
}

// --- Invitations ---

#[tokio::test]
async fn an_invitation_goes_by_mail_and_makes_a_member_once() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let team = app.post(&format!("/api/orgs/{org}/teams"), json!({ "name": "Vertrieb" }), &owner).await;
    let team_id = team.body["id"].as_str().unwrap().to_string();

    let r = app
        .post(
            &format!("/api/orgs/{org}/invitations"),
            json!({ "emails": ["Nora.Becker@example.com", "ole@example.com"], "role": "editor", "teamId": team_id }),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["mailed"], true);
    let items = r.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|i| i["link"].is_null() && i["invitation"]["delivery"] == "sent"), "{}", r.body);

    let mails = app.mails();
    assert_eq!(mails.len(), 2);
    let mail = mails.iter().find(|m| m.to == "nora.becker@example.com").expect("a mail to Nora");
    let text = mail.text();
    // German, the server's default language: the board's wording.
    assert!(text.contains("Jonas Albers hat dich in die Organisation"), "{text}");
    assert!(text.contains("Rolle: Bearbeiter"), "{text}");
    assert!(text.contains("Team: Vertrieb"), "{text}");
    assert!(text.contains("kalzit.example.com"), "{text}");
    assert!(mail.subject().starts_with("=?UTF-8?B?"), "the subject has umlauts: {}", mail.subject());
    let token = mail.token("invite");
    assert_eq!(token.len(), 43);

    let listed = app.get(&format!("/api/orgs/{org}/invitations"), &owner).await;
    assert_eq!(listed.body["items"].as_array().unwrap().len(), 2);
    assert_eq!(listed.body["items"][0]["state"], "pending");
    assert_eq!(listed.body["items"][0]["teamName"], "Vertrieb");
    assert_eq!(listed.body["items"][0]["invitedByName"], "Jonas Albers");

    let seen = app.public("/api/auth/invitation", json!({ "token": token })).await;
    assert_eq!(seen.status, StatusCode::OK, "{}", seen.body);
    assert_eq!(seen.body["state"], "valid");
    assert_eq!(seen.body["orgName"], "Müller & Söhne");
    assert_eq!(seen.body["inviterName"], "Jonas Albers");
    assert_eq!(seen.body["email"], "nora.becker@example.com");
    assert_eq!(seen.body["role"], "editor");
    assert_eq!(seen.body["accountExists"], false);
    assert_eq!(seen.body["sso"], json!([]));

    // The policy of every password applies.
    let short = app
        .public("/api/auth/invitation/accept", json!({ "token": token, "name": "Nora Becker", "password": "kurz" }))
        .await;
    assert_eq!((short.status, short.field()), (StatusCode::UNPROCESSABLE_ENTITY, "password"));

    let accepted = app
        .public("/api/auth/invitation/accept", json!({ "token": token, "name": "Nora Becker", "password": PASSWORD }))
        .await;
    assert_eq!(accepted.status, StatusCode::OK, "{}", accepted.body);
    assert_eq!(accepted.body["email"], "nora.becker@example.com");
    assert_eq!(accepted.body["orgs"][0]["role"], "editor");
    let nora = Session { cookie: accepted.session_cookie() };
    let me = app.get("/api/me", &nora).await;
    assert_eq!(me.body["name"], "Nora Becker");
    let members = app.get(&format!("/api/orgs/{org}/teams/{team_id}/members"), &owner).await;
    assert!(members.body.to_string().contains("nora.becker@example.com"), "{}", members.body);
    // She came by invitation, from the person who invited her ("Herkunft").
    let row = &members.body["items"][0];
    assert_eq!((&row["byHand"], &row["addedByName"]), (&json!(true), &json!("Jonas Albers")), "{row}");

    // Once only.
    let again = app
        .public("/api/auth/invitation/accept", json!({ "token": token, "name": "Nora", "password": PASSWORD }))
        .await;
    assert_eq!((again.status, again.reason()), (StatusCode::CONFLICT, "mail.invite_used"));
    let seen = app.public("/api/auth/invitation", json!({ "token": token })).await;
    assert_eq!(seen.body["state"], "accepted");
    let listed = app.get(&format!("/api/orgs/{org}/invitations"), &owner).await;
    assert_eq!(listed.body["items"].as_array().unwrap().len(), 1, "accepted ones leave the list");

    // The audit log has the steps and never a token.
    let audit = app.audit().await;
    let actions: Vec<&str> = audit.iter().map(|(a, _)| a.as_str()).collect();
    assert_eq!(actions.iter().filter(|a| **a == "invitation.created").count(), 2);
    assert!(actions.contains(&"invitation.accepted"));
    assert!(audit.iter().all(|(_, s)| !s.contains(&token)), "a token in the audit log");
    let stored: Vec<(String,)> =
        sqlx::query_as("SELECT token_hash FROM invitations").fetch_all(&app.state.db).await.unwrap();
    assert!(stored.iter().all(|(h,)| *h != token && h.len() == 64), "only hashes are stored");
    app.finish().await;
}

#[tokio::test]
async fn expired_links_resend_with_a_new_link_and_revoked_links_look_unknown() {
    let app = test_app(Setup::Mail).await;
    let (mut owner, org) = app.setup().await;
    let r = app.invite(&org, &["finn@example.com"], "viewer", &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let id = r.body["items"][0]["invitation"]["id"].as_str().unwrap().to_string();
    let old = app.mails()[0].token("invite");

    app.clock.advance_ms(WEEK_MS);
    // A week idle ends the owner's session too.
    owner = Session { cookie: app.login("jonas@example.com", PASSWORD).await.session_cookie() };
    let seen = app.public("/api/auth/invitation", json!({ "token": old })).await;
    assert_eq!(seen.body["state"], "expired");
    assert_eq!(seen.body["inviterName"], "Jonas Albers");
    let late =
        app.public("/api/auth/invitation/accept", json!({ "token": old, "name": "Finn", "password": PASSWORD })).await;
    assert_eq!((late.status, late.reason()), (StatusCode::CONFLICT, "mail.invite_expired"));
    let listed = app.get(&format!("/api/orgs/{org}/invitations"), &owner).await;
    assert_eq!(listed.body["items"][0]["state"], "expired");
    // A link that went by mail is never shown again; resending makes a new one.
    let copy = app.get(&format!("/api/orgs/{org}/invitations/{id}/link"), &owner).await;
    assert_eq!((copy.status, copy.reason()), (StatusCode::CONFLICT, "mail.invite_link_by_mail"));
    let sealed: (Option<String>,) = sqlx::query_as("SELECT token_ciphertext FROM invitations WHERE id = $1")
        .bind(&id)
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    assert!(sealed.0.is_none(), "a mailed link keeps no copy");

    let resent = app.post(&format!("/api/orgs/{org}/invitations/{id}/resend"), json!({}), &owner).await;
    assert_eq!(resent.status, StatusCode::OK, "{}", resent.body);
    assert_eq!(resent.body["invitation"]["state"], "pending");
    let new = app.mails()[1].token("invite");
    assert_ne!(new, old);
    let gone = app.public("/api/auth/invitation", json!({ "token": old })).await;
    assert_eq!((gone.status, gone.reason()), (StatusCode::NOT_FOUND, "mail.invite_invalid"));
    let seen = app.public("/api/auth/invitation", json!({ "token": new })).await;
    assert_eq!(seen.body["state"], "valid");

    // Resend restarts the seven days.
    app.clock.advance_ms(WEEK_MS - 10_000);
    let seen = app.public("/api/auth/invitation", json!({ "token": new })).await;
    assert_eq!(seen.body["state"], "valid");
    owner = Session { cookie: app.login("jonas@example.com", PASSWORD).await.session_cookie() };

    let revoked = app.send(Method::DELETE, &format!("/api/orgs/{org}/invitations/{id}"), None, Some(&owner)).await;
    assert_eq!(revoked.status, StatusCode::NO_CONTENT);
    let unknown = app.public("/api/auth/invitation", json!({ "token": new })).await;
    let made_up = app.public("/api/auth/invitation", json!({ "token": "A".repeat(43) })).await;
    assert_eq!((unknown.status, unknown.reason()), (StatusCode::NOT_FOUND, "mail.invite_invalid"));
    assert_eq!(unknown.body, made_up.body, "revoked and unknown links answer alike");
    let actions: Vec<String> = app.audit().await.into_iter().map(|(a, _)| a).collect();
    assert!(actions.contains(&"invitation.resent".to_string()) && actions.contains(&"invitation.revoked".to_string()));
    app.finish().await;
}

#[tokio::test]
async fn invitations_stay_in_their_organization_and_need_users_invite() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let other_owner = app.user(&owner, "Lea Hoffmann", "lea@example.com").await;
    let lea: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM users WHERE email = 'lea@example.com'").fetch_all(&app.state.db).await.unwrap();
    let r = app.post("/api/admin/orgs", json!({ "name": "Werk Nord", "ownerUserId": lea[0].0 }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let other_org = r.body["id"].as_str().unwrap().to_string();

    let r = app.invite(&org, &["paul@example.com"], "viewer", &owner).await;
    let id = r.body["items"][0]["invitation"]["id"].as_str().unwrap().to_string();
    // The other organization's owner cannot reach it through their own organization.
    for (method, path) in [
        (Method::GET, format!("/api/orgs/{other_org}/invitations/{id}/link")),
        (Method::POST, format!("/api/orgs/{other_org}/invitations/{id}/resend")),
        (Method::DELETE, format!("/api/orgs/{other_org}/invitations/{id}")),
    ] {
        let body = (method == Method::POST).then(|| json!({}));
        let r = app.send(method, &path, body, Some(&other_owner)).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{path}: {}", r.body);
    }
    let listed = app.get(&format!("/api/orgs/{other_org}/invitations"), &other_owner).await;
    assert_eq!(listed.body["items"], json!([]));

    // An editor may not invite; an admin may not invite as owner.
    let editor = app.user(&owner, "Mira", "mira@example.com").await;
    app.post(&format!("/api/orgs/{org}/members"), json!({ "email": "mira@example.com", "role": "editor" }), &owner)
        .await;
    let r = app.invite(&org, &["x@example.com"], "viewer", &editor).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let admin = app.user(&owner, "Ada", "ada@example.com").await;
    app.post(&format!("/api/orgs/{org}/members"), json!({ "email": "ada@example.com", "role": "admin" }), &owner).await;
    let r = app.invite(&org, &["x@example.com"], "owner", &admin).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);

    // Addresses: complete, not yet members, not invited twice.
    let r = app.invite(&org, &["nora@example.com", "ole@muellersoehne"], "viewer", &owner).await;
    assert_eq!(
        (r.status, r.reason(), r.body["error"]["params"]["email"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, "mail.address_invalid", Some("ole@muellersoehne"))
    );
    let r = app.invite(&org, &["mira@example.com"], "viewer", &owner).await;
    assert_eq!(r.reason(), "mail.invite_already_member");
    let r = app.invite(&org, &["paul@example.com"], "viewer", &owner).await;
    assert_eq!(r.reason(), "mail.invite_pending");
    app.finish().await;
}

#[tokio::test]
async fn existing_accounts_sign_in_to_join_and_other_sessions_are_refused() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let paul = app.user(&owner, "Paul Weber", "paul@example.com").await;
    let r = app.invite(&org, &["selin@example.com"], "viewer", &owner).await;
    assert_eq!(r.status, StatusCode::CREATED);
    let selin_token = app.mails()[0].token("invite");
    // Signed in as someone else: refused, and the page says who.
    let seen = app.send(Method::POST, "/api/auth/invitation", Some(json!({ "token": selin_token })), Some(&paul)).await;
    assert_eq!(seen.body["signedInAs"]["name"], "Paul Weber");
    let r =
        app.send(Method::POST, "/api/auth/invitation/accept", Some(json!({ "token": selin_token })), Some(&paul)).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "mail.invite_other_account"));

    // Paul has an account: he signs in, then joins with the link alone.
    let r = app.invite(&org, &["paul@example.com"], "editor", &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let token = app.mails()[1].token("invite");
    let seen = app.public("/api/auth/invitation", json!({ "token": token })).await;
    assert_eq!(seen.body["accountExists"], true);
    let r = app
        .public("/api/auth/invitation/accept", json!({ "token": token, "name": "Fake", "password": PASSWORD }))
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "mail.invite_account_exists"));
    let r = app.send(Method::POST, "/api/auth/invitation/accept", Some(json!({ "token": token })), Some(&paul)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["orgs"][0]["role"], "editor");
    assert!(r.headers.get(header::SET_COOKIE).is_none(), "the session stays as it was");
    // Paul's password is unchanged.
    assert_eq!(app.login("paul@example.com", PASSWORD).await.status, StatusCode::OK);
    app.finish().await;
}

#[tokio::test]
async fn people_in_another_organization_are_invited_not_added() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    // Paul owns an organization of his own.
    let paul = app.user(&owner, "Paul Weber", "paul@example.com").await;
    let paul_id = app.get("/api/me", &paul).await.body["id"].as_str().unwrap().to_string();
    let r = app.post("/api/admin/orgs", json!({ "name": "Weber", "ownerUserId": paul_id }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    app.user(&owner, "Nora Neu", "nora@example.com").await;
    // From here on the owner is an organization owner only: a server admin sees every account and
    // adds people from elsewhere directly (docs/api/access.md, "Server admins in every organization").
    sqlx::query("UPDATE users SET is_server_admin = 0").execute(&app.state.db).await.unwrap();

    // Adding him directly is refused: this organization's sign-in rules would bind his account.
    let members = format!("/api/orgs/{org}/members");
    let r = app.post(&members, json!({ "email": "paul@example.com", "role": "viewer" }), &owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "members.invite_instead"), "{}", r.body);
    assert_eq!(r.body["error"]["field"], "email");
    // The answer does not say that the account belongs to another organization.
    assert!(!r.body.to_string().contains("organization"), "{}", r.body);
    // An account in no organization yet is still added directly.
    let r = app.post(&members, json!({ "email": "nora@example.com", "role": "viewer" }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);

    // Paul joins by accepting an invitation, signed in with his account.
    let r = app.invite(&org, &["paul@example.com"], "editor", &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let token = app.mails()[0].token("invite");
    let r = app.send(Method::POST, "/api/auth/invitation/accept", Some(json!({ "token": token })), Some(&paul)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let orgs: Vec<&str> = r.body["orgs"].as_array().unwrap().iter().map(|o| o["id"].as_str().unwrap()).collect();
    assert!(orgs.contains(&org.as_str()) && orgs.len() == 2, "{}", r.body);
    app.finish().await;
}

impl TestApp {
    /// How `email` joined `org` (`org_members.joined_by`).
    async fn joined_by(&self, org: &str, email: &str) -> String {
        let (joined,): (String,) = sqlx::query_as(
            "SELECT m.joined_by FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND u.email = $2",
        )
        .bind(org)
        .bind(email)
        .fetch_one(&self.state.db)
        .await
        .unwrap();
        joined
    }

    /// A SCIM user of `org` made through its SCIM token; answers the account id.
    async fn scim_user(&self, org: &str, token: &str, user_name: &str) -> String {
        let body = json!({ "userName": user_name });
        let req = Request::builder()
            .method(Method::POST)
            .uri(format!("/scim/v2/o/{org}/Users"))
            .header(header::HOST, "kalzit.test")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header(header::CONTENT_TYPE, "application/scim+json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        body["id"].as_str().unwrap().to_string()
    }
}

#[tokio::test]
async fn scim_ownership_ending_ends_the_binding_of_its_membership() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let token = app.post(&format!("/api/orgs/{org}/scim-token"), json!({}), &owner).await.body["token"]
        .as_str()
        .unwrap()
        .to_string();
    // SCIM makes Sina's account in the first organization: a membership that binds her.
    app.scim_user(&org, &token, "sina@example.com").await;
    assert_eq!(app.joined_by(&org, "sina@example.com").await, "scim_owned");
    // She accepts a mailed invitation to a second organization and takes the account over: SCIM no
    // longer owns it, so the first membership no longer counts as her consent.
    let owner_id = app.get("/api/me", &owner).await.body["id"].as_str().unwrap().to_string();
    let r = app.post("/api/admin/orgs", json!({ "name": "Zweite", "ownerUserId": owner_id }), &owner).await;
    let second = r.body["id"].as_str().unwrap().to_string();
    let r = app.invite(&second, &["sina@example.com"], "viewer", &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let invite = app.mails()[0].token("invite");
    let accept = json!({ "token": invite, "name": "Sina", "password": PASSWORD });
    let r = app.public("/api/auth/invitation/accept", accept).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(app.joined_by(&org, "sina@example.com").await, "direct");
    assert_eq!(app.joined_by(&second, "sina@example.com").await, "invitation");
    // The first organization turns password sign-in off: her password still signs her in.
    store_org_setting(&app.state, &org, "signin.local_password", "off").await;
    assert_eq!(app.login("sina@example.com", PASSWORD).await.status, StatusCode::OK);
    app.finish().await;
}

#[tokio::test]
async fn only_a_mailed_invitation_turns_an_added_member_into_one_who_consented() {
    for setup in [Setup::Mail, Setup::NoMail] {
        let mailed = setup == Setup::Mail;
        let app = test_app(setup).await;
        let (owner, org) = app.setup().await;
        let dirk = app.user(&owner, "Dirk", "dirk@example.com").await;
        let r = app.invite(&org, &["dirk@example.com"], "viewer", &owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        let token = if mailed {
            app.mails()[0].token("invite")
        } else {
            r.body["items"][0]["link"].as_str().unwrap().rsplit('#').next().unwrap().to_string()
        };
        // Meanwhile an admin adds him directly.
        let r = app
            .post(&format!("/api/orgs/{org}/members"), json!({ "email": "dirk@example.com", "role": "viewer" }), &owner)
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
        assert_eq!(app.joined_by(&org, "dirk@example.com").await, "direct");
        let r =
            app.send(Method::POST, "/api/auth/invitation/accept", Some(json!({ "token": token })), Some(&dirk)).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.body);
        let expected = if mailed { "invitation" } else { "direct" };
        assert_eq!(app.joined_by(&org, "dirk@example.com").await, expected, "mailed: {mailed}");
        app.finish().await;
    }
}

#[tokio::test]
async fn without_a_mail_server_the_admin_copies_the_link() {
    let app = test_app(Setup::NoMail).await;
    let (owner, org) = app.setup().await;
    let r = app.invite(&org, &["nora@example.com"], "viewer", &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["mailed"], false);
    let item = &r.body["items"][0];
    assert_eq!(item["invitation"]["delivery"], "none");
    let link = item["link"].as_str().unwrap().to_string();
    assert!(link.starts_with(&format!("{PUBLIC_URL}/invite#")), "{link}");
    let id = item["invitation"]["id"].as_str().unwrap();
    let copy = app.get(&format!("/api/orgs/{org}/invitations/{id}/link"), &owner).await;
    assert_eq!(copy.body["link"], link.as_str());
    let token = link.rsplit('#').next().unwrap();
    let seen = app.public("/api/auth/invitation", json!({ "token": token })).await;
    assert_eq!(seen.body["state"], "valid");
    assert!(app.audit().await.iter().any(|(a, _)| a == "invitation.link_copied"));
    app.finish().await;
}

#[tokio::test]
async fn links_need_the_public_address() {
    let app = test_app(Setup::NoPublicUrl).await;
    let (owner, org) = app.setup().await;
    let r = app.invite(&org, &["nora@example.com"], "viewer", &owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "mail.public_url_missing"));
    let r = app.send(Method::GET, "/api/auth/password-reset", None, None).await;
    assert_eq!(r.body["available"], false);
    app.finish().await;
}

#[tokio::test]
async fn a_refused_recipient_is_shown_on_the_invitation_and_in_the_audit_log() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let r = app.invite(&org, &["bounce@example.com", "ok@example.com"], "viewer", &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let items = r.body["items"].as_array().unwrap();
    let bounced = items.iter().find(|i| i["invitation"]["email"] == "bounce@example.com").unwrap();
    assert_eq!(bounced["invitation"]["delivery"], "failed");
    assert!(bounced["invitation"]["deliveryDetail"].as_str().unwrap().starts_with("550"), "{bounced}");
    let ok = items.iter().find(|i| i["invitation"]["email"] == "ok@example.com").unwrap();
    assert_eq!(ok["invitation"]["delivery"], "sent", "a refused recipient does not stop the others");
    assert!(app.audit().await.iter().any(|(a, s)| a == "invitation.delivery_failed" && s.contains("550")));
    app.finish().await;
}

// --- Password reset ---

/// An account without a password learns where its password is kept: the provider it signed in
/// through last among its confirmed links, never one still waiting for confirmation.
#[tokio::test]
async fn a_password_elsewhere_names_the_last_confirmed_provider() {
    let app = test_app(Setup::Mail).await;
    let (owner, _) = app.setup().await;
    app.user(&owner, "Lea Hoffmann", "lea@example.com").await;
    let db = &app.state.db;
    sqlx::query("UPDATE users SET password_hash = NULL WHERE email = 'lea@example.com'").execute(db).await.unwrap();
    let (lea,): (String,) =
        sqlx::query_as("SELECT id FROM users WHERE email = 'lea@example.com'").fetch_one(db).await.unwrap();
    for (i, (id, name, confirmed, last)) in
        [("p-old", "Alt SSO", 1, 100), ("p-new", "Neu SSO", 0, 200)].into_iter().enumerate()
    {
        sqlx::query(
            "INSERT INTO sso_providers (id, slug, kind, name, position, config, created_at, updated_at) \
             VALUES ($1, $1, 'oidc', $2, $3, '{}', 1, 1)",
        )
        .bind(id)
        .bind(name)
        .bind(i as i64)
        .execute(db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO sso_identities (provider_id, subject, issuer, user_id, created_at, last_sign_in_at, \
             confirmed) VALUES ($1, 'sub-lea', 'https://idp.example', $2, 1, $3, $4)",
        )
        .bind(id)
        .bind(&lea)
        .bind(last)
        .bind(confirmed)
        .execute(db)
        .await
        .unwrap();
    }
    let r = app.public("/api/auth/password-reset", json!({ "email": "lea@example.com" })).await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "{}", r.body);
    app.state.mail.settle().await;
    let mails = app.mails();
    assert_eq!(mails.len(), 1);
    let text = mails[0].text();
    assert!(text.contains("Alt SSO"), "{text}");
    assert!(!text.contains("Neu SSO"), "an unconfirmed link is not named: {text}");
}

#[tokio::test]
async fn a_password_link_sets_a_new_password_once_and_ends_the_sessions() {
    let app = test_app(Setup::Mail).await;
    let (owner, _) = app.setup().await;
    let lea = app.user(&owner, "Lea Hoffmann", "lea@example.com").await;
    let r = app.send(Method::GET, "/api/auth/password-reset", None, None).await;
    assert_eq!(r.body["available"], true);

    let known = app.public("/api/auth/password-reset", json!({ "email": "Lea@Example.com" })).await;
    let unknown = app.public("/api/auth/password-reset", json!({ "email": "nobody@example.com" })).await;
    assert_eq!(known.status, StatusCode::ACCEPTED);
    assert_eq!((known.status, &known.body), (unknown.status, &unknown.body), "the same answer either way");
    app.state.mail.settle().await;
    let mails = app.mails();
    assert_eq!(mails.len(), 1, "only the account gets a mail");
    assert_eq!(mails[0].to, "lea@example.com");
    let token = mails[0].token("reset-password");

    let seen = app.public("/api/auth/password-reset/inspect", json!({ "token": token })).await;
    assert_eq!(seen.status, StatusCode::OK, "{}", seen.body);
    assert_eq!(seen.body["email"], "lea@example.com");
    // A link always signs every session out; keeping them is no option.
    let keep = app
        .public(
            "/api/auth/password-reset/complete",
            json!({ "token": token, "password": NEW_PASSWORD, "signOutEverywhere": false }),
        )
        .await;
    assert_eq!(keep.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", keep.body);
    let short = app.public("/api/auth/password-reset/complete", json!({ "token": token, "password": "kurz" })).await;
    assert_eq!(short.field(), "password");
    let done =
        app.public("/api/auth/password-reset/complete", json!({ "token": token, "password": NEW_PASSWORD })).await;
    assert_eq!(done.status, StatusCode::NO_CONTENT, "{}", done.body);
    assert_eq!(app.get("/api/me", &lea).await.status, StatusCode::UNAUTHORIZED, "the old sessions ended");
    assert_eq!(app.login("lea@example.com", PASSWORD).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(app.login("lea@example.com", NEW_PASSWORD).await.status, StatusCode::OK);
    let again = app.public("/api/auth/password-reset/complete", json!({ "token": token, "password": PASSWORD })).await;
    assert_eq!((again.status, again.reason()), (StatusCode::NOT_FOUND, "mail.reset_invalid"));

    let audit = app.audit().await;
    assert!(audit.iter().any(|(a, _)| a == "auth.password_reset_requested"));
    assert!(audit.iter().any(|(a, _)| a == "auth.password_reset_completed"));
    assert!(audit.iter().all(|(_, s)| !s.contains(&token)));
    app.finish().await;
}

#[tokio::test]
async fn password_links_expire_and_follow_the_password() {
    let app = test_app(Setup::Mail).await;
    let (owner, _) = app.setup().await;
    let lea = app.user(&owner, "Lea Hoffmann", "lea@example.com").await;
    app.public("/api/auth/password-reset", json!({ "email": "lea@example.com" })).await;
    app.state.mail.settle().await;
    let first = app.mails()[0].token("reset-password");
    app.clock.advance_ms(60 * 60_000);
    let late = app.public("/api/auth/password-reset/inspect", json!({ "token": first })).await;
    assert_eq!(late.reason(), "mail.reset_invalid");

    // A link stops working once the password changed some other way.
    app.public("/api/auth/password-reset", json!({ "email": "lea@example.com" })).await;
    app.state.mail.settle().await;
    let second = app.mails()[1].token("reset-password");
    let r = app.post("/api/me/password", json!({ "current": PASSWORD, "new": NEW_PASSWORD }), &lea).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    let stale = app.public("/api/auth/password-reset/inspect", json!({ "token": second })).await;
    assert_eq!(stale.reason(), "mail.reset_invalid");

    // A newer link replaces an older one.
    app.public("/api/auth/password-reset", json!({ "email": "lea@example.com" })).await;
    app.state.mail.settle().await;
    let third = app.mails()[2].token("reset-password");
    app.public("/api/auth/password-reset", json!({ "email": "lea@example.com" })).await;
    app.state.mail.settle().await;
    let fourth = app.mails()[3].token("reset-password");
    assert_eq!(
        app.public("/api/auth/password-reset/inspect", json!({ "token": third })).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(app.public("/api/auth/password-reset/inspect", json!({ "token": fourth })).await.status, StatusCode::OK);
    app.finish().await;
}

/// An address with an internationalized domain names one account in its Unicode, ASCII (IDNA)
/// and NFD forms: for signing in, for password links and for adding a member, whichever form the
/// account was made with; and two forms created at once make one account.
#[tokio::test]
async fn every_form_of_an_internationalized_address_finds_the_account() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    // Made with the ASCII form, so the link goes out to an address any mail server takes.
    let ascii = "lea@xn--bcher-kva.example";
    let nfd = "lea@bu\u{308}cher.example";
    let r = app.post("/api/admin/users", json!({ "name": "Lea", "email": ascii, "password": PASSWORD }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let lea = r.body["id"].as_str().unwrap().to_string();

    for typed in ["lea@bücher.example", nfd, "LEA@BÜCHER.example"] {
        let r = app.login(typed, PASSWORD).await;
        assert_eq!((r.status, r.body["id"].as_str()), (StatusCode::OK, Some(lea.as_str())), "{typed}: {}", r.body);
    }

    let r = app.public("/api/auth/password-reset", json!({ "email": "lea@bücher.example" })).await;
    assert_eq!(r.status, StatusCode::ACCEPTED);
    app.state.mail.settle().await;
    assert_eq!(app.mails().len(), 1, "the account gets its link");
    let token = app.mails()[0].token("reset-password");
    let seen = app.public("/api/auth/password-reset/inspect", json!({ "token": token })).await;
    assert_eq!(seen.body["email"], ascii, "{}", seen.body);

    let r = app.post(&format!("/api/orgs/{org}/members"), json!({ "email": nfd, "role": "viewer" }), &owner).await;
    assert_eq!((r.status, r.body["userId"].as_str()), (StatusCode::CREATED, Some(lea.as_str())), "{}", r.body);

    // Two forms of one new address created at the same time: one account, the other is taken.
    let create = |email: &'static str| {
        app.post("/api/admin/users", json!({ "name": "Ben", "email": email, "password": PASSWORD }), &owner)
    };
    let (a, b) = tokio::join!(create("ben@bücher.example"), create("ben@xn--bcher-kva.example"));
    let mut statuses = [a.status, b.status];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::CREATED, StatusCode::CONFLICT], "{} {}", a.body, b.body);
    let (bens,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM users WHERE email LIKE 'ben@%'").fetch_one(&app.state.db).await.unwrap();
    assert_eq!(bens, 1);
    app.finish().await;
}

/// Two accounts left from before addresses were compared in one form (two spellings of one
/// address): each signs in and gets its password link with its own spelling, and a third
/// spelling names neither. An empty login or one without `@` finds nobody.
#[tokio::test]
async fn accounts_with_two_spellings_from_before_each_keep_their_own() {
    let app = test_app(Setup::Mail).await;
    let (owner, _) = app.setup().await;
    let ascii = "anna@xn--bcher-kva.example";
    let nfc = "anna@bücher.example";
    let nfd = "anna@bu\u{308}cher.example";
    let r = app.post("/api/admin/users", json!({ "name": "Anna", "email": ascii, "password": PASSWORD }), &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let first = r.body["id"].as_str().unwrap().to_string();
    // The others as they were made before: same password, another spelling each.
    for (id, email) in [("anna-nfc", nfc), ("anna-nfd", nfd)] {
        sqlx::query(
            "INSERT INTO users (id, email, name, password_hash, created_at, email_confirmed) \
             SELECT $1, $2, 'Anna', password_hash, 0, 1 FROM users WHERE id = $3",
        )
        .bind(id)
        .bind(email)
        .bind(&first)
        .execute(&app.state.db)
        .await
        .unwrap();
    }
    for (typed, id) in
        [(ascii, first.as_str()), (nfc, "anna-nfc"), (nfd, "anna-nfd"), ("ANNA@BÜCHER.example", "anna-nfc")]
    {
        let r = app.login(typed, PASSWORD).await;
        assert_eq!((r.status, r.body["id"].as_str()), (StatusCode::OK, Some(id)), "{typed}: {}", r.body);
    }
    // A password link goes to the account of the spelling asked for.
    for (n, (typed, id)) in [(ascii, first.as_str()), (nfd, "anna-nfd")].into_iter().enumerate() {
        app.clock.advance_ms(60 * 60_000);
        let r = app.public("/api/auth/password-reset", json!({ "email": typed })).await;
        assert_eq!(r.status, StatusCode::ACCEPTED);
        app.state.mail.settle().await;
        let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM password_resets WHERE user_id = $1")
            .bind(id)
            .fetch_one(&app.state.db)
            .await
            .unwrap();
        assert_eq!(count, 1, "link {n} for {typed}");
    }
    for typed in ["", "a", "anna"] {
        let r = app.login(typed, PASSWORD).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{typed:?}: {}", r.body);
    }
    app.finish().await;
}

#[tokio::test]
async fn password_link_requests_are_limited_alike_for_every_address() {
    let app = test_app(Setup::Mail).await;
    let (owner, _) = app.setup().await;
    app.user(&owner, "Lea Hoffmann", "lea@example.com").await;
    for email in ["lea@example.com", "nobody@example.com"] {
        let mut statuses = Vec::new();
        for _ in 0..4 {
            let r = app
                .send_from(
                    Method::POST,
                    "/api/auth/password-reset",
                    Some(json!({ "email": email })),
                    None,
                    "10.1.0.1:1",
                )
                .await;
            statuses.push(r.status);
        }
        // The per-address budget never refuses: nobody can block a person's reset by asking for
        // it over and over. The answer stays the same; only the mails stop.
        assert_eq!(statuses, [StatusCode::ACCEPTED; 4], "{email}");
    }
    app.state.mail.settle().await;
    assert_eq!(app.mails().iter().filter(|m| m.to == "lea@example.com").count(), 3, "three mails an hour");
    // An admin's link has its own budget, which the requests above did not touch.
    let (org,): (String,) = sqlx::query_as("SELECT id FROM orgs").fetch_one(&app.state.db).await.unwrap();
    app.post(&format!("/api/orgs/{org}/members"), json!({ "email": "lea@example.com", "role": "viewer" }), &owner)
        .await;
    let (lea,): (String,) =
        sqlx::query_as("SELECT id FROM users WHERE email = 'lea@example.com'").fetch_one(&app.state.db).await.unwrap();
    let r = app.post(&format!("/api/orgs/{org}/members/{lea}/password-link"), json!({}), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // Per address: ten requests, whatever the address asked for.
    let mut last = StatusCode::OK;
    for n in 0..11 {
        let body = json!({ "email": format!("someone{n}@example.com") });
        last = app.send_from(Method::POST, "/api/auth/password-reset", Some(body), None, "10.2.0.1:1").await.status;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    // Unknown links count against the address too.
    let mut last = StatusCode::OK;
    for _ in 0..21 {
        let body = json!({ "token": "B".repeat(43) });
        last = app
            .send_from(Method::POST, "/api/auth/password-reset/inspect", Some(body), None, "10.3.0.1:1")
            .await
            .status;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    app.state.mail.settle().await;
    app.finish().await;
}

#[tokio::test]
async fn without_a_mail_server_there_is_no_password_link() {
    let app = test_app(Setup::NoMail).await;
    let (owner, org) = app.setup().await;
    let r = app.send(Method::GET, "/api/auth/password-reset", None, None).await;
    assert_eq!(r.body["available"], false);
    let r = app.public("/api/auth/password-reset", json!({ "email": "jonas@example.com" })).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "mail.reset_unavailable"));
    let me: (String,) = sqlx::query_as("SELECT id FROM users WHERE email = 'jonas@example.com'")
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    let r = app.post(&format!("/api/orgs/{org}/members/{}/password-link", me.0), json!({}), &owner).await;
    assert_eq!(r.reason(), "mail.reset_unavailable");
    app.finish().await;
}

#[tokio::test]
async fn an_admin_sends_a_member_the_password_link() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let mira = app.user(&owner, "Mira", "mira@example.com").await;
    app.post(&format!("/api/orgs/{org}/members"), json!({ "email": "mira@example.com", "role": "editor" }), &owner)
        .await;
    let (mira_id,): (String,) =
        sqlx::query_as("SELECT id FROM users WHERE email = 'mira@example.com'").fetch_one(&app.state.db).await.unwrap();
    let r = app.post(&format!("/api/orgs/{org}/members/{mira_id}/password-link"), json!({}), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(r.body["reply"].as_str().unwrap().starts_with("250"));
    assert_eq!(app.mails()[0].to, "mira@example.com");
    let token = app.mails()[0].token("reset-password");
    assert_eq!(app.public("/api/auth/password-reset/inspect", json!({ "token": token })).await.status, StatusCode::OK);
    // A member without users:write may not.
    let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users WHERE email = 'jonas@example.com'")
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    let r = app.post(&format!("/api/orgs/{org}/members/{owner_id}/password-link"), json!({}), &mira).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    app.finish().await;
}

// --- The mail server settings ---

#[tokio::test]
async fn settings_from_the_file_are_read_only_and_test_mails_go_out() {
    let app = test_app(Setup::Mail).await;
    let (owner, _) = app.setup().await;
    let view = app.get("/api/admin/mail", &owner).await;
    assert_eq!(view.status, StatusCode::OK, "{}", view.body);
    assert_eq!(view.body["source"], "file");
    assert_eq!(view.body["editable"], false);
    assert_eq!(view.body["settings"]["security"], "none");
    assert_eq!(view.body["publicUrl"], PUBLIC_URL);
    let r = app
        .send(
            Method::PUT,
            "/api/admin/mail",
            Some(json!({ "settings": null, "version": view.body["version"] })),
            Some(&owner),
        )
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "mail.set_in_file"));
    let r = app.post("/api/admin/mail/test", json!({ "to": "lea@example.com" }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(r.body["reply"].as_str().unwrap().starts_with("250"));
    assert!(r.body["tls"].is_null());
    assert!(app.mails()[0].text().contains("Kalzit"));
    let r = app.post("/api/admin/mail/test", json!({ "to": "bounce@example.com" }), &owner).await;
    assert_eq!((r.field(), r.reason()), ("to", "mail.recipient_rejected"));
    app.finish().await;
}

#[tokio::test]
async fn settings_from_the_page_are_checked_before_they_are_saved() {
    let app = test_app(Setup::NoMail).await;
    let (owner, _) = app.setup().await;
    let smtp = FakeSmtp::start().await;
    let view = app.get("/api/admin/mail", &owner).await;
    assert_eq!((view.body["source"].as_str(), view.body["editable"].as_bool()), (Some("default"), Some(true)));
    assert!(view.body["settings"].is_null());
    let settings = |security: &str| {
        json!({ "host": "127.0.0.1", "port": smtp.port, "security": security, "username": "",
                "fromName": "Kalzit", "fromAddress": "kalzit@example.com", "replyTo": "" })
    };
    // The fake server offers no STARTTLS: the save names the field, and nothing is stored.
    let r = app
        .send(
            Method::PUT,
            "/api/admin/mail",
            Some(json!({ "settings": settings("starttls"), "version": 0 })),
            Some(&owner),
        )
        .await;
    assert_eq!((r.field(), r.reason()), ("security", "mail.starttls_missing"), "{}", r.body);
    let r = app
        .post("/api/admin/mail/test", json!({ "settings": settings("starttls"), "to": "x@example.com" }), &owner)
        .await;
    assert_eq!(r.reason(), "mail.starttls_missing");
    let view = app.get("/api/admin/mail", &owner).await;
    assert!(view.body["settings"].is_null());
    // Kalzit's own database and metadata addresses are no mail servers.
    let mut meta = settings("tls");
    meta["host"] = json!("169.254.169.254");
    meta["port"] = json!(465);
    let r =
        app.send(Method::PUT, "/api/admin/mail", Some(json!({ "settings": meta, "version": 0 })), Some(&owner)).await;
    assert_eq!((r.field(), r.reason()), ("host", "target.metadata_address"));
    // A password is never stored or sent back in clear.
    let mut with_user = settings("starttls");
    with_user["username"] = json!("kalzit");
    let r = app.post("/api/admin/mail/test", json!({ "settings": with_user, "to": "x@example.com" }), &owner).await;
    assert_eq!((r.field(), r.reason()), ("password", "mail.password_required"));
    let stored: Vec<(String,)> =
        sqlx::query_as("SELECT ciphertext FROM server_secrets").fetch_all(&app.state.db).await.unwrap();
    assert!(stored.is_empty());
    // A plain relay (no encryption) can be set on the page too; the save checks it and the audit
    // entry says the connection is unencrypted.
    let plain = json!({ "settings": settings("none"), "version": 0 });
    let r = app.send(Method::PUT, "/api/admin/mail", Some(plain), Some(&owner)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["settings"]["security"], "none");
    let r = app.post("/api/admin/mail/test", json!({ "to": "x@example.com" }), &owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(r.body["tls"].is_null());
    assert_eq!(smtp.mails().len(), 1);
    let audit = app.audit().await;
    let (_, summary) = audit.iter().rev().find(|(a, _)| a == "mail.settings_changed").unwrap();
    let summary: serde_json::Value = serde_json::from_str(summary).unwrap();
    assert_eq!((summary["security"].as_str(), summary["encrypted"].as_bool()), (Some("none"), Some(false)));
    drop(smtp);
    app.finish().await;
}

// --- Review findings ---

async fn member_with_role(app: &TestApp, owner: &Session, org: &str, name: &str, email: &str, role: &str) -> Session {
    let s = app.user(owner, name, email).await;
    let r = app.post(&format!("/api/orgs/{org}/members"), json!({ "email": email, "role": role }), owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    s
}

#[tokio::test]
async fn acting_on_invitations_needs_what_they_hand_out() {
    let app = test_app(Setup::NoMail).await;
    let (owner, org) = app.setup().await;
    let r = app
        .post(
            &format!("/api/orgs/{org}/roles"),
            json!({ "name": "Einlader", "permissions": ["users:read", "users:invite", "teams:read", "teams:members", "dashboards:read", "folders:read", "analyses:read", "alerts:read"] }),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let inviter_role = r.body["id"].as_str().unwrap().to_string();
    let mira = member_with_role(&app, &owner, &org, "Mira", "mira@example.com", &inviter_role).await;
    let team = app.post(&format!("/api/orgs/{org}/teams"), json!({ "name": "Leitung" }), &owner).await;
    let team_id = team.body["id"].as_str().unwrap().to_string();
    let r = app
        .send(
            Method::PUT,
            &format!("/api/orgs/{org}/teams/{team_id}/roles"),
            Some(json!({ "roles": ["admin"] })),
            Some(&owner),
        )
        .await;
    assert!(r.status.is_success(), "{}", r.body);

    // The team hands out admin rights Mira does not hold: no invitation into it.
    let r = app
        .post(
            &format!("/api/orgs/{org}/invitations"),
            json!({ "emails": ["x@example.com"], "role": "viewer", "teamId": team_id }),
            &mira,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);

    // Nor may she copy or revoke the owner's invitation of an admin.
    let r = app.invite(&org, &["boss@example.com"], "admin", &owner).await;
    let id = r.body["items"][0]["invitation"]["id"].as_str().unwrap().to_string();
    let copy = app.get(&format!("/api/orgs/{org}/invitations/{id}/link"), &mira).await;
    assert_eq!(copy.status, StatusCode::FORBIDDEN, "{}", copy.body);
    let revoke = app.send(Method::DELETE, &format!("/api/orgs/{org}/invitations/{id}"), None, Some(&mira)).await;
    assert_eq!(revoke.status, StatusCode::FORBIDDEN);
    // Her own invitation of a viewer is hers to handle.
    let r = app.invite(&org, &["viewer@example.com"], "viewer", &mira).await;
    let own = r.body["items"][0]["invitation"]["id"].as_str().unwrap().to_string();
    assert_eq!(app.get(&format!("/api/orgs/{org}/invitations/{own}/link"), &mira).await.status, StatusCode::OK);
    app.finish().await;
}

#[tokio::test]
async fn a_copied_link_makes_an_unconfirmed_account_until_it_confirms_by_mail() {
    let app = test_app(Setup::NoMail).await;
    let (owner, org) = app.setup().await;
    let r = app.invite(&org, &["nora@example.com"], "viewer", &owner).await;
    let link = r.body["items"][0]["link"].as_str().unwrap().to_string();
    let token = link.rsplit('#').next().unwrap().to_string();
    let accepted = app
        .public("/api/auth/invitation/accept", json!({ "token": token, "name": "Nora", "password": PASSWORD }))
        .await;
    assert_eq!(accepted.status, StatusCode::OK, "{}", accepted.body);
    assert_eq!(accepted.body["emailConfirmed"], false);
    let nora = Session { cookie: accepted.session_cookie() };
    let audit = app.audit().await;
    let copied_accept = audit.iter().find(|(a, _)| a == "invitation.accepted").unwrap();
    assert!(copied_accept.1.contains("\"viaCopiedLink\":true"), "{}", copied_accept.1);

    // Another organization cannot add the account by its address.
    let (jonas,): (String,) = sqlx::query_as("SELECT id FROM users WHERE email = 'jonas@example.com'")
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    let r = app.post("/api/admin/orgs", json!({ "name": "Werk Nord", "ownerUserId": jonas }), &owner).await;
    let other = r.body["id"].as_str().unwrap().to_string();
    let r = app
        .post(&format!("/api/orgs/{other}/members"), json!({ "email": "nora@example.com", "role": "viewer" }), &owner)
        .await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "members.invite_instead"));
    // Without a mail server the address cannot be confirmed.
    let r = app.post("/api/me/email-confirmation", json!({}), &nora).await;
    assert_eq!(r.reason(), "mail.reset_unavailable");
    app.finish().await;
}

#[tokio::test]
async fn an_address_is_confirmed_by_mail() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let nora = app.user(&owner, "Nora", "nora@example.com").await;
    sqlx::query("UPDATE users SET email_confirmed = 0 WHERE email = 'nora@example.com'")
        .execute(&app.state.db)
        .await
        .unwrap();
    assert_eq!(app.get("/api/me", &nora).await.body["emailConfirmed"], false);
    let r = app.post("/api/me/email-confirmation", json!({}), &nora).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let token = app.mails()[0].token("confirm-email");
    // Whoever reads the mailbox but is not signed in as the account cannot confirm it: not
    // without a session, and not with another account's session.
    let anonymous = app.public("/api/me/email-confirmation/confirm", json!({ "token": token })).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    let other = app.user(&owner, "Ceo", "ceo@example.com").await;
    let wrong = app.post("/api/me/email-confirmation/confirm", json!({ "token": token }), &other).await;
    assert_eq!((wrong.status, wrong.reason()), (StatusCode::NOT_FOUND, "mail.confirm_invalid"));
    assert_eq!(app.get("/api/me", &nora).await.body["emailConfirmed"], false);
    let done = app.post("/api/me/email-confirmation/confirm", json!({ "token": token }), &nora).await;
    assert_eq!(done.status, StatusCode::NO_CONTENT, "{}", done.body);
    assert_eq!(app.get("/api/me", &nora).await.body["emailConfirmed"], true);
    let again = app.post("/api/me/email-confirmation/confirm", json!({ "token": token }), &nora).await;
    assert_eq!((again.status, again.reason()), (StatusCode::NOT_FOUND, "mail.confirm_invalid"));
    let r = app.post("/api/me/email-confirmation", json!({}), &nora).await;
    assert_eq!(r.reason(), "mail.email_confirmed_already");
    // An account from a mailed invitation is confirmed from the start.
    app.invite(&org, &["ole@example.com"], "viewer", &owner).await;
    let invite = app.mails().iter().find(|m| m.to == "ole@example.com").unwrap().token("invite");
    let accepted = app
        .public("/api/auth/invitation/accept", json!({ "token": invite, "name": "Ole", "password": PASSWORD }))
        .await;
    assert_eq!(accepted.body["emailConfirmed"], true);
    app.finish().await;
}

#[tokio::test]
async fn invitations_are_limited_per_organization_and_addresses_are_checked() {
    let app = test_app(Setup::NoMail).await;
    let (owner, org) = app.setup().await;
    let r = app.invite(&org, &["a<b@example.com"], "viewer", &owner).await;
    assert_eq!((r.field(), r.reason()), ("emails", "mail.address_invalid"));
    for batch in 0..2 {
        let emails: Vec<String> = (0..50).map(|n| format!("p{batch}-{n}@example.com")).collect();
        let r = app
            .post(&format!("/api/orgs/{org}/invitations"), json!({ "emails": emails, "role": "viewer" }), &owner)
            .await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    }
    let r = app.invite(&org, &["one-more@example.com"], "viewer", &owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::TOO_MANY_REQUESTS, "mail.invite_limit"));
    app.finish().await;
}

#[tokio::test]
async fn a_server_admins_password_link_is_for_server_admins() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let ada = member_with_role(&app, &owner, &org, "Ada", "ada@example.com", "admin").await;
    let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users WHERE email = 'jonas@example.com'")
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    // Jonas is a server admin. Made an org admin like Ada, he is not above her in the organization,
    // but his password is still not hers to reset.
    sqlx::query("UPDATE org_members SET role = 'admin' WHERE user_id = $1")
        .bind(&owner_id)
        .execute(&app.state.db)
        .await
        .unwrap();
    let r = app.post(&format!("/api/orgs/{org}/members/{owner_id}/password-link"), json!({}), &ada).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    assert!(app.mails().is_empty());
    app.finish().await;
}

#[tokio::test]
async fn a_team_with_a_team_space_takes_invitations_from_maintainers_and_admins_only() {
    let app = test_app(Setup::NoMail).await;
    let (owner, org) = app.setup().await;
    let r = app
        .post(
            &format!("/api/orgs/{org}/roles"),
            json!({ "name": "Einlader", "permissions": ["users:read", "users:invite", "teams:read", "teams:members",
                    "dashboards:read", "folders:read", "analyses:read"] }),
            &owner,
        )
        .await;
    let inviter_role = r.body["id"].as_str().unwrap().to_string();
    let mira = member_with_role(&app, &owner, &org, "Mira", "mira@example.com", &inviter_role).await;
    let team = app.post(&format!("/api/orgs/{org}/teams"), json!({ "name": "Vertrieb" }), &owner).await;
    let team_id = team.body["id"].as_str().unwrap().to_string();
    let space = app
        .post(&format!("/api/orgs/{org}/folders"), json!({ "name": "Vertrieb", "ownerTeamId": team_id }), &owner)
        .await;
    assert_eq!(space.status, StatusCode::CREATED, "{}", space.body);

    // Mira holds the team's (no) roles, but the team owns a team space: not hers to fill.
    let body = json!({ "emails": ["x@example.com"], "role": "viewer", "teamId": team_id });
    let r = app.post(&format!("/api/orgs/{org}/invitations"), body.clone(), &mira).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);

    // An org admin may, and that access to the team's content is in the audit log.
    let r = app.post(&format!("/api/orgs/{org}/invitations"), body, &owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let id = r.body["items"][0]["invitation"]["id"].as_str().unwrap().to_string();
    let audit = app.audit().await;
    let access = audit.iter().find(|(a, _)| a == "team_space.admin_access").expect("an admin access entry");
    assert!(access.1.contains("invitation.created") && access.1.contains(&id), "{}", access.1);
    app.finish().await;
}

#[tokio::test]
async fn a_new_account_from_an_invitation_sets_up_a_required_second_factor_first() {
    let app = test_app(Setup::NoMail).await;
    let (owner, org) = app.setup().await;
    // Invited first: once the rule holds, the owner (without a second factor) is refused inside
    // the organization too (docs/api/access.md, "Organization sign-in rules").
    let r = app.invite(&org, &["nora@example.com"], "viewer", &owner).await;
    let link = r.body["items"][0]["link"].as_str().unwrap().to_string();
    store_org_setting(&app.state, &org, "security.two_factor_required", "everyone").await;
    let token = link.rsplit('#').next().unwrap();
    let r = app
        .public("/api/auth/invitation/accept", json!({ "token": token, "name": "Nora", "password": PASSWORD }))
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    // No session yet: the second factor is set up first, like at any sign-in.
    assert_eq!(r.body["secondFactor"]["setup"], true, "{}", r.body);
    assert_eq!(r.body["secondFactor"]["requiredBy"]["kind"], "org", "{}", r.body);
    let cookie = r.headers.get(header::SET_COOKIE).map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
    assert!(!cookie.contains("kalzit_session="), "no full session: {cookie}");
    // The account and its membership exist; the invitation is used.
    let (members,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM org_members m JOIN users u ON u.id = m.user_id WHERE u.email = 'nora@example.com'",
    )
    .fetch_one(&app.state.db)
    .await
    .unwrap();
    assert_eq!(members, 1);
    app.finish().await;
}

#[tokio::test]
async fn the_cleanup_removes_links_past_their_retention() {
    let app = test_app(Setup::NoMail).await;
    let (owner, org) = app.setup().await;
    let now = app.clock.now_ms();
    let r = app.invite(&org, &["old@example.com", "fresh@example.com"], "viewer", &owner).await;
    let items = r.body["items"].as_array().unwrap().clone();
    let id_of = |email: &str| {
        items.iter().find(|i| i["invitation"]["email"] == email).unwrap()["invitation"]["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let (old, fresh) = (id_of("old@example.com"), id_of("fresh@example.com"));
    // One invitation ended long ago, the other just now; a reset link was used two days ago.
    sqlx::query("UPDATE invitations SET expires_at = $1 WHERE id = $2")
        .bind(now - 100 * 86_400_000_i64)
        .bind(&old)
        .execute(&app.state.db)
        .await
        .unwrap();
    sqlx::query("UPDATE invitations SET expires_at = $1 WHERE id = $2")
        .bind(now - 1)
        .bind(&fresh)
        .execute(&app.state.db)
        .await
        .unwrap();
    let (user,): (String,) = sqlx::query_as("SELECT id FROM users").fetch_one(&app.state.db).await.unwrap();
    sqlx::query(
        "INSERT INTO password_resets (token_hash, user_id, email, password_fingerprint, created_at, expires_at, used_at) \
         VALUES ('h1', $1, 'jonas@example.com', 'f', $2, $3, $3), ('h2', $1, 'jonas@example.com', 'f', $4, $5, NULL)",
    )
    .bind(&user)
    .bind(now - 3 * 86_400_000_i64)
    .bind(now - 2 * 86_400_000_i64)
    .bind(now)
    .bind(now + 3_600_000)
    .execute(&app.state.db)
    .await
    .unwrap();

    let changed = kalzit::mail::cleanup::run(&app.state.db, now).await.unwrap();
    assert!(changed >= 3, "{changed}");
    let invitations: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, token_ciphertext FROM invitations").fetch_all(&app.state.db).await.unwrap();
    assert_eq!(invitations.len(), 1, "the long expired invitation is gone");
    assert_eq!(invitations[0], (fresh, None), "the just expired one keeps its row but not its sealed link");
    let resets: Vec<(String,)> =
        sqlx::query_as("SELECT token_hash FROM password_resets").fetch_all(&app.state.db).await.unwrap();
    assert_eq!(resets, vec![("h2".to_string(),)], "the used link is gone, the live one stays");
    app.finish().await;
}

#[tokio::test]
async fn links_that_came_by_mail_confirm_the_address() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let paul = app.user(&owner, "Paul", "paul@example.com").await;
    let lea = app.user(&owner, "Lea", "lea@example.com").await;
    sqlx::query("UPDATE users SET email_confirmed = 0 WHERE email IN ('paul@example.com', 'lea@example.com')")
        .execute(&app.state.db)
        .await
        .unwrap();
    // A mailed invitation, accepted with the account's session.
    app.invite(&org, &["paul@example.com"], "viewer", &owner).await;
    let token = app.mails().iter().find(|m| m.to == "paul@example.com").unwrap().token("invite");
    let r = app.send(Method::POST, "/api/auth/invitation/accept", Some(json!({ "token": token })), Some(&paul)).await;
    assert_eq!(r.body["emailConfirmed"], true, "{}", r.body);
    // A password reset by mail.
    app.public("/api/auth/password-reset", json!({ "email": "lea@example.com" })).await;
    app.state.mail.settle().await;
    let token = app.mails().iter().find(|m| m.to == "lea@example.com").unwrap().token("reset-password");
    let r = app.public("/api/auth/password-reset/complete", json!({ "token": token, "password": NEW_PASSWORD })).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let (confirmed,): (i64,) = sqlx::query_as("SELECT email_confirmed FROM users WHERE email = 'lea@example.com'")
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    assert_eq!(confirmed, 1);
    drop(lea);
    app.finish().await;
}

#[tokio::test]
async fn second_factor_notices_go_by_mail() {
    let app = test_app(Setup::Mail).await;
    let (_, _) = app.setup().await;
    let (user,): (String,) = sqlx::query_as("SELECT id FROM users").fetch_one(&app.state.db).await.unwrap();
    kalzit::auth::second_factor::notify(&app.state, &user, kalzit::auth::second_factor::Notice::Reset);
    app.state.mail.settle().await;
    let mails = app.mails();
    assert_eq!(mails.len(), 1);
    assert_eq!(mails[0].to, "jonas@example.com");
    assert!(mails[0].text().contains("zurückgesetzt"), "{}", mails[0].text());
    app.finish().await;
}

/// A change of the server-admin role goes by mail to every other enabled server admin, never to
/// the person acting or the person changed; a person a server admin put into an organization is
/// told so (docs/api/access.md, "Server administration"; RG-11, board Access084 D4).
#[tokio::test]
async fn server_admin_changes_and_direct_adds_are_told_by_mail() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    for (name, email) in
        [("Bea Berg", "bea@example.com"), ("Cara Clausen", "cara@example.com"), ("Dan Dorn", "dan@example.com")]
    {
        app.user(&owner, name, email).await;
    }
    // Bea is another server admin, Cara a locked one.
    sqlx::query("UPDATE users SET is_server_admin = 1 WHERE email IN ('bea@example.com', 'cara@example.com')")
        .execute(&app.state.db)
        .await
        .unwrap();
    sqlx::query("UPDATE users SET disabled = 1 WHERE email = 'cara@example.com'").execute(&app.state.db).await.unwrap();
    let id = |email: &'static str| {
        let db = app.state.db.clone();
        async move {
            let (id,): (String,) =
                sqlx::query_as("SELECT id FROM users WHERE email = $1").bind(email).fetch_one(&db).await.unwrap();
            id
        }
    };
    let (jonas, dan) = (id("jonas@example.com").await, id("dan@example.com").await);

    kalzit::mail::notify_server_admin_change(&app.state, &jonas, &dan, true);
    app.state.mail.settle().await;
    let mails = app.mails();
    assert_eq!(mails.iter().map(|m| m.to.as_str()).collect::<Vec<_>>(), ["bea@example.com"]);
    // Lines are wrapped at 72 characters.
    let flat = |m: &Mail| m.text().split_whitespace().collect::<Vec<_>>().join(" ");
    let text = flat(&mails[0]);
    assert!(text.contains("Jonas Albers hat Dan Dorn zum Server-Admin gemacht"), "{text}");
    assert!(text.contains(&format!("{PUBLIC_URL}/admin/server/audit")), "{text}");
    kalzit::mail::notify_server_admin_change(&app.state, &jonas, &dan, false);
    app.state.mail.settle().await;
    assert!(flat(&app.mails()[1]).contains("Jonas Albers hat Dan Dorn die Rolle Server-Admin genommen"));

    kalzit::mail::notify_added_by_server_admin(&app.state, &jonas, &dan, &org, "editor");
    app.state.mail.settle().await;
    let mails = app.mails();
    assert_eq!((mails.len(), mails[2].to.as_str()), (3, "dan@example.com"));
    let text = flat(&mails[2]);
    assert!(text.contains("Müller & Söhne") && text.contains("Jonas Albers hat dich als Server-Admin"), "{text}");
    // A locked account hears nothing.
    let cara = id("cara@example.com").await;
    kalzit::mail::notify_added_by_server_admin(&app.state, &jonas, &cara, &org, "viewer");
    app.state.mail.settle().await;
    assert_eq!(app.mails().len(), 3);
    app.finish().await;
}

/// Service accounts get no mail: their made-up address cannot be invited, asked for a password
/// link or sent one by an admin.
#[tokio::test]
async fn service_accounts_get_no_invitations_or_password_links() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let r = app
        .post(&format!("/api/orgs/{org}/service-accounts"), json!({ "name": "bot", "role": "viewer" }), &owner)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let id = r.body["id"].as_str().unwrap().to_string();
    let (email, confirmed): (String, i64) = sqlx::query_as("SELECT email, email_confirmed FROM users WHERE id = $1")
        .bind(&id)
        .fetch_one(&app.state.db)
        .await
        .unwrap();
    assert_eq!(confirmed, 0, "its address is no confirmed mailbox");

    let r = app.invite(&org, &[email.as_str()], "viewer", &owner).await;
    assert_eq!((r.status, r.reason()), (StatusCode::UNPROCESSABLE_ENTITY, "mail.address_invalid"), "{}", r.body);
    let r = app.public("/api/auth/password-reset", json!({ "email": email })).await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "answers like any address");
    let r = app.post(&format!("/api/orgs/{org}/members/{id}/password-link"), json!({}), &owner).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    app.state.mail.settle().await;
    assert!(app.mails().is_empty(), "no mail at all");
    let (links,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM password_resets").fetch_one(&app.state.db).await.unwrap();
    let (invitations,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM invitations").fetch_one(&app.state.db).await.unwrap();
    assert_eq!((links, invitations), (0, 0));
    app.finish().await;
}

/// Stores an organization setting directly, as an admin signed in through a provider (and with a
/// second factor) would; the API refuses rules that would lock out the password session saving
/// them (docs/api/access.md, "Organization sign-in rules").
async fn store_org_setting(state: &kalzit::app::AppState, org: &str, key: &str, value: &str) {
    sqlx::query(
        "INSERT INTO org_settings (org_id, key, value, version, updated_by, updated_at) VALUES ($1, $2, $3, 1, NULL, 0) \
         ON CONFLICT (org_id, key) DO UPDATE SET value = excluded.value, version = org_settings.version + 1",
    )
    .bind(org)
    .bind(key)
    .bind(serde_json::Value::from(value).to_string())
    .execute(&state.db)
    .await
    .unwrap();
    kalzit::settings::cache(state).invalidate(Some(org));
}

/// An invitation gives what its role gave when it was made: a custom role widened since refuses it
/// (RG-29). A team joined by accepting is in the organization's log as `team.member_added` (RG-33).
#[tokio::test]
async fn a_role_grown_since_the_invitation_refuses_it_and_team_joins_are_logged() {
    let app = test_app(Setup::Mail).await;
    let (owner, org) = app.setup().await;
    let team = app.post(&format!("/api/orgs/{org}/teams"), json!({ "name": "Vertrieb" }), &owner).await;
    let team_id = team.body["id"].as_str().unwrap().to_string();
    let role = app
        .post(&format!("/api/orgs/{org}/roles"), json!({ "name": "Lesen", "permissions": ["dashboards:read"] }), &owner)
        .await;
    assert_eq!(role.status, StatusCode::CREATED, "{}", role.body);
    let role_id = role.body["id"].as_str().unwrap().to_string();
    let r = app
        .post(
            &format!("/api/orgs/{org}/invitations"),
            json!({ "emails": ["ole@example.com", "nora@example.com"], "role": role_id, "teamId": team_id }),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    let mails = app.mails();
    let token_of = |to: &str| mails.iter().find(|m| m.to == to).expect("a mail").token("invite");
    let (ole, nora) = (token_of("ole@example.com"), token_of("nora@example.com"));

    // Accepted while the role is as invited: a member, and in the team, with a log entry there.
    let accepted =
        app.public("/api/auth/invitation/accept", json!({ "token": ole, "name": "Ole", "password": PASSWORD })).await;
    assert_eq!(accepted.status, StatusCode::OK, "{}", accepted.body);
    let ole_id = accepted.body["id"].as_str().unwrap().to_string();
    let logged: Vec<(String,)> =
        sqlx::query_as("SELECT summary FROM audit_events WHERE org_id = $1 AND action = 'team.member_added'")
            .bind(&org)
            .fetch_all(&app.state.db)
            .await
            .unwrap();
    assert_eq!(logged.len(), 1, "{logged:?}");
    let summary: Value = serde_json::from_str(&logged[0].0).unwrap();
    assert_eq!(
        (&summary["via"], &summary["userId"], &summary["teamId"]),
        (&json!("invitation"), &json!(ole_id), &json!(team_id))
    );

    // The role grows: the other invitation gives more than its inviter chose, and is refused.
    let r = app
        .send(
            Method::PATCH,
            &format!("/api/orgs/{org}/roles/{role_id}"),
            Some(json!({ "permissions": ["dashboards:read", "dashboards:write"] })),
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let refused =
        app.public("/api/auth/invitation/accept", json!({ "token": nora, "name": "Nora", "password": PASSWORD })).await;
    assert_eq!((refused.status, refused.reason()), (StatusCode::CONFLICT, "mail.invite_outgrown"), "{}", refused.body);
    let made: Option<(String,)> = sqlx::query_as("SELECT id FROM users WHERE email = 'nora@example.com'")
        .fetch_optional(&app.state.db)
        .await
        .unwrap();
    assert!(made.is_none(), "no account for a refused invitation");

    // Back as invited, the invitation works again.
    let r = app
        .send(
            Method::PATCH,
            &format!("/api/orgs/{org}/roles/{role_id}"),
            Some(json!({ "permissions": ["dashboards:read"] })),
            Some(&owner),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let accepted =
        app.public("/api/auth/invitation/accept", json!({ "token": nora, "name": "Nora", "password": PASSWORD })).await;
    assert_eq!(accepted.status, StatusCode::OK, "{}", accepted.body);
    app.finish().await;
}

// --- A new address for an account (RG-15) ---

impl TestApp {
    async fn id_of(&self, who: &Session) -> String {
        self.get("/api/me", who).await.body["id"].as_str().unwrap().to_string()
    }

    async fn email_of(&self, id: &str) -> String {
        let (email,): (String,) =
            sqlx::query_as("SELECT email FROM users WHERE id = $1").bind(id).fetch_one(&self.state.db).await.unwrap();
        email
    }
}

#[tokio::test]
async fn a_new_address_counts_once_its_owner_confirms_the_link() {
    let app = test_app(Setup::Mail).await;
    let (admin, _org) = app.setup().await;
    let nora = app.user(&admin, "Nora", "nora@example.com").await;
    let mira = app.user(&admin, "Mira", "mira@example.com").await;
    let nora_id = app.id_of(&nora).await;
    let path = format!("/api/admin/users/{nora_id}/email");

    // Only server admins; the same address and one another account has are refused.
    let r = app.post(&path, json!({ "email": "nora.neu@example.com" }), &mira).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.body);
    let r = app.post(&path, json!({ "email": " NORA@example.com" }), &admin).await;
    assert_eq!((r.status, r.reason(), r.field()), (StatusCode::UNPROCESSABLE_ENTITY, "users.email_same", "email"));
    let r = app.post(&path, json!({ "email": "mira@example.com" }), &admin).await;
    assert_eq!((r.status, r.field()), (StatusCode::CONFLICT, "email"), "{}", r.body);
    let r = app.post(&path, json!({ "email": "not an address" }), &admin).await;
    assert_eq!((r.status, r.field()), (StatusCode::UNPROCESSABLE_ENTITY, "email"), "{}", r.body);
    assert!(app.mails().is_empty());

    // The link goes to the new address, a notice to the old one; the old one stays until then.
    let r = app.post(&path, json!({ "email": "Nora.Neu@example.com" }), &admin).await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "{}", r.body);
    assert_eq!(r.body["pendingEmail"], "nora.neu@example.com");
    let mails = app.mails();
    assert_eq!(mails.len(), 2, "{mails:?}");
    let link = mails.iter().find(|m| m.to.contains("nora.neu@example.com")).expect("a link to the new address");
    let notice = mails.iter().find(|m| m.to.contains("nora@example.com")).expect("a notice to the old address");
    assert!(!notice.text().contains("/confirm-email#"), "no link in the notice: {}", notice.text());
    let token = link.token("confirm-email");
    assert_eq!(app.email_of(&nora_id).await, "nora@example.com");
    let r = app.get(&format!("/api/admin/users/{nora_id}"), &admin).await;
    assert_eq!(r.body["pendingEmail"]["email"], "nora.neu@example.com", "{}", r.body);

    // Another signed-in account cannot use the link; its owner can, once.
    let r = app.post("/api/me/email-confirmation/confirm", json!({ "token": token }), &mira).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    let r = app.post("/api/me/email-confirmation/confirm", json!({ "token": token }), &nora).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.body);
    assert_eq!(app.email_of(&nora_id).await, "nora.neu@example.com");
    let r = app.post("/api/me/email-confirmation/confirm", json!({ "token": token }), &nora).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    assert_eq!(app.login("nora.neu@example.com", PASSWORD).await.status, StatusCode::OK);
    assert_eq!(app.login("nora@example.com", PASSWORD).await.status, StatusCode::UNAUTHORIZED);
    let actions: Vec<String> = app.audit().await.into_iter().map(|(a, _)| a).collect();
    for action in ["user.email_change_requested", "user.email_changed"] {
        assert!(actions.iter().any(|a| a == action), "{action}: {actions:?}");
    }
    app.finish().await;
}

#[tokio::test]
async fn a_withdrawn_or_expired_address_change_does_nothing() {
    let app = test_app(Setup::Mail).await;
    let (admin, _org) = app.setup().await;
    let nora = app.user(&admin, "Nora", "nora@example.com").await;
    let nora_id = app.id_of(&nora).await;
    let path = format!("/api/admin/users/{nora_id}/email");
    let r = app.post(&path, json!({ "email": "nora.neu@example.com" }), &admin).await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "{}", r.body);
    let first = app.mails().iter().find(|m| m.to.contains("nora.neu@")).unwrap().token("confirm-email");

    // Withdrawn: the link no longer works and the account shows no waiting address.
    let r = app.send(Method::DELETE, &path, None, Some(&admin)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(r.body.get("pendingEmail").is_none(), "{}", r.body);
    let r = app.post("/api/me/email-confirmation/confirm", json!({ "token": first }), &nora).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    assert!(app.audit().await.iter().any(|(a, _)| a == "user.email_change_cancelled"));

    // Expired after a day.
    let r = app.post(&path, json!({ "email": "nora.neu@example.com" }), &admin).await;
    assert_eq!(r.status, StatusCode::ACCEPTED, "{}", r.body);
    let second = app.mails().iter().rev().find(|m| m.to.contains("nora.neu@")).unwrap().token("confirm-email");
    app.clock.advance_ms(24 * 3_600_000 + 1);
    let r = app.post("/api/me/email-confirmation/confirm", json!({ "token": second }), &nora).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.body);
    assert_eq!(app.email_of(&nora_id).await, "nora@example.com");
    app.finish().await;
}

#[tokio::test]
async fn an_address_change_needs_a_mail_server() {
    let app = test_app(Setup::NoMail).await;
    let (admin, _org) = app.setup().await;
    let nora = app.user(&admin, "Nora", "nora@example.com").await;
    let nora_id = app.id_of(&nora).await;
    let path = format!("/api/admin/users/{nora_id}/email");
    let r = app.post(&path, json!({ "email": "nora.neu@example.com" }), &admin).await;
    assert_eq!((r.status, r.reason()), (StatusCode::CONFLICT, "mail.reset_unavailable"), "{}", r.body);
    app.finish().await;
}

#[tokio::test]
async fn an_address_that_scim_manages_is_changed_there() {
    let app = test_app(Setup::Mail).await;
    let (admin, org) = app.setup().await;
    let nora = app.user(&admin, "Nora", "nora@example.com").await;
    let nora_id = app.id_of(&nora).await;
    sqlx::query(
        "INSERT INTO scim_users (org_id, user_id, user_name, user_name_key, attributes, created_at, updated_at) \
         VALUES ($1, $2, 'nora', 'nora', '{}', 1, 1)",
    )
    .bind(&org)
    .bind(&nora_id)
    .execute(&app.state.db)
    .await
    .unwrap();
    let path = format!("/api/admin/users/{nora_id}/email");
    let r = app.post(&path, json!({ "email": "nora.neu@example.com" }), &admin).await;
    assert_eq!((r.status, r.reason(), r.field()), (StatusCode::CONFLICT, "users.email_managed", "email"), "{}", r.body);
    assert_eq!(r.body["error"]["params"]["by"], "SCIM", "{}", r.body);
    assert!(!app.mails().iter().any(|m| m.to.contains("nora.neu@")));
    assert_eq!(app.email_of(&nora_id).await, "nora@example.com");
    app.finish().await;
}
