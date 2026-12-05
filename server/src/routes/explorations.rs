//! Explorations (docs/api/explorations.md): running an exploration's stored steps, its notes on
//! nodes and its snapshots inside the organization. The exploration itself is a saved analysis
//! (`routes::analyses`, `crate::explorations`): listed, saved, versioned, trashed and shared with
//! the analyses' rights.
//!
//! Rights, checked here for every request on the exploration in the path:
//! - Running a stored step, reading notes and snapshots: `analyses:read` on the exploration, as
//!   running its stored query. The steps are Kalzit's own read-only queries with the node bound
//!   as a parameter (`explorations::step_query`); saving them needed `datasources:query`.
//! - Writing a note: `analyses:write`. Changing one: its author, who still holds `analyses:write`.
//!   Deleting one: `analyses:write` (the author and everyone who edits the exploration).
//! - A snapshot: `dashboards:share` on the exploration; deleting one, its maker or the same right.
//!   A public snapshot needs what a public link needs (`exploration_sharing`).

use std::collections::BTreeMap;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::analyses::{AnalysisRow, event, load};
use super::new_id;
use super::support::conflict;
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::audit;
use crate::authz::{self, Access, OrgCtx, Permission, Resource};
use crate::dashboards::model::{self, DashboardModel};
use crate::error::{ApiError, ApiResult};
use crate::explorations::{self, Exploration, Limits, Step};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::saved_analyses::{self, AnalysisModel};
use crate::shapes::{GraphSet, PanelQueryRequest, QueryOutcome, QueryResult, TimeRange};

/// Snapshots one exploration keeps at once.
pub const MAX_SNAPSHOTS: i64 = 50;
/// How long a snapshot stays when the request names no expiry (the board's "30 Tage").
const SNAPSHOT_DAYS: i64 = 30;

pub fn routes() -> Vec<RouteDef> {
    use Access::OrgMember;
    vec![
        // `analyses:read` on the exploration decides, checked in the handler.
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/exploration/steps/{index}", OrgMember, run_step)
            .long_running(),
        route(Method::GET, "/orgs/{orgId}/analyses/{analysisId}/notes", OrgMember, list_notes),
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/notes", OrgMember, create_note),
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/notes/copy", OrgMember, copy_notes),
        route(Method::PUT, "/orgs/{orgId}/analyses/{analysisId}/notes/{noteId}", OrgMember, update_note),
        route(Method::DELETE, "/orgs/{orgId}/analyses/{analysisId}/notes/{noteId}", OrgMember, delete_note),
        route(Method::GET, "/orgs/{orgId}/analyses/{analysisId}/snapshots", OrgMember, list_snapshots),
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/snapshots", OrgMember, create_snapshot).long_running(),
        route(Method::GET, "/orgs/{orgId}/analyses/{analysisId}/snapshots/{snapshotId}", OrgMember, get_snapshot),
        route(Method::DELETE, "/orgs/{orgId}/analyses/{analysisId}/snapshots/{snapshotId}", OrgMember, delete_snapshot),
    ]
}

/// The exploration in the path for `permission`: `404` when the caller cannot see it, when it is
/// no exploration, and (`live`) when it is in the trash.
async fn exploration(
    state: &AppState,
    ctx: &OrgCtx,
    id: &str,
    permission: Permission,
    live: bool,
) -> ApiResult<(AnalysisRow, AnalysisModel)> {
    let row = load(state, ctx, id, permission).await?;
    if live && row.deleted_at.is_some() {
        return Err(ApiError::not_found());
    }
    let model = saved_analyses::stored(&row.body)?;
    if model.exploration.is_none() {
        return Err(ApiError::not_found());
    }
    Ok((row, model))
}

// ---- stored steps ----

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StepRequest {
    time_range: TimeRange,
    #[serde(default)]
    refresh: Option<bool>,
}

/// How the step's node was found again by its key.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Found {
    /// Exactly one node has the key value.
    Found,
    /// None has it: the node is gone, or its key changed.
    Missing,
    /// More than one has it: the key is no longer unique, and nothing is loaded.
    Ambiguous,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepAnswer {
    /// `null` when the source could not be asked (then `outcome` holds the error).
    node: Option<Found>,
    /// The neighbours as a `graph` answer, or the error; `null` when the node was not found.
    outcome: Option<QueryOutcome>,
    /// How many neighbours the step reaches in all, when the source said.
    total: Option<i64>,
}

const FIND_REF: &str = "find";
const EXPAND_REF: &str = "expand";
const COUNT_REF: &str = "count";

/// The source kind the steps ask; `422` (`exploration.kind`) for a source the explorer cannot ask.
async fn step_kind(state: &AppState, ctx: &OrgCtx, e: &Exploration) -> ApiResult<String> {
    let ds = crate::datasources::find_in_org(&state.db, &ctx.org_id, &e.datasource_id, false).await?;
    if !explorations::KINDS.contains(&ds.kind.as_str()) {
        return Err(ApiError::validation("the explorer's steps run on Neo4j and Memgraph only")
            .because("exploration.kind")
            .param("kind", &ds.kind));
    }
    Ok(ds.kind)
}

/// One stored step as a dashboard of one panel with three fixed queries (`explorations::step_query`)
/// and two free variables for the node's key value and the edge types: the shape the stored-query
/// route runs, with the reader's rights.
fn step_model(kind: &str, e: &Exploration, step: &Step) -> ApiResult<(DashboardModel, BTreeMap<String, Value>)> {
    let node = e.node(&step.node).ok_or_else(|| ApiError::internal("explorations", "a step names no node"))?;
    let key = e.keys.get(&node.label).cloned().flatten();
    let queries = explorations::step_query(kind, node, key.as_deref(), step);
    let target = |ref_id: &str, cypher: &str| json!({ "refId": ref_id, "datasourceId": e.datasource_id, "query": { "cypher": cypher } });
    let raw = json!({
        "schemaVersion": model::SCHEMA_VERSION,
        "title": "exploration",
        "timeRange": { "from": "now-6h", "to": "now" },
        "variables": [
            { "name": explorations::VALUE_VARIABLE, "type": "textbox" },
            { "name": explorations::TYPES_VARIABLE, "type": "textbox" },
        ],
        "panels": [{
            "id": "step",
            "type": crate::map::NETWORK_PANEL,
            "title": "",
            "grid": { "x": 0, "y": 0, "w": model::GRID_COLUMNS, "h": 8 },
            "targets": [
                target(FIND_REF, &queries.find),
                target(EXPAND_REF, &queries.expand),
                target(COUNT_REF, &queries.count),
            ],
            "transformations": [],
            "options": {},
            "fieldConfig": {},
        }],
    });
    let model: DashboardModel = serde_json::from_value(raw).map_err(|e| ApiError::internal("explorations", e))?;
    let mut variables = BTreeMap::new();
    variables.insert(explorations::VALUE_VARIABLE.to_string(), explorations::node_value(node, key.as_deref()));
    if !step.types.is_empty() {
        variables.insert(explorations::TYPES_VARIABLE.to_string(), json!(step.types));
    }
    Ok((model, variables))
}

/// The first number in the answer's frame, if it is one. Sources send whole numbers of an
/// `int64` field as text, so they stay exact past 2^53 (Neo4j's and Memgraph's `count(...)`
/// among them); other numbers as JSON numbers.
fn frame_number(outcome: Option<&QueryOutcome>) -> Option<i64> {
    match outcome? {
        QueryOutcome::Ok { result: QueryResult::Frame { frame }, .. } => {
            let value = frame.fields().first()?.values.first()?;
            match value {
                Value::String(text) => text.trim().parse::<i64>().ok(),
                _ => value.as_i64().or_else(|| value.as_f64().map(|f| f as i64)),
            }
        }
        _ => None,
    }
}

/// Runs step `index` of the exploration with the caller's reading rights.
async fn run_one(
    state: &AppState,
    ctx: &OrgCtx,
    kind: &str,
    e: &Exploration,
    step: &Step,
    time_range: TimeRange,
    refresh: bool,
) -> ApiResult<StepAnswer> {
    let (model, variables) = step_model(kind, e, step)?;
    let panel = model.panels.first().ok_or_else(|| ApiError::internal("explorations", "no panel"))?;
    let req = PanelQueryRequest {
        time_range,
        cursors: BTreeMap::new(),
        limit: None,
        interval_ms: None,
        max_data_points: None,
        variables,
        refresh: Some(refresh),
    };
    let ran =
        super::query::run_stored_panel_sourced(state, ctx, &model, panel, req, super::query::AllRights::Reader).await;
    let mut response = super::query::for_reader(state, ctx, &model, ran).await?;
    let find = response.results.remove(FIND_REF);
    if let Some(error @ QueryOutcome::Err { .. }) = find {
        return Ok(StepAnswer { node: None, outcome: Some(error), total: None });
    }
    let node = match frame_number(find.as_ref()) {
        Some(1) => Found::Found,
        Some(0) => Found::Missing,
        Some(_) => Found::Ambiguous,
        None => return Err(ApiError::internal("explorations", "the source did not count the step's node")),
    };
    if node != Found::Found {
        return Ok(StepAnswer { node: Some(node), outcome: None, total: None });
    }
    let total = frame_number(response.results.get(COUNT_REF));
    Ok(StepAnswer { node: Some(node), outcome: response.results.remove(EXPAND_REF), total })
}

async fn run_step(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id, index)): Path<(String, String, String)>,
    headers: HeaderMap,
    JsonBody(req): JsonBody<StepRequest>,
) -> ApiResult<Json<StepAnswer>> {
    let (_, model) = exploration(&state, &ctx, &id, Permission::AnalysesRead, true).await?;
    let e = model.exploration.as_ref().ok_or_else(ApiError::not_found)?;
    let step = index.parse::<usize>().ok().and_then(|i| e.steps.get(i)).ok_or_else(ApiError::not_found)?;
    let kind = step_kind(&state, &ctx, e).await?;
    let refresh = super::query::wants_refresh(&headers, req.refresh);
    Ok(Json(run_one(&state, &ctx, &kind, e, step, req.time_range, refresh).await?))
}

// ---- notes ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteNode {
    pub label: String,
    /// The label's key property when the note was written; absent: the internal id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// The key's value (the internal id without a key).
    pub value: Value,
    /// The node's caption when the note was written.
    #[serde(default)]
    pub caption: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    id: String,
    node: NoteNode,
    text: String,
    author_id: Option<String>,
    /// The author's display name now; `null` once the account is gone.
    author_name: Option<String>,
    created_at: i64,
    /// When it was last changed; `null` while unchanged.
    updated_at: Option<i64>,
    version: i64,
}

#[derive(sqlx::FromRow)]
struct NoteRow {
    id: String,
    node_label: String,
    node_key: Option<String>,
    node_value: String,
    node_caption: String,
    body: String,
    author_id: Option<String>,
    author_name: Option<String>,
    created_at: i64,
    updated_at: Option<i64>,
    version: i64,
}

impl NoteRow {
    fn note(self) -> Note {
        Note {
            id: self.id,
            node: NoteNode {
                label: self.node_label,
                key: self.node_key,
                value: serde_json::from_str(&self.node_value).unwrap_or(Value::Null),
                caption: self.node_caption,
            },
            text: self.body,
            author_id: self.author_id,
            author_name: self.author_name,
            created_at: self.created_at,
            updated_at: self.updated_at,
            version: self.version,
        }
    }
}

const NOTE_COLUMNS: &str = "id, node_label, node_key, node_value, node_caption, body, author_id, \
     (SELECT u.name FROM users u WHERE u.id = exploration_notes.author_id) AS author_name, created_at, updated_at, version";

async fn notes_of(db: &sqlx::AnyPool, org_id: &str, analysis_id: &str) -> ApiResult<Vec<Note>> {
    let rows: Vec<NoteRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {NOTE_COLUMNS} FROM exploration_notes WHERE org_id = $1 AND analysis_id = $2 ORDER BY created_at, id"
    )))
    .bind(org_id)
    .bind(analysis_id)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(NoteRow::note).collect())
}

async fn note_by_id<'e, E: sqlx::Executor<'e, Database = sqlx::Any>>(
    db: E,
    org_id: &str,
    analysis_id: &str,
    note_id: &str,
) -> ApiResult<Option<Note>> {
    let row: Option<NoteRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {NOTE_COLUMNS} FROM exploration_notes WHERE org_id = $1 AND analysis_id = $2 AND id = $3"
    )))
    .bind(org_id)
    .bind(analysis_id)
    .bind(note_id)
    .fetch_optional(db)
    .await?;
    Ok(row.map(NoteRow::note))
}

#[derive(Serialize)]
pub struct Notes {
    items: Vec<Note>,
}

/// Every note of the exploration, oldest first; also of one in the trash, which can be read.
async fn list_notes(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<Json<Notes>> {
    exploration(&state, &ctx, &id, Permission::AnalysesRead, false).await?;
    Ok(Json(Notes { items: notes_of(&state.db, &ctx.org_id, &id).await? }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewNote {
    node: NoteNode,
    text: String,
}

fn check_node(node: &NoteNode) -> ApiResult<()> {
    let bad = |m: &str| ApiError::validation(m.to_string()).with_field("node");
    let text_ok = |t: &str, empty: bool| {
        (empty || !t.is_empty())
            && t.chars().count() <= explorations::MAX_TEXT_CHARS
            && !t.chars().any(char::is_control)
    };
    if !text_ok(&node.label, false) || !node.key.as_deref().is_none_or(|k| text_ok(k, false)) {
        return Err(bad("node.label and node.key take 1 to 512 characters"));
    }
    if !text_ok(&node.caption, true) {
        return Err(bad("node.caption takes at most 512 characters"));
    }
    match &node.key {
        Some(_) if explorations::key_value(&node.value).is_none() => {
            Err(bad("node.value must be text, a number, true or false"))
        }
        None if !node.value.as_str().is_some_and(|v| text_ok(v, false)) => Err(bad("node.value must be the node's id")),
        _ => Ok(()),
    }
}

async fn create_note(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(body): JsonBody<NewNote>,
) -> ApiResult<(StatusCode, Json<Note>)> {
    exploration(&state, &ctx, &id, Permission::AnalysesWrite, true).await?;
    crate::sharing::check_note_links(&state, &ctx, &id, "text").await?;
    let limits = Limits::load(&state, &ctx.org_id).await?;
    explorations::check_note(&body.text, limits.max_note_chars)?;
    check_node(&body.node)?;
    let mut node = body.node;
    if node.key.is_some() {
        node.value = explorations::key_value(&node.value).unwrap_or(Value::Null);
    }
    let value = serde_json::to_string(&node.value).map_err(|e| ApiError::internal("explorations", e))?;
    let note_id = new_id();
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    // Counted under the organization's lock, so two writers cannot pass the limit together.
    authz::lock_org(&mut tx, &ctx.org_id).await?;
    let (count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM exploration_notes WHERE org_id = $1 AND analysis_id = $2")
            .bind(&ctx.org_id)
            .bind(&id)
            .fetch_one(&mut *tx)
            .await?;
    if count as u64 >= limits.max_notes {
        return Err(conflict(format!("an exploration keeps at most {} notes", limits.max_notes))
            .because("exploration.notes_limit")
            .param("max", limits.max_notes));
    }
    sqlx::query(
        "INSERT INTO exploration_notes (id, org_id, analysis_id, node_label, node_key, node_value, node_caption, \
         body, author_id, created_at, updated_at, version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, 1)",
    )
    .bind(&note_id)
    .bind(&ctx.org_id)
    .bind(&id)
    .bind(&node.label)
    .bind(node.key.as_deref())
    .bind(&value)
    .bind(&node.caption)
    .bind(&body.text)
    .bind(&ctx.user.id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    // The audit names the note, never its text.
    let summary = json!({ "noteId": note_id });
    audit::record(&mut tx, &event(&ctx, &info, "exploration.note_created", &id, summary, now)).await?;
    let note = note_by_id(&mut *tx, &ctx.org_id, &id, &note_id).await?.ok_or_else(ApiError::not_found)?;
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(note)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangedNote {
    text: String,
    /// The version the caller started from; a newer one is `409 version_conflict` with `current`.
    version: i64,
}

async fn update_note(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id, note_id)): Path<(String, String, String)>,
    JsonBody(body): JsonBody<ChangedNote>,
) -> ApiResult<Json<Note>> {
    exploration(&state, &ctx, &id, Permission::AnalysesWrite, true).await?;
    let limits = Limits::load(&state, &ctx.org_id).await?;
    let stored = note_by_id(&state.db, &ctx.org_id, &id, &note_id).await?.ok_or_else(ApiError::not_found)?;
    if stored.author_id.as_deref() != Some(ctx.user.id.as_str()) {
        return Err(ApiError::forbidden("only the author changes a note").because("exploration.note_author"));
    }
    crate::sharing::check_note_links(&state, &ctx, &id, "text").await?;
    explorations::check_note(&body.text, limits.max_note_chars)?;
    if body.version != stored.version {
        return Err(ApiError::version_conflict(json!(stored)));
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    let changed = sqlx::query(
        "UPDATE exploration_notes SET body = $1, updated_at = $2, version = version + 1 \
         WHERE org_id = $3 AND analysis_id = $4 AND id = $5 AND version = $6",
    )
    .bind(&body.text)
    .bind(now)
    .bind(&ctx.org_id)
    .bind(&id)
    .bind(&note_id)
    .bind(body.version)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let current = note_by_id(&mut *tx, &ctx.org_id, &id, &note_id).await?.ok_or_else(ApiError::not_found)?;
    if changed == 0 {
        return Err(ApiError::version_conflict(json!(current)));
    }
    // The audit names the note and its new version, never its text.
    let summary = json!({ "noteId": note_id, "version": current.version });
    audit::record(&mut tx, &event(&ctx, &info, "exploration.note_updated", &id, summary, now)).await?;
    crate::db::commit(tx).await?;
    Ok(Json(current))
}

async fn delete_note(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id, note_id)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    exploration(&state, &ctx, &id, Permission::AnalysesWrite, true).await?;
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    let gone = sqlx::query("DELETE FROM exploration_notes WHERE org_id = $1 AND analysis_id = $2 AND id = $3")
        .bind(&ctx.org_id)
        .bind(&id)
        .bind(&note_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if gone == 0 {
        return Err(ApiError::not_found());
    }
    let summary = json!({ "noteId": note_id });
    audit::record(&mut tx, &event(&ctx, &info, "exploration.note_deleted", &id, summary, now)).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CopyNotes {
    /// The exploration whose notes come along ("Speichern als…").
    from: String,
}

/// "Speichern als…" with the notes (board Graph084, frame 17): the notes of `from` are copied
/// onto the exploration in the path, with their authors and times, as new notes. Needs
/// `analyses:write` here and `analyses:read` on `from`; the copy stays within `graph.max_notes`.
async fn copy_notes(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(body): JsonBody<CopyNotes>,
) -> ApiResult<Json<Notes>> {
    exploration(&state, &ctx, &id, Permission::AnalysesWrite, true).await?;
    exploration(&state, &ctx, &body.from, Permission::AnalysesRead, false).await?;
    if body.from == id {
        return Err(ApiError::validation("notes are copied from another exploration").with_field("from"));
    }
    crate::sharing::check_note_links(&state, &ctx, &id, "from").await?;
    let limits = Limits::load(&state, &ctx.org_id).await?;
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    authz::lock_org(&mut tx, &ctx.org_id).await?;
    let count = |analysis: &str| {
        sqlx::query_as::<_, (i64,)>("SELECT COUNT(*) FROM exploration_notes WHERE org_id = $1 AND analysis_id = $2")
            .bind(ctx.org_id.clone())
            .bind(analysis.to_string())
    };
    let (here,) = count(&id).fetch_one(&mut *tx).await?;
    let (there,) = count(&body.from).fetch_one(&mut *tx).await?;
    if (here + there) as u64 > limits.max_notes {
        return Err(conflict(format!("an exploration keeps at most {} notes", limits.max_notes))
            .because("exploration.notes_limit")
            .param("max", limits.max_notes));
    }
    // Notes longer than the limit allows now (it was lowered since) are not copied silently
    // shorter or left behind: the copy is refused, so no note goes missing.
    let (too_long,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM exploration_notes WHERE org_id = $1 AND analysis_id = $2 AND LENGTH(body) > $3",
    )
    .bind(&ctx.org_id)
    .bind(&body.from)
    .bind(i64::try_from(limits.max_note_chars).unwrap_or(i64::MAX))
    .fetch_one(&mut *tx)
    .await?;
    if too_long > 0 {
        return Err(ApiError::validation(format!(
            "{too_long} notes of the other exploration are longer than {} characters",
            limits.max_note_chars
        ))
        .with_field("from")
        .because("exploration.note_too_long")
        .param("max", limits.max_note_chars));
    }
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT id FROM exploration_notes WHERE org_id = $1 AND analysis_id = $2 ORDER BY created_at, id",
    )
    .bind(&ctx.org_id)
    .bind(&body.from)
    .fetch_all(&mut *tx)
    .await?;
    for (from_id,) in &rows {
        sqlx::query(
            "INSERT INTO exploration_notes (id, org_id, analysis_id, node_label, node_key, node_value, node_caption, \
             body, author_id, created_at, updated_at, version) \
             SELECT $1, org_id, $2, node_label, node_key, node_value, node_caption, body, author_id, created_at, \
             updated_at, 1 FROM exploration_notes WHERE org_id = $3 AND analysis_id = $4 AND id = $5",
        )
        .bind(new_id())
        .bind(&id)
        .bind(&ctx.org_id)
        .bind(&body.from)
        .bind(from_id)
        .execute(&mut *tx)
        .await?;
    }
    let summary = json!({ "from": body.from, "count": rows.len() });
    audit::record(&mut tx, &event(&ctx, &info, "exploration.notes_copied", &id, summary, now)).await?;
    crate::db::commit(tx).await?;
    Ok(Json(Notes { items: notes_of(&state.db, &ctx.org_id, &id).await? }))
}

// ---- snapshots ----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotSummary {
    id: String,
    title: String,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    expires_at: i64,
    size_bytes: i64,
    /// Whether the maker gave the notes along.
    notes: bool,
    /// Whether anyone with its link sees it (`exploration_sharing`); it then holds only what the
    /// drawing shows.
    public: bool,
    /// Whether the caller may delete it: its maker, or `dashboards:share` on the exploration; a
    /// public one only its maker or an organization admin.
    may_delete: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    #[serde(flatten)]
    summary: SnapshotSummary,
    /// The graph as it was, in the `graph` shape.
    graph: Value,
    /// The view it was drawn with (`explorations::View`, by the snapshot's own node ids).
    view: Value,
    /// The notes as they were, when given along; `null` without.
    notes_list: Option<Value>,
}

#[derive(sqlx::FromRow)]
struct SnapshotRow {
    id: String,
    title: String,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    expires_at: i64,
    size_bytes: i64,
    has_notes: i64,
    public: i64,
}

const SNAPSHOT_COLUMNS: &str = "id, title, created_by, \
     (SELECT u.name FROM users u WHERE u.id = exploration_snapshots.created_by) AS created_by_name, created_at, \
     expires_at, size_bytes, CASE WHEN notes IS NULL THEN 0 ELSE 1 END AS has_notes, public";

impl SnapshotRow {
    fn summary(self, ctx: &OrgCtx, share: bool) -> SnapshotSummary {
        let mine = self.created_by.as_deref() == Some(ctx.user.id.as_str());
        // A public one only its maker or an organization admin removes.
        let may_delete =
            if self.public != 0 { super::sharing::manages(ctx, self.created_by.as_deref()) } else { mine || share };
        SnapshotSummary {
            id: self.id,
            title: self.title,
            created_by: self.created_by,
            created_by_name: self.created_by_name,
            created_at: self.created_at,
            expires_at: self.expires_at,
            size_bytes: self.size_bytes,
            notes: self.has_notes != 0,
            public: self.public != 0,
            may_delete,
        }
    }
}

/// Whether the caller holds `dashboards:share` on the exploration.
async fn may_share(state: &AppState, ctx: &OrgCtx, id: &str) -> ApiResult<bool> {
    match authz::check_resource(&state.db, ctx, Permission::DashboardsShare, Resource::Analysis(id)).await {
        Ok(()) => Ok(true),
        Err(e) if e.code == "forbidden" || e.code == "not_found" => Ok(false),
        Err(e) => Err(e),
    }
}

#[derive(Serialize)]
pub struct Snapshots {
    items: Vec<SnapshotSummary>,
}

/// The exploration's snapshots that have not expired and were not revoked, newest first.
async fn list_snapshots(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<Json<Snapshots>> {
    exploration(&state, &ctx, &id, Permission::AnalysesRead, false).await?;
    let share = may_share(&state, &ctx, &id).await?;
    let rows: Vec<SnapshotRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {SNAPSHOT_COLUMNS} FROM exploration_snapshots WHERE org_id = $1 AND analysis_id = $2 \
         AND expires_at > $3 AND revoked_at IS NULL ORDER BY created_at DESC, id DESC"
    )))
    .bind(&ctx.org_id)
    .bind(&id)
    .bind(state.clock.now_ms())
    .fetch_all(&state.db)
    .await?;
    Ok(Json(Snapshots { items: rows.into_iter().map(|r| r.summary(&ctx, share)).collect() }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewSnapshot {
    title: String,
    time_range: TimeRange,
    #[serde(default)]
    expires_at: Option<i64>,
    /// The view to draw the graph with, by the ids of the graph in view.
    #[serde(default)]
    view: explorations::View,
    /// Gives the notes along (in a public snapshot without their authors).
    #[serde(default)]
    notes: bool,
    /// Anyone with the link sees it, without an account (board frame 14): needs what a public
    /// link needs, and it holds only what the drawing shows.
    #[serde(default)]
    public: bool,
}

/// The answer to a new snapshot; a public one's token is shown this once.
#[derive(Serialize)]
pub struct CreatedSnapshot {
    #[serde(flatten)]
    summary: SnapshotSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    token: Option<String>,
}

fn text<T: Serialize + ?Sized>(value: &T) -> ApiResult<String> {
    serde_json::to_string(value).map_err(|e| ApiError::internal("explorations", e))
}

/// Merges `from` into `into` by node and edge id; the first answer's schema lists grow.
fn merge(into: &mut Option<GraphSet>, from: GraphSet) {
    let Some(graph) = into else {
        *into = Some(from);
        return;
    };
    let mut nodes: std::collections::HashSet<String> = graph.nodes.iter().map(|n| n.id.clone()).collect();
    let mut edges: std::collections::HashSet<String> = graph.edges.iter().map(|e| e.id.clone()).collect();
    graph.nodes.extend(from.nodes.into_iter().filter(|n| nodes.insert(n.id.clone())));
    graph.edges.extend(from.edges.into_iter().filter(|e| edges.insert(e.id.clone())));
    for label in from.schema.labels {
        if !graph.schema.labels.contains(&label) {
            graph.schema.labels.push(label);
        }
    }
    for t in from.schema.edge_types {
        if !graph.schema.edge_types.contains(&t) {
            graph.schema.edge_types.push(t);
        }
    }
    for (label, keys) in from.schema.property_keys {
        let known = graph.schema.property_keys.entry(label).or_default();
        for k in keys {
            if !known.contains(&k) {
                known.push(k);
            }
        }
    }
}

/// Runs the stored query and every stored step, with the caller's reading rights, and keeps the
/// graph answers together: what a snapshot freezes and a public link shows. A query or step that
/// fails, or finds no node, leaves its part out; then the second value is `false`. `422`
/// (`exploration.snapshot_failed`) when nothing was loaded at all.
pub(super) async fn current_graph(
    state: &AppState,
    ctx: &OrgCtx,
    model: &AnalysisModel,
    time_range: TimeRange,
) -> ApiResult<(GraphSet, bool)> {
    let e = model.exploration.as_ref().ok_or_else(ApiError::not_found)?;
    let dashboard = model.as_dashboard()?;
    let panel = dashboard.panels.first().ok_or_else(|| ApiError::internal("explorations", "no panel"))?;
    let req = PanelQueryRequest {
        time_range,
        cursors: BTreeMap::new(),
        limit: None,
        interval_ms: None,
        max_data_points: None,
        variables: BTreeMap::new(),
        refresh: Some(false),
    };
    let ran =
        super::query::run_stored_panel_sourced(state, ctx, &dashboard, panel, req, super::query::AllRights::Reader)
            .await;
    let response = super::query::for_reader(state, ctx, &dashboard, ran).await?;
    let mut graph = None;
    let mut complete = true;
    for outcome in response.results.into_values() {
        match outcome {
            QueryOutcome::Ok { result: QueryResult::Graph { graph: g }, .. } => merge(&mut graph, g),
            QueryOutcome::Err { .. } => complete = false,
            QueryOutcome::Ok { .. } => {}
        }
    }
    // A source the explorer cannot ask, or a step that fails, leaves its part out.
    if !e.steps.is_empty() {
        match step_kind(state, ctx, e).await {
            Ok(kind) => {
                for step in &e.steps {
                    match run_one(state, ctx, &kind, e, step, time_range, false).await {
                        Ok(StepAnswer {
                            outcome: Some(QueryOutcome::Ok { result: QueryResult::Graph { graph: g }, .. }),
                            ..
                        }) => merge(&mut graph, g),
                        _ => complete = false,
                    }
                }
            }
            Err(_) => complete = false,
        }
    }
    let graph = graph.ok_or_else(|| {
        ApiError::validation("the exploration loaded no graph to keep").because("exploration.snapshot_failed")
    })?;
    Ok((graph, complete))
}

/// Refuses a snapshot of `size` bytes when the exploration keeps `MAX_SNAPSHOTS` unexpired ones,
/// or the organization's snapshots (dashboards' and explorations' together) would pass `caps`.
async fn check_snapshot_room(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    id: &str,
    now: i64,
    caps: crate::sharing::SnapshotCaps,
    size: i64,
) -> ApiResult<()> {
    let (count,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM exploration_snapshots WHERE org_id = $1 AND analysis_id = $2 AND expires_at > $3",
    )
    .bind(org_id)
    .bind(id)
    .bind(now)
    .fetch_one(&mut *conn)
    .await?;
    if count >= MAX_SNAPSHOTS {
        return Err(conflict(format!("an exploration keeps at most {MAX_SNAPSHOTS} snapshots"))
            .because("exploration.snapshots_limit")
            .param("max", MAX_SNAPSHOTS));
    }
    crate::sharing::check_snapshot_caps(conn, org_id, caps, size).await
}

async fn create_snapshot(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    caller: Option<Extension<crate::auth::api_token::TokenCaller>>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(body): JsonBody<NewSnapshot>,
) -> ApiResult<(StatusCode, Json<CreatedSnapshot>)> {
    let (_, model) = exploration(&state, &ctx, &id, Permission::AnalysesRead, true).await?;
    if body.public {
        super::exploration_sharing::check_public(&state, &ctx, caller.as_deref(), &model).await?;
    } else {
        authz::check_resource(&state.db, &ctx, Permission::DashboardsShare, Resource::Analysis(&id)).await?;
    }
    let title = super::clean_name(&body.title, "title")?;
    body.view.check_bounds().map_err(|e| ApiError::validation(e).with_field("view"))?;
    crate::datasources::check_range(body.time_range)?;
    let now = state.clock.now_ms();
    let expires_at = crate::sharing::expiry_or(&state, body.expires_at, now, SNAPSHOT_DAYS).await?;
    let caps = crate::sharing::snapshot_caps(&state).await?;
    // Refused before the source is asked; counted again with the insert, under the lock.
    check_snapshot_room(&mut *state.db.acquire().await?, &ctx.org_id, &id, now, caps, 0).await?;
    let (graph, _) = current_graph(&state, &ctx, &model, body.time_range).await?;
    let (graph, view, notes, panel, sources, token) = if body.public {
        // Only what the drawing shows, the view and the notes on the nodes left (rule D2).
        use super::exploration_sharing::{public_parts, sources_of, stored_parts};
        let parts = public_parts(&state, &ctx.org_id, &id, &model, graph, &body.view, body.notes).await?;
        let (graph, panel, view, notes) = stored_parts(parts)?;
        let notes = notes.as_ref().map(text).transpose()?;
        let token = Some(crate::sharing::new_token());
        (text(&graph)?, text(&view)?, notes, Some(text(&panel)?), text(&sources_of(&model))?, token)
    } else {
        let notes = if body.notes { Some(text(&notes_of(&state.db, &ctx.org_id, &id).await?)?) } else { None };
        (text(&graph)?, text(&body.view)?, notes, None, "[]".to_string(), None)
    };
    let size = graph.len() + view.len() + notes.as_ref().map_or(0, String::len) + panel.as_ref().map_or(0, String::len);
    let max = crate::sharing::snapshot_max_bytes(&state).await?;
    if size > max {
        return Err(ApiError::validation(format!("the snapshot would take {size} bytes; at most {max} are kept"))
            .because("exploration.snapshot_too_large")
            .param("max", max)
            .param("size", size));
    }
    let snapshot_id = new_id();
    let mut tx = crate::db::begin(&state.db).await?;
    // Concurrent snapshots of one organization are stored one after the other, so together they
    // stay within the exploration's and the organization's caps.
    authz::lock_org(&mut tx, &ctx.org_id).await?;
    check_snapshot_room(&mut tx, &ctx.org_id, &id, now, caps, size as i64).await?;
    sqlx::query(
        "INSERT INTO exploration_snapshots (id, org_id, analysis_id, title, created_by, created_at, expires_at, \
         graph, view, notes, size_bytes, public, token_hash, datasource_ids, panel) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)",
    )
    .bind(&snapshot_id)
    .bind(&ctx.org_id)
    .bind(&id)
    .bind(&title)
    .bind(&ctx.user.id)
    .bind(now)
    .bind(expires_at)
    .bind(&graph)
    .bind(&view)
    .bind(notes.as_deref())
    .bind(size as i64)
    .bind(i64::from(body.public))
    .bind(token.as_ref().map(|(_, hash)| hash.as_str()))
    .bind(&sources)
    .bind(panel.as_deref())
    .execute(&mut *tx)
    .await?;
    let summary =
        json!({ "snapshotId": snapshot_id, "notes": body.notes, "public": body.public, "expiresAt": expires_at });
    audit::record(&mut tx, &event(&ctx, &info, "exploration.snapshot_created", &id, summary, now)).await?;
    let row: SnapshotRow = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {SNAPSHOT_COLUMNS} FROM exploration_snapshots WHERE id = $1"
    )))
    .bind(&snapshot_id)
    .fetch_one(&mut *tx)
    .await?;
    crate::db::commit(tx).await?;
    let summary = row.summary(&ctx, true);
    Ok((StatusCode::CREATED, Json(CreatedSnapshot { summary, token: token.map(|(raw, _)| raw) })))
}

async fn get_snapshot(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id, snapshot_id)): Path<(String, String, String)>,
) -> ApiResult<Json<Snapshot>> {
    exploration(&state, &ctx, &id, Permission::AnalysesRead, false).await?;
    let row: Option<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT graph, view, notes FROM exploration_snapshots WHERE org_id = $1 AND analysis_id = $2 AND id = $3 \
         AND expires_at > $4 AND revoked_at IS NULL",
    )
    .bind(&ctx.org_id)
    .bind(&id)
    .bind(&snapshot_id)
    .bind(state.clock.now_ms())
    .fetch_optional(&state.db)
    .await?;
    let (graph, view, notes) = row.ok_or_else(ApiError::not_found)?;
    let summary: SnapshotRow = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {SNAPSHOT_COLUMNS} FROM exploration_snapshots WHERE id = $1"
    )))
    .bind(&snapshot_id)
    .fetch_one(&state.db)
    .await?;
    let share = may_share(&state, &ctx, &id).await?;
    let parse = |raw: &str| serde_json::from_str::<Value>(raw).map_err(|e| ApiError::internal("explorations", e));
    Ok(Json(Snapshot {
        summary: summary.summary(&ctx, share),
        graph: parse(&graph)?,
        view: parse(&view)?,
        notes_list: notes.as_deref().map(parse).transpose()?,
    }))
}

async fn delete_snapshot(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id, snapshot_id)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    exploration(&state, &ctx, &id, Permission::AnalysesRead, false).await?;
    let maker: Option<(Option<String>, Option<String>, i64)> = sqlx::query_as(
        "SELECT created_by, token_hash, public FROM exploration_snapshots \
         WHERE org_id = $1 AND analysis_id = $2 AND id = $3",
    )
    .bind(&ctx.org_id)
    .bind(&id)
    .bind(&snapshot_id)
    .fetch_optional(&state.db)
    .await?;
    let (maker, token_hash, public) = maker.ok_or_else(ApiError::not_found)?;
    let public = public != 0;
    // A public one is removed like it is revoked: by its creator or whoever manages the
    // organization's shares (Verwaltung > Freigaben), not by anyone who may share.
    if public {
        if !super::sharing::manages(&ctx, maker.as_deref()) {
            return Err(ApiError::forbidden("only the creator or an organization admin removes a public snapshot")
                .because("exploration.snapshot_not_yours"));
        }
    } else if maker.as_deref() != Some(ctx.user.id.as_str()) && !may_share(&state, &ctx, &id).await? {
        return Err(ApiError::forbidden("missing permission dashboards:share"));
    }
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    // A public one's link answers like any link that ended (`sharing::purge_ended`).
    if let Some(hash) = &token_hash {
        sqlx::query(
            "INSERT INTO share_tombstones (token_hash, purged_at) VALUES ($1, $2) ON CONFLICT (token_hash) DO NOTHING",
        )
        .bind(hash)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("DELETE FROM exploration_snapshots WHERE org_id = $1 AND analysis_id = $2 AND id = $3")
        .bind(&ctx.org_id)
        .bind(&id)
        .bind(&snapshot_id)
        .execute(&mut *tx)
        .await?;
    let summary = if public {
        json!({ "snapshotId": snapshot_id, "public": true })
    } else {
        json!({ "snapshotId": snapshot_id })
    };
    // Removing a public snapshot ends its link: audited like revoking it.
    let action = if public { "exploration.snapshot_revoked" } else { "exploration.snapshot_deleted" };
    audit::record(&mut tx, &event(&ctx, &info, action, &id, summary, now)).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shapes::{GraphSchema, Node};

    /// A count as the graph sources answer it: an `int64` field whose values are text.
    fn counted(values: Value) -> QueryOutcome {
        let values = values.as_array().unwrap().clone();
        let field = crate::shapes::Field {
            name: "found".into(),
            field_type: crate::shapes::FieldType::Int64,
            unit: None,
            values,
            labels: None,
        };
        let frame = crate::shapes::Frame::new(vec![field]).unwrap();
        QueryOutcome::Ok { result: QueryResult::Frame { frame }, steps: None, cache: None, elapsed_ms: None }
    }

    #[test]
    fn counts_are_read_as_the_sources_send_them() {
        // Neo4j and Memgraph send `count(n)` as int64 text ("1"), as `datasources::neo4j` does.
        assert_eq!(frame_number(Some(&counted(json!(["1"])))), Some(1));
        assert_eq!(frame_number(Some(&counted(json!(["0"])))), Some(0));
        assert_eq!(frame_number(Some(&counted(json!(["9007199254740993"])))), Some(9_007_199_254_740_993));
        assert_eq!(frame_number(Some(&counted(json!([2])))), Some(2));
        assert_eq!(frame_number(Some(&counted(json!(["zwei"])))), None);
        assert_eq!(frame_number(Some(&counted(json!([])))), None);
        assert_eq!(frame_number(None), None);
    }

    fn graph(nodes: &[&str], label: &str) -> GraphSet {
        GraphSet {
            nodes: nodes
                .iter()
                .map(|id| Node { id: (*id).into(), labels: vec![label.into()], properties: Default::default() })
                .collect(),
            edges: vec![],
            paths: None,
            schema: GraphSchema { labels: vec![label.into()], edge_types: vec![], property_keys: Default::default() },
            truncated: None,
            notices: None,
            suggested: None,
        }
    }

    #[test]
    fn graphs_merge_by_id() {
        let mut into = None;
        merge(&mut into, graph(&["1", "2"], "Kunde"));
        merge(&mut into, graph(&["2", "3"], "Produkt"));
        let g = into.unwrap();
        assert_eq!(g.nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["1", "2", "3"]);
        assert_eq!(g.schema.labels, ["Kunde", "Produkt"]);
    }

    #[test]
    fn a_step_runs_as_one_stored_panel_with_bound_values() {
        let e: Exploration = serde_json::from_value(json!({
            "datasourceId": "0190d1f2-0000-7000-8000-000000000001",
            "keys": { "Kunde": "kundennr" },
            "nodes": [{ "id": "4:a:1", "label": "Kunde", "value": "K-1003" }],
            "steps": [{ "node": "4:a:1", "limit": 5, "types": ["KAUFT"] }]
        }))
        .unwrap();
        let (model, variables) = step_model("neo4j", &e, &e.steps[0]).unwrap();
        let panel = &model.panels[0];
        assert_eq!(panel.targets.len(), 3);
        assert_eq!(variables[explorations::VALUE_VARIABLE], json!("K-1003"));
        assert_eq!(variables[explorations::TYPES_VARIABLE], json!(["KAUFT"]));
        let text = serde_json::to_string(&panel.targets).unwrap();
        assert!(!text.contains("K-1003"), "the value is bound, never written into a query");
    }
}
