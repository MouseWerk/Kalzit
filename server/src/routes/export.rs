//! Export (docs/api/datasources.md, "Export"): a query result after its analysis steps, as a CSV,
//! JSON or Excel file. The server runs the queries and the steps itself, so the file is made only
//! after the same checks as running the query, plus `data:export`:
//!
//! - `POST /orgs/{orgId}/export`: free queries, with `datasources:query` on every data source.
//! - `POST /orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/export`: a panel's stored
//!   queries and steps, for whoever may read the dashboard.
//!
//! Every export is written to the audit log, a refused one too. The file keeps the shape of the
//! result after the steps: a frame as CSV, JSON or Excel, documents as JSON or NDJSON, a graph as
//! GraphML or JSON; a format that does not fit the shape is refused (`export.format_unsupported`).
//!
//! Resources: at most `MAX_EXPORTS` exports make files at once on a server (more answer `busy`);
//! the queries run as they do in Explore, each within the query timeout
//! (`datasources.query_timeout_secs`); steps and encoding run off the request threads, stop when
//! the client goes away (a drop guard sets the cancel flag) and when `Limits::make` has passed
//! (`export.too_slow`), and the run's cell and text budget bounds what they build. The query
//! timeout is the source's limit: a source that answered in time never loses its export because
//! writing a large file on a busy server takes longer than that.
//!
//! The file is made first and sent afterwards. Steps and encoder write it to a spool file in
//! `<data dir>/export-tmp` (Excel in constant memory mode, CSV and JSON row by row), so memory
//! holds the frame and a chunk, whatever the file's size. The server-wide slot is given back when
//! the file is complete: a client that reads slowly holds no slot, only its own user's (one export
//! per user at a time) and a spool file. Everything that goes wrong while making the file (the
//! queries, the steps, the size limit, too little disk space) is an ordinary error answer.
//!
//! The file is then sent from disk, 1 MiB at a time through a channel of two, by a task of its
//! own: it ends when the client goes away, takes nothing for `Limits::stall`, or the whole
//! download passes `Limits::download` (15 minutes). The audit entry `data.exported` is written
//! before the last chunk is sent, and a failing write breaks the download off; one that ends
//! early writes `data.export_aborted` with a reason and the bytes sent. The query time limit
//! covers the queries; `Limits::make` the steps and the encoder; neither the download.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::Write as _;
use std::path::Path as FsPath;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Extension;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{Method, StatusCode, header};
use axum::response::Response;
use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::query::{api_error, check_variables, graph_steps_of, readable_model};
use super::table::{RouteDef, route};
use crate::analysis::expr::Calendar;
use crate::analysis::steps::{self, Control, Input};
use crate::analysis::{Step, check_steps, export};
use crate::app::AppState;
use crate::audit::{self, AuditEvent};
use crate::authz::{Access, DatasourceAccess, OrgCtx, Permission};
use crate::datasources::detail::Detail;
use crate::datasources::{check_interval, check_items, check_range, run_queries, run_queries_with};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::locks::{MutexExt, RwLockExt};
use crate::net::RequestInfo;
use crate::shapes::{
    ExportFormat, ExportLanguage, ExportRequest, GraphExportScope, PanelExportRequest, QueryOutcome, QueryResponse,
    TimeRange,
};

/// Exports that make their file at the same time, per server (`AppState::exports`).
pub const MAX_EXPORTS: usize = 3;
/// Chunks waiting between the sending task and the response body.
const QUEUED_CHUNKS: usize = 2;
/// Where an export's temporary files go, inside the data directory.
pub(crate) const SPOOL_DIR: &str = "export-tmp";
/// Free disk space an export leaves, besides its own estimate.
const KEEP_FREE_BYTES: u64 = 1024 * 1024 * 1024;
/// The size of one chunk sent.
const CHUNK: usize = 1024 * 1024;

/// The bounds of exports.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// A client that takes no chunk for this long loses its export.
    pub stall: Duration,
    /// The longest a download takes, from the first chunk to the last.
    pub download: Duration,
    /// The largest file.
    pub file_bytes: usize,
    /// Free disk space kept besides the estimate of the file.
    pub keep_free: u64,
    /// The most events an audit log export holds (`routes::audit`).
    pub audit_events: usize,
    /// The longest an export takes to make its file while holding a slot of the server: an
    /// audit log export from its start, a data export from the queries' answers on (its steps
    /// and its encoder; the queries have the query timeout).
    pub make: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            stall: Duration::from_secs(60),
            download: Duration::from_secs(15 * 60),
            file_bytes: export::MAX_FILE_BYTES,
            keep_free: KEEP_FREE_BYTES,
            audit_events: super::audit::MAX_EXPORT_EVENTS,
            make: Duration::from_secs(5 * 60),
        }
    }
}

/// Empties the spool folder (files of exports cut short by a stop or a crash) and makes sure it
/// exists. Called before the server takes requests.
pub fn clear_spool(data_dir: &FsPath) {
    let spool = data_dir.join(SPOOL_DIR);
    let _ = std::fs::remove_dir_all(&spool);
    if let Err(e) = std::fs::create_dir_all(&spool) {
        tracing::warn!("creating the export folder {}: {e}", spool.display());
    }
}

/// One export per user at a time, from making the file to the last byte sent.
pub(crate) struct UserSlot {
    users: Arc<Mutex<HashSet<String>>>,
    id: String,
}

impl Drop for UserSlot {
    fn drop(&mut self) {
        self.users.lock_or_recover().remove(&self.id);
    }
}

/// What a running export holds: a slot of the server while the file is made, its user's slot.
pub(crate) struct Slots {
    pub(crate) permit: tokio::sync::OwnedSemaphorePermit,
    pub(crate) user: UserSlot,
}

fn acquire(state: &AppState, ctx: &OrgCtx) -> ApiResult<Slots> {
    acquire_for(state, &ctx.user.id)
}

/// The export slots for `user_id`: one export per user, at most `MAX_EXPORTS` making files on
/// the server. Every export takes them, the audit log's too.
pub(crate) fn acquire_for(state: &AppState, user_id: &str) -> ApiResult<Slots> {
    let user = {
        let mut users = state.export_users.lock_or_recover();
        if !users.insert(user_id.to_string()) {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "busy",
                "you have an export running; wait until it is done",
            )
            .because("export.user_busy"));
        }
        UserSlot { users: state.export_users.clone(), id: user_id.to_string() }
    };
    let permit = state.exports.clone().try_acquire_owned().map_err(|_| too_busy())?;
    Ok(Slots { permit, user })
}

/// Sets the cancel flag when the request goes away (the client closed the connection), so the
/// blocking work stops at its next check instead of running to the end for nobody.
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// The largest request body: a graph's scope may name `export::SCOPE_MAX_NODES` nodes with their
/// positions, which is more than the default of 2 MiB holds.
const BODY_LIMIT: usize = 8 * 1024 * 1024;

pub fn routes() -> Vec<RouteDef> {
    vec![
        // And `datasources:query` per data source (role or grant), checked in the handler.
        route(Method::POST, "/orgs/{orgId}/export", Access::Org(Permission::DataExport), export_query)
            .body_limit(BODY_LIMIT)
            .long_running(),
        // And `dashboards:read` on the dashboard, checked in the handler.
        route(
            Method::POST,
            "/orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/export",
            Access::Org(Permission::DataExport),
            export_panel,
        )
        .body_limit(BODY_LIMIT)
        .long_running(),
    ]
}

fn refused(detail: Detail) -> ApiError {
    ApiError::validation(detail.message).with_reason(detail.reason, detail.params)
}

/// What a request asks to be written.
struct Wanted {
    format: ExportFormat,
    language: ExportLanguage,
    frame: Option<String>,
    time_range: TimeRange,
    calendar: Calendar,
    /// For a graph result: the part to export and the drawn positions (`GraphExportScope`).
    graph: Option<GraphExportScope>,
}

/// A scope within its bounds: at most `SCOPE_MAX_NODES` node ids. Positions are only a decoration
/// of GraphML: more than that many are left out, so a large graph still exports.
fn graph_scope(scope: Option<GraphExportScope>) -> ApiResult<Option<GraphExportScope>> {
    let Some(mut scope) = scope else { return Ok(None) };
    let max = export::SCOPE_MAX_NODES;
    if let Some(count) = scope.positions.as_ref().map(|p| p.len()).filter(|&n| n > max) {
        tracing::debug!("graph export without positions: {count} sent, at most {max} kept");
        scope.positions = None;
    }
    if scope.nodes.as_ref().is_some_and(|n| n.len() > max) {
        return Err(ApiError::validation(format!("graph names at most {max} nodes"))
            .with_field("graph")
            .because("export.scope_too_large")
            .param("max", max));
    }
    Ok(Some(scope))
}

/// The calendar calculated fields read times in, from the request: a known IANA zone (UTC when
/// absent) and the first day of the week (Monday when absent).
fn calendar(time_zone: Option<&str>, week_start: Option<&str>) -> ApiResult<Calendar> {
    use crate::dashboards::model::WeekStart;
    let zone = match time_zone {
        None => None,
        Some(name) => Some(name.parse::<chrono_tz::Tz>().map_err(|_| {
            ApiError::validation("timeZone must be a time zone name such as Europe/Berlin")
                .with_field("timeZone")
                .because("export.time_zone_unknown")
        })?),
    };
    let week_start = match week_start {
        None | Some("monday") => WeekStart::Monday,
        Some("sunday") => WeekStart::Sunday,
        Some("saturday") => WeekStart::Saturday,
        Some(_) => {
            return Err(ApiError::validation("weekStart must be monday, sunday or saturday")
                .with_field("weekStart")
                .because("export.week_start_unknown"));
        }
    };
    Ok(Calendar::new(zone, week_start))
}

impl Wanted {
    /// The audit summary's common part: never the data, never what a user typed into a query.
    fn summary(&self) -> serde_json::Map<String, Value> {
        let mut m = serde_json::Map::new();
        m.insert("format".into(), json!(self.format));
        m.insert("timeRange".into(), json!(self.time_range));
        m.insert("frame".into(), json!(self.frame));
        // Whether the file holds a chosen part of a graph; never which nodes.
        if self.graph.as_ref().is_some_and(|g| g.nodes.is_some()) {
            m.insert("part".into(), json!(true));
        }
        m
    }
}

/// What the sending task tells the response body.
enum Msg {
    Chunk(Vec<u8>),
    /// The whole file was sent.
    Done,
    Failed(String),
}

/// A finished file on disk, waiting to be sent.
struct Spooled {
    path: tempfile::TempPath,
    len: u64,
    /// What the audit entry counts (rows, documents, nodes and edges) and the shape.
    counts: Vec<(&'static str, Value)>,
    kind: export::Kind,
    user: UserSlot,
}

/// A finished file and where its audit entry points.
struct Made {
    file: Spooled,
    title: String,
    summary: serde_json::Map<String, Value>,
}

async fn export_query(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(req): JsonBody<ExportRequest>,
) -> ApiResult<Response> {
    let wanted = Wanted {
        format: req.format,
        language: req.language,
        frame: req.frame.clone(),
        time_range: req.time_range,
        calendar: calendar(req.time_zone.as_deref(), req.week_start.as_deref())?,
        graph: graph_scope(req.graph.clone())?,
    };
    let sources: BTreeSet<String> = req.queries.iter().map(|q| q.datasource_id.clone()).collect();
    let mut where_ = wanted.summary();
    where_.insert("datasourceIds".into(), json!(sources));
    let made = make_query(&state, &ctx, req, &wanted).await;
    finish(&state, &ctx, &info, None, where_, made).await
}

async fn make_query(state: &AppState, ctx: &OrgCtx, req: ExportRequest, wanted: &Wanted) -> ApiResult<Made> {
    check_items(&req.queries)?;
    check_range(req.time_range)?;
    check_interval(req.interval_ms)?;
    check_variables(&req.variables)?;
    let refs: BTreeSet<&str> = req.queries.iter().map(|q| q.ref_id.as_str()).collect();
    let steps = check_steps(&req.steps, &refs, "steps")
        .map_err(|e| ApiError::validation(e.clone()).with_field("steps").because("steps.invalid").param("detail", e))?;
    // The file holds what running the queries would show, so the same right decides: each data
    // source must be one the caller may query. Unlike a run, one refusal refuses the file.
    let access = DatasourceAccess::load(&state.db, ctx).await?;
    for item in &req.queries {
        access.check(Permission::DatasourcesQuery, &item.datasource_id)?;
    }
    let slots = acquire(state, ctx)?;
    let order: Vec<String> = req.queries.iter().map(|q| q.ref_id.clone()).collect();
    // The graph steps run with their query, as when Explore shows the result.
    let mut queries = req.queries;
    for q in &mut queries {
        if q.steps.is_empty() {
            q.steps = graph_steps_of(&req.steps, &q.ref_id);
        }
    }
    check_items(&queries)?;
    crate::datasources::check_item_steps(&queries)?;
    let response =
        run_queries(state, ctx, queries, req.time_range, req.interval_ms, req.max_data_points, &req.variables).await;
    let title = req.title.unwrap_or_else(|| "kalzit-export".into());
    let stream = produce(state, response, &order, steps, wanted, slots).await?;
    Ok(Made { file: stream, title, summary: wanted.summary() })
}

async fn export_panel(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, dashboard_id, panel_id)): Path<(String, String, String)>,
    JsonBody(req): JsonBody<PanelExportRequest>,
) -> ApiResult<Response> {
    let wanted = Wanted {
        format: req.format,
        language: req.language,
        frame: req.frame.clone(),
        time_range: req.time_range,
        calendar: calendar(req.time_zone.as_deref(), req.week_start.as_deref())?,
        graph: graph_scope(req.graph.clone())?,
    };
    let mut where_ = wanted.summary();
    where_.insert("panelId".into(), json!(panel_id));
    let made = make_panel(&state, &ctx, &dashboard_id, &panel_id, req, &wanted).await;
    // A dashboard the caller may not see is not named in their refused entry.
    let seen = !matches!(&made, Err(e) if e.code == "not_found");
    finish(&state, &ctx, &info, seen.then_some(dashboard_id.as_str()), where_, made).await
}

async fn make_panel(
    state: &AppState,
    ctx: &OrgCtx,
    dashboard_id: &str,
    panel_id: &str,
    req: PanelExportRequest,
    wanted: &Wanted,
) -> ApiResult<Made> {
    let model = readable_model(state, ctx, dashboard_id).await?;
    let panel = model.panels.iter().find(|p| p.id == panel_id).ok_or_else(ApiError::not_found)?;
    // A panel linked to a library panel or saved analysis exports its queries and steps, which the
    // dashboard showing it authorizes, as when the panel runs (`query::panel_query`).
    let linked = crate::dashboards::linked_content(&state.db, &ctx.org_id, panel).await?;
    let panel = linked.as_ref().unwrap_or(panel);
    check_range(req.time_range)?;
    check_interval(req.interval_ms)?;
    // Hidden targets stay with the panel but are not run, unless a step reads them: a panel with
    // only hidden ones nobody reads has nothing to export. The queries resolve as the panel's own
    // do (`query::stored_items`): data source variables, ad hoc filters, checked values.
    let super::query::PanelRun { items, variables, identifiers, unfiltered, limits } =
        super::query::stored_items(state, ctx, &model, panel, &req.variables, None, &Default::default()).await?;
    if items.is_empty() {
        return Err(ApiError::validation("the panel has no query to export").because("export.no_queries"));
    }
    let refs: BTreeSet<&str> = panel.targets.iter().map(|t| t.ref_id.as_str()).collect();
    // Checked when the dashboard was saved; failing here means the stored model is broken.
    let steps = check_steps(&panel.transformations, &refs, "transformations")
        .map_err(|e| ApiError::internal("export", format!("stored steps of panel {panel_id}: {e}")))?;
    check_items(&items)?;
    let slots = acquire(state, ctx)?;
    let order: Vec<String> = items.iter().map(|i| i.ref_id.clone()).collect();
    let sources: BTreeMap<String, String> = items.iter().map(|i| (i.ref_id.clone(), i.datasource_id.clone())).collect();
    // The panel's query options bound the export as they bound its runs.
    let (interval_ms, max_data_points) = limits.apply(req.time_range, req.interval_ms, req.max_data_points);
    let mut response = run_queries_with(
        state,
        ctx,
        items,
        req.time_range,
        interval_ms,
        max_data_points,
        &variables,
        Some(&identifiers),
    )
    .await;
    // A source's error text only for people who may read or query it, as when the panel runs
    // (`query::for_reader`).
    super::query::withhold_unreadable(state, ctx, &mut response, &sources).await?;
    // A pick that left the dashboard's ad hoc filters behind says so in the file's notices.
    for ref_id in &unfiltered {
        if let Some(QueryOutcome::Ok { result, .. }) = response.results.get_mut(ref_id) {
            result.add_notice(super::query::unfiltered_notice());
        }
    }
    let title = if panel.title.trim().is_empty() { model.title.clone() } else { panel.title.clone() };
    let stream = produce(state, response, &order, steps, wanted, slots).await?;
    let mut summary = wanted.summary();
    summary.insert("panelId".into(), json!(panel_id));
    if !unfiltered.is_empty() {
        summary.insert("filtersNotApplied".into(), json!(unfiltered));
    }
    Ok(Made { file: stream, title, summary })
}

/// What a held graph result's file holds (board Graph087, frame 16).
pub(crate) enum HeldContent {
    /// The graph: whole, or the nodes with these ids and the edges between them ("Nur
    /// Gezeichnetes"). Groups never stand in it as nodes.
    Graph(Option<Vec<String>>),
    /// A table of its groups or bundles.
    Table(crate::shapes::Frame),
}

/// A held result's file as any export is made: `data:export` (the route's access), the export
/// slots, the spool folder, the time limit of the query timeout and the audit entry. No query
/// runs: the file comes from what the server holds. `summary` names what the audit entry says
/// besides the counts; never ids or values.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn export_held(
    state: &AppState,
    ctx: &OrgCtx,
    info: &RequestInfo,
    held: Arc<crate::graph_hold::Held>,
    content: HeldContent,
    (format, language): (ExportFormat, ExportLanguage),
    title: String,
    summary: serde_json::Map<String, Value>,
) -> ApiResult<Response> {
    let made = make_held(state, ctx, held, content, format, language).await.map(|file| Made {
        file,
        title,
        summary: summary.clone(),
    });
    finish(state, ctx, info, None, summary, made).await
}

async fn make_held(
    state: &AppState,
    ctx: &OrgCtx,
    held: Arc<crate::graph_hold::Held>,
    content: HeldContent,
    format: ExportFormat,
    language: ExportLanguage,
) -> ApiResult<Spooled> {
    let slots = acquire(state, ctx)?;
    let timeout = crate::settings::get(state, "datasources.query_timeout_secs")
        .await
        .ok()
        .and_then(|v| v.as_u64())
        .unwrap_or(DEFAULT_TIMEOUT_SECS);
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel = CancelOnDrop(cancelled.clone());
    let control = Control::new(cancelled, timeout);
    let spool = state.config.paths.data_dir.join(SPOOL_DIR);
    let limits = *state.export_limits.read_or_recover();
    let Slots { permit, user } = slots;
    let work = move || -> Result<Spooled, ApiError> {
        let part;
        let content = match &content {
            HeldContent::Graph(None) => export::Content::Graph(&held.graph),
            HeldContent::Graph(Some(ids)) => {
                part = export::graph_part(&held.graph, ids);
                export::Content::Graph(&part)
            }
            HeldContent::Table(frame) => export::Content::Frame(frame),
        };
        spool_file(content, "A", None, false, (format, language), &control, &spool, limits, permit, user)
    };
    tokio::task::spawn_blocking(work).await.map_err(|e| ApiError::internal("export", e))?
}

fn too_busy() -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "busy", "too many exports run at the moment; try again shortly")
        .because("export.busy")
}

/// Writes the audit entry, of the export or of its refusal, and answers the file or the error.
async fn finish(
    state: &AppState,
    ctx: &OrgCtx,
    info: &RequestInfo,
    dashboard_id: Option<&str>,
    mut where_: serde_json::Map<String, Value>,
    made: ApiResult<Made>,
) -> ApiResult<Response> {
    match made {
        Ok(made) => {
            let pending = Pending {
                state: state.clone(),
                ctx: ctx.clone(),
                info: info.clone(),
                dashboard_id: dashboard_id.map(String::from),
                summary: made.summary,
            };
            Ok(attachment(made.file, pending, &made.title))
        }
        Err(e) => {
            where_.insert("code".into(), json!(e.code));
            if let Some(reason) = &e.reason {
                where_.insert("reason".into(), json!(reason.code));
            }
            // The refusal is what the caller needs to hear; a failed audit write is logged.
            if let Err(audit) =
                record(state, ctx, info, "data.export_refused", dashboard_id, Value::Object(where_)).await
            {
                tracing::warn!("audit entry of a refused export: {}", audit.message);
            }
            Err(e)
        }
    }
}

/// The file from the queries' outcomes: every query must have answered (a file never holds less
/// than asked for without saying so), then the steps run and the chosen frame is encoded.
async fn produce(
    state: &AppState,
    mut response: QueryResponse,
    order: &[String],
    steps: Vec<Step>,
    wanted: &Wanted,
    // The server slot is held by the blocking work itself until the file is complete: a client
    // that goes away ends the request, not the work.
    slots: Slots,
) -> ApiResult<Spooled> {
    let mut inputs = Vec::new();
    // Graph steps that ran with their query (in the database or on the server); their results
    // are the inputs here.
    let mut done = BTreeSet::new();
    for ref_id in order {
        match response.results.remove(ref_id) {
            Some(QueryOutcome::Ok { result, steps: ran, .. }) => {
                done.extend(ran.into_iter().flatten().filter(|p| p.error.is_none()).map(|p| p.id));
                inputs.push((ref_id.clone(), Input::from(result)));
            }
            Some(QueryOutcome::Err { error }) => return Err(api_error(error)),
            None => return Err(ApiError::internal("export", format!("no outcome for {ref_id}"))),
        }
    }
    let (format, language, frame) = (wanted.format, wanted.language, wanted.frame.clone());
    let scope = wanted.graph.clone();
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel = CancelOnDrop(cancelled.clone());
    let spool = state.config.paths.data_dir.join(SPOOL_DIR);
    let limits = *state.export_limits.read_or_recover();
    // The query timeout ended with the answers above. Steps and file have the export's own
    // limit: the source answered in time, and writing a large file on a busy server is no
    // reason to throw that answer away.
    let control = Control::new(cancelled, limits.make.as_secs()).with_calendar(wanted.calendar);
    let Slots { permit, user } = slots;
    // Steps and encoding take CPU time and disk; they run off the request threads.
    let work = move || -> Result<Spooled, ApiError> {
        let permit = permit;
        #[cfg(test)]
        tests::hold_if_asked(&steps);
        let outputs = steps::run_outputs(&steps, inputs, &control, &done).map_err(|f| {
            let message = format!("step {}: {}", f.index + 1, f.detail.message);
            step_error(message, f.detail)
        })?;
        let (name, content) = choose(&outputs, frame.as_deref(), format)?;
        // A scope names a part of a graph result; other shapes have none and export whole.
        let part = match (content, scope.as_ref().and_then(|s| s.nodes.as_ref())) {
            (export::Content::Graph(graph), Some(ids)) => Some(export::graph_part(graph, ids)),
            _ => None,
        };
        let content = part.as_ref().map_or(content, export::Content::Graph);
        let places = scope.as_ref().and_then(|s| s.positions.as_ref());
        spool_file(content, name, places, scope.is_some(), (format, language), &control, &spool, limits, permit, user)
    };
    tokio::task::spawn_blocking(work).await.map_err(|e| ApiError::internal("export", e))?
}

/// Writes `content` as a file of `format` into the spool folder and gives the server's slot back
/// once it is complete. `graph_scope` says whether a graph is written with its drawn `positions`
/// (`GraphExportScope`); the control's deadline covers the writing.
#[allow(clippy::too_many_arguments)]
fn spool_file(
    content: export::Content<'_>,
    name: &str,
    positions: Option<&export::Positions>,
    graph_scope: bool,
    (format, language): (ExportFormat, ExportLanguage),
    control: &Control,
    spool: &FsPath,
    limits: Limits,
    permit: tokio::sync::OwnedSemaphorePermit,
    user: UserSlot,
) -> Result<Spooled, ApiError> {
    let io = |e: std::io::Error| ApiError::internal("export", format!("the spool file: {e}"));
    std::fs::create_dir_all(spool).map_err(io)?;
    // The file may be as large as its content suggests, up to the limit; the disk keeps what
    // the data directory's other users (the databases) need.
    let size = content.estimate().min(limits.file_bytes as u64);
    // An Excel file takes three copies at once: the sheet, the workbook and the spool file.
    let estimate = if format == ExportFormat::Xlsx { size.saturating_mul(3) } else { size };
    let free = crate::updates::platform::free_space(spool);
    if free.is_none() {
        tracing::warn!("the free disk space of {} is unknown; the export is made without checking it", spool.display());
    }
    if let Some(free) = free
        && free < limits.keep_free.saturating_add(estimate)
    {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "busy",
            "the server has too little free disk space to make this file",
        )
        .because("export.disk_space")
        .param("free", free)
        .param("needed", limits.keep_free.saturating_add(estimate)));
    }
    let (file, path) =
        tempfile::Builder::new().prefix("export-").suffix(".part").tempfile_in(spool).map_err(io)?.into_parts();
    let mut out = std::io::BufWriter::with_capacity(CHUNK, file);
    let mut write = |chunk: Vec<u8>| {
        out.write_all(&chunk).map_err(|e| Detail::new("export.failed", format!("the file could not be written: {e}")))
    };
    let caps = export::Caps { file_bytes: limits.file_bytes };
    let encoded = match content {
        export::Content::Graph(graph) if graph_scope => {
            export::encode_graph_to(graph, positions, format, language, control, caps, true, &mut write)
        }
        _ => export::encode_content_to(content, name, format, language, control, caps, spool, true, &mut write),
    };
    encoded.map_err(|d| if d.reason.starts_with("steps.") { step_error(d.message.clone(), d) } else { refused(d) })?;
    let file = out.into_inner().map_err(|e| io(e.into_error()))?;
    let len = file.metadata().map_err(io)?.len();
    drop(file);
    // Complete: the server's slot is free for the next export while this one is sent.
    drop(permit);
    let mut counts: Vec<(&'static str, Value)> = content.counts().into_iter().map(|(k, n)| (k, json!(n))).collect();
    counts.push(("shape", json!(export::shape_name(content.shape()))));
    Ok(Spooled { path, len, counts, kind: export::kind(format), user })
}

/// The result the file holds, with its name. A named result is looked for among the frames, the
/// documents and the graphs after the steps; without a name, the first result the format writes,
/// frames before documents before graphs (a CSV, JSON or Excel file of a request that names
/// nothing holds the first table, as before documents and graphs had formats). A format that
/// does not write the result's shape is refused, never converted: that is a step.
fn choose<'a>(
    outputs: &'a steps::Outputs,
    name: Option<&str>,
    format: ExportFormat,
) -> ApiResult<(&'a str, export::Content<'a>)> {
    use export::Content;
    let all = outputs
        .frames
        .iter()
        .map(|f| (f.name.as_str(), Content::Frame(&f.frame)))
        .chain(outputs.documents.iter().map(|(n, d)| (n.as_str(), Content::Documents(d))))
        .chain(outputs.graphs.iter().map(|(n, g)| (n.as_str(), Content::Graph(g))))
        .chain(outputs.traces.iter().map(|(n, t)| (n.as_str(), Content::Trace(t))));
    let found = match name {
        Some(name) => all.into_iter().find(|(n, _)| *n == name),
        None => {
            let all: Vec<_> = all.collect();
            match all.iter().find(|(_, c)| export::fits(c.shape(), format)) {
                Some(fitting) => Some(*fitting),
                // Nothing fits: the refusal names the shape of the first result.
                None => all.first().copied(),
            }
        }
    };
    let Some((found_name, content)) = found else {
        let name = name.unwrap_or_default();
        return Err(refused(
            Detail::new("export.frame_missing", format!("there is no result {name} to export")).with("frame", name),
        )
        .with_field("frame"));
    };
    if !export::fits(content.shape(), format) {
        return Err(refused(export::format_unsupported(content.shape(), format)).with_field("format"));
    }
    Ok((found_name, content))
}

/// A step's or the encoder's failure as an answer: the export's time limit (`Limits::make`) as
/// `export.too_slow`, anything else as a `validation` of the steps.
fn step_error(message: String, detail: Detail) -> ApiError {
    if detail.reason == "steps.timeout" {
        return super::audit::too_slow();
    }
    ApiError::validation(message).with_field("steps").with_reason(detail.reason, detail.params)
}

async fn record(
    state: &AppState,
    ctx: &OrgCtx,
    info: &RequestInfo,
    action: &str,
    dashboard_id: Option<&str>,
    summary: Value,
) -> ApiResult<()> {
    let mut tx = crate::db::begin(&state.db).await?;
    let event = AuditEvent {
        org_id: Some(&ctx.org_id),
        actor_user_id: Some(&ctx.user.id),
        actor_address: Some(info.client_ip.to_string()),
        action,
        resource_type: dashboard_id.map(|_| "dashboard"),
        resource_id: dashboard_id,
        summary,
        at_ms: state.clock.now_ms(),
    };
    audit::record(&mut tx, &event).await?;
    crate::db::commit(tx).await?;
    Ok(())
}

/// What the audit entry of an export needs once it ends.
struct Pending {
    state: AppState,
    ctx: OrgCtx,
    info: RequestInfo,
    dashboard_id: Option<String>,
    summary: serde_json::Map<String, Value>,
}

impl Pending {
    /// Writes the entry in a task of its own, so that nothing dropping the response (a client
    /// that went away) can cancel it halfway.
    async fn record(mut self, action: &'static str, extra: Vec<(&'static str, Value)>) -> ApiResult<()> {
        for (k, v) in extra {
            self.summary.insert(k.into(), v);
        }
        #[cfg(test)]
        if tests::audit_fails(&self.ctx.org_id) && action == "data.exported" {
            return Err(ApiError::internal("export", "the audit entry could not be written"));
        }
        tokio::spawn(crate::audit::carry(async move {
            record(
                &self.state,
                &self.ctx,
                &self.info,
                action,
                self.dashboard_id.as_deref(),
                Value::Object(self.summary),
            )
            .await
        }))
        .await
        .map_err(|e| ApiError::internal("export", e))?
    }
}

/// Why a download ended early.
fn stopped(reason: &'static str, message: &str) -> Detail {
    Detail::new(reason, message.to_string())
}

/// Sends the spooled file in chunks, then ends. It owns the user's slot and the spool file until
/// the last byte is sent or the download is given up, and writes the audit entry.
async fn send_file(file: Spooled, tx: mpsc::Sender<Msg>, pending: Pending, limits: Limits) {
    use tokio::io::AsyncReadExt;
    let started = Instant::now();
    let Spooled { path, len, counts, user: _user, .. } = file;
    let mut sent: u64 = 0;
    // Set once `data.exported` is written: the file was complete on the server then, and a client
    // that drops at the last chunk does not turn it into an aborted export.
    let mut recorded = false;
    let outcome: Result<(), (Detail, &'static str)> = async {
        // A file without bytes still gets its entry.
        if len == 0 {
            pending
                .record_exported(&counts)
                .await
                .map_err(|e| (stopped("export.audit_failed", &e.message), "audit"))?;
            recorded = true;
        }
        let mut source = tokio::fs::File::open(&path)
            .await
            .map_err(|e| (stopped("export.failed", &format!("the spool file: {e}")), "failed"))?;
        while sent < len {
            let mut chunk = Vec::with_capacity(CHUNK);
            let n = (&mut source)
                .take(CHUNK as u64)
                .read_to_end(&mut chunk)
                .await
                .map_err(|e| (stopped("export.failed", &format!("the spool file: {e}")), "failed"))?;
            if n == 0 {
                break;
            }
            // The entry comes before the last chunk: when it cannot be written the client does
            // not get a file that was not recorded.
            if sent + n as u64 >= len {
                pending
                    .record_exported(&counts)
                    .await
                    .map_err(|e| (stopped("export.audit_failed", &e.message), "audit"))?;
                recorded = true;
            }
            let left = limits.download.saturating_sub(started.elapsed());
            if left.is_zero() {
                return Err((stopped("export.download_too_long", "the download took too long"), "deadline"));
            }
            let wait = limits.stall.min(left);
            match tokio::time::timeout(wait, tx.send(Msg::Chunk(chunk))).await {
                Ok(Ok(())) => sent += n as u64,
                Ok(Err(_)) => return Err((stopped("export.client_gone", "the client went away"), "gone")),
                Err(_) if wait == left => {
                    return Err((stopped("export.download_too_long", "the download took too long"), "deadline"));
                }
                Err(_) => return Err((stopped("export.stalled", "the client stopped taking the file"), "stalled")),
            }
        }
        Ok(())
    }
    .await;
    match outcome {
        Ok(()) => {
            let _ = tokio::time::timeout(limits.stall, tx.send(Msg::Done)).await;
        }
        Err((detail, kind)) => {
            let reason = detail.reason;
            let _ = tx.try_send(Msg::Failed(detail.message.clone()));
            if kind == "audit" {
                // The database that takes the audit log is failing: operators must see it.
                tracing::error!(
                    "the audit entry of an export could not be written, the download was broken off: {}",
                    detail.message
                );
            } else if recorded {
                // `data.exported` exists: the file was complete; no second entry for the same export.
                tracing::info!("an export was recorded as made, but the client left before its last chunk: {reason}");
            } else {
                let aborted = pending.record(
                    "data.export_aborted",
                    vec![("reason", json!(reason)), ("bytes", json!(sent)), ("of", json!(len))],
                );
                if let Err(e) = aborted.await {
                    tracing::warn!("audit entry of an aborted export: {}", e.message);
                }
            }
        }
    }
}

impl Pending {
    async fn record_exported(&self, counts: &[(&'static str, Value)]) -> ApiResult<()> {
        let copy = Pending {
            state: self.state.clone(),
            ctx: self.ctx.clone(),
            info: self.info.clone(),
            dashboard_id: self.dashboard_id.clone(),
            summary: self.summary.clone(),
        };
        copy.record("data.exported", counts.to_vec()).await
    }
}

fn attachment(file: Spooled, pending: Pending, title: &str) -> Response {
    let name = export::file_name_of(title, file.kind);
    let (tx, rx) = mpsc::channel::<Msg>(QUEUED_CHUNKS);
    let kind = file.kind;
    let limits = *pending.state.export_limits.read_or_recover();
    tokio::spawn(crate::audit::carry(send_file(file, tx, pending, limits)));
    body_of(rx, kind.content_type, &name)
}

/// Sends a finished spool file that needs no audit entry of its own at the end (the caller wrote
/// it before), with the same bounds as an export's download: chunks of 1 MiB, a client that takes
/// nothing for `Limits::stall` or needs longer than `Limits::download` loses it. The user's slot
/// and the file are held until the sending ends.
pub(crate) fn send_spooled(
    path: tempfile::TempPath,
    len: u64,
    user: UserSlot,
    limits: Limits,
    content_type: &'static str,
    name: &str,
) -> Response {
    let (tx, rx) = mpsc::channel::<Msg>(QUEUED_CHUNKS);
    tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        let _user = user;
        let started = Instant::now();
        let mut sent: u64 = 0;
        let failed = |message: &str| Msg::Failed(message.to_string());
        let mut source = match tokio::fs::File::open(&path).await {
            Ok(f) => f,
            Err(e) => {
                let _ = tx.try_send(failed(&format!("the spool file: {e}")));
                return;
            }
        };
        while sent < len {
            let mut chunk = Vec::with_capacity(CHUNK);
            match (&mut source).take(CHUNK as u64).read_to_end(&mut chunk).await {
                Ok(0) => break,
                Ok(_) => {}
                Err(e) => {
                    let _ = tx.try_send(failed(&format!("the spool file: {e}")));
                    return;
                }
            }
            let n = chunk.len() as u64;
            let left = limits.download.saturating_sub(started.elapsed());
            if left.is_zero() {
                let _ = tx.try_send(failed("the download took too long"));
                return;
            }
            match tokio::time::timeout(limits.stall.min(left), tx.send(Msg::Chunk(chunk))).await {
                Ok(Ok(())) => sent += n,
                Ok(Err(_)) => return,
                Err(_) => {
                    let _ = tx.try_send(failed("the client stopped taking the file"));
                    return;
                }
            }
        }
        let _ = tokio::time::timeout(limits.stall, tx.send(Msg::Done)).await;
        drop(path);
    });
    body_of(rx, content_type, name)
}

/// The response that hands over the chunks the sending task puts into `rx`.
fn body_of(rx: mpsc::Receiver<Msg>, content_type: &'static str, name: &str) -> Response {
    let chunks = futures_util::stream::unfold(rx, |mut rx| async move {
        match rx.recv().await {
            Some(Msg::Chunk(c)) => Some((Ok::<_, std::io::Error>(axum::body::Bytes::from(c)), rx)),
            Some(Msg::Done) => None,
            Some(Msg::Failed(message)) => Some((Err(std::io::Error::other(message)), rx)),
            None => Some((Err(std::io::Error::other("the export stopped")), rx)),
        }
    });
    let mut response = Response::new(Body::from_stream(chunks));
    *response.status_mut() = StatusCode::OK;
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, header::HeaderValue::from_static(content_type));
    // `file_name` leaves only ASCII letters, digits, `-`, `_` and the dot: always a valid header.
    if let Ok(value) = header::HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")) {
        headers.insert(header::CONTENT_DISPOSITION, value);
    }
    headers.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    response
}

#[cfg(test)]
#[path = "export_tests.rs"]
mod tests;
