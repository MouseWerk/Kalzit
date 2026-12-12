//! One scheduled evaluation of a rule: its query runs as the organization's alerting identity
//! (`service_account::context_for_source`, which checks the opt-in every time), never from the
//! query cache, within the evaluation's time limit; the result goes through the rule's reduce
//! step and condition (`eval::outcome`) and the state machine (`eval::step`). Then, in **one
//! transaction**, the instances, their transitions and the messages to send are stored
//! (`instances::save`, `outbox::record`), and only after the commit does the delivery worker send
//! them. A query's own error goes to the server log only; what is stored is the error's code.

use std::time::{Duration, Instant};

use sqlx::AnyConnection;

use super::eval::{
    self, ErrorBehavior, EvalError, Event, InstanceState, Labels, NoDataBehavior, Notification, Outcome, ResolveReason,
    RuleTiming, State, Step,
};
use super::message::{Links, Message, Organization, RuleInfo};
use super::rule::{Condition, Reduce, RuleQuery};
use super::{instances, outbox, service_account, silences};
use crate::app::AppState;
use crate::authz::OrgCtx;
use crate::error::{ApiError, ApiResult};
use crate::shapes::{QueryItem, QueryOutcome, QueryResult, TimeRange};

/// A stored rule as the evaluation reads it.
#[derive(Clone, Debug, sqlx::FromRow)]
pub struct StoredRule {
    pub id: String,
    pub org_id: String,
    pub name: String,
    pub description: String,
    pub runbook_url: Option<String>,
    pub datasource_id: String,
    pub query: String,
    pub range_secs: i64,
    pub reduce: String,
    pub condition: String,
    pub interval_secs: i64,
    pub for_secs: i64,
    pub no_data_state: String,
    pub error_state: String,
    pub labels: String,
    pub reminder_secs: i64,
    pub paused: i64,
    pub dashboard_id: Option<String>,
    pub panel_id: Option<String>,
    /// `policies` or `direct`.
    pub routing: String,
}

impl StoredRule {
    /// Routed through the policy tree, not to its own contact points.
    pub fn routed(&self) -> bool {
        self.routing != ROUTING_DIRECT
    }
}

/// The routing of a rule that goes to its own contact points, as in 0.7.0.
pub const ROUTING_DIRECT: &str = "direct";
/// The routing of a rule that goes through the organization's policy tree.
pub const ROUTING_POLICIES: &str = "policies";

const RULE_COLUMNS: &str = "SELECT id, org_id, name, description, runbook_url, datasource_id, query, range_secs, \
     reduce, condition, interval_secs, for_secs, no_data_state, error_state, labels, reminder_secs, paused, \
     dashboard_id, panel_id, routing FROM alert_rules WHERE id = $1";

/// An instance's labels as silences and policies see them: its own, the rule's (stored as JSON)
/// and the rule's name under `alertname` (`policy::alert_labels`).
pub fn alert_labels(labels: &Labels, rule_labels: &str, rule_name: &str) -> Labels {
    let rule_labels: Labels = serde_json::from_str(rule_labels).unwrap_or_default();
    super::policy::alert_labels(labels, &rule_labels, rule_name)
}

/// The labels silences match against: for a rule routed through the policies the same as the
/// policies see (`alert_labels`); for a direct rule, as in 0.7.0, the instance's labels and the
/// rule's name under `alertname` only, so the update changes nothing for those.
pub fn silence_labels(labels: &Labels, rule_labels: &str, rule_name: &str, routing: &str) -> Labels {
    if routing == ROUTING_DIRECT {
        let mut all = labels.clone();
        all.insert(super::rule::RULE_NAME_LABEL.to_string(), rule_name.to_string());
        all
    } else {
        alert_labels(labels, rule_labels, rule_name)
    }
}

/// The timing of the state machine from the stored rule.
pub fn timing(
    rule_id: &str,
    interval_secs: i64,
    for_secs: i64,
    no_data: &str,
    error: &str,
    reminder_secs: i64,
) -> RuleTiming {
    let secs = |s: i64| Duration::from_secs(u64::try_from(s).unwrap_or(0));
    RuleTiming {
        rule_id: rule_id.to_string(),
        interval: secs(interval_secs),
        for_duration: secs(for_secs),
        no_data: NoDataBehavior::parse(no_data).unwrap_or(NoDataBehavior::NoData),
        error: ErrorBehavior::parse(error).unwrap_or(ErrorBehavior::Error),
        reminder: (reminder_secs > 0).then(|| secs(reminder_secs)),
    }
}

/// The time an evaluation may take: the lower of the interval and `alerting.evaluation_timeout`
/// (the source's own query timeout applies inside it as always).
pub fn time_limit(interval_secs: i64, evaluation_timeout_secs: u64) -> Duration {
    let interval = u64::try_from(interval_secs).unwrap_or(1).max(1);
    Duration::from_secs(interval.min(evaluation_timeout_secs.max(1)))
}

/// Runs a rule's query once as `ctx` within `limit`: the result with where its graph steps ran,
/// or why there is none. `Err` carries the source's error for whoever may see it (the preview);
/// the evaluation logs it.
pub async fn run_query(
    state: &AppState,
    ctx: &OrgCtx,
    datasource_id: &str,
    query: &RuleQuery,
    range: TimeRange,
    limit: Duration,
) -> Result<(QueryResult, Vec<crate::shapes::StepPlace>), (EvalError, Option<Box<crate::shapes::ErrorBody>>)> {
    let item = QueryItem {
        ref_id: "A".into(),
        datasource_id: datasource_id.to_string(),
        query: query.query.clone(),
        cursor: None,
        limit: None,
        steps: query.steps.clone(),
        filters: Vec::new(),
    };
    // `run_queries` never reads or fills the query cache.
    let run = crate::datasources::run_queries(state, ctx, vec![item], range, None, None, &query.variables);
    let Ok(mut response) = tokio::time::timeout(limit, run).await else {
        return Err((EvalError::Timeout, None));
    };
    match response.results.remove("A") {
        Some(QueryOutcome::Ok { result, steps, .. }) => {
            if let Some(failed) = steps.iter().flatten().find_map(|s| s.error.clone()) {
                return Err((EvalError::QueryFailed, Some(Box::new(failed))));
            }
            Ok((result, steps.unwrap_or_default()))
        }
        Some(QueryOutcome::Err { error }) => Err((EvalError::QueryFailed, Some(Box::new(error)))),
        None => Err((EvalError::QueryFailed, None)),
    }
}

/// The outcome of the stored rule's query, run as the alerting identity at `tick`.
async fn outcome(state: &AppState, rule: &StoredRule, tick: i64) -> ApiResult<Outcome> {
    let (Ok(reduce), Ok(condition), Ok(query)) = (
        serde_json::from_str::<Reduce>(&rule.reduce),
        serde_json::from_str::<Condition>(&rule.condition),
        serde_json::from_str::<RuleQuery>(&rule.query),
    ) else {
        return Ok(Outcome::Error(EvalError::InvalidRule));
    };
    let Ok(steps) = super::rule::rule_steps(&query.steps) else {
        return Ok(Outcome::Error(EvalError::InvalidRule));
    };
    let limits = super::limits::for_org(state, &rule.org_id).await?;
    let identity = match service_account::existing(&state.db, &rule.org_id).await? {
        Some(identity) => identity,
        None => {
            let mut tx = crate::db::begin(&state.db).await?;
            crate::authz::lock_org(&mut tx, &rule.org_id).await?;
            let identity = service_account::ensure(&mut tx, &rule.org_id, state.clock.now_ms()).await?;
            crate::db::commit(tx).await?;
            identity
        }
    };
    let ctx = match service_account::context_for_source(
        &state.db,
        &identity,
        &rule.org_id,
        &rule.datasource_id,
        state.clock.now_ms(),
    )
    .await
    {
        Ok(ctx) => ctx,
        Err(e) if e.reason.as_ref().is_some_and(|r| r.code == "alerts.datasource_not_opted_in") => {
            return Ok(Outcome::Error(EvalError::SourceNotEnabled));
        }
        Err(e) => return Err(e),
    };
    let range = TimeRange { from: tick.saturating_sub(rule.range_secs.saturating_mul(1000)), to: tick };
    let limit = time_limit(rule.interval_secs, limits.evaluation_timeout_secs);
    let max_instances = usize::try_from(limits.max_instances_per_rule).unwrap_or(usize::MAX);
    Ok(match run_query(state, &ctx, &rule.datasource_id, &query, range, limit).await {
        Ok((result, places)) => eval::outcome_with(
            &reduce,
            &condition,
            Ok(&result),
            eval::StepsRan { steps: &steps, places: &places },
            max_instances,
        ),
        Err((error, cause)) => {
            // The source's own text stays on the server; the rule shows the code.
            match cause {
                Some(cause) => tracing::warn!(
                    rule_id = %rule.id,
                    code = %cause.code,
                    reason = cause.reason.as_deref().unwrap_or(""),
                    "alert rule query failed: {}",
                    cause.message
                ),
                None => tracing::warn!(rule_id = %rule.id, "alert rule evaluation: {error}"),
            }
            Outcome::Error(error)
        }
    })
}

/// The rule as an evaluation reads it, before it queries its source.
pub async fn load_rule(db: &sqlx::AnyPool, rule_id: &str) -> ApiResult<Option<StoredRule>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(RULE_COLUMNS)).bind(rule_id).fetch_optional(db).await?)
}

/// Evaluates the rule for its scheduled time `tick` and stores everything in one transaction.
/// A rule that is gone, paused, or already evaluated for `tick` is left alone.
pub async fn evaluate(state: &AppState, rule_id: &str, tick: i64) -> ApiResult<()> {
    let started = Instant::now();
    let Some(rule) = load_rule(&state.db, rule_id).await?.filter(|r| r.paused == 0) else { return Ok(()) };
    let outcome = outcome(state, &rule, tick).await?;
    let took = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
    let recorded = store(state, &rule, tick, &outcome, took).await?;
    state.metrics.alert_evaluation(matches!(outcome, Outcome::Error(_)));
    if recorded > 0 {
        state.alerting.outbox.notify_one();
    }
    Ok(())
}

/// An evaluation that could not be stored (the database failed it) still shows on the rule: its
/// slot as `lastEvaluatedAt` and `alerting.query_failed` as `lastError`; the cause is in the
/// server log. A slot stored in the meantime is left as it is.
pub async fn record_failure(state: &AppState, rule_id: &str, tick: i64) -> ApiResult<()> {
    let code = serde_json::to_string(&EvalError::QueryFailed).expect("errors always serialize");
    sqlx::query(
        "UPDATE alert_rules SET last_evaluated_at = $1, last_error = $2 \
         WHERE id = $3 AND (last_evaluated_at IS NULL OR last_evaluated_at < $1)",
    )
    .bind(tick)
    .bind(code)
    .bind(rule_id)
    .execute(&state.db)
    .await?;
    state.metrics.alert_evaluation(true);
    Ok(())
}

/// The active silences of the organization at `at`, compiled.
pub async fn active_silences(
    conn: &mut AnyConnection,
    org_id: &str,
    at: i64,
) -> ApiResult<Vec<(String, silences::Compiled)>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, matchers FROM alert_silences WHERE org_id = $1 AND starts_at <= $2 AND ends_at > $2 \
         AND ended_at IS NULL ORDER BY id",
    )
    .bind(org_id)
    .bind(at)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, m)| {
            let matchers: Vec<silences::Matcher> = serde_json::from_str(&m).unwrap_or_default();
            (id, silences::Compiled::new(&matchers))
        })
        .collect())
}

/// The message the rule's evaluations send, without instances.
async fn template(state: &AppState, conn: &mut AnyConnection, rule: &StoredRule, tick: i64) -> ApiResult<Message> {
    let (org_name,): (String,) =
        sqlx::query_as("SELECT name FROM orgs WHERE id = $1").bind(&rule.org_id).fetch_one(&mut *conn).await?;
    let broken = |what: &str| ApiError::internal("alert rule", format!("stored {what} of {} does not parse", rule.id));
    let public = crate::mail::public_url(state);
    let dashboard = rule.dashboard_id.as_deref().map(|d| (d, rule.panel_id.as_deref()));
    Ok(Message {
        version: super::message::VERSION,
        event: String::new(),
        delivery_id: String::new(),
        organization: Organization { id: rule.org_id.clone(), name: org_name },
        rule: RuleInfo {
            id: rule.id.clone(),
            name: rule.name.clone(),
            description: rule.description.clone(),
            runbook_url: rule.runbook_url.clone(),
            labels: serde_json::from_str(&rule.labels).map_err(|_| broken("labels"))?,
            reduce: serde_json::from_str(&rule.reduce).map_err(|_| broken("reduce"))?,
            condition: serde_json::from_str(&rule.condition).map_err(|_| broken("condition"))?,
        },
        instances: Vec::new(),
        omitted_instances: 0,
        truncated: false,
        links: Links::new(public.as_deref(), &rule.id, dashboard),
        evaluated_at: tick,
    })
}

/// Resolves still owed for instances that ended while silenced: stored now for the instances
/// that ended silenced in `step`, and returned as notifications for those no silence holds back
/// any more.
async fn owed_resolves(
    conn: &mut AnyConnection,
    rule: &StoredRule,
    previous: &[InstanceState],
    step: &Step,
    silenced: &(dyn Fn(&Labels) -> Option<String> + Sync),
    now: i64,
) -> ApiResult<Vec<Notification>> {
    for p in previous {
        let sent_active = p.last_notification.is_some_and(|n| n.state.is_active());
        let ended = !step.instances.iter().any(|i| i.fingerprint == p.fingerprint);
        let resolved_now = step.notifications.iter().any(|n| n.fingerprint == p.fingerprint);
        if !(sent_active && ended && !resolved_now && silenced(&p.labels).is_some()) {
            continue;
        }
        let last = p.last_notification.expect("checked above");
        let reason = if p.labels.is_empty() { ResolveReason::Replaced } else { ResolveReason::SeriesGone };
        sqlx::query("DELETE FROM alert_owed_resolves WHERE rule_id = $1 AND fingerprint = $2")
            .bind(&rule.id)
            .bind(&p.fingerprint)
            .execute(&mut *conn)
            .await?;
        sqlx::query(
            "INSERT INTO alert_owed_resolves (rule_id, fingerprint, org_id, labels, state_since, reason, created_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(&rule.id)
        .bind(&p.fingerprint)
        .bind(&rule.org_id)
        .bind(serde_json::to_string(&p.labels).expect("labels always serialize"))
        .bind(last.state_since)
        .bind(reason.as_str())
        .bind(now)
        .execute(&mut *conn)
        .await?;
    }
    let owed: Vec<(String, String, i64, Option<String>)> = sqlx::query_as(
        "SELECT fingerprint, labels, state_since, reason FROM alert_owed_resolves WHERE rule_id = $1 \
         AND contact_point_ids IS NULL ORDER BY fingerprint",
    )
    .bind(&rule.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Vec::new();
    for (fingerprint, labels, state_since, reason) in owed {
        let labels: Labels = serde_json::from_str(&labels).unwrap_or_default();
        // The series came back and was reported again since: that episode has its own resolve.
        let reported_again = step
            .instances
            .iter()
            .any(|i| i.fingerprint == fingerprint && i.last_notification.is_some_and(|n| n.state_since > state_since));
        if silenced(&labels).is_some() && !reported_again {
            continue;
        }
        sqlx::query("DELETE FROM alert_owed_resolves WHERE rule_id = $1 AND fingerprint = $2")
            .bind(&rule.id)
            .bind(&fingerprint)
            .execute(&mut *conn)
            .await?;
        if reported_again {
            continue;
        }
        out.push(Notification {
            fingerprint,
            labels,
            event: Event::Resolved,
            state: State::Ok,
            state_since,
            value: None,
            error: None,
            reminder: 0,
            reason: reason.as_deref().and_then(ResolveReason::parse),
        });
    }
    Ok(out)
}

/// Resolves a rule routed through the policies still owes to contact points it reached another
/// way before (as a direct rule, or through a policy that was deleted;
/// `alert_owed_resolves.contact_point_ids`). Sent once no silence holds the instance, to those
/// contact points the instance does not reach on its way now: a resolve of an instance that still
/// reports goes with the stage `r` (rerouted) and frees the key of its firing there. Resolves of
/// 0.7.0 without contact points are not owed through the policies and go. Answers the number of
/// messages recorded.
#[allow(clippy::too_many_arguments)]
async fn owed_elsewhere(
    state: &AppState,
    conn: &mut AnyConnection,
    rule: &StoredRule,
    step: &Step,
    tree: &super::policy::Tree,
    silenced: &(dyn Fn(&Labels) -> Option<String> + Sync),
    tick: i64,
    now: i64,
) -> ApiResult<usize> {
    sqlx::query("DELETE FROM alert_owed_resolves WHERE rule_id = $1 AND contact_point_ids IS NULL")
        .bind(&rule.id)
        .execute(&mut *conn)
        .await?;
    let owed: Vec<(String, String, i64, Option<String>, String)> = sqlx::query_as(
        "SELECT fingerprint, labels, state_since, reason, contact_point_ids FROM alert_owed_resolves \
         WHERE rule_id = $1 AND contact_point_ids IS NOT NULL ORDER BY fingerprint",
    )
    .bind(&rule.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut recorded = 0;
    let mut template_cache: Option<Message> = None;
    for (fingerprint, labels, state_since, reason, contact_points) in owed {
        let labels: Labels = serde_json::from_str(&labels).unwrap_or_default();
        if silenced(&labels).is_some() {
            continue;
        }
        sqlx::query("DELETE FROM alert_owed_resolves WHERE rule_id = $1 AND fingerprint = $2")
            .bind(&rule.id)
            .bind(&fingerprint)
            .execute(&mut *conn)
            .await?;
        let owed_to: Vec<String> = serde_json::from_str(&contact_points).unwrap_or_default();
        let now_instance = step.instances.iter().find(|i| i.fingerprint == fingerprint && i.state.is_active());
        let still = now_instance
            .map(|i| super::groups::reached(tree, &alert_labels(&i.labels, &rule.labels, &rule.name)))
            .unwrap_or_default();
        let targets: Vec<String> = owed_to.into_iter().filter(|c| !still.contains(c)).collect();
        if targets.is_empty() {
            continue;
        }
        let same_episode = now_instance.filter(|i| i.since == state_since);
        let notification = Notification {
            fingerprint,
            labels,
            event: Event::Resolved,
            state: State::Ok,
            state_since,
            value: None,
            error: None,
            reminder: 0,
            reason: if same_episode.is_some() {
                Some(ResolveReason::Rerouted)
            } else {
                reason.as_deref().and_then(ResolveReason::parse).filter(|r| *r != ResolveReason::Rerouted)
            },
        };
        let restage =
            same_episode.map(|i| outbox::Restage { stage: super::groups::REROUTED_STAGE, release: Some(i.state) });
        let template = match &template_cache {
            Some(t) => t.clone(),
            None => {
                let t = template(state, conn, rule, tick).await?;
                template_cache = Some(t.clone());
                t
            }
        };
        recorded +=
            outbox::record_with(conn, &template, &targets, std::slice::from_ref(&notification), restage.as_ref(), now)
                .await?;
    }
    Ok(recorded)
}

/// A rule may move to another data source, `new_source` (called before the rule's row changes,
/// inside the caller's transaction, for every change of the rule): when the locked row's source is
/// another one, its instances end now, each with a history entry under the source they
/// came from, and everything that was sent of them is resolved under that source: a group's
/// waits in that group as a resolve (`source_changed`), a direct rule's is recorded now, and so
/// are the resolves the rule still owed. Nothing of the old source is later written or sent
/// under the new one.
pub async fn end_for_source_change(
    state: &AppState,
    conn: &mut AnyConnection,
    rule_id: &str,
    new_source: &str,
    now: i64,
) -> ApiResult<usize> {
    // The rule's row is locked first, as `store` does before anything else: an evaluation that
    // is storing finishes before the instances are read here (on PostgreSQL, READ COMMITTED
    // would otherwise read them before its commit, and a resolve it records would be lost), and
    // both take the same locks in the same order (rule, then its groups), so they cannot
    // deadlock. An evaluation that waited on this lock sees the new source and stores nothing.
    sqlx::query("UPDATE alert_rules SET version = version WHERE id = $1").bind(rule_id).execute(&mut *conn).await?;
    let rule: Option<StoredRule> =
        sqlx::query_as(sqlx::AssertSqlSafe(RULE_COLUMNS)).bind(rule_id).fetch_optional(&mut *conn).await?;
    // The source compared is the locked row's, not one read before the transaction: of two
    // changes at once, the second sees what the first stored.
    let Some(rule) = rule.filter(|r| r.datasource_id != new_source) else { return Ok(0) };
    let reason = ResolveReason::SourceChanged;
    // Fingerprint, labels, state, and the state and its start last notified.
    type Open = (String, String, String, Option<String>, Option<i64>);
    let open: Vec<Open> = sqlx::query_as(
        "SELECT fingerprint, labels, state, last_notified_state, last_notified_state_since FROM alert_instances \
         WHERE rule_id = $1 ORDER BY fingerprint",
    )
    .bind(rule_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut notifications = Vec::new();
    for (fingerprint, labels, instance_state, last_state, last_since) in &open {
        if instance_state != "ok" {
            sqlx::query(
                "INSERT INTO alert_history (id, org_id, rule_id, rule_name, fingerprint, labels, kind, from_state, \
                 to_state, reason, at, datasource_id) VALUES ($1, $2, $3, $4, $5, $6, 'transition', $7, 'ok', $8, $9, $10)",
            )
            .bind(uuid::Uuid::now_v7().to_string())
            .bind(&rule.org_id)
            .bind(rule_id)
            .bind(&rule.name)
            .bind(fingerprint)
            .bind(labels)
            .bind(instance_state)
            .bind(reason.as_str())
            .bind(now)
            .bind(&rule.datasource_id)
            .execute(&mut *conn)
            .await?;
        }
        let sent_active = last_state.as_deref().and_then(State::parse).is_some_and(|s| s.is_active());
        if let (false, true, Some(since)) = (rule.routed(), sent_active, last_since) {
            notifications.push((None, resolve_of(fingerprint, labels, *since, Some(reason))));
        }
    }
    // Resolves the rule still owed (held back by a silence, or to contact points it reached
    // another way before): recorded now, under the old source.
    type Owed = (String, String, i64, Option<String>, Option<String>);
    let owed: Vec<Owed> = sqlx::query_as(
        "SELECT fingerprint, labels, state_since, reason, contact_point_ids FROM alert_owed_resolves \
         WHERE rule_id = $1 ORDER BY fingerprint",
    )
    .bind(rule_id)
    .fetch_all(&mut *conn)
    .await?;
    for (fingerprint, labels, since, owed_reason, contact_points) in owed {
        let to: Option<Vec<String>> = contact_points.map(|c| serde_json::from_str(&c).unwrap_or_default());
        let why = owed_reason.as_deref().and_then(ResolveReason::parse).filter(|r| *r != ResolveReason::Rerouted);
        notifications.push((to, resolve_of(&fingerprint, &labels, since, why.or(Some(reason)))));
    }
    let mut recorded = 0;
    if !notifications.is_empty() {
        let direct: Vec<(String,)> = sqlx::query_as(
            "SELECT contact_point_id FROM alert_rule_contact_points WHERE rule_id = $1 ORDER BY contact_point_id",
        )
        .bind(rule_id)
        .fetch_all(&mut *conn)
        .await?;
        let direct: Vec<String> = direct.into_iter().map(|(id,)| id).collect();
        let template = template(state, conn, &rule, now).await?;
        for (to, notification) in notifications {
            let targets = to.unwrap_or_else(|| direct.clone());
            if !targets.is_empty() {
                recorded += outbox::record(conn, &template, &targets, std::slice::from_ref(&notification), now).await?;
            }
        }
    }
    sqlx::query("DELETE FROM alert_owed_resolves WHERE rule_id = $1").bind(rule_id).execute(&mut *conn).await?;
    sqlx::query("DELETE FROM alert_instances WHERE rule_id = $1").bind(rule_id).execute(&mut *conn).await?;
    super::groups::resolve_all(conn, rule_id, reason, now).await?;
    Ok(recorded)
}

/// The resolve of what was sent of an instance in the state that began at `since`.
fn resolve_of(fingerprint: &str, labels: &str, since: i64, reason: Option<ResolveReason>) -> Notification {
    Notification {
        fingerprint: fingerprint.to_string(),
        labels: serde_json::from_str(labels).unwrap_or_default(),
        event: Event::Resolved,
        state: State::Ok,
        state_since: since,
        value: None,
        error: None,
        reminder: 0,
        reason,
    }
}

/// Owes resolves to `contact_point_ids` for what they were sent of a rule's instance (merged with
/// what is owed already), for `owed_elsewhere`.
#[allow(clippy::too_many_arguments)]
pub async fn owe_elsewhere(
    conn: &mut AnyConnection,
    rule_id: &str,
    org_id: &str,
    fingerprint: &str,
    labels: &str,
    state_since: i64,
    contact_point_ids: &std::collections::BTreeSet<String>,
    now: i64,
) -> ApiResult<()> {
    if contact_point_ids.is_empty() {
        return Ok(());
    }
    let stored: Option<(Option<String>,)> =
        sqlx::query_as("SELECT contact_point_ids FROM alert_owed_resolves WHERE rule_id = $1 AND fingerprint = $2")
            .bind(rule_id)
            .bind(fingerprint)
            .fetch_optional(&mut *conn)
            .await?;
    let mut all = contact_point_ids.clone();
    if let Some((Some(before),)) = &stored {
        all.extend(serde_json::from_str::<Vec<String>>(before).unwrap_or_default());
    }
    let all = serde_json::to_string(&all).expect("ids always serialize");
    if stored.is_some() {
        sqlx::query("UPDATE alert_owed_resolves SET contact_point_ids = $1 WHERE rule_id = $2 AND fingerprint = $3")
            .bind(&all)
            .bind(rule_id)
            .bind(fingerprint)
            .execute(&mut *conn)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO alert_owed_resolves (rule_id, fingerprint, org_id, labels, state_since, reason, created_at, \
             contact_point_ids) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(rule_id)
        .bind(fingerprint)
        .bind(org_id)
        .bind(labels)
        .bind(state_since)
        .bind(ResolveReason::Rerouted.as_str())
        .bind(now)
        .bind(&all)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Stores the evaluation of `rule` at `tick` in one transaction: instances, transitions, owed
/// resolves, the messages to send and what the rule shows of its last evaluation. Answers the
/// number of messages recorded; nothing when the rule went, was paused, or `tick` was stored
/// already (another server, or an evaluation that ran twice).
pub async fn store(
    state: &AppState,
    rule: &StoredRule,
    tick: i64,
    outcome: &Outcome,
    took_ms: i64,
) -> ApiResult<usize> {
    let now = state.clock.now_ms();
    // A server that no longer leads stores nothing; the new leader evaluates the slot.
    if state.cluster.coordinated() && !state.cluster.is_leader() {
        return Ok(0);
    }
    let max_groups = super::limits::for_org(state, &rule.org_id).await?.max_active_groups_per_org;
    if rule.routed() {
        // The policy tree is built (its expressions compiled) before the transaction; inside it
        // only its stamp is read again, and a tree changed in between is built there.
        let mut conn = state.db.acquire().await?;
        state.alerting.trees.get(&mut conn, &rule.org_id).await?;
    }
    let mut tx = crate::db::begin(&state.db).await?;
    // The rule's row is locked first (a no-op update: the row lock on PostgreSQL, the write lock
    // on SQLite), so two evaluations of the same slot, or one racing a change of the rule, are
    // stored one after the other and the second sees the first.
    sqlx::query("UPDATE alert_rules SET version = version WHERE id = $1").bind(&rule.id).execute(&mut *tx).await?;
    let current: Option<(i64, Option<i64>, String)> = sqlx::query_as(
        "SELECT paused, last_evaluated_at, datasource_id FROM alert_rules WHERE id = $1 AND org_id = $2",
    )
    .bind(&rule.id)
    .bind(&rule.org_id)
    .fetch_optional(&mut *tx)
    .await?;
    // A stored tick beyond now and the next interval was written under a clock that went back
    // since; it does not hold the rule back.
    let from_the_future = |last: i64| last > now.saturating_add(rule.interval_secs.saturating_mul(1000));
    match current {
        // A rule moved to another data source while it was evaluated: the result is of the old
        // source and is not stored; the next slot evaluates the new one.
        Some((0, last, source))
            if source == rule.datasource_id && last.is_none_or(|l| l < tick || from_the_future(l)) => {}
        _ => return Ok(0),
    }
    let previous = instances::load(&mut tx, Some(&rule.org_id), &rule.id).await?;
    let active = active_silences(&mut tx, &rule.org_id, tick).await?;
    let silenced = |labels: &Labels| {
        let all = silence_labels(labels, &rule.labels, &rule.name, &rule.routing);
        active.iter().find(|(_, m)| m.matches(&all)).map(|(id, _)| id.clone())
    };
    if rule.routed() {
        // Through the policies: the groups check the silences when they send, and the policy's
        // repeat interval stands in for the rule's reminder. The history still names the silence.
        let timing = timing(&rule.id, rule.interval_secs, rule.for_secs, &rule.no_data_state, &rule.error_state, 0);
        let mut step = eval::step(&timing, &previous, outcome, tick, &|_| None);
        for t in &mut step.transitions {
            t.silence_id = silenced(&t.labels);
        }
        instances::save(&mut tx, Some(&rule.org_id), &rule.id, &rule.name, &step).await?;
        let tree = state.alerting.trees.get(&mut tx, &rule.org_id).await?;
        let labels: Labels = serde_json::from_str(&rule.labels).unwrap_or_default();
        let reference = super::groups::RuleRef {
            id: &rule.id,
            org_id: &rule.org_id,
            datasource_id: &rule.datasource_id,
            name: &rule.name,
            labels: &labels,
        };
        let recorded = owed_elsewhere(state, &mut tx, rule, &step, &tree, &silenced, tick, now).await?;
        super::groups::sync(&mut tx, &reference, &step.instances, &tree, max_groups, now).await?;
        record_evaluation(&mut tx, rule, tick, outcome, took_ms).await?;
        crate::db::commit(tx).await?;
        state.alerting.groups.notify_one();
        return Ok(recorded);
    }
    let timing =
        timing(&rule.id, rule.interval_secs, rule.for_secs, &rule.no_data_state, &rule.error_state, rule.reminder_secs);
    let step = eval::step(&timing, &previous, outcome, tick, &silenced);
    let released = owed_resolves(&mut tx, rule, &previous, &step, &silenced, now).await?;
    instances::save(&mut tx, Some(&rule.org_id), &rule.id, &rule.name, &step).await?;
    let mut notifications = step.notifications.clone();
    notifications.extend(released);
    let mut recorded = 0;
    if !notifications.is_empty() {
        let contact_points: Vec<(String,)> = sqlx::query_as(
            "SELECT contact_point_id FROM alert_rule_contact_points WHERE rule_id = $1 ORDER BY contact_point_id",
        )
        .bind(&rule.id)
        .fetch_all(&mut *tx)
        .await?;
        let ids: Vec<String> = contact_points.into_iter().map(|(id,)| id).collect();
        if !ids.is_empty() {
            let template = template(state, &mut tx, rule, tick).await?;
            recorded = outbox::record(&mut tx, &template, &ids, &notifications, now).await?;
        }
    }
    record_evaluation(&mut tx, rule, tick, outcome, took_ms).await?;
    crate::db::commit(tx).await?;
    Ok(recorded)
}

/// What the rule shows of its last evaluation.
async fn record_evaluation(
    conn: &mut AnyConnection,
    rule: &StoredRule,
    tick: i64,
    outcome: &Outcome,
    took_ms: i64,
) -> ApiResult<()> {
    let last_error = match outcome {
        Outcome::Error(e) => Some(serde_json::to_string(e).expect("errors always serialize")),
        _ => None,
    };
    sqlx::query("UPDATE alert_rules SET last_evaluated_at = $1, last_duration_ms = $2, last_error = $3 WHERE id = $4")
        .bind(tick)
        .bind(took_ms)
        .bind(last_error)
        .bind(&rule.id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}
