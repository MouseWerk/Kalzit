//! A held graph result (board Graph087, frames 17 to 19; `graph_hold`): its state, its groups,
//! opening a group or pulling out nodes, search over the whole result, the filter bar's numbers
//! and its files (frames 5, 15 to 17). Documented in docs/api/datasources.md, "Held graph
//! results".
//!
//! Nothing here asks a data source. A held result belongs to the person who read it in their
//! organization: someone else's id answers like an unknown one. Every request checks again the
//! right that let it be read (`owned`); without it the result is released. Search texts and
//! values appear in no log.
//!
//! Community and component levels are worked out once per result and level, in the source's
//! library where it has one (the step's own job, read-only, on the result's nodes), otherwise
//! here with the step's own code, under the algorithm limits, a computing place and the time of
//! one step; then kept with the result.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::export::HeldContent;
use super::graph_stream::{line, ndjson};
use super::table::{RouteDef, route};
use crate::analysis::algo::{self, AlgoLimits};
use crate::analysis::steps::Control;
use crate::app::AppState;
use crate::authz::{Access, DatasourceAccess, OrgCtx, Permission};
use crate::dashboards::graph_filters::{GraphFilters, Limits as FilterLimits};
use crate::datasources::detail::Detail;
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::graph_hold::groups::{
    self, Bundle, DistributionAnswer, DistributionRequest, GraphSummary, GroupOut, Level, OpenRequest, Partition,
    Partitions, SearchAnswer, SearchRequest, SummaryRequest, Work,
};
use crate::graph_hold::rows::{Rows, RowsRequest};
use crate::graph_hold::{Gone, Held, Origin, Owner};
use crate::net::RequestInfo;
use crate::routes::query::readable_model;
use crate::shapes::{
    Edge, ExportFormat, ExportLanguage, Field, FieldType, Frame, GraphSchema, GraphSet, Node, Notice, RanIn, Truncated,
};

pub fn routes() -> Vec<RouteDef> {
    // Each handler checks that the caller owns the result and still holds the right behind it.
    vec![
        route(Method::GET, "/orgs/{orgId}/graph/results/{resultId}", Access::OrgMember, status),
        route(Method::DELETE, "/orgs/{orgId}/graph/results/{resultId}", Access::OrgMember, release),
        route(Method::POST, "/orgs/{orgId}/graph/results/{resultId}/summary", Access::OrgMember, summary)
            .long_running(),
        route(Method::POST, "/orgs/{orgId}/graph/results/{resultId}/open", Access::OrgMember, open).long_running(),
        route(Method::POST, "/orgs/{orgId}/graph/results/{resultId}/search", Access::OrgMember, search).long_running(),
        route(Method::POST, "/orgs/{orgId}/graph/results/{resultId}/rows", Access::OrgMember, rows).long_running(),
        route(Method::POST, "/orgs/{orgId}/graph/results/{resultId}/distribution", Access::OrgMember, distribution)
            .long_running(),
        // A file of what the server holds: `data:export` as every export; a public link's result
        // is never the caller's.
        route(
            Method::POST,
            "/orgs/{orgId}/graph/results/{resultId}/export",
            Access::Org(Permission::DataExport),
            export,
        )
        .long_running(),
    ]
}

/// The state of a held result.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResultStatus {
    pub id: String,
    pub nodes: usize,
    pub edges: usize,
    /// Its memory on the server, in bytes; not for visitors of a panel whose filters hide part of
    /// it, as it grows with what is hidden.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes: Option<usize>,
    pub complete: bool,
    pub read_at: i64,
    pub read_ms: u64,
    pub expires_in_s: i64,
    pub schema: GraphSchema,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated: Option<Truncated>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notices: Option<Vec<Notice>>,
    /// Whether the caller may have community and component levels worked out on it (what the
    /// "Communities" step needs); never for a public link's visitors.
    pub may_work_out: bool,
}

pub(crate) fn status_of(state: &AppState, held: &Held) -> ResultStatus {
    ResultStatus {
        id: held.id.clone(),
        nodes: held.graph.nodes.len(),
        edges: held.graph.edges.len(),
        bytes: Some(held.bytes),
        complete: held.complete,
        read_at: held.read_at_ms,
        read_ms: held.read_ms,
        expires_in_s: held.expires_in_ms(state.clock.monotonic_ms()) / 1000,
        schema: held.graph.schema.clone(),
        truncated: held.graph.truncated.clone(),
        notices: held.graph.notices.clone(),
        may_work_out: false,
    }
}

/// Whether a result held for `owner` is the caller's: the person who read it, in that organization.
pub(crate) fn is_mine(owner: &Owner, ctx: &OrgCtx) -> bool {
    matches!(owner, Owner::Person { org_id, user_id } if *org_id == ctx.org_id && *user_id == ctx.user.id)
}

/// The result `id` when `ctx` owns it and may still read what it came from; released otherwise.
pub(crate) async fn owned(state: &AppState, ctx: &OrgCtx, id: &str) -> ApiResult<Arc<Held>> {
    let held = state.graph_results.get(id, state.clock.monotonic_ms(), |o| is_mine(o, ctx)).map_err(Gone::error)?;
    let allowed = match &held.origin {
        Origin::Free { sources } => {
            let access = DatasourceAccess::load(&state.db, ctx).await?;
            !sources.is_empty() && sources.iter().all(|s| access.check(Permission::DatasourcesQuery, s).is_ok())
        }
        Origin::Panel { dashboard_id, panel_id } => match readable_model(state, ctx, dashboard_id).await {
            // The panel that read it, or another one it is shared with (`graph_hold::share`).
            Ok(model) => {
                let views = held.views();
                model.panels.iter().any(|p| p.id == *panel_id || views.contains(&p.id))
            }
            Err(e) if e.status == StatusCode::NOT_FOUND || e.status == StatusCode::FORBIDDEN => false,
            Err(e) => return Err(e),
        },
        Origin::Link { .. } => false,
    };
    if !allowed {
        // Frame 17: whoever loses the right loses the result.
        state.graph_results.remove(id);
        return Err(Gone::Rights.error());
    }
    Ok(held)
}

/// Whom work on held results runs for. Visitors of public links have their own turns, so many
/// visitors cannot keep the organization's members waiting (and each organization's visitors
/// wait for its `SharingState::public_run` slots first).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Lane {
    Members,
    Visitors,
}

/// Runs `work` on a held result off the request threads, a few at a time: grouping and search
/// over a large result take a while, and many at once would fill the blocking pool (L5).
pub(crate) async fn blocking<T: Send + 'static>(
    held: Arc<Held>,
    work: impl FnOnce(&Held) -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    blocking_in(Lane::Members, move || work(&held)).await
}

impl Lane {
    pub(crate) fn turns(self) -> &'static Arc<tokio::sync::Semaphore> {
        fn cpus() -> usize {
            std::thread::available_parallelism().map_or(2, std::num::NonZeroUsize::get)
        }
        static MEMBERS: std::sync::LazyLock<Arc<tokio::sync::Semaphore>> =
            std::sync::LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(cpus().clamp(2, 8))));
        static VISITORS: std::sync::LazyLock<Arc<tokio::sync::Semaphore>> =
            std::sync::LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new((cpus() / 2).clamp(1, 4))));
        match self {
            Lane::Members => &MEMBERS,
            Lane::Visitors => &VISITORS,
        }
    }

    /// How many works of the lane run at once.
    #[cfg(test)]
    pub(crate) fn size(self) -> usize {
        match self {
            Lane::Members => std::thread::available_parallelism().map_or(2, std::num::NonZeroUsize::get).clamp(2, 8),
            Lane::Visitors => {
                (std::thread::available_parallelism().map_or(2, std::num::NonZeroUsize::get) / 2).clamp(1, 4)
            }
        }
    }
}

/// Runs `work` off the request threads in a turn of `lane`. The turn goes with the work: a
/// request that goes away (or a timeout around this) does not free it while the work still runs,
/// so a lane never runs more at once than it has turns.
pub(crate) async fn blocking_in<T: Send + 'static>(
    lane: Lane,
    work: impl FnOnce() -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    let turn = lane.turns().clone().acquire_owned().await.map_err(|e| ApiError::internal("graph results", e))?;
    run_with(turn, work).await
}

/// `blocking_in` that waits at most `wait` for a turn, else answers `busy()`.
pub(crate) async fn blocking_within<T: Send + 'static>(
    lane: Lane,
    wait: std::time::Duration,
    busy: impl FnOnce() -> ApiError,
    work: impl FnOnce() -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    let turn = match tokio::time::timeout(wait, lane.turns().clone().acquire_owned()).await {
        Ok(turn) => turn.map_err(|e| ApiError::internal("graph results", e))?,
        Err(_) => return Err(busy()),
    };
    run_with(turn, work).await
}

async fn run_with<T: Send + 'static>(
    turn: tokio::sync::OwnedSemaphorePermit,
    work: impl FnOnce() -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    tokio::task::spawn_blocking(move || {
        let _turn = turn;
        work()
    })
    .await
    .map_err(|e| ApiError::internal("graph results", e))?
}

/// The lines of an opening: `nodes` and `edges` in pieces, then `end` with "N of M".
pub(crate) fn opened_body(held: &Held, req: &OpenRequest, work: &Work) -> ApiResult<Vec<axum::body::Bytes>> {
    opened_body_with(held, req, groups::no_partitions(), work)
}

/// `opened_body` with the partitions of the request's community and component levels; with
/// dimming filters, `end` names the drawn nodes and edges that do not match (`fadedNodes`,
/// `fadedEdges`).
fn opened_body_with(
    held: &Held,
    req: &OpenRequest,
    partitions: &Partitions,
    work: &Work,
) -> ApiResult<Vec<axum::body::Bytes>> {
    let opened = groups::open_with(held, req, partitions, work)?;
    let mut lines = Vec::new();
    for chunk in opened.nodes.chunks(2_000) {
        lines.push(line(&json!({ "type": "nodes", "items": chunk })));
    }
    for chunk in opened.edges.chunks(5_000) {
        lines.push(line(&json!({ "type": "edges", "items": chunk })));
    }
    lines.push(line(&json!({
        "type": "end",
        "nodes": opened.nodes.len(),
        "nodesOf": opened.nodes_of,
        "edges": opened.edges.len(),
        "edgesOf": opened.edges_of,
        "missing": opened.missing,
        "fadedNodes": opened.faded_nodes,
        "fadedEdges": opened.faded_edges,
    })));
    Ok(lines)
}

pub(crate) fn lines_response(lines: Vec<axum::body::Bytes>) -> Response {
    let stream = futures_util::stream::iter(lines.into_iter().map(Ok::<_, std::convert::Infallible>));
    ndjson(Body::from_stream(stream))
}

async fn status(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<Json<ResultStatus>> {
    let held = owned(&state, &ctx, &id).await?;
    let mut status = status_of(&state, &held);
    status.may_work_out = may_work_out(&state, &ctx, &held).await.is_ok();
    Ok(Json(status))
}

async fn release(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    // Releasing needs no right on the source: only the owner's id matters.
    state.graph_results.get(&id, state.clock.monotonic_ms(), |o| is_mine(o, &ctx)).map_err(Gone::error)?;
    state.graph_results.remove(&id);
    Ok(StatusCode::NO_CONTENT)
}

async fn summary(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<SummaryRequest>,
) -> ApiResult<Json<GraphSummary>> {
    let held = owned(&state, &ctx, &id).await?;
    let parts = partitions_for(&state, &ctx, &held, &req.levels).await?;
    let (work, _cancel) = work_for(&state, &ctx.org_id).await?;
    Ok(Json(blocking(held, move |h| groups::summary_with(h, &req, &parts, &work)).await?))
}

async fn open(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<OpenRequest>,
) -> ApiResult<Response> {
    let held = owned(&state, &ctx, &id).await?;
    let parts = partitions_for(&state, &ctx, &held, &req.levels).await?;
    let (work, _cancel) = work_for(&state, &ctx.org_id).await?;
    let lines = blocking(held, move |h| opened_body_with(h, &req, &parts, &work)).await?;
    Ok(lines_response(lines).into_response())
}

async fn search(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<SearchRequest>,
) -> ApiResult<Json<SearchAnswer>> {
    let held = owned(&state, &ctx, &id).await?;
    let parts = partitions_for(&state, &ctx, &held, &req.levels).await?;
    let (work, _cancel) = work_for(&state, &ctx.org_id).await?;
    Ok(Json(blocking(held, move |h| groups::search_with(h, &req, &parts, &work)).await?))
}

/// The filter bar's catalog, or one property's histogram or values, over the whole result.
async fn distribution(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<DistributionRequest>,
) -> ApiResult<Json<DistributionAnswer>> {
    let held = owned(&state, &ctx, &id).await?;
    // The catalog and histograms scan the whole result: within the query timeout, and stopped
    // when the request goes away.
    let (work, _cancel) = work_for(&state, &ctx.org_id).await?;
    Ok(Json(blocking(held, move |h| groups::distribution_with(h, &req, &work.control)).await?))
}

// ---------------------------------------------------------------------------------------------
// Community and component levels

/// Stops a level's or a request's work when the request goes away.
pub(crate) struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// The bounds of one request's work on a held result of `org_id`: its filter limits, the query
/// timeout, and a stop when the request goes away (keep the guard alive while the work runs).
pub(crate) async fn work_for(state: &AppState, org_id: &str) -> ApiResult<(Work, CancelOnDrop)> {
    let limits = FilterLimits::load(state, org_id).await?;
    let secs = crate::settings::get(state, "datasources.query_timeout_secs").await?.as_u64().unwrap_or(30).max(1);
    let cancelled = Arc::new(AtomicBool::new(false));
    let work = Work { limits, control: Control::new(cancelled.clone(), secs) };
    Ok((work, CancelOnDrop(cancelled)))
}

/// Whether `ctx` may have community and component levels worked out on `held`: what the
/// "Communities" step needs (board Graph087, "Community-Ebenen brauchen, was der Schritt
/// braucht"), `datasources:query` on the source. A free query's reader has it already; a panel's
/// viewer does not, and a panel without one source gives nobody a level that runs on it.
pub(crate) async fn may_work_out(state: &AppState, ctx: &OrgCtx, held: &Held) -> ApiResult<()> {
    let allowed = match (&held.origin, held.source.as_deref()) {
        (Origin::Free { .. }, _) => true,
        (Origin::Panel { .. }, Some(source)) => {
            DatasourceAccess::load(&state.db, ctx).await?.check(Permission::DatasourcesQuery, source).is_ok()
        }
        _ => false,
    };
    if allowed {
        Ok(())
    } else {
        Err(ApiError::forbidden("community and component levels need query rights on the data source")
            .with_field("levels")
            .because("graph.level_forbidden"))
    }
}

/// The partitions of `levels`' community and component levels on `held`: kept ones, or worked
/// out now, one at a time per result (a second request waits for the first).
async fn partitions_for(state: &AppState, ctx: &OrgCtx, held: &Arc<Held>, levels: &[Level]) -> ApiResult<Partitions> {
    let mut parts = Partitions::new();
    if !levels.iter().any(Level::is_partition) {
        return Ok(parts);
    }
    // Who may not run the step gets no level that runs it, kept or not.
    may_work_out(state, ctx, held).await?;
    // The levels are checked before anything is worked out for them.
    let levels = groups::checked_levels(levels)?;
    for (at, level) in levels.iter().enumerate() {
        let Some(key) = level.partition_key() else { continue };
        if let Some(part) = held.partition(&key) {
            parts.insert(at, part);
            continue;
        }
        let _computing = held.computing.lock().await;
        if let Some(part) = held.partition(&key) {
            parts.insert(at, part);
            continue;
        }
        let part = Arc::new(work_out(state, ctx, held, level).await?);
        held.keep_partition(key, part.clone());
        parts.insert(at, part);
    }
    Ok(parts)
}

/// A level's failure as an answer: the time limit as `query_timeout`, the limits and anything
/// else as a `validation` of the levels.
fn level_error(detail: Detail) -> ApiError {
    groups::work_error(detail, "levels")
}

/// The nodes and edges a level works on, without properties: what the library's job needs.
fn level_graph(held: &Held, level: &Level) -> GraphSet {
    let members = groups::partition_members(held, level);
    let inside = |i: u32| members.get(i as usize).copied().unwrap_or(false);
    let nodes: Vec<Node> = held
        .graph
        .nodes
        .iter()
        .zip(&members)
        .filter(|(_, m)| **m)
        .map(|(n, _)| Node { id: n.id.clone(), labels: n.labels.clone(), properties: Default::default() })
        .collect();
    let edges: Vec<Edge> = held
        .graph
        .edges
        .iter()
        .zip(&held.index.ends)
        .filter(|(_, (a, b))| inside(*a) && inside(*b))
        .map(|(e, _)| Edge {
            id: e.id.clone(),
            edge_type: e.edge_type.clone(),
            from: e.from.clone(),
            to: e.to.clone(),
            properties: Default::default(),
        })
        .collect();
    let schema = crate::analysis::graph::schema_of(&nodes, &edges);
    GraphSet { nodes, edges, schema, ..Default::default() }
}

/// Works out one community or component level: communities in the source's library where it has
/// one, otherwise (and components, which Kalzit finds as every library does) here.
async fn work_out(state: &AppState, ctx: &OrgCtx, held: &Arc<Held>, level: &Level) -> ApiResult<Partition> {
    let limits = AlgoLimits::load(state, Some(&ctx.org_id)).await?;
    let mut reason = None;
    if let (Level::Community { .. }, Some(source), Some(kind)) = (level, held.source.as_ref(), level.step_kind()) {
        let graph = {
            let level = level.clone();
            blocking(held.clone(), move |h| Ok(Arc::new(level_graph(h, &level)))).await?
        };
        // A level above the limits is refused as the step is, before any library is asked.
        let check = {
            let (kind, graph) = (kind.clone(), graph.clone());
            tokio::task::spawn_blocking(move || algo::check_size(&kind, &graph, &limits))
                .await
                .map_err(|e| ApiError::internal("graph results", e))?
        };
        check.map_err(level_error)?;
        let ran =
            crate::datasources::library_partition(state, &ctx.org_id, &ctx.user.id, source, &kind, graph, limits).await;
        match ran {
            Ok(found) => {
                let level = level.clone();
                return blocking(held.clone(), move |h| {
                    let members = groups::partition_members(h, &level);
                    let global: Vec<u32> =
                        members.iter().enumerate().filter(|(_, m)| **m).map(|(i, _)| i as u32).collect();
                    if found.len() != global.len() {
                        return Err(ApiError::internal("graph results", "a library answer of another size"));
                    }
                    let (rank, count) = groups::rank_partition(&found, &global, h.graph.nodes.len());
                    Ok(Partition { rank, count, ran_in: RanIn::Database, reason: None })
                })
                .await;
            }
            Err(why) => reason = Some(why.to_string()),
        }
    }
    let secs = limits.timeout_secs.max(1);
    let until = Instant::now() + Duration::from_secs(secs);
    let place = algo::acquire(limits.max_parallel, until, secs).await.map_err(level_error)?;
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel = CancelOnDrop(cancelled.clone());
    let level = level.clone();
    blocking(held.clone(), move |h| {
        let _place = place;
        let control = Control::new(cancelled, secs).with_algorithm_limits(limits).with_algorithm_slot(true);
        let (rank, count) = groups::partition_on_server(h, &level, &control).map_err(level_error)?;
        Ok(Partition { rank, count, ran_in: RanIn::Server, reason })
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Files

/// What a held result's file holds (board Graph087, frame 16).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum HeldFormat {
    Graphml,
    Json,
    CsvNodes,
    CsvEdges,
    /// The groups of the view, as a table.
    CsvGroups,
    /// The bundles between them.
    CsvBundles,
}

impl HeldFormat {
    fn name(self) -> &'static str {
        match self {
            HeldFormat::Graphml => "graphml",
            HeldFormat::Json => "json",
            HeldFormat::CsvNodes => "csvNodes",
            HeldFormat::CsvEdges => "csvEdges",
            HeldFormat::CsvGroups => "csvGroups",
            HeldFormat::CsvBundles => "csvBundles",
        }
    }
}

/// `POST /api/orgs/{orgId}/graph/results/{resultId}/export`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HeldExportRequest {
    format: HeldFormat,
    #[serde(default = "english")]
    language: ExportLanguage,
    /// The view the groups and bundles come from.
    #[serde(default)]
    levels: Vec<Level>,
    #[serde(default)]
    filters: Option<GraphFilters>,
    #[serde(default)]
    expand: Vec<String>,
    /// "Nur Gezeichnetes": these nodes and the edges between them; without it the whole result.
    #[serde(default)]
    nodes: Option<Vec<String>>,
    /// Names the file.
    #[serde(default)]
    title: Option<String>,
}

fn english() -> ExportLanguage {
    ExportLanguage::En
}

/// Nodes one "Nur Gezeichnetes" names at most, as a graph export's scope.
const MAX_EXPORT_IDS: usize = crate::analysis::export::SCOPE_MAX_NODES;
/// Characters of a file's title at most.
const MAX_TITLE_CHARS: usize = 200;

async fn export(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<HeldExportRequest>,
) -> ApiResult<Response> {
    if req.nodes.as_ref().is_some_and(|n| n.len() > MAX_EXPORT_IDS) {
        return Err(ApiError::validation(format!("at most {MAX_EXPORT_IDS} nodes"))
            .with_field("nodes")
            .with_reason("export.too_many_nodes", [("max".to_string(), MAX_EXPORT_IDS.to_string())].into()));
    }
    let title = req.title.clone().filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "graph".into());
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(
            ApiError::validation(format!("a title of at most {MAX_TITLE_CHARS} characters")).with_field("title")
        );
    }
    let held = owned(&state, &ctx, &id).await?;
    let (format, content, scope) = match req.format {
        HeldFormat::CsvGroups | HeldFormat::CsvBundles => {
            let parts = partitions_for(&state, &ctx, &held, &req.levels).await?;
            let (work, _cancel) = work_for(&state, &ctx.org_id).await?;
            let bundles = req.format == HeldFormat::CsvBundles;
            let wanted =
                SummaryRequest { levels: req.levels.clone(), filters: req.filters.clone(), expand: req.expand.clone() };
            let frame = blocking(held.clone(), move |h| {
                let summary = groups::summary_with(h, &wanted, &parts, &work)?;
                if bundles { bundles_frame(&summary) } else { groups_frame(&summary) }
            })
            .await?;
            (ExportFormat::Csv, HeldContent::Table(frame), if bundles { "bundles" } else { "groups" })
        }
        f => {
            let format = match f {
                HeldFormat::Graphml => ExportFormat::Graphml,
                HeldFormat::Json => ExportFormat::Json,
                HeldFormat::CsvNodes => ExportFormat::CsvNodes,
                _ => ExportFormat::CsvEdges,
            };
            let scope = if req.nodes.is_some() { "drawn" } else { "whole" };
            (format, HeldContent::Graph(req.nodes.clone()), scope)
        }
    };
    // What the audit entry says besides the counts: never ids or values.
    let mut summary = serde_json::Map::new();
    summary.insert("source".into(), json!("heldGraph"));
    summary.insert("format".into(), json!(req.format.name()));
    summary.insert("scope".into(), json!(scope));
    super::export::export_held(&state, &ctx, &info, held, content, (format, req.language), title, summary).await
}

fn column(name: &str, field_type: FieldType, values: Vec<Value>) -> Field {
    Field { name: name.into(), field_type, unit: None, values, labels: None }
}

fn table(fields: Vec<Field>) -> ApiResult<Frame> {
    Frame::new(fields).map_err(|e| ApiError::internal("graph export", e))
}

fn opt<T: Into<Value>>(v: Option<T>) -> Value {
    v.map_or(Value::Null, Into::into)
}

/// The groups of a view, one row each: where it stands, what it is and what it holds.
fn groups_frame(summary: &GraphSummary) -> ApiResult<Frame> {
    let g = &summary.groups;
    let col = |name: &str, field_type: FieldType, f: &dyn Fn(&GroupOut) -> Value| {
        column(name, field_type, g.iter().map(f).collect())
    };
    let mut fields = vec![
        col("group", FieldType::String, &|x| x.id.clone().into()),
        col("parent", FieldType::String, &|x| opt(x.parent.clone())),
        col("depth", FieldType::Number, &|x| (x.depth as f64).into()),
        col("kind", FieldType::String, &|x| serde_json::to_value(x.kind).unwrap_or(Value::Null)),
        col("caption", FieldType::String, &|x| x.caption.clone().into()),
        col("property", FieldType::String, &|x| opt(x.key.clone())),
        col("min", FieldType::Number, &|x| opt(x.min)),
        col("max", FieldType::Number, &|x| opt(x.max)),
        col("nodes", FieldType::Number, &|x| (x.nodes as f64).into()),
        col("innerEdges", FieldType::Number, &|x| (x.inner_edges as f64).into()),
    ];
    if g.iter().any(|x| x.matched.is_some()) {
        fields.push(col("matching", FieldType::Number, &|x| opt(x.matched.map(|m| m as f64))));
    }
    table(fields)
}

/// The bundles between the groups of a view, one row each, with their edge types.
fn bundles_frame(summary: &GraphSummary) -> ApiResult<Frame> {
    let b = &summary.bundles;
    let col = |name: &str, field_type: FieldType, f: &dyn Fn(&Bundle) -> Value| {
        column(name, field_type, b.iter().map(f).collect())
    };
    let mut fields = vec![
        col("from", FieldType::String, &|x| x.from.clone().into()),
        col("to", FieldType::String, &|x| x.to.clone().into()),
        col("edges", FieldType::Number, &|x| (x.edges as f64).into()),
        col("types", FieldType::String, &|x| {
            x.types.iter().map(|(t, n)| format!("{t}: {n}")).collect::<Vec<_>>().join("; ").into()
        }),
    ];
    if b.iter().any(|x| x.matched.is_some()) {
        fields.push(col("matching", FieldType::Number, &|x| opt(x.matched.map(|m| m as f64))));
    }
    table(fields)
}

/// A page of one of the four tables of a held result (frame 14).
async fn rows(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<RowsRequest>,
) -> ApiResult<Json<Rows>> {
    let held = owned(&state, &ctx, &id).await?;
    let parts = partitions_for(&state, &ctx, &held, &req.levels).await?;
    let (work, _cancel) = work_for(&state, &ctx.org_id).await?;
    Ok(Json(blocking(held, move |h| crate::graph_hold::rows::rows_with(h, &req, &parts, &work)).await?))
}

#[cfg(test)]
pub(crate) mod lane_tests {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use std::time::Duration;

    use super::*;

    /// The lanes are the server's own: one test that fills a lane at a time (the routes' tests
    /// in `graph_share_tests.rs` too).
    pub(crate) static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn requests_that_go_away_keep_their_turn_until_their_work_ends() {
        let _one = ONE_AT_A_TIME.lock().await;
        let lane = Lane::Visitors;
        let running = Arc::new(AtomicUsize::new(0));
        let most = Arc::new(AtomicUsize::new(0));
        let done = Arc::new(AtomicUsize::new(0));
        // Five rounds of requests, each gone 20 ms after it came, while every work takes 150 ms:
        // a turn freed with its request would let each round start more work beside the last.
        for _ in 0..5 {
            let tasks: Vec<_> = (0..lane.size() * 2)
                .map(|_| {
                    let (running, most, done) = (running.clone(), most.clone(), done.clone());
                    tokio::spawn(blocking_in(lane, move || {
                        let now = running.fetch_add(1, SeqCst) + 1;
                        most.fetch_max(now, SeqCst);
                        std::thread::sleep(Duration::from_millis(150));
                        running.fetch_sub(1, SeqCst);
                        done.fetch_add(1, SeqCst);
                        Ok(())
                    }))
                })
                .collect();
            tokio::time::sleep(Duration::from_millis(20)).await;
            for task in &tasks {
                task.abort();
            }
        }
        // The works that began run to their end, then the lane is free again.
        let started = tokio::time::Instant::now();
        while running.load(SeqCst) > 0 && started.elapsed() < Duration::from_secs(10) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(running.load(SeqCst), 0);
        assert!(done.load(SeqCst) >= 1, "some work began");
        assert!(most.load(SeqCst) <= lane.size(), "at most {} at once, saw {}", lane.size(), most.load(SeqCst));
    }

    #[tokio::test]
    async fn a_visitor_waits_for_a_turn_only_so_long() {
        let _one = ONE_AT_A_TIME.lock().await;
        let lane = Lane::Visitors;
        let all = u32::try_from(lane.size()).unwrap();
        // Every turn taken (as by visitors whose work runs long).
        let taken = lane.turns().clone().acquire_many_owned(all).await.unwrap();
        let refused =
            blocking_within(lane, Duration::from_millis(50), crate::sharing::busy, || Ok(())).await.err().unwrap();
        assert_eq!(refused.status, axum::http::StatusCode::TOO_MANY_REQUESTS);
        drop(taken);
        assert!(blocking_within(lane, Duration::from_millis(50), crate::sharing::busy, || Ok(())).await.is_ok());
    }
}
