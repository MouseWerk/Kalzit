//! The audit log. Every change of rights, settings, data sources, dashboards and every sign-in is
//! recorded with `record`, inside the transaction of the change, so a change without its audit
//! entry cannot be committed.

use std::future::Future;

use serde_json::Value;

/// One entry. `action` is `<area>.<verb>` (`setup.completed`, `auth.signed_in`, `team.created`).
/// `summary` must never contain secrets (passwords, tokens, connection strings with credentials).
pub struct AuditEvent<'a> {
    pub org_id: Option<&'a str>,
    pub actor_user_id: Option<&'a str>,
    pub actor_address: Option<String>,
    pub action: &'a str,
    pub resource_type: Option<&'a str>,
    pub resource_id: Option<&'a str>,
    pub summary: Value,
    pub at_ms: i64,
}

/// The API token a request was made with (`auth::api_token`): its id and visible prefix, never the
/// token itself.
#[derive(Clone, Debug)]
pub struct ActingToken {
    pub id: String,
    pub prefix: String,
}

tokio::task_local! {
    static TOKEN: ActingToken;
    static SERVER_ADMIN: ();
}

/// Runs a request made through a server admin's reach into an organization they reach by their
/// flag (`authz::AccessVia::ServerAdmin`): every entry `record` writes meanwhile is marked
/// `via_server_admin`, with `viaServerAdmin: true` in its summary.
pub async fn as_server_admin<F: Future>(f: F) -> F::Output {
    SERVER_ADMIN.scope((), f).await
}

/// Whether the request being handled runs through server-admin reach.
pub fn acting_as_server_admin() -> bool {
    SERVER_ADMIN.try_with(|_| ()).is_ok()
}

/// Runs `f` marked as for `as_server_admin` when `via_server_admin`: for work that runs with the
/// context of a person outside a request (a report run, a public link answered with its creator's
/// context, `auth::server_admin::background_ctx`).
pub async fn as_server_admin_if<F: Future>(via_server_admin: bool, f: F) -> F::Output {
    if via_server_admin { as_server_admin(f).await } else { f.await }
}

/// `f` with the marks of the request being handled (its API token, server-admin reach), for work
/// a handler spawns as its own task or streams after it returned: task-locals do not reach there
/// by themselves, so every entry that work writes is marked as the request's own.
pub fn carry<F: Future>(f: F) -> impl Future<Output = F::Output> {
    let token = acting_token();
    let via_server_admin = acting_as_server_admin();
    async move {
        match token {
            Some(token) => with_token(token, f).await,
            None => as_server_admin_if(via_server_admin, f).await,
        }
    }
}

/// Runs a request made with an API token: every entry `record` writes meanwhile names the token
/// next to its service account, whichever handler writes it.
pub async fn with_token<F: Future>(token: ActingToken, f: F) -> F::Output {
    TOKEN.scope(token, f).await
}

/// The token of the request being handled, if it was made with one.
pub fn acting_token() -> Option<ActingToken> {
    TOKEN.try_with(Clone::clone).ok()
}

pub async fn record(conn: &mut sqlx::AnyConnection, event: &AuditEvent<'_>) -> Result<(), sqlx::Error> {
    record_with_id(conn, &uuid::Uuid::now_v7().to_string(), event).await
}

/// What stands for an email address in a summary, which never holds one: an HMAC of the
/// address (lowercase, trimmed) with the server's signing key, as 32 hex digits. The same address
/// gives the same value while the secrets key stays, so entries about it can be found together.
pub fn email_hash(state: &crate::app::AppState, email: &str) -> String {
    let normal = email.trim().to_lowercase();
    let mac = state.secrets.sign(format!("kalzit-audit-email\0{normal}").as_bytes());
    hex::encode(&mac[..16])
}

/// Records `events` together in a transaction of their own, for entries outside a change's
/// transaction (a refusal whose transaction was rolled back): all of them or none.
pub async fn record_all(db: &sqlx::AnyPool, events: &[AuditEvent<'_>]) -> Result<(), sqlx::Error> {
    let mut tx = crate::db::begin(db).await?;
    for event in events {
        record(&mut tx, event).await?;
    }
    crate::db::commit(tx).await
}

/// `record` with the entry's id chosen by the caller, for an entry a later one names (the closing
/// entry of a rate-limited address's refused API tokens, `auth::api_token`).
pub async fn record_with_id(
    conn: &mut sqlx::AnyConnection,
    id: &str,
    event: &AuditEvent<'_>,
) -> Result<(), sqlx::Error> {
    let token = acting_token();
    let via_server_admin = acting_as_server_admin();
    let mut summary = event.summary.clone();
    if via_server_admin && let Some(fields) = summary.as_object_mut() {
        fields.insert("viaServerAdmin".into(), Value::Bool(true));
    }
    sqlx::query(
        "INSERT INTO audit_events (id, org_id, actor_user_id, actor_address, action, resource_type, resource_id, \
         summary, created_at, actor_token_id, actor_token_prefix, via_server_admin) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
    )
    .bind(id)
    .bind(event.org_id)
    .bind(event.actor_user_id)
    .bind(event.actor_address.as_deref())
    .bind(event.action)
    .bind(event.resource_type)
    .bind(event.resource_id)
    .bind(summary.to_string())
    .bind(event.at_ms)
    .bind(token.as_ref().map(|t| t.id.clone()))
    .bind(token.as_ref().map(|t| t.prefix.clone()))
    .bind(i64::from(via_server_admin))
    .execute(conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Work a request spawns keeps the request's marks only through `carry`: a task-local does not
    /// reach a spawned task by itself.
    #[tokio::test]
    async fn spawned_work_keeps_the_marks_of_its_request_through_carry() {
        let (plain, carried) = as_server_admin(async {
            let plain = tokio::spawn(async { acting_as_server_admin() }).await.unwrap();
            let carried = tokio::spawn(carry(async { acting_as_server_admin() })).await.unwrap();
            (plain, carried)
        })
        .await;
        assert!(!plain && carried);
        let token = ActingToken { id: "t".into(), prefix: "kz_t".into() };
        let seen = with_token(token, async {
            tokio::spawn(carry(async { (acting_token().map(|t| t.id), acting_as_server_admin()) })).await.unwrap()
        })
        .await;
        assert_eq!(seen, (Some("t".to_string()), false));
        assert!(!tokio::spawn(carry(async { acting_as_server_admin() })).await.unwrap());
        assert!(as_server_admin_if(true, async { acting_as_server_admin() }).await);
        assert!(!as_server_admin_if(false, async { acting_as_server_admin() }).await);
    }
}
