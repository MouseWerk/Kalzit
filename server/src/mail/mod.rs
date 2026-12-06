//! Mail: the mail server's settings, the SMTP client, the messages and their texts, and the
//! one-time links invitations and password resets send (docs/ARCHITECTURE.md, "Mail, invitations
//! and password reset").

pub mod cleanup;
pub mod links;
pub mod message;
pub mod settings;
pub mod smtp;
pub mod templates;

#[cfg(test)]
mod fake;

use std::sync::Arc;

use crate::app::AppState;
use crate::auth::ratelimit::{Capacity, RateLimiter};
use crate::error::{ApiError, ApiResult};
use crate::plugins::connector::OwnEndpoints;

/// Password reset requests per client address (IPv4 address, IPv6 /64) in `RESET_WINDOW_SECS`.
pub const RESET_PER_ADDRESS: u32 = 10;
/// ... per network (IPv4 /24, IPv6 /48).
pub const RESET_PER_NETWORK: u32 = 30;
pub const RESET_WINDOW_SECS: u64 = 15 * 60;
/// Password reset mails per account (by email, whether or not an account has it) per hour.
pub const RESET_PER_ACCOUNT: u32 = 3;
pub const RESET_ACCOUNT_WINDOW_SECS: u64 = 60 * 60;
/// Links that were unknown, used or expired, per client address in `RESET_WINDOW_SECS`.
pub const LINK_FAILURES: u32 = 20;
/// Invitations (addresses, new or sent again) per organization per hour.
pub const INVITES_PER_ORG: u32 = 100;
/// Password links admins send to one member per hour.
pub const MEMBER_LINKS: u32 = 5;
/// Mails sent in the background at the same time (password links); beyond, a request's mail is
/// dropped with a warning in the log. The answer never depends on it.
const MAX_BACKGROUND_MAILS: usize = 32;

/// The mail parts of the server's state: the rate limits of password resets and links, and what
/// connections to the mail server need.
pub struct Mail {
    pub reset_address: RateLimiter,
    pub reset_network: RateLimiter,
    pub reset_account: RateLimiter,
    pub link_failures: RateLimiter,
    /// Invitations per organization (`INVITES_PER_ORG`).
    pub invites: RateLimiter,
    /// Password links admins send to a member, per member (`MEMBER_LINKS`): apart from the
    /// requests anyone can make, so those never use up an admin's sending and the other way round.
    pub member_links: RateLimiter,
    own: tokio::sync::OnceCell<Arc<OwnEndpoints>>,
    tls: tokio::sync::OnceCell<Arc<rustls::ClientConfig>>,
    background: Arc<tokio::sync::Semaphore>,
}

impl Default for Mail {
    fn default() -> Self {
        Self {
            reset_address: RateLimiter::new(RESET_PER_ADDRESS, RESET_WINDOW_SECS, Capacity::LARGE),
            reset_network: RateLimiter::new(RESET_PER_NETWORK, RESET_WINDOW_SECS, Capacity::LARGE),
            // Anyone can make up emails, so the table is bounded; a full table counts nothing new
            // rather than refusing, so it answers alike for every email.
            reset_account: RateLimiter::new(RESET_PER_ACCOUNT, RESET_ACCOUNT_WINDOW_SECS, Capacity::LARGE),
            link_failures: RateLimiter::new(LINK_FAILURES, RESET_WINDOW_SECS, Capacity::LARGE),
            invites: RateLimiter::new(INVITES_PER_ORG, 3600, Capacity::SMALL),
            member_links: RateLimiter::new(MEMBER_LINKS, 3600, Capacity::SMALL),
            own: tokio::sync::OnceCell::new(),
            tls: tokio::sync::OnceCell::new(),
            background: Arc::new(tokio::sync::Semaphore::new(MAX_BACKGROUND_MAILS)),
        }
    }
}

impl Mail {
    /// Runs `task` (a mail sent after the answer went out) as background work of the server, so
    /// a stop aborts it. Skipped when too many are running already.
    pub fn spawn(&self, state: &AppState, task: impl Future<Output = ()> + Send + 'static) {
        let Ok(permit) = self.background.clone().try_acquire_owned() else {
            tracing::warn!("too many mails are being sent at the moment; one mail was not sent");
            return;
        };
        state.background.spawn(async move {
            let _permit = permit;
            task.await;
        });
    }

    /// Waits until no background mail is in flight (tests).
    pub async fn settle(&self) {
        let _all = self.background.acquire_many(MAX_BACKGROUND_MAILS as u32).await;
    }
}

/// How to reach the mail server now: the target rules in force, Kalzit's own endpoints and the
/// platform's certificates.
pub async fn connector(state: &AppState) -> ApiResult<smtp::Connector> {
    let policy = state.datasources.policy(state).await?;
    let config = state.config.clone();
    let own = state.mail.own.get_or_init(|| async move { Arc::new(OwnEndpoints::from_config(&config)) }).await.clone();
    let tls = state
        .mail
        .tls
        .get_or_try_init(|| async { smtp::platform_tls().map(Arc::new) })
        .await
        .map_err(|e| ApiError::internal("TLS for mail", e))?
        .clone();
    Ok(smtp::Connector { policy, own, tls, step_timeout: smtp::STEP_TIMEOUT })
}

/// The public address links point to (`server.public_url` with `server.base_path`), without a
/// trailing slash.
pub fn public_url(state: &AppState) -> Option<String> {
    state.config.public_base()
}

/// The server's host, as mails name their sender.
pub fn host(state: &AppState) -> String {
    public_url(state)
        .and_then(|u| url::Url::parse(&u).ok())
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "Kalzit".to_string())
}

/// What every mail of this server carries (`templates::Brand`): the product name
/// (`appearance.product_name`), the host, the image in the header (the server's own logo when a
/// mail can carry it, else Kalzit's mark; none when `mail.mark_image` is off) and the button in
/// the server's accent when its label reads.
pub async fn brand(state: &AppState) -> ApiResult<templates::Brand> {
    let product = crate::settings::get(state, "appearance.product_name").await?;
    let product = product.as_str().map(str::trim).filter(|p| !p.is_empty()).unwrap_or(templates::KALZIT).to_string();
    let with_image = crate::settings::get(state, "mail.mark_image").await?.as_bool().unwrap_or(true);
    let mark = if with_image {
        let logo: Option<(String, String)> =
            sqlx::query_as("SELECT content_type, data FROM branding_logo WHERE id = 'server'")
                .fetch_optional(&state.db)
                .await?;
        match logo {
            // An own logo the mail cannot carry leaves the name alone, never Kalzit's mark beside it.
            Some((content_type, data)) => {
                use base64::Engine;
                base64::engine::general_purpose::STANDARD
                    .decode(data)
                    .ok()
                    .and_then(|bytes| templates::Mark::logo(&content_type, bytes))
            }
            None => Some(templates::Mark::kalzit()),
        }
    } else {
        None
    };
    let accent = crate::settings::get(state, "appearance.accent").await?;
    let button = templates::Button::for_accent(accent.as_str().unwrap_or("copper"));
    Ok(templates::Brand { product, host: host(state), mark, button })
}

/// A link to a page of the UI with the token in the fragment, which browsers never send to a
/// server: it stays out of access logs, proxies and `Referer`.
pub fn link(public: &str, page: &str, token: &str) -> String {
    format!("{public}/{page}#{token}")
}

/// Whether links can be sent by mail: a mail server and the public address are set.
pub async fn can_send_links(state: &AppState) -> ApiResult<bool> {
    Ok(public_url(state).is_some() && settings::effective(state).await?.configured())
}

/// The language of mails to a user: their own choice, else the server's default.
pub async fn language(state: &AppState, user_id: Option<&str>) -> ApiResult<templates::Lang> {
    if let Some(user_id) = user_id {
        let chosen: Option<(Option<String>,)> =
            sqlx::query_as("SELECT language FROM user_preferences WHERE user_id = $1")
                .bind(user_id)
                .fetch_optional(&state.db)
                .await?;
        if let Some((Some(language),)) = chosen {
            return Ok(templates::Lang::parse(&language));
        }
    }
    let default = crate::settings::get(state, "appearance.default_language").await?;
    Ok(templates::Lang::parse(default.as_str().unwrap_or("en")))
}

/// The time zone mails of an organization name times in: the organization's, else the server's;
/// `None` when neither names one (then UTC).
pub async fn time_zone(state: &AppState, org_id: Option<&str>) -> ApiResult<Option<String>> {
    if let Some(org_id) = org_id {
        let value = crate::settings::get_org(state, org_id, "appearance.time_zone").await?;
        if let Some(zone) = value.as_str().filter(|z| *z != "inherit" && *z != "browser") {
            return Ok(Some(zone.to_string()));
        }
    }
    let value = crate::settings::get(state, "appearance.time_zone").await?;
    Ok(value.as_str().filter(|z| *z != "browser").map(str::to_string))
}

/// Tells a person by mail about a change of their second factor (`auth::second_factor::notify`):
/// in the background, in their language, when the server can send mail. Nothing is sent
/// otherwise; the audit log is the record.
pub fn notify_second_factor(state: &AppState, user_id: &str, notice: crate::auth::second_factor::Notice) {
    let background = state.clone();
    let user_id = user_id.to_string();
    state.mail.spawn(state, async move {
        let run = async {
            let effective = settings::effective(&background).await?;
            if !effective.configured() {
                return Ok(());
            }
            // A service account's address is made up; it gets no mail.
            let row: Option<(String,)> =
                sqlx::query_as("SELECT email FROM users WHERE id = $1 AND disabled = 0 AND service_account = 0")
                    .bind(&user_id)
                    .fetch_optional(&background.db)
                    .await?;
            let Some((email,)) = row else { return Ok(()) };
            let lang = language(&background, Some(&user_id)).await?;
            let at = templates::moment(background.clock.now_ms(), time_zone(&background, None).await?.as_deref(), lang);
            let content = templates::second_factor_notice(lang, &brand(&background).await?, notice, &at);
            send(&background, &effective, &email, &content).await.map_err(smtp::SendError::into_api)?;
            Ok::<(), ApiError>(())
        };
        if let Err(e) = run.await {
            tracing::warn!(user = %user_id, "a second factor notice was not sent: {}", e.message);
        }
    });
}

/// Tells every other enabled server admin by mail that `actor_id` gave (`granted`) or took the
/// server-admin role of `user_id` (docs/api/access.md, "Server administration"): in the
/// background, each in their language, when the server can send mail. The person acting and the
/// person changed get none; the audit log has the entry either way.
pub fn notify_server_admin_change(state: &AppState, actor_id: &str, user_id: &str, granted: bool) {
    let background = state.clone();
    let (actor_id, user_id) = (actor_id.to_string(), user_id.to_string());
    state.mail.spawn(state, async move {
        let run = async {
            let effective = settings::effective(&background).await?;
            if !effective.configured() {
                return Ok(());
            }
            let names: Vec<(String, String)> = sqlx::query_as("SELECT id, name FROM users WHERE id IN ($1, $2)")
                .bind(&actor_id)
                .bind(&user_id)
                .fetch_all(&background.db)
                .await?;
            let name_of = |id: &str| names.iter().find(|(i, _)| i == id).map(|(_, n)| n.clone()).unwrap_or_default();
            let (actor, person) = (name_of(&actor_id), name_of(&user_id));
            let admins: Vec<(String, String)> = sqlx::query_as(
                "SELECT id, email FROM users WHERE is_server_admin = 1 AND disabled = 0 AND service_account = 0 \
                 AND id <> $1 AND id <> $2 ORDER BY id",
            )
            .bind(&actor_id)
            .bind(&user_id)
            .fetch_all(&background.db)
            .await?;
            let now = background.clock.now_ms();
            let zone = time_zone(&background, None).await?;
            let brand = brand(&background).await?;
            let audit = public_url(&background).map(|p| format!("{p}/admin/server/audit"));
            for (admin_id, email) in admins {
                let lang = language(&background, Some(&admin_id)).await?;
                let at = templates::moment(now, zone.as_deref(), lang);
                let content =
                    templates::server_admin_changed(lang, &brand, &actor, &person, granted, &at, audit.as_deref());
                if let Err(e) = send(&background, &effective, &email, &content).await {
                    tracing::warn!(admin = %admin_id, "a server-admin notice was not sent: {}", e.message);
                }
            }
            Ok::<(), ApiError>(())
        };
        if let Err(e) = run.await {
            tracing::warn!(user = %user_id, "a server-admin notice was not sent: {}", e.message);
        }
    });
}

/// Tells `user_id` by mail that the server admin `actor_id` added them to `org_id` with a role
/// (docs/api/access.md, "Server admins in every organization"): in the background, in their
/// language, when the server can send mail.
pub fn notify_added_by_server_admin(state: &AppState, actor_id: &str, user_id: &str, org_id: &str, role: &str) {
    let background = state.clone();
    let (actor_id, user_id, org_id, role) =
        (actor_id.to_string(), user_id.to_string(), org_id.to_string(), role.to_string());
    state.mail.spawn(state, async move {
        let run = async {
            let effective = settings::effective(&background).await?;
            if !effective.configured() {
                return Ok(());
            }
            let row: Option<(String,)> =
                sqlx::query_as("SELECT email FROM users WHERE id = $1 AND disabled = 0 AND service_account = 0")
                    .bind(&user_id)
                    .fetch_optional(&background.db)
                    .await?;
            let Some((email,)) = row else { return Ok(()) };
            let actor: Option<(String,)> = sqlx::query_as("SELECT name FROM users WHERE id = $1")
                .bind(&actor_id)
                .fetch_optional(&background.db)
                .await?;
            let org: Option<(String,)> = sqlx::query_as("SELECT name FROM orgs WHERE id = $1")
                .bind(&org_id)
                .fetch_optional(&background.db)
                .await?;
            let Some((org,)) = org else { return Ok(()) };
            let role_name: Option<(String,)> = sqlx::query_as("SELECT name FROM roles WHERE org_id = $1 AND id = $2")
                .bind(&org_id)
                .bind(&role)
                .fetch_optional(&background.db)
                .await?;
            let lang = language(&background, Some(&user_id)).await?;
            let role = templates::role_label(lang, &role, &role_name.map(|(n,)| n).unwrap_or_else(|| role.clone()));
            let link = public_url(&background);
            let content = templates::added_to_org(
                lang,
                &brand(&background).await?,
                &actor.map(|(n,)| n).unwrap_or_default(),
                &org,
                &role,
                link.as_deref(),
            );
            send(&background, &effective, &email, &content).await.map_err(smtp::SendError::into_api)?;
            Ok::<(), ApiError>(())
        };
        if let Err(e) = run.await {
            tracing::warn!(user = %user_id, "a notice about a new organization was not sent: {}", e.message);
        }
    });
}

/// Tells every enabled server admin by mail that the break-glass admin `user_id` signed in with a
/// password (docs/api/sso.md): in the background, each in their language, when the server can send
/// mail. The audit log has the entry either way.
pub fn notify_break_glass(state: &AppState, user_id: &str, address: std::net::IpAddr) {
    let background = state.clone();
    let user_id = user_id.to_string();
    state.mail.spawn(state, async move {
        let run = async {
            let effective = settings::effective(&background).await?;
            if !effective.configured() {
                return Ok(());
            }
            let who: Option<(String,)> = sqlx::query_as("SELECT name FROM users WHERE id = $1")
                .bind(&user_id)
                .fetch_optional(&background.db)
                .await?;
            let Some((name,)) = who else { return Ok(()) };
            let admins: Vec<(String, String)> =
                sqlx::query_as("SELECT id, email FROM users WHERE is_server_admin = 1 AND disabled = 0 ORDER BY id")
                    .fetch_all(&background.db)
                    .await?;
            let now = background.clock.now_ms();
            let zone = time_zone(&background, None).await?;
            let brand = brand(&background).await?;
            let audit = public_url(&background).map(|p| format!("{p}/admin/audit"));
            for (admin_id, email) in admins {
                let lang = language(&background, Some(&admin_id)).await?;
                let at = templates::moment(now, zone.as_deref(), lang);
                let content =
                    templates::break_glass_sign_in(lang, &brand, &name, &address.to_string(), &at, audit.as_deref());
                if let Err(e) = send(&background, &effective, &email, &content).await {
                    tracing::warn!(admin = %admin_id, "the break-glass notice was not sent: {}", e.message);
                }
            }
            Ok::<(), ApiError>(())
        };
        if let Err(e) = run.await {
            tracing::warn!(user = %user_id, "the break-glass notice was not sent: {}", e.message);
        }
    });
}

/// Tells every enabled server admin by mail that the sync of the LDAP provider `provider` halted
/// before disabling `would` of `accounts` accounts (docs/api/sso.md, "Sync"): in the background,
/// each in their language, when the server can send mail.
pub fn notify_ldap_sync_halted(state: &AppState, provider: &str, would: usize, accounts: usize, threshold: u8) {
    let background = state.clone();
    let provider = provider.to_string();
    state.mail.spawn(state, async move {
        let run = async {
            let effective = settings::effective(&background).await?;
            if !effective.configured() {
                return Ok(());
            }
            let admins: Vec<(String, String)> =
                sqlx::query_as("SELECT id, email FROM users WHERE is_server_admin = 1 AND disabled = 0 ORDER BY id")
                    .fetch_all(&background.db)
                    .await?;
            let brand = brand(&background).await?;
            let sign_in = public_url(&background).map(|p| format!("{p}/settings/signin"));
            for (admin_id, email) in admins {
                let lang = language(&background, Some(&admin_id)).await?;
                let content = templates::ldap_sync_halted(
                    lang,
                    &brand,
                    &provider,
                    would,
                    accounts,
                    threshold,
                    sign_in.as_deref(),
                );
                if let Err(e) = send(&background, &effective, &email, &content).await {
                    tracing::warn!(admin = %admin_id, "the sync notice was not sent: {}", e.message);
                }
            }
            Ok::<(), ApiError>(())
        };
        if let Err(e) = run.await {
            tracing::warn!("the sync notice was not sent: {}", e.message);
        }
    });
}

/// Sends `content` to `to` with the settings in force.
pub async fn send(
    state: &AppState,
    effective: &settings::Effective,
    to: &str,
    content: &message::Content,
) -> Result<smtp::Delivered, smtp::SendError> {
    send_with(state, effective, to, content, &[], None).await
}

/// `send` with files attached and a one-click unsubscribe address (reports).
pub async fn send_with(
    state: &AppState,
    effective: &settings::Effective,
    to: &str,
    content: &message::Content,
    attachments: &[message::Attachment],
    unsubscribe: Option<&str>,
) -> Result<smtp::Delivered, smtp::SendError> {
    let Some(smtp_settings) = &effective.settings else {
        return Err(not_configured());
    };
    let connector = connector(state).await.map_err(|e| internal_send_error(&e.message))?;
    let data = message::Message {
        from_name: &smtp_settings.from_name,
        from_address: &smtp_settings.from_address,
        to,
        reply_to: Some(smtp_settings.reply_to.as_str()),
        content,
        attachments,
        unsubscribe,
        date_ms: state.clock.now_ms(),
    }
    .render();
    let hello = smtp::hello_name(state.config.server.public_url.as_deref());
    let mail = smtp::Outgoing { from: &smtp_settings.from_address, to, data: &data };
    smtp::deliver(&connector, smtp_settings, effective.password.as_deref().map(|p| p.as_str()), &hello, Some(&mail))
        .await
}

fn not_configured() -> smtp::SendError {
    smtp::SendError {
        field: None,
        reason: "mail.not_configured",
        params: Default::default(),
        message: "no mail server is set up".into(),
        connection: true,
    }
}

fn internal_send_error(message: &str) -> smtp::SendError {
    smtp::SendError {
        field: None,
        reason: "mail.connection_lost",
        params: [("detail".to_string(), message.to_string())].into(),
        message: message.to_string(),
        connection: true,
    }
}

/// Tells the admins and owners of `org_id` that the creator of its SCIM token lost the admin
/// permissions there (RG-34): in the background, each in their language, when the server can send
/// mail. The audit log has the entry either way.
/// The people of `org_id` who hold the admin permissions there, through a built-in or a custom
/// role and their teams' roles, as `(id, email)`: those told about the organization's SCIM token.
pub async fn org_admins(db: &sqlx::AnyPool, org_id: &str) -> ApiResult<Vec<(String, String)>> {
    let members: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT u.id, u.email, m.role FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 \
         AND u.disabled = 0 AND u.service_account = 0 ORDER BY u.id",
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;
    let admin = crate::authz::BuiltinRole::Admin.permissions();
    let mut out = Vec::new();
    for (user_id, email, role) in members {
        let held = crate::authz::effective_permissions(db, &user_id, org_id, &role).await?;
        if admin.is_subset(&held) {
            out.push((user_id, email));
        }
    }
    Ok(out)
}

pub fn notify_scim_creator_lost_admin(state: &AppState, org_id: &str, creator_id: &str) {
    let background = state.clone();
    let (org_id, creator_id) = (org_id.to_string(), creator_id.to_string());
    state.mail.spawn(state, async move {
        let run = async {
            let effective = settings::effective(&background).await?;
            if !effective.configured() {
                return Ok(());
            }
            let org: Option<(String,)> = sqlx::query_as("SELECT name FROM orgs WHERE id = $1")
                .bind(&org_id)
                .fetch_optional(&background.db)
                .await?;
            let Some((org,)) = org else { return Ok(()) };
            let creator: Option<(String,)> = sqlx::query_as("SELECT name FROM users WHERE id = $1")
                .bind(&creator_id)
                .fetch_optional(&background.db)
                .await?;
            let creator = creator.map(|(n,)| n).unwrap_or_default();
            let recipients = org_admins(&background.db, &org_id).await?;
            let link = public_url(&background);
            for (user_id, email) in recipients {
                let lang = language(&background, Some(&user_id)).await?;
                let content = templates::scim_creator_lost_admin(
                    lang,
                    &brand(&background).await?,
                    &org,
                    &creator,
                    link.as_deref(),
                );
                send(&background, &effective, &email, &content).await.map_err(smtp::SendError::into_api)?;
            }
            Ok::<(), ApiError>(())
        };
        if let Err(e) = run.await {
            tracing::warn!(org = %org_id, "a notice about the SCIM token's creator was not sent: {}", e.message);
        }
    });
}
