//! Organizations in the trash and quotas per organization (docs/api/access.md, "Deleting an
//! organization" and "Quotas"; board Access084, frames 2 to 4 and 16; rights audit RG-6, RG-40).
//!
//! A deleted organization rests in the trash for the server's trash period: nobody reaches it
//! (`routes::table` answers `404` for its routes), its public links, reports, alerts, SCIM and
//! service account tokens are off, and a server admin may restore it. Then the purge job removes it
//! with everything that belongs to it.

use serde::Serialize;
use serde_json::json;

use crate::app::AppState;
use crate::error::{ApiError, ApiResult};

/// Days a deleted organization stays in the trash when the setting is missing.
pub const TRASH_DAYS: i64 = 30;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// The trash period in force now (`orgs.trash_retention_days`).
pub async fn trash_days(state: &AppState) -> ApiResult<i64> {
    let value = crate::settings::get(state, "orgs.trash_retention_days").await?;
    Ok(value.as_i64().filter(|d| *d >= 1).unwrap_or(TRASH_DAYS))
}

/// Whether `org_id` is in the trash. An unknown organization is not.
pub async fn is_deleted<'c, E>(db: E, org_id: &str) -> ApiResult<bool>
where
    E: sqlx::Executor<'c, Database = sqlx::Any>,
{
    let row: Option<(Option<i64>,)> =
        sqlx::query_as("SELECT deleted_at FROM orgs WHERE id = $1").bind(org_id).fetch_optional(db).await?;
    Ok(matches!(row, Some((Some(_),))))
}

/// What deleting an organization takes, counted when the dialog opens (board frame 4).
#[derive(Serialize, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Deletion {
    pub name: String,
    pub dashboards: i64,
    pub datasources: i64,
    pub alert_rules: i64,
    pub reports: i64,
    pub teams: i64,
    pub service_accounts: i64,
    pub tokens: i64,
    pub public_links: i64,
    pub members: i64,
    /// Members who belong to no other organization: they are left without a workspace.
    pub members_only_here: i64,
    /// The only organization on the server (D3: allowed).
    pub last_organization: bool,
    pub trash_days: i64,
    /// What the caller confirms the deletion with besides the name: `serverAdmin` (the server
    /// admin's second factor), `secondFactor` (the owner's, within the last minutes), `password`
    /// (an owner without a second factor types their password) or `provider` (an owner without a
    /// second factor and without a password signs in at their provider again).
    pub confirm_with: &'static str,
    /// For `provider`: whether this session signed in at the provider again within the last
    /// minutes, so the deletion can be confirmed now.
    pub signed_in_again: bool,
}

pub async fn deletion(state: &AppState, org_id: &str) -> ApiResult<Deletion> {
    let db = &state.db;
    let name: Option<(String,)> = sqlx::query_as("SELECT name FROM orgs WHERE id = $1 AND deleted_at IS NULL")
        .bind(org_id)
        .fetch_optional(db)
        .await?;
    let Some((name,)) = name else { return Err(ApiError::not_found()) };
    let count = |sql: &'static str| async move {
        let (n,): (i64,) = sqlx::query_as(sql).bind(org_id).fetch_one(db).await?;
        Ok::<i64, ApiError>(n)
    };
    let (others,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM orgs WHERE id <> $1 AND deleted_at IS NULL")
        .bind(org_id)
        .fetch_one(db)
        .await?;
    Ok(Deletion {
        name,
        dashboards: count("SELECT COUNT(*) FROM dashboards WHERE org_id = $1 AND deleted_at IS NULL").await?,
        datasources: count("SELECT COUNT(*) FROM datasources WHERE org_id = $1 AND deleted_at IS NULL").await?,
        alert_rules: count("SELECT COUNT(*) FROM alert_rules WHERE org_id = $1").await?,
        reports: count("SELECT COUNT(*) FROM reports WHERE org_id = $1").await?,
        teams: count("SELECT COUNT(*) FROM teams WHERE org_id = $1").await?,
        service_accounts: count("SELECT COUNT(*) FROM service_accounts WHERE org_id = $1").await?,
        tokens: count("SELECT COUNT(*) FROM api_tokens WHERE org_id = $1 AND revoked_at IS NULL").await?,
        public_links: count("SELECT COUNT(*) FROM public_links WHERE org_id = $1 AND revoked_at IS NULL").await?,
        members: count(
            "SELECT COUNT(*) FROM org_members m JOIN users u ON u.id = m.user_id \
             WHERE m.org_id = $1 AND u.service_account = 0",
        )
        .await?,
        members_only_here: count(
            "SELECT COUNT(*) FROM org_members m JOIN users u ON u.id = m.user_id \
             WHERE m.org_id = $1 AND u.service_account = 0 AND NOT EXISTS (SELECT 1 FROM org_members o \
             JOIN orgs g ON g.id = o.org_id WHERE o.user_id = m.user_id AND o.org_id <> m.org_id \
             AND g.deleted_at IS NULL)",
        )
        .await?,
        last_organization: others == 0,
        confirm_with: "serverAdmin",
        signed_in_again: false,
        trash_days: trash_days(state).await?,
    })
}

/// Whether `typed` names the organization: case and spaces at the ends do not count (board
/// frame 4).
pub fn name_matches(name: &str, typed: &str) -> bool {
    name.trim().to_lowercase() == typed.trim().to_lowercase()
}

/// Moves `org_id` into the trash. Inside a write transaction; `by` deleted it.
pub async fn move_to_trash(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    by: &str,
    days: i64,
    now: i64,
) -> ApiResult<()> {
    let done = sqlx::query(
        "UPDATE orgs SET deleted_at = $1, purge_at = $2, deleted_by = $3 WHERE id = $4 AND deleted_at IS NULL",
    )
    .bind(now)
    .bind(now.saturating_add(days.saturating_mul(DAY_MS)))
    .bind(by)
    .bind(org_id)
    .execute(&mut *conn)
    .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(())
}

/// Takes `org_id` out of the trash: everything works again as before.
pub async fn restore(conn: &mut sqlx::AnyConnection, org_id: &str) -> ApiResult<()> {
    let done = sqlx::query(
        "UPDATE orgs SET deleted_at = NULL, purge_at = NULL, deleted_by = NULL WHERE id = $1 AND deleted_at IS NOT NULL",
    )
    .bind(org_id)
    .execute(&mut *conn)
    .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(())
}

/// Removes organizations whose trash period ended, with everything that belongs to them. Answers
/// how many.
pub async fn purge_due(state: &AppState) -> ApiResult<u64> {
    purge_due_in(state, &state.db).await
}

async fn purge_due_in(state: &AppState, db: &sqlx::AnyPool) -> ApiResult<u64> {
    let now = state.clock.now_ms();
    let due: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, name FROM orgs WHERE deleted_at IS NOT NULL AND purge_at IS NOT NULL AND purge_at <= $1 ORDER BY purge_at",
    )
    .bind(now)
    .fetch_all(db)
    .await?;
    let mut done = 0;
    // One organization that cannot be removed holds up none of the others; it is tried again at
    // the next run.
    for (org_id, name) in due {
        match purge(db, &org_id, &name, now).await {
            Ok(true) => done += 1,
            Ok(false) => {}
            Err(e) => tracing::warn!(org = %org_id, "an organization in the trash was not removed: {}", e.message),
        }
    }
    Ok(done)
}

/// Removes one organization for good, when it is still in the trash and its time is up (a restore
/// in between keeps it); answers whether it did. Everything of an organization refers to it with
/// `ON DELETE CASCADE` (rows inside it that point at each other without a delete action go in the
/// same statement, where those references are checked at its end). SQLite applies cascades only
/// with foreign keys switched on for the connection, so the purge switches them on for its own
/// connection (outside a transaction, where the switch takes effect) and back to what it was
/// before the connection returns to the pool. The server's own audit entry `org.purged` is written
/// in the same transaction; the organization's own entries stay.
async fn purge(db: &sqlx::AnyPool, org_id: &str, name: &str, now: i64) -> ApiResult<bool> {
    let mut conn = db.acquire().await?;
    let switched = if conn.backend_name() == "SQLite" {
        let (on,): (i64,) = sqlx::query_as("PRAGMA foreign_keys").fetch_one(&mut *conn).await?;
        if on == 0 {
            sqlx::query("PRAGMA foreign_keys = ON").execute(&mut *conn).await?;
        }
        on == 0
    } else {
        false
    };
    let result = purge_rows(&mut conn, org_id, name, now).await;
    if switched {
        sqlx::query("PRAGMA foreign_keys = OFF").execute(&mut *conn).await?;
    }
    result
}

async fn purge_rows(conn: &mut sqlx::AnyConnection, org_id: &str, name: &str, now: i64) -> ApiResult<bool> {
    let mut tx = crate::db::begin_on(conn).await?;
    let removed = sqlx::query("DELETE FROM orgs WHERE id = $1 AND deleted_at IS NOT NULL AND purge_at <= $2")
        .bind(org_id)
        .bind(now)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if removed == 0 {
        return Ok(false);
    }
    // A start organization names it without a foreign key.
    sqlx::query("UPDATE user_preferences SET start_org_id = NULL WHERE start_org_id = $1")
        .bind(org_id)
        .execute(&mut *tx)
        .await?;
    let event = crate::audit::AuditEvent {
        org_id: None,
        actor_user_id: None,
        actor_address: None,
        action: "org.purged",
        resource_type: Some("org"),
        resource_id: Some(org_id),
        summary: json!({ "orgId": org_id, "name": name }),
        at_ms: now,
    };
    crate::audit::record(&mut tx, &event).await?;
    crate::db::commit(tx).await?;
    Ok(true)
}

/// Runs `purge_due` every hour, like the other retention jobs.
pub fn spawn_purge(state: AppState) {
    spawn_purge_on(state, crate::db::Schedule::hourly());
}

/// `spawn_purge` on another schedule (tests).
pub fn spawn_purge_on(state: AppState, schedule: crate::db::Schedule) {
    use crate::db::JobError;
    let cluster_state = state.clone();
    crate::cluster::spawn_job(
        &cluster_state,
        "orgs:trash",
        "removing organizations whose trash period ended",
        schedule,
        move || {
            let state = state.clone();
            async move {
                match purge_due_in(&state, state.background.db()).await {
                    Ok(0) => Ok(()),
                    Ok(n) => {
                        tracing::info!("removed {n} organizations from the trash");
                        Ok(())
                    }
                    Err(e) if e.code == "busy" => Err(JobError::Busy(e.message)),
                    Err(e) => Err(JobError::Failed(e.message)),
                }
            }
        },
    );
}

/// What an organization's quota counts (board frame 16).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quota {
    /// People, not service accounts.
    Members,
    Dashboards,
    Datasources,
    ServiceAccounts,
    /// Tokens of all service accounts together.
    Tokens,
}

impl Quota {
    pub const ALL: [Quota; 5] =
        [Quota::Members, Quota::Dashboards, Quota::Datasources, Quota::ServiceAccounts, Quota::Tokens];

    pub fn key(self) -> &'static str {
        match self {
            Quota::Members => "members",
            Quota::Dashboards => "dashboards",
            Quota::Datasources => "datasources",
            Quota::ServiceAccounts => "serviceAccounts",
            Quota::Tokens => "tokens",
        }
    }

    pub fn parse(key: &str) -> Option<Quota> {
        Quota::ALL.into_iter().find(|q| q.key() == key)
    }

    /// The server's default (`quotas.<kind>`); 0 is no limit.
    pub fn setting(self) -> &'static str {
        match self {
            Quota::Members => "quotas.members",
            Quota::Dashboards => "quotas.dashboards",
            Quota::Datasources => "quotas.datasources",
            Quota::ServiceAccounts => "quotas.service_accounts",
            Quota::Tokens => "quotas.tokens",
        }
    }

    fn count_sql(self) -> &'static str {
        match self {
            Quota::Members => {
                "SELECT COUNT(*) FROM org_members m JOIN users u ON u.id = m.user_id \
                 WHERE m.org_id = $1 AND u.service_account = 0 AND $2 >= 0"
            }
            Quota::Dashboards => "SELECT COUNT(*) FROM dashboards WHERE org_id = $1 AND deleted_at IS NULL AND $2 >= 0",
            Quota::Datasources => {
                "SELECT COUNT(*) FROM datasources WHERE org_id = $1 AND deleted_at IS NULL AND $2 >= 0"
            }
            Quota::ServiceAccounts => "SELECT COUNT(*) FROM service_accounts WHERE org_id = $1 AND $2 >= 0",
            Quota::Tokens => {
                "SELECT COUNT(*) FROM api_tokens WHERE org_id = $1 AND service_account_id IS NOT NULL \
                 AND revoked_at IS NULL AND expires_at > $2"
            }
        }
    }
}

/// One quota of an organization: the server's default, what a server admin set for this
/// organization, what the organization lowered it to, the limit in force and the use.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct QuotaView {
    pub kind: &'static str,
    /// The server's default; `None`: no limit.
    pub server_default: Option<i64>,
    /// Set by a server admin for this organization; `None`: the default applies.
    pub server_max: Option<i64>,
    /// Lowered by the organization; `None`: not lowered.
    pub org_max: Option<i64>,
    /// The limit in force; `None`: no limit.
    pub limit: Option<i64>,
    pub used: i64,
}

fn positive(v: Option<i64>) -> Option<i64> {
    v.filter(|n| *n > 0)
}

/// The server's defaults of every quota, read once for a check that needs no other state (a
/// group mapping inside a sign-in).
#[derive(Clone, Copy, Debug, Default)]
pub struct Defaults {
    values: [Option<i64>; 5],
    now: i64,
}

impl Defaults {
    pub async fn load(state: &AppState) -> ApiResult<Defaults> {
        let mut values = [None; 5];
        for (i, quota) in Quota::ALL.into_iter().enumerate() {
            values[i] = positive(crate::settings::get(state, quota.setting()).await?.as_i64());
        }
        Ok(Defaults { values, now: state.clock.now_ms() })
    }

    pub fn of(&self, quota: Quota) -> Option<i64> {
        Quota::ALL.iter().position(|q| *q == quota).and_then(|i| self.values[i])
    }
}

/// The quotas of `org_id`.
pub async fn quotas(state: &AppState, conn: &mut sqlx::AnyConnection, org_id: &str) -> ApiResult<Vec<QuotaView>> {
    let defaults = Defaults::load(state).await?;
    let mut out = Vec::new();
    for quota in Quota::ALL {
        out.push(quota_view(&defaults, &mut *conn, org_id, quota).await?);
    }
    Ok(out)
}

async fn quota_view(
    defaults: &Defaults,
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    quota: Quota,
) -> ApiResult<QuotaView> {
    let server_default = defaults.of(quota);
    let row: Option<(Option<i64>, Option<i64>)> =
        sqlx::query_as("SELECT server_max, org_max FROM org_quotas WHERE org_id = $1 AND kind = $2")
            .bind(org_id)
            .bind(quota.key())
            .fetch_optional(&mut *conn)
            .await?;
    let (server_max, org_max) = row.unwrap_or((None, None));
    let limit = limit_of(server_default, server_max, org_max);
    let (used,): (i64,) =
        sqlx::query_as(quota.count_sql()).bind(org_id).bind(defaults.now).fetch_one(&mut *conn).await?;
    Ok(QuotaView { kind: quota.key(), server_default, server_max, org_max, limit, used })
}

/// The limit in force from the server's default, what a server admin set for the organization (0:
/// no limit) and what the organization lowered it to; `None`: no limit.
pub fn limit_of(server_default: Option<i64>, server_max: Option<i64>, org_max: Option<i64>) -> Option<i64> {
    let ceiling = if server_max.is_some() { positive(server_max) } else { server_default };
    match (ceiling, positive(org_max)) {
        (Some(c), Some(o)) => Some(c.min(o)),
        (None, o) => o,
        (c, None) => c,
    }
}

/// The ceiling a server admin allows `org_id` for `quota` (what it set, else the server's
/// default); `None`: no limit. The organization may lower its quota only below this.
pub async fn ceiling(
    state: &AppState,
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    quota: Quota,
) -> ApiResult<Option<i64>> {
    let defaults = Defaults::load(state).await?;
    let view = quota_view(&defaults, conn, org_id, quota).await?;
    Ok(if view.server_max.is_some() { positive(view.server_max) } else { view.server_default })
}

/// Refuses adding `adding` more of `quota` to `org_id` when the limit in force would be passed:
/// `409 conflict` `orgs.quota_full` with the kind, the limit and the use (board frame 16). Inside
/// the transaction that adds, after the organization's lock where there is one.
pub async fn ensure_room(
    state: &AppState,
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    quota: Quota,
    adding: i64,
) -> ApiResult<()> {
    ensure_room_with(&Defaults::load(state).await?, conn, org_id, quota, adding).await
}

/// `ensure_room` with the server's defaults read before (where no state is at hand).
pub async fn ensure_room_with(
    defaults: &Defaults,
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    quota: Quota,
    adding: i64,
) -> ApiResult<()> {
    let view = quota_view(defaults, conn, org_id, quota).await?;
    match view.limit {
        Some(limit) if view.used + adding > limit => Err(quota_full(&view, limit)),
        _ => Ok(()),
    }
}

/// Whether `org_id` has room for one more of `quota`, for joins that skip instead of failing
/// (group mappings at a sign-in).
pub async fn has_room(
    defaults: &Defaults,
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    quota: Quota,
) -> ApiResult<bool> {
    let view = quota_view(defaults, conn, org_id, quota).await?;
    Ok(view.limit.is_none_or(|limit| view.used < limit))
}

fn quota_full(view: &QuotaView, limit: i64) -> ApiError {
    crate::routes::support::conflict(format!("the organization's quota for {} is full", view.kind))
        .because("orgs.quota_full")
        .param("kind", view.kind)
        .param("limit", limit)
        .param("used", view.used)
}

/// Sets what a server admin allows (`server`) or what the organization lowered (`org`) for one
/// quota; `None` clears it. Inside a write transaction.
pub async fn set_quota(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    quota: Quota,
    server: Option<Option<i64>>,
    org: Option<Option<i64>>,
) -> ApiResult<()> {
    let row: Option<(Option<i64>, Option<i64>)> =
        sqlx::query_as("SELECT server_max, org_max FROM org_quotas WHERE org_id = $1 AND kind = $2")
            .bind(org_id)
            .bind(quota.key())
            .fetch_optional(&mut *conn)
            .await?;
    let (old_server, old_org) = row.unwrap_or((None, None));
    let server_max = server.unwrap_or(old_server);
    let org_max = org.unwrap_or(old_org);
    sqlx::query("DELETE FROM org_quotas WHERE org_id = $1 AND kind = $2")
        .bind(org_id)
        .bind(quota.key())
        .execute(&mut *conn)
        .await?;
    if server_max.is_some() || org_max.is_some() {
        sqlx::query("INSERT INTO org_quotas (org_id, kind, server_max, org_max) VALUES ($1, $2, $3, $4)")
            .bind(org_id)
            .bind(quota.key())
            .bind(server_max)
            .bind(org_max)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_names_ignore_case_and_outer_spaces() {
        assert!(name_matches("Werk Nord", "  werk nord "));
        assert!(!name_matches("Werk Nord", "Werk Nor"));
        assert!(!name_matches("Werk Nord", "WerkNord"));
    }

    #[test]
    fn the_smaller_limit_applies_and_zero_lifts_the_default() {
        assert_eq!(limit_of(Some(50), None, None), Some(50));
        assert_eq!(limit_of(Some(50), Some(80), None), Some(80));
        assert_eq!(limit_of(Some(50), Some(0), None), None);
        assert_eq!(limit_of(Some(50), Some(0), Some(20)), Some(20));
        assert_eq!(limit_of(Some(50), None, Some(70)), Some(50));
        assert_eq!(limit_of(None, None, Some(7)), Some(7));
        assert_eq!(limit_of(None, None, None), None);
    }

    #[test]
    fn quota_kinds_round_trip() {
        for quota in Quota::ALL {
            assert_eq!(Quota::parse(quota.key()), Some(quota));
        }
        assert_eq!(Quota::parse("folders"), None);
    }
}
