//! Saved analyses (docs/api/analyses.md): list, create, read, save with the version check and the
//! version history, trash, restore, purge, owner, the dashboards that link one, and running the
//! stored queries.
//!
//! Analyses live in folders and follow the dashboards' rules: access is decided per analysis
//! (`authz::check_resource`, `Resource::Analysis`), so folder grants, grants on the analysis,
//! restricted folders, team spaces and team ownership all count; what lives at the top level,
//! outside every folder, needs the org-wide permission. Reading takes `analyses:read`, every
//! change `analyses:write`, sharing (owner and grants) `dashboards:share`.
//!
//! Stored queries: as with a dashboard, reading the analysis is what authorizes running its
//! queries (`POST .../query`). Saving required `datasources:query` on every data source its new
//! or changed queries use (`saved_analyses::check_sources`), so a viewer reaches only sources an
//! authorized editor put there, and only with the stored queries. Changing a query to run it is
//! a free query (`POST /orgs/{orgId}/query`), which needs `datasources:query` of its own.
//!
//! Dashboards may link an analysis (`saved_analyses`); while any does (trashed dashboards
//! included), the analysis stays out of the trash and out of other teams' reach.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::IntoResponse;
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::dashboards::{check_space_move, like_contains, lock_place};
use super::folders::{
    OwnedItem, OwnerRequest, OwnerTeam, ResourceAccess, Visibility, check_owner_change, double_option, keep_access,
};
use super::new_id;
use super::support::{QueryParams, conflict, decode_cursor, encode_cursor, page_limit};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::audit::{self, AuditEvent};
use crate::authz::{self, Access, AccessIndex, OrgCtx, Permission, Resource};
use crate::collation;
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::folders::{self, Tree};
use crate::net::RequestInfo;
use crate::saved_analyses::{self, AnalysisModel};
use crate::settings;
use crate::shapes::{FieldDistribution, Page, PanelDistributionRequest, PanelQueryRequest};

pub fn routes() -> Vec<RouteDef> {
    use Access::OrgMember;
    vec![
        route(Method::GET, "/orgs/{orgId}/analyses", Access::Org(Permission::AnalysesRead), list),
        route(Method::GET, "/orgs/{orgId}/analyses/counts", Access::Org(Permission::AnalysesRead), counts),
        route(Method::POST, "/orgs/{orgId}/analyses", OrgMember, create),
        route(Method::GET, "/orgs/{orgId}/analyses/{analysisId}", OrgMember, get_one),
        route(Method::PUT, "/orgs/{orgId}/analyses/{analysisId}", OrgMember, save),
        route(Method::DELETE, "/orgs/{orgId}/analyses/{analysisId}", OrgMember, trash).changes_rights(),
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/restore", OrgMember, restore).changes_rights(),
        route(Method::DELETE, "/orgs/{orgId}/analyses/{analysisId}/purge", OrgMember, purge).changes_rights(),
        route(Method::PUT, "/orgs/{orgId}/analyses/{analysisId}/owner", OrgMember, set_owner).changes_rights(),
        route(Method::GET, "/orgs/{orgId}/analyses/{analysisId}/uses", OrgMember, uses),
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/opens", OrgMember, record_open),
        route(Method::GET, "/orgs/{orgId}/analyses/{analysisId}/versions", OrgMember, versions),
        route(Method::GET, "/orgs/{orgId}/analyses/{analysisId}/versions/{version}", OrgMember, version),
        route(
            Method::POST,
            "/orgs/{orgId}/analyses/{analysisId}/versions/{version}/restore",
            OrgMember,
            restore_version,
        ),
        // `analyses:read` on the analysis decides, checked in the handler.
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/query", OrgMember, run),
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/distribution", OrgMember, distribution),
        // A template parameter's choices: a fixed query of the template, for whoever may read it.
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/parameters/{name}/choices", OrgMember, choices)
            .long_running(),
    ]
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub(super) struct AnalysisRow {
    pub(super) id: String,
    pub(super) folder_id: Option<String>,
    pub(super) title: String,
    pub(super) body: String,
    version: i64,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    updated_by: Option<String>,
    updated_by_name: Option<String>,
    updated_at: i64,
    pub(super) deleted_at: Option<i64>,
    owner_team_id: Option<String>,
    team_only: i64,
    /// 1 for an exploration (`model.exploration`).
    exploration: i64,
    /// When the caller last opened it; only the list reads it.
    #[sqlx(default)]
    opened_at: Option<i64>,
}

/// The names are read from the accounts as they are now: `NULL` once an account is gone.
const COLUMNS: &str = "id, folder_id, title, body, version, created_by, \
     (SELECT u.name FROM users u WHERE u.id = analyses.created_by) AS created_by_name, created_at, updated_by, \
     (SELECT u.name FROM users u WHERE u.id = analyses.updated_by) AS updated_by_name, updated_at, \
     deleted_at, owner_team_id, team_only, exploration";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisSummary {
    id: String,
    /// `null` at the top level, and when the caller cannot see the folder (they reach the
    /// analysis through a grant on it alone).
    folder_id: Option<String>,
    title: String,
    version: i64,
    created_by: Option<String>,
    /// The creator's display name; `null` when the account no longer exists.
    created_by_name: Option<String>,
    created_at: i64,
    updated_at: i64,
    updated_by: Option<String>,
    /// The display name of who saved last; `null` when the account no longer exists.
    updated_by_name: Option<String>,
    deleted_at: Option<i64>,
    access: ResourceAccess,
    /// The team that owns the analysis; `null` when it belongs to the organization.
    owner_team: Option<OwnerTeam>,
    /// Only the owner team, grants on the analysis and org admins see it.
    team_only: bool,
    /// What it is: `analysis`, `template` (a search template) or `exploration`.
    kind: &'static str,
    /// For an exploration, what it holds; `null` for other analyses.
    exploration: Option<ExplorationSummary>,
    /// The data sources its queries use.
    datasource_ids: Vec<String>,
    /// Whether the caller may query every one of them (`datasources:query`), so change and run
    /// its queries as their own. Running the stored analysis needs only reading it.
    may_query: bool,
    /// How many dashboards the caller may read link it (trashed ones included); others are not
    /// counted, so the number tells nothing about content the caller cannot see.
    uses: i64,
    /// When the caller last opened it (`POST .../opens`); `null` when never, and outside lists.
    opened_at: Option<i64>,
    /// A search template's parameters (`model.parameters` and those of its patterns), so a list
    /// can tell templates apart and name their inputs; empty for any other analysis.
    parameters: Vec<crate::datasources::pattern::PatternParameter>,
}

/// What an exploration holds, for the list's "content" column: nodes it names, steps and notes.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplorationSummary {
    nodes: usize,
    steps: usize,
    notes: i64,
}

/// The parts of an answer that come from other tables: data sources, uses and notes, per analysis.
#[derive(Default)]
struct Extras {
    sources: HashMap<String, Vec<String>>,
    uses: HashMap<String, i64>,
    notes: HashMap<String, i64>,
}

impl Extras {
    /// For the analyses `ids` (one answer, or one page of a list), read through `conn`.
    async fn load(conn: &mut sqlx::AnyConnection, ctx: &OrgCtx, index: &AccessIndex, ids: &[&str]) -> ApiResult<Self> {
        let mut out = Extras::default();
        if ids.is_empty() {
            return Ok(out);
        }
        // `$2` onwards, one per id: numbers only, so nothing from the request reaches the SQL.
        let list = (0..ids.len()).map(|i| format!("${}", i + 2)).collect::<Vec<_>>().join(", ");
        let sql = format!(
            "SELECT analysis_id, datasource_id FROM analysis_sources WHERE org_id = $1 \
             AND analysis_id IN ({list}) ORDER BY analysis_id, datasource_id"
        );
        let mut query = sqlx::query_as::<_, (String, String)>(sqlx::AssertSqlSafe(sql)).bind(&ctx.org_id);
        for id in ids {
            query = query.bind(*id);
        }
        for (analysis, source) in query.fetch_all(&mut *conn).await? {
            out.sources.entry(analysis).or_default().push(source);
        }
        let sql = format!(
            "SELECT u.analysis_id, d.id, d.folder_id FROM analysis_uses u JOIN dashboards d ON d.id = u.dashboard_id \
             WHERE d.org_id = $1 AND u.analysis_id IN ({list})"
        );
        let mut query =
            sqlx::query_as::<_, (String, String, Option<String>)>(sqlx::AssertSqlSafe(sql)).bind(&ctx.org_id);
        for id in ids {
            query = query.bind(*id);
        }
        for (analysis, dashboard, folder) in query.fetch_all(&mut *conn).await? {
            if index.dashboard(&dashboard, folder.as_deref()).is_some_and(|p| p.contains(&Permission::DashboardsRead)) {
                *out.uses.entry(analysis).or_insert(0) += 1;
            }
        }
        let sql = format!(
            "SELECT analysis_id, COUNT(*) FROM exploration_notes WHERE org_id = $1 AND analysis_id IN ({list}) \
             GROUP BY analysis_id"
        );
        let mut query = sqlx::query_as::<_, (String, i64)>(sqlx::AssertSqlSafe(sql)).bind(&ctx.org_id);
        for id in ids {
            query = query.bind(*id);
        }
        out.notes = query.fetch_all(&mut *conn).await?.into_iter().collect();
        Ok(out)
    }
}

/// (analysis, dashboard, the dashboard's folder) for every dashboard linking the analysis,
/// trashed ones included.
async fn using_dashboards(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    id: &str,
) -> ApiResult<Vec<(String, String, Option<String>)>> {
    Ok(sqlx::query_as(
        "SELECT u.analysis_id, d.id, d.folder_id FROM analysis_uses u JOIN dashboards d ON d.id = u.dashboard_id \
         WHERE d.org_id = $1 AND u.analysis_id = $2",
    )
    .bind(org_id)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?)
}

impl AnalysisSummary {
    fn new(r: &AnalysisRow, index: &AccessIndex, extras: &Extras) -> Self {
        let datasource_ids = extras.sources.get(&r.id).cloned().unwrap_or_default();
        let may_query = datasource_ids
            .iter()
            .all(|ds| index.datasource(ds).is_some_and(|held| held.contains(&Permission::DatasourcesQuery)));
        // A body this server cannot read has no parameters here; opening it says why.
        let model = saved_analyses::stored(&r.body).ok();
        let parameters = model.as_ref().map(|m| m.template_parameters()).unwrap_or_default();
        let exploration = model.as_ref().and_then(|m| m.exploration.as_ref()).map(|e| ExplorationSummary {
            nodes: e.nodes.len(),
            steps: e.steps.len(),
            notes: extras.notes.get(&r.id).copied().unwrap_or(0),
        });
        let kind = if r.exploration != 0 {
            "exploration"
        } else if parameters.is_empty() {
            "analysis"
        } else {
            "template"
        };
        Self {
            id: r.id.clone(),
            folder_id: visible_folder(r, index),
            title: r.title.clone(),
            version: r.version,
            created_by: r.created_by.clone(),
            created_by_name: r.created_by_name.clone(),
            created_at: r.created_at,
            updated_at: r.updated_at,
            updated_by: r.updated_by.clone(),
            updated_by_name: r.updated_by_name.clone(),
            deleted_at: r.deleted_at,
            access: ResourceAccess::analysis(index.analysis(&r.id, r.folder_id.as_deref())),
            owner_team: OwnerTeam::of(r.owner_team_id.as_deref(), index),
            team_only: r.team_only != 0,
            datasource_ids,
            may_query,
            uses: extras.uses.get(&r.id).copied().unwrap_or(0),
            opened_at: r.opened_at,
            parameters,
            kind,
            exploration,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    #[serde(flatten)]
    summary: AnalysisSummary,
    /// Migrated to the current `schemaVersion`.
    model: Value,
}

/// The folder as the caller sees it: `None` when it is hidden from them.
fn visible_folder(row: &AnalysisRow, index: &AccessIndex) -> Option<String> {
    row.folder_id.clone().filter(|f| index.folder(f).is_some())
}

pub(super) fn event<'a>(
    ctx: &'a OrgCtx,
    info: &RequestInfo,
    action: &'a str,
    id: &'a str,
    summary: Value,
    now: i64,
) -> AuditEvent<'a> {
    AuditEvent {
        org_id: Some(&ctx.org_id),
        actor_user_id: Some(&ctx.user.id),
        actor_address: Some(info.client_ip.to_string()),
        action,
        resource_type: Some("analysis"),
        resource_id: Some(id),
        summary,
        at_ms: now,
    }
}

pub(super) async fn fetch<'e, E: sqlx::Executor<'e, Database = sqlx::Any>>(
    db: E,
    org_id: &str,
    id: &str,
) -> ApiResult<Option<AnalysisRow>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT {COLUMNS} FROM analyses WHERE org_id = $1 AND id = $2")))
        .bind(org_id)
        .bind(id)
        .fetch_optional(db)
        .await?)
}

/// The analysis in the path, if the caller sees it (`not_found` otherwise, also inside a
/// restricted folder without access) and may do `permission` on it.
pub(super) async fn load(state: &AppState, ctx: &OrgCtx, id: &str, permission: Permission) -> ApiResult<AnalysisRow> {
    let row = fetch(&state.db, &ctx.org_id, id).await?.ok_or_else(ApiError::not_found)?;
    authz::check_resource(&state.db, ctx, permission, Resource::Analysis(id)).await?;
    Ok(row)
}

/// Before the transaction: the caller may put analyses into `folder` (`None`: the top level,
/// which takes the org-wide permission).
async fn authorize_place(state: &AppState, ctx: &OrgCtx, folder: Option<&str>) -> ApiResult<()> {
    match folder {
        Some(folder) => {
            authz::check_resource(&state.db, ctx, Permission::AnalysesWrite, Resource::Folder(folder)).await
        }
        None => ctx.check(Permission::AnalysesWrite),
    }
}

/// The stored model, migrated to the current `schemaVersion`. A model this server cannot read
/// (written by a newer version) is an operator problem.
fn stored_value(raw: &str) -> ApiResult<Value> {
    let value: Value = serde_json::from_str(raw).map_err(|e| ApiError::internal("analyses", e))?;
    saved_analyses::migrate(value).map_err(|e| ApiError::internal("analyses", e))
}

/// A model as a request sends it: the query texts next to patterns are the server's own and are
/// left out (`with_pattern_texts` writes them).
fn parse_model(raw: Value) -> ApiResult<AnalysisModel> {
    saved_analyses::parse(raw)
        .map(|m| m.without_pattern_texts())
        .map_err(|e| ApiError::validation(e).with_field("model"))
}

/// The model with the query text of each pattern target as its source runs it
/// (`saved_analyses::PATTERN_SHOWN`), so everyone who may run a search template reads what it runs;
/// parameters stand for themselves (`$name`). A target whose source is gone, is a data source
/// variable or does not compile gets no text: the reader sees the pattern alone.
async fn with_pattern_texts(state: &AppState, ctx: &OrgCtx, mut model: AnalysisModel) -> ApiResult<AnalysisModel> {
    use crate::datasources::pattern::{self, Pattern};
    for t in &mut model.targets {
        let Some(Ok(p)) = t.query.get("pattern").map(|v| serde_json::from_value::<Pattern>(v.clone())) else {
            continue;
        };
        let Ok(ds) = crate::datasources::find_in_org(&state.db, &ctx.org_id, &t.datasource_id, false).await else {
            continue;
        };
        let Ok((dialect, graph)) = super::datasources::graph::dialect(&ds) else { continue };
        let limits = crate::datasources::pattern_limits(state, &ds).await?;
        let values = p
            .parameters
            .iter()
            .map(|param| (param.name.clone(), super::datasources::graph::placeholder(param.ty)))
            .collect();
        if let (Ok(compiled), Some(query)) =
            (pattern::compile(&p, dialect, graph.as_deref(), &values, &limits), t.query.as_object_mut())
        {
            // The literals' values go along; the parameters' values are given when it runs.
            let values: serde_json::Map<String, Value> = compiled
                .parameters
                .into_iter()
                .filter(|(name, _)| name.starts_with(pattern::RESERVED_PREFIX))
                .collect();
            query.insert(saved_analyses::PATTERN_SHOWN.into(), json!({ "text": compiled.text, "values": values }));
        }
    }
    Ok(model)
}

fn model_text(model: &AnalysisModel) -> ApiResult<String> {
    serde_json::to_string(model).map_err(|e| ApiError::internal("analyses", e))
}

/// The answer for one analysis, read through `conn`: after a change, the change's own transaction
/// before its commit, so a failing read can still be answered as "nothing changed".
async fn view(conn: &mut sqlx::AnyConnection, ctx: &OrgCtx, row: AnalysisRow) -> ApiResult<Analysis> {
    let index = AccessIndex::load(conn, ctx).await?;
    let extras = Extras::load(conn, ctx, &index, &[row.id.as_str()]).await?;
    let model = stored_value(&row.body)?;
    Ok(Analysis { summary: AnalysisSummary::new(&row, &index, &extras), model })
}

/// `view` on a pooled connection, where no change is involved.
async fn pool_view(state: &AppState, ctx: &OrgCtx, row: AnalysisRow) -> ApiResult<Analysis> {
    view(&mut *state.db.acquire().await?, ctx, row).await
}

/// `409 conflict`, reason `analysis.in_use`: dashboards link the analysis. `dashboards` counts
/// those the caller may read; the others are not counted, as in the list.
fn in_use(message: &str, visible: i64) -> ApiError {
    conflict(message).because("analysis.in_use").param("dashboards", visible)
}

/// Inside a transaction that holds the organization's lock: refuses with `analysis.in_use` while
/// any dashboard links the analysis (trashed dashboards included), or with `placed` set (the
/// analysis's folder and team-only flag after the change), any dashboard whose audience it would
/// no longer fit (`saved_analyses::audience_fits`).
async fn check_unused(
    conn: &mut sqlx::AnyConnection,
    ctx: &OrgCtx,
    id: &str,
    placed: Option<(Option<&str>, bool)>,
    message: &str,
) -> ApiResult<()> {
    let users = using_dashboards(&mut *conn, &ctx.org_id, id).await?;
    let blocking: Vec<&(String, String, Option<String>)> = match placed {
        None => users.iter().collect(),
        Some((folder, team_only)) => {
            let tree = Tree::load(&mut *conn, ctx).await?;
            users
                .iter()
                .filter(|(_, _, dashboard_folder)| {
                    !saved_analyses::audience_fits(&tree, folder, team_only, dashboard_folder.as_deref())
                })
                .collect()
        }
    };
    if blocking.is_empty() {
        return Ok(());
    }
    let index = AccessIndex::load(&mut *conn, ctx).await?;
    let visible = blocking
        .iter()
        .filter(|(_, d, folder)| {
            index.dashboard(d, folder.as_deref()).is_some_and(|p| p.contains(&Permission::DashboardsRead))
        })
        .count();
    Err(in_use(message, visible as i64))
}

/// The organization's limits for an exploration, `None` for any other analysis. Steps that are new
/// or changed against `stored` must stay within the step limit and need `datasources:query` on the
/// exploration's source: whoever reads the exploration runs them later without that right. The
/// size is checked on the stored text (`explorations::check_size`), the count in the transaction
/// (`check_exploration_count`).
async fn check_exploration(
    state: &AppState,
    ctx: &OrgCtx,
    model: &AnalysisModel,
    stored: Option<&AnalysisModel>,
) -> ApiResult<Option<crate::explorations::Limits>> {
    let Some(e) = &model.exploration else { return Ok(None) };
    let limits = crate::explorations::Limits::load(state, &ctx.org_id).await?;
    let before = stored.and_then(|s| s.exploration.as_ref());
    // What the steps run, not only the steps: a step names its node, whose label, key and value
    // decide which node it expands.
    let steps_changed = before.is_none_or(|b| b.datasource_id != e.datasource_id || b.step_inputs() != e.step_inputs());
    if steps_changed && e.steps.len() as u64 > limits.max_exploration_steps {
        let max = limits.max_exploration_steps;
        return Err(ApiError::validation(format!("model.exploration.steps takes at most {max} steps"))
            .with_field("model")
            .because("exploration.too_many_steps")
            .param("max", max));
    }
    if steps_changed && !e.steps.is_empty() {
        authz::check_resource(&state.db, ctx, Permission::DatasourcesQuery, Resource::Datasource(&e.datasource_id))
            .await
            .map_err(|e| {
                if e.code == "not_found" { ApiError::forbidden("missing permission datasources:query") } else { e }
            })?;
    }
    Ok(Some(limits))
}

/// Inside the transaction: the organization keeps fewer explorations outside the trash than its
/// limit (`except`: the one being saved or restored, which is not counted).
async fn check_exploration_count(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    except: Option<&str>,
    limits: crate::explorations::Limits,
) -> ApiResult<()> {
    let (count,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM analyses WHERE org_id = $1 AND exploration = 1 AND deleted_at IS NULL \
         AND (CAST($2 AS TEXT) IS NULL OR id <> $2)",
    )
    .bind(org_id)
    .bind(except)
    .fetch_one(&mut *conn)
    .await?;
    if count as u64 >= limits.max_explorations {
        return Err(conflict(format!("the organization keeps at most {} explorations", limits.max_explorations))
            .because("exploration.limit")
            .param("max", limits.max_explorations));
    }
    Ok(())
}

/// How many versions to keep per analysis (0: all): the dashboards' setting, read before the
/// transaction opens.
async fn version_retention(state: &AppState) -> ApiResult<i64> {
    Ok(settings::get(state, "dashboards.version_retention").await?.as_i64().unwrap_or(0))
}

/// Writes the current state as a new row of the history, records its data sources and drops
/// versions beyond `keep`.
#[allow(clippy::too_many_arguments)]
async fn record_version(
    conn: &mut sqlx::AnyConnection,
    ctx: &OrgCtx,
    id: &str,
    version: i64,
    model: &AnalysisModel,
    text: &str,
    restored_from: Option<i64>,
    keep: i64,
    now: i64,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO analysis_versions (analysis_id, version, body, author_id, restored_from, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(version)
    .bind(text)
    .bind(&ctx.user.id)
    .bind(restored_from)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    if keep > 0 {
        sqlx::query("DELETE FROM analysis_versions WHERE analysis_id = $1 AND version <= $2")
            .bind(id)
            .bind(version - keep)
            .execute(&mut *conn)
            .await?;
    }
    saved_analyses::sync_sources(conn, &ctx.org_id, id, model).await
}

/// Deletes the saved analyses of one folder with their grants, inside the caller's transaction
/// (a folder's purge). Answers how many went.
pub(super) async fn purge_in_folder(conn: &mut sqlx::AnyConnection, org_id: &str, folder_id: &str) -> ApiResult<u64> {
    // Analyses that once were team only or lived in a restricted folder keep their events hidden.
    sqlx::query(
        "INSERT INTO restricted_tombstones (org_id, resource_type, resource_id) \
         SELECT a.org_id, 'analysis', a.id FROM analyses a WHERE a.org_id = $1 AND a.folder_id = $2 \
         AND (a.ever_restricted = 1 OR a.team_only = 1) AND NOT EXISTS (SELECT 1 FROM restricted_tombstones t \
         WHERE t.org_id = a.org_id AND t.resource_type = 'analysis' AND t.resource_id = a.id)",
    )
    .bind(org_id)
    .bind(folder_id)
    .execute(&mut *conn)
    .await?;
    for sql in [
        "DELETE FROM resource_grants WHERE org_id = $1 AND resource_type = 'analysis' AND resource_id IN \
         (SELECT id FROM analyses WHERE org_id = $1 AND folder_id = $2)",
        "DELETE FROM analysis_uses WHERE org_id = $1 AND analysis_id IN \
         (SELECT id FROM analyses WHERE org_id = $1 AND folder_id = $2)",
        "DELETE FROM analysis_versions WHERE analysis_id IN (SELECT id FROM analyses WHERE org_id = $1 AND folder_id = $2)",
        "DELETE FROM analysis_sources WHERE org_id = $1 AND analysis_id IN \
         (SELECT id FROM analyses WHERE org_id = $1 AND folder_id = $2)",
        "DELETE FROM analysis_opens WHERE org_id = $1 AND analysis_id IN \
         (SELECT id FROM analyses WHERE org_id = $1 AND folder_id = $2)",
        "DELETE FROM exploration_notes WHERE org_id = $1 AND analysis_id IN \
         (SELECT id FROM analyses WHERE org_id = $1 AND folder_id = $2)",
        "DELETE FROM exploration_snapshots WHERE org_id = $1 AND analysis_id IN \
         (SELECT id FROM analyses WHERE org_id = $1 AND folder_id = $2)",
    ] {
        sqlx::query(sql).bind(org_id).bind(folder_id).execute(&mut *conn).await?;
    }
    let gone = sqlx::query("DELETE FROM analyses WHERE org_id = $1 AND folder_id = $2")
        .bind(org_id)
        .bind(folder_id)
        .execute(&mut *conn)
        .await?
        .rows_affected();
    Ok(gone)
}

/// Inside a folder's trash or purge, after the organization's lock: no dashboard outside the
/// subtree (`folders`, whose dashboards go along) links an analysis inside it, since that
/// dashboard would be left showing nothing (`409`, reason `analysis.in_use`).
pub(super) async fn check_subtree_unused(
    conn: &mut sqlx::AnyConnection,
    ctx: &OrgCtx,
    folders: &BTreeSet<String>,
) -> ApiResult<()> {
    let links: Vec<(Option<String>, String, Option<String>)> = sqlx::query_as(
        "SELECT a.folder_id, d.id, d.folder_id FROM analysis_uses u JOIN analyses a ON a.id = u.analysis_id \
         JOIN dashboards d ON d.id = u.dashboard_id WHERE a.org_id = $1 AND a.folder_id IS NOT NULL",
    )
    .bind(&ctx.org_id)
    .fetch_all(&mut *conn)
    .await?;
    let inside = |f: &Option<String>| f.as_ref().is_some_and(|f| folders.contains(f));
    let blocking: Vec<_> = links.iter().filter(|(a, _, d)| inside(a) && !inside(d)).collect();
    if blocking.is_empty() {
        return Ok(());
    }
    let index = AccessIndex::load(&mut *conn, ctx).await?;
    let visible = blocking
        .iter()
        .filter(|(_, d, folder)| {
            index.dashboard(d, folder.as_deref()).is_some_and(|p| p.contains(&Permission::DashboardsRead))
        })
        .count();
    Err(in_use("dashboards outside the folder show analyses inside it; remove them from those first", visible as i64))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Sort {
    /// By title, then id (the default).
    #[default]
    Title,
    /// Newest change first, then id.
    Updated,
    /// What the caller opened last first, then what they never opened by newest change, then id.
    Opened,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListQuery {
    folder_id: Option<String>,
    /// Part of the title, any case.
    q: Option<String>,
    /// `true` lists the trash instead.
    trashed: Option<bool>,
    /// A team context: only analyses outside other teams' spaces, in the team's own spaces and
    /// what was shared with the team (see `folders::TeamScope`).
    team: Option<String>,
    /// Only analyses whose queries use this data source.
    datasource_id: Option<String>,
    /// Only analyses this user created.
    created_by: Option<String>,
    /// Only analyses this team owns; `none`: only those no team owns.
    owner_team_id: Option<String>,
    /// `true`: only search templates (an analysis with parameters, its own or a pattern's).
    templates: Option<bool>,
    /// `true`: only explorations; `false`: no explorations.
    explorations: Option<bool>,
    #[serde(default)]
    sort: Sort,
    limit: Option<u32>,
    cursor: Option<String>,
}

/// What the stored body of a search template holds: a parameter list that is not empty, the
/// analysis's own or a pattern's. The body is the server's compact JSON (`model_text`), where an
/// empty list is left out or `[]`. Only a narrowing: an HTTP or search query body may hold the same
/// text, so the list keeps the rows whose parsed model has parameters.
const TEMPLATE_BODY: &str = r#"%"parameters":[{%"#;

/// The most pages of rows one list request reads to fill a page of search templates.
const TEMPLATE_READS: usize = 20;

/// Ordered by title or by the last change. Analyses the caller does not see are left out by the
/// query itself, so every page is full.
async fn list(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(q): QueryParams<ListQuery>,
) -> ApiResult<Json<Page<AnalysisSummary>>> {
    let limit = page_limit(q.limit)? as usize;
    // The cursor is the last row's (title, id), (updated time, id) or (opened time, updated
    // time, id), by the sort; a never opened row counts as opened at 0.
    let (mut after_title, mut after_time, mut after_opened, mut after_id) = match q.sort {
        Sort::Title => {
            let after: Option<(String, String)> = decode_cursor(q.cursor.as_deref())?;
            let (t, i) = after.unzip();
            (t, None, None, i)
        }
        Sort::Updated => {
            let after: Option<(i64, String)> = decode_cursor(q.cursor.as_deref())?;
            let (t, i) = after.unzip();
            (None, t, None, i)
        }
        Sort::Opened => match decode_cursor::<(i64, i64, String)>(q.cursor.as_deref())? {
            Some((opened, updated, id)) => (None, Some(updated), Some(opened), Some(id)),
            None => (None, None, None, None),
        },
    };
    let mut conn = state.db.acquire().await?;
    if let Some(folder) = q.folder_id.as_deref() {
        let tree = Tree::load(&mut conn, &ctx).await?;
        if !tree.rows.contains_key(folder) || !tree.visible(folder) {
            return Err(ApiError::not_found());
        }
    }
    let index = AccessIndex::load(&mut conn, &ctx).await?;
    super::team_context::check_team(&mut conn, &ctx, q.team.as_deref()).await?;
    // Lower case by Unicode rules on both sides: `search_title` is written by the server.
    let pattern = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| like_contains(&s.to_lowercase()));
    let (after, order) = match q.sort {
        // Each names the other sorts' cursors too, which are NULL then: PostgreSQL needs every
        // bound parameter in the statement to know its type.
        Sort::Title => (
            "(CAST($8 AS TEXT) IS NULL OR sort_title > $8 OR (sort_title = $8 AND id > $9)) \
             AND CAST($12 AS BIGINT) IS NULL AND CAST($16 AS BIGINT) IS NULL"
                .to_string(),
            "sort_title, id".to_string(),
        ),
        Sort::Updated => (
            "(CAST($12 AS BIGINT) IS NULL OR updated_at < $12 OR (updated_at = $12 AND id < $9)) \
             AND CAST($8 AS TEXT) IS NULL AND CAST($16 AS BIGINT) IS NULL"
                .to_string(),
            "updated_at DESC, id DESC".to_string(),
        ),
        Sort::Opened => (
            format!(
                "(CAST($16 AS BIGINT) IS NULL OR COALESCE({OPENED}, 0) < $16 OR (COALESCE({OPENED}, 0) = $16 \
                 AND (updated_at < $12 OR (updated_at = $12 AND id < $9)))) AND CAST($8 AS TEXT) IS NULL"
            ),
            format!("COALESCE({OPENED}, 0) DESC, updated_at DESC, id DESC"),
        ),
    };
    // A team context (`$11`) leaves out other teams' spaces in the query itself, so pages stay full.
    let sql = format!(
        "{}{} SELECT {COLUMNS}, {OPENED} AS opened_at FROM analyses WHERE org_id = $1 \
         AND ((CAST($5 AS BIGINT) = 1 AND deleted_at IS NOT NULL) OR (CAST($5 AS BIGINT) = 0 AND deleted_at IS NULL)) \
         AND (CAST($6 AS TEXT) IS NULL OR folder_id = $6) \
         AND (CAST($7 AS TEXT) IS NULL OR search_title LIKE $7 ESCAPE '\\') \
         AND {} \
         AND {after} \
         AND (folder_id IS NULL OR folder_id NOT IN (SELECT id FROM scope_out) \
              OR id IN (SELECT resource_id FROM scope_grants WHERE resource_type = 'analysis')) \
         AND (CAST($13 AS TEXT) IS NULL OR id IN \
              (SELECT analysis_id FROM analysis_sources WHERE org_id = $1 AND datasource_id = $13)) \
         AND (CAST($14 AS TEXT) IS NULL OR created_by = $14) \
         AND (CAST($15 AS TEXT) IS NULL OR owner_team_id = $15 OR ($15 = 'none' AND owner_team_id IS NULL)) \
         AND (CAST($17 AS BIGINT) = 0 OR body LIKE $18) \
         AND (CAST($19 AS BIGINT) IS NULL OR exploration = $19) \
         ORDER BY {order} LIMIT $10",
        folders::VISIBILITY_CTE,
        folders::scope_cte(11),
        folders::analysis_visible("analyses"),
    );
    let templates = q.templates == Some(true);
    let mut items: Vec<AnalysisSummary> = Vec::new();
    let mut next_cursor = None;
    // With the template filter the text match only narrows (an HTTP or search query body may
    // spell "parameters" too): reading goes on, a page at a time, until `limit` templates or the
    // end, so a page is never thinned to nothing while more exist. At most `TEMPLATE_READS` pages
    // are read per request; past that the answer is shorter and its cursor goes on.
    for round in 0..TEMPLATE_READS {
        // Built from constants and parameter numbers only, so nothing from the request reaches the SQL.
        let rows: Vec<AnalysisRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.clone()))
            .bind(&ctx.org_id)
            .bind(&ctx.user.id)
            .bind(&ctx.role)
            .bind(folders::sees_every_folder(&ctx))
            .bind(q.trashed.unwrap_or(false) as i64)
            .bind(q.folder_id.as_deref())
            .bind(pattern.as_deref())
            // The cursor names the last title; the database compares its sort key (`collation`).
            .bind(after_title.as_deref().map(collation::key))
            .bind(after_id.as_deref())
            .bind(limit as i64 + 1)
            .bind(q.team.as_deref())
            .bind(after_time)
            .bind(q.datasource_id.as_deref())
            .bind(q.created_by.as_deref())
            .bind(q.owner_team_id.as_deref())
            .bind(after_opened)
            .bind(templates as i64)
            .bind(TEMPLATE_BODY)
            .bind(q.explorations.map(i64::from))
            .fetch_all(&mut *conn)
            .await?;
        let more = rows.len() > limit;
        let rows = &rows[..rows.len().min(limit)];
        let count = rows.len();
        // The rows this page takes, up to the one that fills it; the template filter is decided
        // on the parsed model before anything else is read for a row.
        let mut last: Option<(String, i64, Option<i64>, String)> = None;
        let mut full_at = None;
        let mut taken: Vec<&AnalysisRow> = Vec::new();
        for (i, r) in rows.iter().enumerate() {
            last = Some((r.title.clone(), r.updated_at, r.opened_at, r.id.clone()));
            if templates && saved_analyses::stored(&r.body).map_or(true, |m| m.template_parameters().is_empty()) {
                continue;
            }
            taken.push(r);
            if items.len() + taken.len() == limit {
                full_at = Some(i);
                break;
            }
        }
        let ids: Vec<&str> = taken.iter().map(|r| r.id.as_str()).collect();
        let extras = Extras::load(&mut conn, &ctx, &index, &ids).await?;
        items.extend(taken.iter().map(|r| AnalysisSummary::new(r, &index, &extras)));
        let cursor = |(title, updated, opened, id): &(String, i64, Option<i64>, String)| match q.sort {
            Sort::Title => encode_cursor(&(title, id)),
            Sort::Updated => encode_cursor(&(updated, id)),
            Sort::Opened => encode_cursor(&(opened.unwrap_or(0), updated, id)),
        };
        // Full: the cursor is the last item, when anything follows it.
        if let Some(i) = full_at {
            if more || i + 1 < count {
                next_cursor = last.as_ref().map(cursor);
            }
            break;
        }
        // The end, or the last round: the cursor is the last row read.
        if !more || round + 1 == TEMPLATE_READS {
            if more {
                next_cursor = last.as_ref().map(cursor);
            }
            break;
        }
        // Thinned by the template filter: read on after the last row.
        let Some((title, updated, opened, id)) = last else { break };
        match q.sort {
            Sort::Title => after_title = Some(title),
            Sort::Updated => after_time = Some(updated),
            Sort::Opened => {
                after_opened = Some(opened.unwrap_or(0));
                after_time = Some(updated);
            }
        }
        after_id = Some(id);
    }
    Ok(Json(Page { items, next_cursor }))
}

/// When the caller (`$2`) last opened the analysis of the row, for the list's "last opened" order.
/// Only the caller's own opens count: when others opened an analysis is nobody else's business.
const OPENED: &str = "(SELECT o.opened_at FROM analysis_opens o WHERE o.user_id = $2 AND o.analysis_id = analyses.id)";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CountQuery {
    /// Part of the title, any case.
    q: Option<String>,
    /// A team context, as for the list.
    team: Option<String>,
    datasource_id: Option<String>,
    created_by: Option<String>,
    owner_team_id: Option<String>,
    /// `true`: only search templates, as the list counts them.
    templates: Option<bool>,
    /// `true`: only explorations; `false`: no explorations.
    explorations: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderCount {
    /// `null`: the top level.
    folder_id: Option<String>,
    count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    /// Every analysis the list would show without a folder, outside the trash.
    total: i64,
    /// The same, per folder the caller sees (`null`: the top level); folders without any, and
    /// folders hidden from the caller, are left out.
    folders: Vec<FolderCount>,
    /// The caller's trash with the same filters.
    trashed: i64,
}

/// How many analyses the list shows per folder, by the list's own visibility rules and filters,
/// so the folder tree can name them and an empty search can say what other places hold.
async fn counts(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(q): QueryParams<CountQuery>,
) -> ApiResult<Json<Counts>> {
    let mut conn = state.db.acquire().await?;
    super::team_context::check_team(&mut conn, &ctx, q.team.as_deref()).await?;
    let pattern = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| like_contains(&s.to_lowercase()));
    let templates = q.templates == Some(true);
    // Grouped in the database; with the template filter per row, so search templates are told by
    // their parsed model, as the list does (the text match only narrows).
    let (select, group) = if templates {
        (
            "CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END, CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END, body",
            "AND body LIKE $10",
        )
    } else {
        // `$10` named all the same: PostgreSQL wants every bound parameter in the statement.
        (
            "SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END), SUM(CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END), \
             '' AS body",
            "AND CAST($10 AS TEXT) IS NOT NULL GROUP BY folder_id, hidden",
        )
    };
    let sql = format!(
        "{}{} SELECT folder_id, CASE WHEN folder_id IN (SELECT id FROM hidden_folders) THEN 1 ELSE 0 END AS hidden, \
         {select} \
         FROM analyses WHERE org_id = $1 \
         AND (CAST($5 AS TEXT) IS NULL OR search_title LIKE $5 ESCAPE '\\') \
         AND {} \
         AND (folder_id IS NULL OR folder_id NOT IN (SELECT id FROM scope_out) \
              OR id IN (SELECT resource_id FROM scope_grants WHERE resource_type = 'analysis')) \
         AND (CAST($7 AS TEXT) IS NULL OR id IN \
              (SELECT analysis_id FROM analysis_sources WHERE org_id = $1 AND datasource_id = $7)) \
         AND (CAST($8 AS TEXT) IS NULL OR created_by = $8) \
         AND (CAST($9 AS TEXT) IS NULL OR owner_team_id = $9 OR ($9 = 'none' AND owner_team_id IS NULL)) \
         AND (CAST($11 AS BIGINT) IS NULL OR exploration = $11) \
         {group}",
        folders::VISIBILITY_CTE,
        folders::scope_cte(6),
        folders::analysis_visible("analyses"),
    );
    // Built from constants and parameter numbers only, so nothing from the request reaches the SQL.
    let rows: Vec<(Option<String>, i64, i64, i64, String)> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(&ctx.org_id)
        .bind(&ctx.user.id)
        .bind(&ctx.role)
        .bind(folders::sees_every_folder(&ctx))
        .bind(pattern.as_deref())
        .bind(q.team.as_deref())
        .bind(q.datasource_id.as_deref())
        .bind(q.created_by.as_deref())
        .bind(q.owner_team_id.as_deref())
        .bind(TEMPLATE_BODY)
        .bind(q.explorations.map(i64::from))
        .fetch_all(&mut *conn)
        .await?;
    let mut total = 0;
    let mut trashed = 0;
    let mut per_folder: BTreeMap<Option<String>, i64> = BTreeMap::new();
    for (folder_id, hidden, live, gone, body) in rows {
        if templates && saved_analyses::stored(&body).map_or(true, |m| m.template_parameters().is_empty()) {
            continue;
        }
        total += live;
        trashed += gone;
        // An analysis reached through a grant inside a hidden folder counts in all, but its folder
        // is not named: the caller does not see it.
        if live > 0 && hidden == 0 {
            *per_folder.entry(folder_id).or_default() += live;
        }
    }
    let folders = per_folder.into_iter().map(|(folder_id, count)| FolderCount { folder_id, count }).collect();
    Ok(Json(Counts { total, folders, trashed }))
}

/// Records that the caller opened an analysis they may read, for their "last opened" order.
async fn record_open(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    load(&state, &ctx, &id, Permission::AnalysesRead).await?;
    sqlx::query(
        "INSERT INTO analysis_opens (user_id, org_id, analysis_id, opened_at) VALUES ($1, $2, $3, $4) \
         ON CONFLICT (user_id, analysis_id) DO UPDATE SET opened_at = excluded.opened_at",
    )
    .bind(&ctx.user.id)
    .bind(&ctx.org_id)
    .bind(&id)
    .bind(state.clock.now_ms())
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateAnalysis {
    #[serde(default)]
    folder_id: Option<String>,
    model: Value,
}

async fn create(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(body): JsonBody<CreateAnalysis>,
) -> ApiResult<impl IntoResponse> {
    let model = parse_model(body.model)?;
    saved_analyses::check_visualization(state.plugins.panels(), &model, None)?;
    saved_analyses::check_filters(&state, &ctx.org_id, &model, None).await?;
    authorize_place(&state, &ctx, body.folder_id.as_deref()).await?;
    saved_analyses::check_sources(&state.db, &ctx, &model, None).await?;
    saved_analyses::check_fixed_values(&model, crate::datasources::pattern_max_values(&state).await?)?;
    let limits = check_exploration(&state, &ctx, &model, None).await?;
    let model = with_pattern_texts(&state, &ctx, model).await?;

    let id = new_id();
    let text = model_text(&model)?;
    if let Some(limits) = limits {
        crate::explorations::check_size(&text, limits.max_exploration_bytes)?;
    }
    let keep = version_retention(&state).await?;
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    lock_place(&mut tx, &ctx.org_id, body.folder_id.as_deref()).await?;
    if let Some(limits) = limits {
        check_exploration_count(&mut tx, &ctx.org_id, None, limits).await?;
    }
    sqlx::query(
        "INSERT INTO analyses (id, org_id, folder_id, title, search_title, body, version, created_by, created_at, \
         updated_by, updated_at, sort_title, exploration) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $7, $8, $9, $10)",
    )
    .bind(&id)
    .bind(&ctx.org_id)
    .bind(body.folder_id.as_deref())
    .bind(&model.title)
    .bind(model.title.to_lowercase())
    .bind(&text)
    .bind(&ctx.user.id)
    .bind(now)
    .bind(collation::key(&model.title))
    .bind(model.exploration.is_some() as i64)
    .execute(&mut *tx)
    .await?;
    record_version(&mut tx, &ctx, &id, 1, &model, &text, None, keep, now).await?;
    let mut summary = json!({ "folderId": body.folder_id, "version": 1 });
    if model.exploration.is_some() {
        summary["kind"] = json!("exploration");
    }
    audit::record(&mut tx, &event(&ctx, &info, "analysis.created", &id, summary, now)).await?;
    let row = fetch(&mut *tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    let answer = view(&mut tx, &ctx, row).await?;
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(answer)))
}

async fn get_one(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<Json<Analysis>> {
    let row = load(&state, &ctx, &id, Permission::AnalysesRead).await?;
    Ok(Json(pool_view(&state, &ctx, row).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveAnalysis {
    model: Value,
    /// The version the caller started from; a newer stored one is a `version_conflict`. To
    /// overwrite after a conflict, the caller sends the version the conflict answered; the
    /// version it replaces stays in the history.
    version: i64,
    /// Moves the analysis; `null` is the top level, a missing field keeps the folder.
    #[serde(default, deserialize_with = "double_option")]
    folder_id: Option<Option<String>>,
}

/// One save on top of `row` (which must still be the stored version): the new model, where it
/// goes and, for a restore, the version it brings back.
struct NewVersion<'a> {
    model: &'a AnalysisModel,
    folder_id: Option<&'a str>,
    restored_from: Option<i64>,
    /// The organization's exploration limits, when the new version is an exploration.
    limits: Option<crate::explorations::Limits>,
}

async fn save(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(body): JsonBody<SaveAnalysis>,
) -> ApiResult<Json<Analysis>> {
    let row = load(&state, &ctx, &id, Permission::AnalysesWrite).await?;
    if row.deleted_at.is_some() {
        return Err(conflict("the analysis is in the trash; restore it first"));
    }
    let model = parse_model(body.model)?;
    // Dashboards with live public links show the change at once (owner decision D1).
    let showing =
        crate::sharing::dashboards_showing(&state, &ctx.org_id, crate::sharing::Linked::Analysis, &id).await?;
    crate::sharing::check_live_links(&state, &ctx, &showing, "model").await?;
    // So does an exploration with live public links of its own (rule D1, board Graph084 frame 14).
    crate::sharing::check_exploration_links(&state, &ctx, &id, "model").await?;
    // The caller names the folder as they see it; a folder hidden from them reads as `null`, and
    // sending that back unchanged is no move.
    let index = AccessIndex::load(&mut *state.db.acquire().await?, &ctx).await?;
    let folder_id = match body.folder_id {
        Some(folder) if folder != visible_folder(&row, &index) => folder,
        _ => row.folder_id.clone(),
    };
    if folder_id != row.folder_id {
        authorize_place(&state, &ctx, folder_id.as_deref()).await?;
        // Moving into or out of a restricted folder changes who sees the analysis: a permissions
        // change on both sides, as for dashboards. Between the open tree and team spaces, edit
        // rights on both sides (the analysis's and the new place's, checked here) are enough.
        let tree = Tree::load(&mut *state.db.acquire().await?, &ctx).await?;
        let governing = |folder: Option<&str>| folder.and_then(|f| tree.governing(f));
        if tree.crossing_needs_permissions(governing(row.folder_id.as_deref()), governing(folder_id.as_deref())) {
            for place in [row.folder_id.as_deref(), folder_id.as_deref()].into_iter().flatten() {
                authz::check_resource(&state.db, &ctx, Permission::FoldersPermissions, Resource::Folder(place))
                    .await
                    .map_err(|e| {
                    if e.code == "not_found" {
                        ApiError::forbidden("missing permission folders:permissions")
                    } else {
                        e
                    }
                })?;
            }
        }
    }
    if body.version != row.version {
        return Err(ApiError::version_conflict(json!(pool_view(&state, &ctx, row).await?)));
    }
    let stored = saved_analyses::stored(&row.body)?;
    saved_analyses::check_visualization(state.plugins.panels(), &model, Some(&stored))?;
    saved_analyses::check_filters(&state, &ctx.org_id, &model, Some(&stored)).await?;
    saved_analyses::check_sources(&state.db, &ctx, &model, Some(&stored)).await?;
    saved_analyses::check_fixed_values(&model, crate::datasources::pattern_max_values(&state).await?)?;
    let limits = check_exploration(&state, &ctx, &model, Some(&stored)).await?;
    let model = with_pattern_texts(&state, &ctx, model).await?;
    let new = NewVersion { model: &model, folder_id: folder_id.as_deref(), restored_from: None, limits };
    // Another folder can mean other readers: no answer kept under the old place may stay. Taken
    // before the write, so a client that goes away cannot skip it.
    let _bump =
        (folder_id != row.folder_id).then(|| state.datasources.query_cache().bump_on_drop(Some(ctx.org_id.clone())));
    Ok(Json(write_version(&state, &ctx, &info, &row, new).await?))
}

/// Writes a new version on top of `row`. Answers the saved analysis, or the version conflict with
/// the stored one.
async fn write_version(
    state: &AppState,
    ctx: &OrgCtx,
    info: &RequestInfo,
    row: &AnalysisRow,
    new: NewVersion<'_>,
) -> ApiResult<Analysis> {
    let text = model_text(new.model)?;
    if let Some(limits) = new.limits {
        crate::explorations::check_size(&text, limits.max_exploration_bytes)?;
    }
    let keep = version_retention(state).await?;
    let now = state.clock.now_ms();
    let next = row.version + 1;
    let moved = new.folder_id != row.folder_id.as_deref();
    let mut moved_out = None;
    let mut tx = crate::db::begin(&state.db).await?;
    // An analysis that becomes an exploration counts against the organization's limit.
    if let Some(limits) = new.limits
        && row.exploration == 0
    {
        authz::lock_org(&mut tx, &ctx.org_id).await?;
        check_exploration_count(&mut tx, &ctx.org_id, Some(&row.id), limits).await?;
    }
    if moved {
        lock_place(&mut tx, &ctx.org_id, new.folder_id).await?;
        moved_out =
            check_space_move(&mut tx, ctx, row.folder_id.as_deref(), row.owner_team_id.as_deref(), new.folder_id)
                .await?;
        // Into a restricted folder or team space only while every dashboard that links the
        // analysis lies under the same restricted folder: the others would show it to readers
        // who may no longer see it.
        let message = "dashboards outside the restricted folder show this analysis; remove it from them first";
        check_unused(&mut tx, ctx, &row.id, Some((new.folder_id, row.team_only != 0)), message).await?;
        // Leaving a restricted folder is remembered, so the purge still hides its old events.
        if let Some(old) = row.folder_id.as_deref()
            && folders::restricted_in(&mut tx, &ctx.org_id, old).await?
        {
            sqlx::query("UPDATE analyses SET ever_restricted = 1 WHERE org_id = $1 AND id = $2")
                .bind(&ctx.org_id)
                .bind(&row.id)
                .execute(&mut *tx)
                .await?;
        }
    }
    let updated = sqlx::query(
        "UPDATE analyses SET title = $1, search_title = $2, folder_id = $3, body = $4, version = $5, updated_by = $6, \
         updated_at = $7, sort_title = $11, exploration = $12 \
         WHERE org_id = $8 AND id = $9 AND version = $10 AND deleted_at IS NULL",
    )
    .bind(&new.model.title)
    .bind(new.model.title.to_lowercase())
    .bind(new.folder_id)
    .bind(&text)
    .bind(next)
    .bind(&ctx.user.id)
    .bind(now)
    .bind(&ctx.org_id)
    .bind(&row.id)
    .bind(row.version)
    .bind(collation::key(&new.model.title))
    .bind(new.model.exploration.is_some() as i64)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if updated == 0 {
        // Saved, trashed or purged by someone else since the check above: nothing changed here.
        drop(tx);
        let stored = load(state, ctx, &row.id, Permission::AnalysesRead).await?;
        if stored.deleted_at.is_some() {
            return Err(conflict("the analysis is in the trash; restore it first"));
        }
        return Err(ApiError::version_conflict(json!(pool_view(state, ctx, stored).await?)));
    }
    record_version(&mut tx, ctx, &row.id, next, new.model, &text, new.restored_from, keep, now).await?;
    let mut summary = match new.restored_from {
        Some(from) => json!({ "version": next, "restoredFrom": from }),
        None => json!({ "version": next, "moved": moved }),
    };
    if new.model.exploration.is_some() {
        summary["kind"] = json!("exploration");
    }
    audit::record(&mut tx, &event(ctx, info, "analysis.updated", &row.id, summary, now)).await?;
    if let Some(summary) = moved_out {
        audit::record(&mut tx, &event(ctx, info, "team_space.moved_out", &row.id, summary, now)).await?;
    }
    let saved = fetch(&mut *tx, &ctx.org_id, &row.id).await?.ok_or_else(ApiError::not_found)?;
    let answer = view(&mut tx, ctx, saved).await?;
    crate::db::commit(tx).await?;
    Ok(answer)
}

/// Moves the analysis to the trash, unless dashboards link it (`409`, reason `analysis.in_use`):
/// they would be left showing nothing.
async fn trash(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let row = load(&state, &ctx, &id, Permission::AnalysesWrite).await?;
    if row.deleted_at.is_some() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    // Dashboard saves that add a link take the same lock and check that the analysis is outside
    // the trash, so either they see it trashed or this sees their link.
    authz::lock_org(&mut tx, &ctx.org_id).await?;
    check_unused(&mut tx, &ctx, &id, None, "dashboards still show this analysis; remove it from them first").await?;
    let trashed = sqlx::query(
        "UPDATE analyses SET deleted_at = $1, trash_batch = $2 WHERE org_id = $3 AND id = $4 AND deleted_at IS NULL",
    )
    .bind(now)
    .bind(new_id())
    .bind(&ctx.org_id)
    .bind(&id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if trashed == 1 {
        let summary = if row.exploration != 0 { json!({ "kind": "exploration" }) } else { json!({}) };
        audit::record(&mut tx, &event(&ctx, &info, "analysis.deleted", &id, summary, now)).await?;
    }
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn restore(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<Json<Analysis>> {
    let row = load(&state, &ctx, &id, Permission::AnalysesWrite).await?;
    if row.deleted_at.is_none() {
        return Ok(Json(pool_view(&state, &ctx, row).await?));
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    // The lock orders this against a purge of the analysis or its folder: whichever comes second
    // sees what the first left.
    match lock_place(&mut tx, &ctx.org_id, row.folder_id.as_deref()).await {
        Ok(()) => {}
        Err(e) if e.code == "validation" => {
            return Err(conflict("the folder is in the trash; restore the folder first"));
        }
        Err(e) => return Err(e),
    }
    // An exploration back from the trash counts against the organization's limit again.
    if row.exploration != 0 {
        let limits = crate::explorations::Limits::load(&state, &ctx.org_id).await?;
        check_exploration_count(&mut tx, &ctx.org_id, Some(&id), limits).await?;
    }
    let restored = sqlx::query(
        "UPDATE analyses SET deleted_at = NULL, trash_batch = NULL \
         WHERE org_id = $1 AND id = $2 AND deleted_at IS NOT NULL",
    )
    .bind(&ctx.org_id)
    .bind(&id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if restored == 1 {
        audit::record(&mut tx, &event(&ctx, &info, "analysis.restored", &id, json!({}), now)).await?;
        let row = fetch(&mut *tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
        let answer = view(&mut tx, &ctx, row).await?;
        crate::db::commit(tx).await?;
        return Ok(Json(answer));
    }
    // Restored or purged by someone else meanwhile: nothing changed here, answer what is stored.
    drop(tx);
    let row = fetch(&state.db, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    Ok(Json(pool_view(&state, &ctx, row).await?))
}

async fn purge(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let not_trashed = || conflict("only analyses in the trash can be purged; move it to the trash first");
    let row = load(&state, &ctx, &id, Permission::AnalysesWrite).await?;
    // Gone for good is the admin level's, as for data sources: `dashboards:share` on the analysis
    // (an admin grant, or the org-wide right where it applies) on top of `analyses:write`.
    authz::check_resource(&state.db, &ctx, Permission::DashboardsShare, Resource::Analysis(&id)).await?;
    if row.deleted_at.is_none() {
        return Err(not_trashed());
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    // Restores and grant changes lock the organization too, so the state read here holds until
    // the commit: an analysis restored since the check above stays.
    authz::lock_org(&mut tx, &ctx.org_id).await?;
    let current: Option<(Option<String>, Option<i64>, i64)> = sqlx::query_as(
        "SELECT folder_id, deleted_at, CASE WHEN team_only = 1 THEN 1 ELSE ever_restricted END \
         FROM analyses WHERE org_id = $1 AND id = $2",
    )
    .bind(&ctx.org_id)
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;
    let (folder, ever_restricted) = match current {
        None => return Err(ApiError::not_found()),
        Some((_, None, _)) => return Err(not_trashed()),
        Some((folder, Some(_), ever_restricted)) => (folder, ever_restricted),
    };
    // A dashboard that links it may still come back from the trash (its folder's trash may have
    // taken both along): the link would be left pointing at nothing.
    let message = "dashboards, also in the trash, still show this analysis; remove it from them or purge them first";
    check_unused(&mut tx, &ctx, &id, None, message).await?;
    let restricted_now = match folder.as_deref() {
        Some(folder) => folders::restricted_in(&mut tx, &ctx.org_id, folder).await?,
        None => false,
    };
    if restricted_now || ever_restricted != 0 {
        // Restricted content keeps its audit events hidden once it is gone.
        folders::tombstone_analysis(&mut tx, &ctx.org_id, &id).await?;
    }
    for sql in [
        "DELETE FROM resource_grants WHERE org_id = $1 AND resource_type = 'analysis' AND resource_id = $2",
        "DELETE FROM analysis_uses WHERE org_id = $1 AND analysis_id = $2",
        "DELETE FROM analysis_sources WHERE org_id = $1 AND analysis_id = $2",
        "DELETE FROM analysis_opens WHERE org_id = $1 AND analysis_id = $2",
        "DELETE FROM exploration_notes WHERE org_id = $1 AND analysis_id = $2",
        "DELETE FROM exploration_snapshots WHERE org_id = $1 AND analysis_id = $2",
    ] {
        sqlx::query(sql).bind(&ctx.org_id).bind(&id).execute(&mut *tx).await?;
    }
    sqlx::query("DELETE FROM analysis_versions WHERE analysis_id = $1").bind(&id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM analyses WHERE org_id = $1 AND id = $2 AND deleted_at IS NOT NULL")
        .bind(&ctx.org_id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    audit::record(&mut tx, &event(&ctx, &info, "analysis.purged", &id, json!({}), now)).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Sets the team that owns an analysis and who else sees it (`team`: team only), by the rules of
/// a dashboard's owner (`folders::check_owner_change`): `analyses:write` and `dashboards:share` on
/// the analysis, and the new owner team must be the caller's unless they are an org admin. An
/// analysis that dashboards link stays visible to their viewers: making it team only is refused
/// while any does (`409`, reason `analysis.in_use`).
async fn set_owner(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(body): JsonBody<OwnerRequest>,
) -> ApiResult<Json<Analysis>> {
    // Before the lock, for `not_found` on what the caller cannot see and the admin audit; every
    // rule is checked again under the lock, where nothing can change it meanwhile.
    load(&state, &ctx, &id, Permission::DashboardsShare).await?;
    let team_only = body.visibility == Visibility::Team;
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    authz::lock_org(&mut tx, &ctx.org_id).await?;
    let row = fetch(&mut *tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    if row.deleted_at.is_some() {
        return Err(conflict("the analysis is in the trash; restore it first"));
    }
    if body.version.is_some_and(|v| v != row.version) {
        let current = view(&mut tx, &ctx, row).await?;
        return Err(ApiError::version_conflict(json!(current)));
    }
    let held =
        check_owner_change(&mut tx, &ctx, OwnedItem::Analysis { id: &id, folder: row.folder_id.as_deref() }, &body)
            .await?;
    if team_only && row.team_only == 0 {
        let message = "dashboards show this analysis; it cannot be made team only while they do";
        check_unused(&mut tx, &ctx, &id, None, message).await?;
    }
    let member = match body.owner_team_id.as_deref() {
        Some(team) => authz::team_membership(&mut *tx, &ctx, team).await?.is_some(),
        None => false,
    };
    let changed = sqlx::query(
        "UPDATE analyses SET owner_team_id = $1, team_only = $2, \
         ever_restricted = CASE WHEN $2 = 1 THEN 1 ELSE ever_restricted END \
         WHERE org_id = $3 AND id = $4 AND deleted_at IS NULL \
         AND (COALESCE(owner_team_id, '') <> COALESCE(CAST($1 AS TEXT), '') OR team_only <> $2)",
    )
    .bind(body.owner_team_id.as_deref())
    .bind(team_only as i64)
    .bind(&ctx.org_id)
    .bind(&id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed > 0 {
        let summary = json!({ "from": row.owner_team_id, "to": body.owner_team_id, "visibility": body.visibility });
        audit::record(&mut tx, &event(&ctx, &info, "analysis.owner_changed", &id, summary, now)).await?;
        // Whoever makes an analysis team only without belonging to its team keeps sight of it,
        // with no more than they held.
        if team_only && !member {
            keep_access(&mut tx, &ctx, &info, Resource::Analysis(&id), &held, now).await?;
        }
    }
    let saved = fetch(&mut *tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    let answer = view(&mut tx, &ctx, saved).await?;
    crate::db::commit(tx).await?;
    Ok(Json(answer))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Use {
    id: String,
    title: String,
    deleted_at: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uses {
    /// The dashboards linking it that the caller may read, by title. Others are not counted, so
    /// nothing tells about content the caller cannot see.
    items: Vec<Use>,
}

async fn uses(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<Json<Uses>> {
    load(&state, &ctx, &id, Permission::AnalysesRead).await?;
    let mut conn = state.db.acquire().await?;
    let rows: Vec<(String, Option<String>, String, Option<i64>)> = sqlx::query_as(
        "SELECT d.id, d.folder_id, d.title, d.deleted_at FROM analysis_uses u \
         JOIN dashboards d ON d.id = u.dashboard_id WHERE u.analysis_id = $1 AND d.org_id = $2 \
         ORDER BY d.sort_title, d.id",
    )
    .bind(&id)
    .bind(&ctx.org_id)
    .fetch_all(&mut *conn)
    .await?;
    let index = AccessIndex::load(&mut conn, &ctx).await?;
    let items = rows
        .into_iter()
        .filter(|(dashboard, folder, _, _)| {
            index.dashboard(dashboard, folder.as_deref()).is_some_and(|p| p.contains(&Permission::DashboardsRead))
        })
        .map(|(id, _, title, deleted_at)| Use { id, title, deleted_at })
        .collect();
    Ok(Json(Uses { items }))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct VersionSummary {
    version: i64,
    author_id: Option<String>,
    /// The author's current name; `null` once the account is removed.
    author_name: Option<String>,
    restored_from: Option<i64>,
    created_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    #[serde(flatten)]
    summary: VersionSummary,
    model: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VersionsQuery {
    limit: Option<u32>,
    cursor: Option<String>,
}

const VERSION_COLUMNS: &str = "v.version, v.author_id, u.name AS author_name, v.restored_from, v.created_at";

/// Newest version first.
async fn versions(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    QueryParams(q): QueryParams<VersionsQuery>,
) -> ApiResult<Json<Page<VersionSummary>>> {
    let limit = page_limit(q.limit)? as usize;
    let before: Option<i64> = decode_cursor(q.cursor.as_deref())?;
    load(&state, &ctx, &id, Permission::AnalysesRead).await?;
    let mut items: Vec<VersionSummary> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {VERSION_COLUMNS} FROM analysis_versions v LEFT JOIN users u ON u.id = v.author_id \
         WHERE v.analysis_id = $1 AND (CAST($2 AS BIGINT) IS NULL OR v.version < $2) \
         ORDER BY v.version DESC LIMIT $3"
    )))
    .bind(&id)
    .bind(before)
    .bind(limit as i64 + 1)
    .fetch_all(&state.db)
    .await?;
    let more = items.len() > limit;
    items.truncate(limit);
    let next_cursor = match items.last() {
        Some(last) if more => Some(encode_cursor(&last.version)),
        _ => None,
    };
    Ok(Json(Page { items, next_cursor }))
}

/// One stored version with its body, or `not_found` (also for a number that is not a canonical
/// number: digits only, no sign, no leading zero).
async fn load_version(state: &AppState, analysis_id: &str, raw: &str) -> ApiResult<(VersionSummary, String)> {
    let canonical = !raw.is_empty() && raw.bytes().all(|b| b.is_ascii_digit()) && (raw == "0" || !raw.starts_with('0'));
    let number: i64 = if canonical { raw.parse().ok() } else { None }.ok_or_else(ApiError::not_found)?;
    #[derive(sqlx::FromRow)]
    struct Row {
        #[sqlx(flatten)]
        summary: VersionSummary,
        body: String,
    }
    let row: Option<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {VERSION_COLUMNS}, v.body FROM analysis_versions v LEFT JOIN users u ON u.id = v.author_id \
         WHERE v.analysis_id = $1 AND v.version = $2"
    )))
    .bind(analysis_id)
    .bind(number)
    .fetch_optional(&state.db)
    .await?;
    row.map(|r| (r.summary, r.body)).ok_or_else(ApiError::not_found)
}

async fn version(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id, number)): Path<(String, String, String)>,
) -> ApiResult<Json<Version>> {
    load(&state, &ctx, &id, Permission::AnalysesRead).await?;
    let (summary, raw) = load_version(&state, &id, &number).await?;
    Ok(Json(Version { summary, model: stored_value(&raw)? }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreQuery {
    /// The current version the caller saw; an analysis saved since answers `version_conflict`.
    expected_version: Option<i64>,
}

/// Saves an older version's model as a new version; the history keeps everything in between.
async fn restore_version(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id, number)): Path<(String, String, String)>,
    QueryParams(q): QueryParams<RestoreQuery>,
) -> ApiResult<Json<Analysis>> {
    let row = load(&state, &ctx, &id, Permission::AnalysesWrite).await?;
    if row.deleted_at.is_some() {
        return Err(conflict("the analysis is in the trash; restore it first"));
    }
    if q.expected_version.is_some_and(|v| v != row.version) {
        return Err(ApiError::version_conflict(json!(pool_view(&state, &ctx, row).await?)));
    }
    // Dashboards with live public links show the restored version at once (owner decision D1).
    let showing =
        crate::sharing::dashboards_showing(&state, &ctx.org_id, crate::sharing::Linked::Analysis, &id).await?;
    crate::sharing::check_live_links(&state, &ctx, &showing, "version").await?;
    // So does an exploration with live public links of its own (rule D1, board Graph084 frame 14).
    crate::sharing::check_exploration_links(&state, &ctx, &id, "version").await?;
    let (summary, raw) = load_version(&state, &id, &number).await?;
    // Rules may have tightened since that version was saved; it must pass today's.
    let model = parse_model(stored_value(&raw)?)?;
    let current = saved_analyses::stored(&row.body)?;
    saved_analyses::check_visualization(state.plugins.panels(), &model, Some(&current))?;
    saved_analyses::check_filters(&state, &ctx.org_id, &model, Some(&current)).await?;
    saved_analyses::check_sources(&state.db, &ctx, &model, Some(&current)).await?;
    saved_analyses::check_fixed_values(&model, crate::datasources::pattern_max_values(&state).await?)?;
    let limits = check_exploration(&state, &ctx, &model, Some(&current)).await?;
    let model = with_pattern_texts(&state, &ctx, model).await?;
    let new =
        NewVersion { model: &model, folder_id: row.folder_id.as_deref(), restored_from: Some(summary.version), limits };
    Ok(Json(write_version(&state, &ctx, &info, &row, new).await?))
}

/// Runs the analysis's stored queries for whoever may read it, as a dashboard panel's stored
/// queries run for its readers. The request adds the time range and limits, and values for a
/// search template's parameters only (any other variable is refused), in their declared types.
/// The steps run in the browser, as for a panel.
async fn run(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    headers: HeaderMap,
    JsonBody(mut req): JsonBody<PanelQueryRequest>,
) -> ApiResult<super::query::Answer> {
    let row = load(&state, &ctx, &id, Permission::AnalysesRead).await?;
    // A trashed analysis runs nothing; it is restored first, like a trashed dashboard.
    if row.deleted_at.is_some() {
        return Err(ApiError::not_found());
    }
    let analysis = saved_analyses::stored(&row.body)?;
    // A search template's values in their declared types (`saved_analyses::AnalysisModel`).
    analysis.typed_values(&mut req.variables, crate::datasources::pattern_max_values(&state).await?)?;
    let model = analysis.as_dashboard()?;
    let panel = model.panels.first().ok_or_else(|| ApiError::internal("analyses", "the analysis has no panel"))?;
    req.refresh = Some(super::query::wants_refresh(&headers, req.refresh));
    // A source's error text only for people who may read or query it, as on a dashboard.
    let ran =
        super::query::run_stored_panel_sourced(&state, &ctx, &model, panel, req, super::query::AllRights::Reader).await;
    Ok(super::query::answer(super::query::for_reader(&state, &ctx, &model, ran).await?))
}

/// The field distribution of one of the analysis's stored queries (`refId`) over its whole
/// result, for whoever may run them: the same rights, time range and (absent) variables as the
/// query route above. A hidden query no step reads is not run there, and is `not_found` here.
async fn distribution(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(mut req): JsonBody<PanelDistributionRequest>,
) -> ApiResult<Json<FieldDistribution>> {
    let row = load(&state, &ctx, &id, Permission::AnalysesRead).await?;
    if row.deleted_at.is_some() {
        return Err(ApiError::not_found());
    }
    let analysis = saved_analyses::stored(&row.body)?;
    analysis.typed_values(&mut req.variables, crate::datasources::pattern_max_values(&state).await?)?;
    let model = analysis.as_dashboard()?;
    let panel = model.panels.first().ok_or_else(|| ApiError::internal("analyses", "the analysis has no panel"))?;
    crate::datasources::check_range(req.time_range)?;
    crate::datasources::check_interval(req.interval_ms)?;
    let spec = crate::datasources::distribution::DistributionSpec::new(&req.path, req.top, req.bins)?;
    let run =
        super::query::stored_items(&state, &ctx, &model, panel, &req.variables, None, &Default::default()).await?;
    let d = super::query::stored_distribution(&state, &ctx, run, &req.ref_id, req.time_range, req.interval_ms, &spec)
        .await?;
    Ok(Json(d))
}

#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChoicesRequest {
    /// Only values that contain this text, without regard to case.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub search: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ChoicesAnswer {
    /// At most `pattern::MAX_CHOICES`, in order.
    #[cfg_attr(test, ts(type = "unknown[]"))]
    pub values: Vec<Value>,
    /// More values match than are listed; a search narrows them.
    pub more: bool,
}

/// Whether a source refused a query because it has no function `valueType` ("Unknown function
/// 'valueType'" in Neo4j, "Function 'valueType' doesn't exist" in Memgraph).
fn lacks_value_type(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    m.contains("valuetype")
        && (m.contains("unknown function")
            || m.contains("doesn't exist")
            || m.contains("does not exist")
            || m.contains("not defined"))
}

/// The longest search text for choices.
const MAX_SEARCH: usize = 200;

/// "Auswahl aus Werten": the values of the property a template parameter offers, read with the
/// template's fixed query on its source. Reading the analysis authorizes it, as it authorizes the
/// template's stored queries; readers see the values of this one property only.
async fn choices(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id, name)): Path<(String, String, String)>,
    JsonBody(req): JsonBody<ChoicesRequest>,
) -> ApiResult<Json<ChoicesAnswer>> {
    use crate::datasources::pattern;
    let row = load(&state, &ctx, &id, Permission::AnalysesRead).await?;
    if row.deleted_at.is_some() {
        return Err(ApiError::not_found());
    }
    let analysis = saved_analyses::stored(&row.body)?;
    let param = analysis.template_parameters().into_iter().find(|p| p.name == name).ok_or_else(ApiError::not_found)?;
    let choices = param.choices.ok_or_else(ApiError::not_found)?;
    let search = req.search.unwrap_or_default();
    if search.chars().count() > MAX_SEARCH {
        return Err(ApiError::validation(format!("search is longer than {MAX_SEARCH} characters")).with_field("search"));
    }
    let source = analysis.choices_source(&name).ok_or_else(ApiError::not_found)?;
    let ds = crate::datasources::find_in_org(&state.db, &ctx.org_id, source, false).await?;
    let (dialect, graph) = super::datasources::graph::dialect(&ds)?;
    let query = |typed: bool| {
        pattern::choices_query(dialect, graph.as_deref(), &choices, typed)
            .map_err(|d| ApiError::validation(d.message).with_field("choices").with_reason(d.reason, d.params))
    };
    let variables =
        std::collections::BTreeMap::from([("kz_search".to_string(), pattern::choices_search(dialect, &search))]);
    let run = |query: Value| super::datasources::graph::run_one(&state, &ctx, &ds, query, variables.clone());
    let ran = match run(query(true)?).await {
        // A server without `valueType` (Neo4j before 5.13): once more without the list filter.
        // The source's message is read here on the server only.
        Err(e) if lacks_value_type(&e.message) => run(query(false)?).await,
        other => other,
    };
    // A source's error text only for people who may read or query it, as for the panels.
    let result = match ran {
        Ok(result) => result,
        Err(e) => return Err(super::query::reader_source_error(&state, &ctx, &ds.id, e).await?),
    };
    // Cypher already searched and sorted; the same here keeps every engine alike.
    let needle = search.to_lowercase();
    let text = |v: &Value| match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let mut seen = BTreeSet::new();
    let mut values: Vec<Value> = super::datasources::graph::first_values(&result)
        .into_iter()
        .filter(|v| !v.is_null() && text(v).to_lowercase().contains(&needle))
        .filter(|v| seen.insert(text(v)))
        .collect();
    values.sort_by_key(text);
    let more = values.len() > pattern::MAX_CHOICES;
    values.truncate(pattern::MAX_CHOICES);
    Ok(Json(ChoicesAnswer { values, more }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_value_type_function_is_told_apart() {
        assert!(lacks_value_type("Unknown function 'valueType' (line 1, column 60)"));
        assert!(lacks_value_type("Function 'valueType' doesn't exist."));
        assert!(!lacks_value_type("'toString' argument at position 1 must be either 'null', 'string'"));
        assert!(!lacks_value_type("Unknown function 'toLower'"));
    }
}
