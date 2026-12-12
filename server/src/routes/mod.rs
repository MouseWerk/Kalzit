pub mod about;
pub mod acme;
pub mod admin_accounts;
pub mod admin_orgs;
pub mod admin_settings;
pub mod admin_summary;
pub mod admin_users;
pub mod ai;
pub mod ai_calls;
pub mod ai_chat;
pub mod alerting;
pub mod analyses;
pub mod annotations;
pub mod apps;
pub mod audit;
pub mod auth;
pub mod backups;
pub mod branding;
pub mod dashboards;
pub mod datasources;
pub mod email_confirmation;
pub mod exploration_sharing;
pub mod explorations;
pub mod explore_history;
pub mod export;
pub mod folders;
pub mod grants;
pub mod graph_actions;
pub mod graph_results;
pub mod graph_stream;
#[cfg(test)]
mod graph_tests;
pub mod health;
pub mod home;
pub mod instances;
pub mod invitations;
pub mod ldap;
pub mod library_panels;
pub mod live;
#[cfg(test)]
mod live_tests;
pub mod mail;
pub mod map;
pub mod me;
pub mod members;
pub mod network;
pub mod orgs;
pub mod outbound_proxy;
pub mod panel_plugins;
pub mod panel_state;
pub mod passkey_sign_in;
pub mod password_reset;
pub mod playlists;
pub mod plugins;
pub mod preferences;
pub mod provisioning;
pub mod query;
pub mod query_cache;
pub mod registration;
pub mod reports;
pub mod roles;
pub mod saml;
pub mod second_factor;
pub mod security;
pub mod service_accounts;
pub mod setup;
pub mod sharing;
pub mod sign_ins;
pub mod sso;
pub mod support;
pub mod table;
pub mod team_context;
pub mod teams;
pub mod updates;
pub mod usage;

use serde::Serialize;

use crate::auth::SessionUser;
use crate::error::{ApiError, ApiResult};

/// Every API route, from each area's table. New areas add their `routes()` here.
pub fn all() -> Vec<table::RouteDef> {
    [
        setup::routes(),
        about::routes(),
        auth::routes(),
        sso::routes(),
        ldap::routes(),
        saml::routes(),
        second_factor::routes(),
        passkey_sign_in::routes(),
        security::routes(),
        orgs::routes(),
        admin_settings::routes(),
        network::routes(),
        outbound_proxy::routes(),
        acme::routes(),
        branding::routes(),
        audit::routes(),
        folders::routes(),
        dashboards::routes(),
        analyses::routes(),
        annotations::routes(),
        library_panels::routes(),
        playlists::routes(),
        datasources::routes(),
        query::routes(),
        // Graph queries as a stream and the results held on the server (board Graph087).
        graph_stream::routes(),
        graph_results::routes(),
        query_cache::routes(),
        instances::routes(),
        explore_history::routes(),
        explorations::routes(),
        exploration_sharing::routes(),
        live::routes(),
        export::routes(),
        graph_actions::routes(),
        members::routes(),
        service_accounts::routes(),
        teams::routes(),
        team_context::routes(),
        roles::routes(),
        grants::routes(),
        admin_users::routes(),
        admin_accounts::routes(),
        admin_orgs::routes(),
        me::routes(),
        sign_ins::routes(),
        home::routes(),
        admin_summary::routes(),
        panel_state::routes(),
        panel_plugins::routes(),
        apps::routes(),
        preferences::routes(),
        updates::routes(),
        backups::routes(),
        ai::routes(),
        ai_calls::routes(),
        ai_chat::routes(),
        alerting::routes(),
        reports::routes(),
        provisioning::routes(),
        plugins::routes(),
        // Mail, invitations and password reset (docs/api/mail.md).
        mail::routes(),
        invitations::routes(),
        password_reset::routes(),
        email_confirmation::routes(),
        // Self-registration (docs/api/mail.md, "Self-registration").
        registration::routes(),
        usage::routes(),
        // Public links and snapshots (docs/api/sharing.md).
        sharing::routes(),
        // Map images for map panels and graphs laid out on a map (docs/api/map.md).
        map::routes(),
    ]
    .into_iter()
    .flatten()
    .collect()
}

const MAX_NAME_CHARS: usize = 100;
/// RFC 5321 limit for a forward path.
pub const MAX_EMAIL_CHARS: usize = 254;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Me {
    pub id: String,
    pub email: String,
    pub name: String,
    pub is_server_admin: bool,
    /// False for an account made from an invitation link that was passed on rather than mailed,
    /// until its owner confirms the address (`routes::email_confirmation`).
    pub email_confirmed: bool,
    pub orgs: Vec<OrgMembership>,
    /// For server admins: the organizations they opened last through server-admin reach without
    /// being a member there, newest first (`auth::server_admin::recent_orgs`); empty otherwise.
    pub server_admin_orgs: Vec<crate::auth::server_admin::RecentOrg>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct OrgMembership {
    pub id: String,
    pub name: String,
    /// A built-in role name or a custom role id.
    pub role: String,
    /// The role's display name: a custom role's name, the key of a built-in one.
    pub role_name: String,
}

/// Reads through `db`: a pooled connection, or, after a change, the change's transaction before
/// its commit.
pub async fn me(db: &mut sqlx::AnyConnection, user: SessionUser) -> ApiResult<Me> {
    let (confirmed,): (i64,) =
        sqlx::query_as("SELECT email_confirmed FROM users WHERE id = $1").bind(&user.id).fetch_one(&mut *db).await?;
    let mut orgs: Vec<OrgMembership> = sqlx::query_as(
        "SELECT o.id, o.name, m.role, COALESCE(r.name, m.role) AS role_name FROM org_members m \
         JOIN orgs o ON o.id = m.org_id LEFT JOIN roles r ON r.org_id = m.org_id AND r.id = m.role \
         WHERE m.user_id = $1 AND o.deleted_at IS NULL",
    )
    .bind(&user.id)
    .fetch_all(&mut *db)
    .await?;
    orgs.sort_by(|a, b| crate::collation::compare(&a.name, &b.name).then_with(|| a.id.cmp(&b.id)));
    let server_admin_orgs = if user.is_server_admin != 0 {
        crate::auth::server_admin::recent_orgs(&mut *db, &user.id).await?
    } else {
        Vec::new()
    };
    Ok(Me {
        id: user.id,
        email: user.email,
        name: user.name,
        is_server_admin: user.is_server_admin != 0,
        email_confirmed: confirmed != 0,
        orgs,
        server_admin_orgs,
    })
}

/// Trims and lowercases an email address and checks its rough shape. Delivery is what proves an
/// address; this only rejects obvious typos.
pub fn normalize_email(raw: &str) -> ApiResult<String> {
    let email = raw.trim().to_lowercase();
    // The UI applies exactly these rules before sending; keep both in step.
    let valid = email.chars().count() <= MAX_EMAIL_CHARS
        // `%` (an old source-routing mark) never belongs in an address people type, and keeps
        // addresses free of SQL `LIKE` wildcards.
        && !email.chars().any(|c| c.is_whitespace() || c.is_control() || c == '%')
        && matches!(email.split_once('@'), Some((local, domain))
            if !local.is_empty() && !domain.contains('@') && domain.contains('.')
                && !domain.starts_with('.') && !domain.ends_with('.'));
    if valid { Ok(email) } else { Err(ApiError::validation("email is not a valid address")) }
}

/// The form two addresses are compared in: the local part lowercased and the domain mapped by
/// IDNA (UTS #46, which also unifies NFC and NFD), so `anna@bücher.example` and
/// `anna@xn--bcher-kva.example` are one address. An address IDNA cannot map (a local part outside
/// ASCII) is compared as stored.
pub fn email_key(email: &str) -> String {
    crate::sso::oidc::matching_email(email).unwrap_or_else(|| email.to_string())
}

/// Whether two addresses are one (`email_key`).
pub fn same_email(a: &str, b: &str) -> bool {
    a == b || email_key(a) == email_key(b)
}

/// The accounts whose address is `email` in any of its forms (`email_key`), service accounts
/// included: `(id, service_account)`. Accounts keep the form they were made with, so the
/// candidates are those with the same local part, and the domain is compared in Rust.
pub async fn all_accounts_with_email(conn: &mut sqlx::AnyConnection, email: &str) -> ApiResult<Vec<(String, bool)>> {
    Ok(email_matches(conn, email).await?.into_iter().map(|(id, _, service)| (id, service)).collect())
}

/// `all_accounts_with_email` with each account's stored address: `(id, email, service_account)`.
async fn email_matches(conn: &mut sqlx::AnyConnection, email: &str) -> ApiResult<Vec<(String, String, bool)>> {
    let key = email_key(email);
    // Only an address with a local part has other forms; anything else (an empty login, a name
    // without `@`) is looked up exactly, so no anonymous request reads more than its own row.
    let Some(prefix) = key.rsplit_once('@').filter(|(local, _)| !local.is_empty()).map(|(l, _)| format!("{l}@")) else {
        let rows: Vec<(String, String, i64)> =
            sqlx::query_as("SELECT id, email, service_account FROM users WHERE email = $1 ORDER BY id")
                .bind(email)
                .fetch_all(conn)
                .await?;
        return Ok(rows.into_iter().map(|(id, stored, service)| (id, stored, service != 0)).collect());
    };
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id, email, service_account FROM users \
         WHERE email = $1 OR email = $2 OR substr(email, 1, length($3)) = $3 ORDER BY id",
    )
    .bind(email)
    .bind(&key)
    .bind(&prefix)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|(_, stored, _)| stored == email || email_key(stored) == key)
        .map(|(id, stored, service)| (id, stored, service != 0))
        .collect())
}

/// The one person (no service account) whose address is `email` in any of its forms, for the
/// places that look an account up by its address (sign-in, password links, adding members): the
/// account with exactly this address, else the only one with another form of it. `None` when
/// there is none, or when several have other forms of it and none has this one. `email` is the
/// address as typed (trimmed and lowercased), so of two accounts left from before with two forms
/// of one address each signs in with its own.
pub async fn person_with_email(conn: &mut sqlx::AnyConnection, email: &str) -> ApiResult<Option<String>> {
    // The exact address first, on the index: the common case reads one row.
    let exact: Option<(String,)> = sqlx::query_as("SELECT id FROM users WHERE email = $1 AND service_account = 0")
        .bind(email)
        .fetch_optional(&mut *conn)
        .await?;
    if let Some((id,)) = exact {
        return Ok(Some(id));
    }
    let people: Vec<(String, String, bool)> =
        email_matches(conn, email).await?.into_iter().filter(|(_, _, service)| !service).collect();
    if let Some((id, _, _)) = people.iter().find(|(_, stored, _)| stored == email) {
        return Ok(Some(id.clone()));
    }
    Ok(match people.as_slice() {
        [(id, _, _)] => Some(id.clone()),
        _ => None,
    })
}

/// Serializes the creation of accounts with one address in any of its forms (`email_key`), and
/// changes of an account's address to it, until the transaction ends, so the check that no form
/// of it is taken and the write cannot race a request for another form. Every such path takes it:
/// an admin's new account, an accepted invitation, a provider's sign-in, SCIM and the directory
/// sync. SQLite transactions are serialized already (`db::begin`); PostgreSQL
/// takes an advisory lock on the address's key.
pub async fn lock_email(conn: &mut sqlx::AnyConnection, email: &str) -> ApiResult<()> {
    if conn.backend_name() == "SQLite" {
        return Ok(());
    }
    // FNV-1a over the key, so every form of the address takes the same lock.
    let hash = email_key(email)
        .bytes()
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    let key = i64::from_ne_bytes(hash.to_ne_bytes());
    // `pg_advisory_xact_lock` returns void, which the `Any` driver cannot read; counting the row works.
    sqlx::query("SELECT COUNT(*) FROM (SELECT pg_advisory_xact_lock($1)) AS locked").bind(key).execute(conn).await?;
    Ok(())
}

/// The people (no service accounts) whose address is `email` in any of its forms.
pub async fn accounts_with_email(conn: &mut sqlx::AnyConnection, email: &str) -> ApiResult<Vec<String>> {
    Ok(all_accounts_with_email(conn, email)
        .await?
        .into_iter()
        .filter(|(_, service)| !service)
        .map(|(id, _)| id)
        .collect())
}

pub fn clean_name(raw: &str, what: &str) -> ApiResult<String> {
    let name = raw.trim();
    let chars = name.chars().count();
    if chars == 0 || chars > MAX_NAME_CHARS {
        return Err(ApiError::validation(format!("{what} needs 1 to {MAX_NAME_CHARS} characters"))
            .because("request.name_length")
            .param("field", what)
            .param("max", MAX_NAME_CHARS));
    }
    if name.chars().any(char::is_control) {
        return Err(ApiError::validation(format!("{what} contains control characters"))
            .because("request.name_control_characters")
            .param("field", what));
    }
    Ok(name.to_string())
}

pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Streaming and self-bounded routes are left out of the request timeout; normal routes get it.
    #[test]
    fn only_normal_routes_get_the_request_timeout() {
        use axum::http::Method;
        let timed = |method: Method, path: &str| {
            let def = all().into_iter().find(|d| d.method == method && d.path == path);
            def.unwrap_or_else(|| panic!("{method} {path} is declared")).request_timeout
        };
        for (method, path) in [
            (Method::GET, "/orgs/{orgId}/live"),
            (Method::POST, "/orgs/{orgId}/export"),
            (Method::POST, "/orgs/{orgId}/ai/chats/{chatId}/messages"),
            (Method::POST, "/orgs/{orgId}/query"),
            (Method::POST, "/admin/updates/upload"),
            (Method::POST, "/admin/updates/backups"),
            (Method::POST, "/admin/updates/apply"),
            (Method::POST, "/admin/updates/rollback"),
            (Method::POST, "/admin/plugins"),
            (Method::POST, "/admin/ai/providers/{providerId}/test"),
            (Method::GET, "/orgs/{orgId}/datasources/{datasourceId}/schema"),
        ] {
            assert!(!timed(method.clone(), path), "{method} {path} has no request timeout");
        }
        assert!(timed(Method::GET, "/orgs/{orgId}/dashboards"));
        assert!(timed(Method::POST, "/orgs/{orgId}/dashboards"));
        // Plain reads and changes in the same modules keep it.
        for (method, path) in [
            (Method::GET, "/orgs/{orgId}/datasources"),
            (Method::GET, "/orgs/{orgId}/ai/chats"),
            (Method::PATCH, "/admin/plugin-host"),
            (Method::PUT, "/admin/updates/schedule"),
        ] {
            assert!(timed(method.clone(), path), "{method} {path} has the request timeout");
        }
    }

    #[test]
    fn email_forms_compare_as_one() {
        let nfc = "anna@b\u{fc}cher.example";
        let nfd = "anna@bu\u{308}cher.example";
        assert_eq!(email_key(nfc), "anna@xn--bcher-kva.example");
        assert!(same_email(nfc, "anna@xn--bcher-kva.example"));
        assert!(same_email("anna@xn--bcher-kva.example", nfc));
        assert!(same_email(nfd, nfc));
        assert!(!same_email("anna@bucher.example", nfc));
        assert_eq!(email_key("j\u{f6}rg@example.de"), "j\u{f6}rg@example.de");
    }

    #[test]
    fn email_is_normalized() {
        assert_eq!(normalize_email("  Jörg@Example.DE ").unwrap(), "jörg@example.de");
        for bad in [
            "",
            "a",
            "a@b",
            "@b.de",
            "a@.de",
            "a@b.",
            "a b@c.de",
            "a@b@c.de",
            "ada@exa\u{0}mple.com",
            "a\u{85}b@c.de",
            "a%b@c.de",
        ] {
            assert!(normalize_email(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn names_are_trimmed_and_bounded() {
        assert_eq!(clean_name("  Müller GmbH ", "name").unwrap(), "Müller GmbH");
        assert!(clean_name("   ", "name").is_err());
        assert!(clean_name(&"x".repeat(101), "name").is_err());
        assert!(clean_name("a\u{0007}b", "name").is_err());
    }
}

#[cfg(test)]
mod access_guard {
    use crate::authz::Access;

    /// Routes anyone may call, as "METHOD path". Adding one here is a reviewed decision.
    const PUBLIC: &[&str] = &[
        "GET /setup",
        "POST /setup",
        // Rate-limited per address like setup itself, which checks the same code.
        "POST /setup/check",
        "POST /auth/login",
        "POST /auth/logout",
        // Single sign-on (docs/api/sso.md): the buttons of the sign-in page, the start of a sign-in
        // through a provider (rate-limited per address) and the break-glass form (its own limit on
        // top of the sign-in limits).
        "GET /auth/providers",
        "GET /auth/sso/{slug}/start",
        "POST /auth/login/local",
        // The second step of a sign-in: each needs the half-signed-in state of its cookie
        // (`auth::second_factor`), and the codes count against the account's lockout.
        "GET /auth/second-factor",
        "POST /auth/second-factor",
        "POST /auth/second-factor/passkey",
        "POST /auth/second-factor/setup/totp",
        "POST /auth/second-factor/setup/passkey",
        "POST /auth/second-factor/setup",
        // The account's password after a provider linked its identity by email (`second_factor`).
        "POST /auth/second-factor/password",
        // Signing in with a passkey alone (`passkey_sign_in`): starts are limited per address and
        // keep a row for five minutes; answers count against the address's sign-in budget.
        "POST /auth/passkey/options",
        "POST /auth/passkey",
        // What the sign-in page shows anyway: product name, logo, sign-in texts and default look.
        "GET /branding",
        "GET /branding/logo",
        // Invitation and password links (docs/api/mail.md): the token is the credential; unknown
        // tokens count against the client address, requests for a link are limited per address,
        // network and account and answer alike for every address.
        "POST /auth/invitation",
        "POST /auth/invitation/accept",
        // Public links and snapshots (docs/api/sharing.md): the token is the credential, checked
        // with its creator's current rights on every request; limited per address and per token,
        // and every token that does not work answers alike.
        "GET /public/dashboards/{token}",
        "POST /public/dashboards/{token}/panels/{panelId}/query",
        // A graph panel's answer as a stream and the result the link holds for all its visitors
        // (`routes::sharing`, board Graph087 D18), under the same checks.
        "POST /public/dashboards/{token}/panels/{panelId}/query/stream",
        "GET /public/dashboards/{token}/graph/results/{resultId}",
        "POST /public/dashboards/{token}/graph/results/{resultId}/summary",
        "POST /public/dashboards/{token}/graph/results/{resultId}/open",
        "POST /public/dashboards/{token}/graph/results/{resultId}/search",
        "POST /public/dashboards/{token}/graph/results/{resultId}/rows",
        // Map images for a public link that shows a map (`routes::map`).
        "GET /public/dashboards/{token}/map",
        "GET /public/dashboards/{token}/map/tiles/{z}/{x}/{y}",
        "GET /public/snapshots/{token}",
        // Public links and snapshots of explorations (`exploration_sharing`), under the same rules.
        "GET /public/explorations/{token}",
        "GET /public/exploration-snapshots/{token}",
        "GET /auth/password-reset",
        "POST /auth/password-reset",
        "POST /auth/password-reset/inspect",
        "POST /auth/password-reset/complete",
        // Self-registration (docs/api/mail.md): off unless a server admin turns it on; starts take
        // only the address, are limited per client address, email address and server and answer
        // alike for every address; the link is the credential, with the password set there.
        "GET /auth/registration",
        "POST /auth/registration",
        "POST /auth/registration/confirm",
        // The one-click unsubscribe of report mails to addresses outside the organization
        // (docs/guide/reports.md): the signed token names the report and a hash of the address.
        "GET /reports/unsubscribe/{token}",
        "POST /reports/unsubscribe/{token}",
    ];
    /// Routes for any signed-in user, regardless of organization.
    const AUTHENTICATED: &[&str] = &[
        "GET /about",
        // Whether map images are on, and the images themselves (`routes::map`).
        "GET /map",
        "GET /map/tiles/{z}/{x}/{y}",
        "GET /me",
        "PATCH /me",
        "POST /me/password",
        "GET /me/sessions",
        "DELETE /me/sessions/{sessionId}",
        "POST /me/sessions/revoke-others",
        // Leaves one of the user's own organizations (`routes::me`).
        "DELETE /me/orgs/{orgId}",
        // The user's own recent sign-ins only (`routes::sign_ins`).
        "GET /me/sign-ins",
        "GET /me/preferences",
        "PATCH /me/preferences",
        // Sends the user's own address a confirmation link (docs/api/mail.md).
        "POST /me/email-confirmation",
        // Confirms with the link's token, for the signed-in account the link was made for only.
        "POST /me/email-confirmation/confirm",
        "GET /me/security",
        "POST /me/security/confirm",
        "POST /me/security/confirm/passkey",
        "POST /me/security/confirm/provider",
        "POST /me/security/confirm/password",
        "POST /me/security/totp/setup",
        "POST /me/security/totp",
        "DELETE /me/security/totp",
        "POST /me/security/passkeys/setup",
        "POST /me/security/passkeys",
        "PATCH /me/security/passkeys/{passkeyId}",
        "DELETE /me/security/passkeys/{passkeyId}",
        "POST /me/security/recovery-codes",
    ];

    /// The path layout decides the access rule, so a route cannot be scoped to an organization
    /// without the membership check, and an org route cannot be declared public by mistake.
    #[test]
    fn every_route_has_the_access_its_path_implies() {
        for def in super::all() {
            let segments: Vec<&str> = def.path.trim_start_matches('/').split('/').collect();
            let first = segments[0];
            let key = format!("{} {}", def.method, def.path);
            match def.access {
                Access::Public => assert!(PUBLIC.contains(&key.as_str()), "{key} is public but not listed"),
                Access::Authenticated => {
                    assert!(AUTHENTICATED.contains(&key.as_str()), "{key} needs a session but is not listed")
                }
                Access::ServerAdmin => assert_eq!(first, "admin", "{}: ServerAdmin routes live under /admin", def.path),
                Access::OrgMember | Access::Org(_) => assert!(
                    first == "orgs" && segments.get(1) == Some(&"{orgId}"),
                    "{}: organization routes are /orgs/{{orgId}}/...",
                    def.path
                ),
            }
            if first == "orgs" {
                assert!(
                    matches!(def.access, Access::Org(_) | Access::OrgMember),
                    "{} lacks the membership check",
                    def.path
                );
            }
            if first == "admin" {
                assert!(matches!(def.access, Access::ServerAdmin), "{} must be ServerAdmin", def.path);
            }
        }
    }
}
