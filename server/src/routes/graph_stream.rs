//! Graph queries as a stream (board Graph087, frame 18; decisions D3, D4, D6, D20): the same
//! requests as `POST /query` and a panel's `POST .../query`, answered as NDJSON lines in the
//! response of the normal request. Documented in docs/api/datasources.md, "Streamed graph
//! queries".
//!
//! - `start` names a query (`refId`) once it starts reading, with the id its result is held under
//!   if it is held; `progress` lines follow every `PROGRESS_EVERY` while the counts change (and
//!   every `KEEP_ALIVE` when they do not), with growing label groups once the result is too large
//!   to go to the browser whole.
//! - A graph result of up to `HOLD_FROM_NODES` nodes and `HOLD_FROM_EDGES` edges comes whole, in
//!   `nodes` and `edges` lines; a larger one is held on this server (`graph_hold`) and comes as
//!   `held` and its `summary` by label. Either way `end` closes the query with its counts, schema
//!   and whether it is complete; an error comes as `error` instead. Other shapes come whole in one
//!   `result` line (they do not stream yet). `done` ends the answer.
//! - Closing the request cancels the run: the queries in the data sources end, and what a graph
//!   query read so far is held under the id its `start` line named, marked incomplete (D6), for
//!   free queries without steps. A source's timeout keeps what was read the same way. Errors
//!   discard it. A client that stops reading loses progress lines and, after `SEND_WAIT` on any
//!   other line, the run, as if it had closed the request.
//! - A public link's stream (`Hold::quiet`) says nothing while it reads: its lines come only from
//!   the answer as visitors see it.
//!
//! The rights are the same as for the routes they stream; they are checked before the first line.

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Extension;
use axum::body::{Body, Bytes};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::Response;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{mpsc, watch};

use super::graph_results::{Lane, blocking_in, blocking_within};
use super::support::QueryParams;
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::authz::{Access, OrgCtx};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::graph_hold::share::{Done, Found};
use crate::graph_hold::tap::{RefTap, StreamTap};
use crate::graph_hold::{self, HOLD_FROM_EDGES, HOLD_FROM_NODES, Held, HoldLimits, Origin, Owner, groups};
use crate::routes::query::{self, AllRights, readable_model, wants_refresh};
use crate::shapes::{PanelQueryRequest, QueryOutcome, QueryRequest, QueryResponse, QueryResult};

/// How often a running query reports its counts.
pub const PROGRESS_EVERY: Duration = Duration::from_millis(250);
/// A query whose counts do not change still reports this often, so proxies keep the request open.
#[cfg(not(test))]
const KEEP_ALIVE: Duration = Duration::from_secs(5);
#[cfg(test)]
const KEEP_ALIVE: Duration = Duration::from_millis(400);
const NODES_PER_LINE: usize = 2_000;
const EDGES_PER_LINE: usize = 5_000;
/// Lines waiting for a slow client. Progress lines beyond them are dropped; the others wait at
/// most `SEND_WAIT`, then the run ends as if the client had closed the request.
#[cfg(not(test))]
const QUEUED_LINES: usize = 64;
#[cfg(test)]
const QUEUED_LINES: usize = 4;
#[cfg(not(test))]
const SEND_WAIT: Duration = Duration::from_secs(30);
#[cfg(test)]
const SEND_WAIT: Duration = Duration::from_millis(300);
pub const NDJSON: &str = "application/x-ndjson";

pub fn routes() -> Vec<RouteDef> {
    vec![
        // `datasources:query` per data source (role or grant), as `POST /query`.
        route(Method::POST, "/orgs/{orgId}/query/stream", Access::OrgMember, free).long_running(),
        // `dashboards:read` on the dashboard, as the panel's `POST .../query`.
        route(
            Method::POST,
            "/orgs/{orgId}/dashboards/{dashboardId}/panels/{panelId}/query/stream",
            Access::OrgMember,
            panel,
        )
        .long_running(),
    ]
}

/// `?replaces=<resultId>`: the caller's earlier result of the same view (board frame 17, "Tab
/// geschlossen": running a query again frees the old result). Its memory counts as free for the
/// new read; it is released once the new read holds a result or ends well, and kept when the
/// new read fails or is stopped, since the view still shows it.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StreamParams {
    #[serde(default)]
    pub replaces: Option<String>,
    /// `?share=<token>` on a panel's stream: the page's run of the dashboard (a refresh changes
    /// it). Panels with the same stored queries, values and range share one read and one held
    /// result within it (`graph_hold::share`).
    #[serde(default)]
    pub share: Option<String>,
}

/// Longest share token.
const MAX_SHARE_TOKEN: usize = 100;

/// Where each query's held result comes from, for the checks of every later request.
pub(crate) enum Origins {
    /// Free queries: each `refId`'s data source.
    Free(BTreeMap<String, String>),
    Panel {
        dashboard_id: String,
        panel_id: String,
        /// Each `refId`'s data source, as the run resolved it (variables included).
        sources: Arc<std::sync::Mutex<BTreeMap<String, String>>>,
        /// What it is read for (`graph_hold::request_key`).
        request: String,
    },
    Link {
        key: String,
        /// The panel's stored filters as a held result takes them (`groups::held_part`): what
        /// goes with the groups to visitors keeps to them (D2).
        filters: LinkFilters,
    },
}

/// A public link's panel's stored filters as its held result takes them; the place of a hiding
/// filter it cannot take (`groups::held_part`).
pub(crate) type LinkFilters = Result<Option<crate::dashboards::graph_filters::GraphFilters>, usize>;

/// What goes with a held result's groups to whom it is held for: for a public link's visitors,
/// within the panel's stored filters.
enum Overview {
    Shown {
        summary: Option<groups::GraphSummary>,
        /// What a hiding set leaves of the result (`groups::shown_of`), for the end line.
        shown: Option<groups::Shown>,
        /// Whether its paths and suggested edges go too: not when filters hide part of it.
        extras: bool,
    },
    /// The panel hides by a filter the held result does not take, or the work on its hiding
    /// filters failed: nothing of the result goes out.
    Refused(ApiError),
}

/// The `422 graph.filter_unsupported` of a panel that hides by a filter a held result does not
/// take, with the filter's place in the panel's set.
pub(crate) fn unsupported_filter(at: usize) -> ApiError {
    ApiError::validation(
        "the panel hides nodes by a lifetime or a time read from other values, which a large result does not take",
    )
    .with_field("filters")
    .because("graph.filter_unsupported")
    .param("filter", at)
}

/// The overview of `held` and what goes with it, within `filters` (none for members).
async fn overview_of(state: &AppState, held: &Arc<Held>, filters: Option<&LinkFilters>) -> Overview {
    let set = match filters {
        Some(Err(at)) => return Overview::Refused(unsupported_filter(*at)),
        Some(Ok(set)) => set.clone(),
        None => None,
    };
    let hiding = set.as_ref().is_some_and(|s| s.mode == crate::dashboards::graph_filters::FilterMode::Hide);
    let h = held.clone();
    let work = move || {
        let shown = match &set {
            Some(set) => groups::shown_of(&h, set)?,
            None => None,
        };
        let req = groups::SummaryRequest { filters: set, ..Default::default() };
        Ok((groups::summary(&h, &req), shown))
    };
    // A visitor waits for the visitors' lane only the public wait, as for every other answer.
    let worked = if matches!(held.owner, Owner::Link { .. }) {
        blocking_within(Lane::Visitors, state.sharing.public_wait(), crate::sharing::busy, work).await
    } else {
        blocking_in(Lane::Members, work).await
    };
    overview_from(worked, hiding)
}

/// The overview from the work on it. When that work fails and the panel hides part of the
/// result, nothing of the result goes out: what the hiding set leaves is not known, so the raw
/// counts and schema would show what it hides (D2). The failure goes out instead.
fn overview_from(
    worked: crate::error::ApiResult<(crate::error::ApiResult<groups::GraphSummary>, Option<groups::Shown>)>,
    hiding: bool,
) -> Overview {
    match worked {
        Ok((summary, shown)) => {
            let summary = summary.map_err(|e| tracing::warn!("the summary of a held graph result: {}", e.message)).ok();
            Overview::Shown { summary, extras: shown.is_none(), shown }
        }
        Err(e) if hiding => Overview::Refused(e),
        Err(e) => {
            tracing::warn!("the overview of a held graph result: {}", e.message);
            Overview::Shown { summary: None, shown: None, extras: false }
        }
    }
}

/// The notices of a result whose panel hides part of it, as its visitors get them: only that
/// the read ended early, without params; others may name or count what is hidden.
pub(crate) fn notices_within_hiding(notices: Vec<crate::shapes::Notice>) -> Vec<crate::shapes::Notice> {
    notices
        .into_iter()
        .filter(|n| n.code == "graph.incomplete")
        .map(|n| crate::shapes::Notice { params: None, ..n })
        .collect()
}

/// Puts what a hiding set leaves of a result in its `end` line; a refused one, or one whose work
/// failed, leaves nothing.
fn end_within(end: &mut Value, shown: Option<&groups::Shown>, refused: bool) {
    if refused {
        end["nodes"] = 0.into();
        end["edges"] = 0.into();
        end["schema"] = serde_json::to_value(crate::shapes::GraphSchema::default()).unwrap_or(Value::Null);
    } else if let Some(shown) = shown {
        end["nodes"] = shown.nodes.into();
        end["edges"] = shown.edges.into();
        end["schema"] = serde_json::to_value(&shown.schema).unwrap_or(Value::Null);
    }
}

impl Origins {
    /// The data source the query `ref_id` read, where community levels may run in its library;
    /// none for a public link (its levels run on the server).
    fn source(&self, ref_id: &str) -> Option<String> {
        use crate::locks::MutexExt;
        match self {
            Origins::Free(sources) => sources.get(ref_id).cloned(),
            Origins::Panel { sources, .. } => sources.lock_or_recover().get(ref_id).cloned(),
            Origins::Link { .. } => None,
        }
    }

    /// A public link's panel's stored filters.
    fn link_filters(&self) -> Option<&LinkFilters> {
        match self {
            Origins::Link { filters, .. } => Some(filters),
            _ => None,
        }
    }

    /// What a panel's run is read for.
    fn request(&self) -> Option<String> {
        match self {
            Origins::Panel { request, .. } => Some(request.clone()),
            _ => None,
        }
    }

    fn of(&self, ref_id: &str) -> Origin {
        match self {
            Origins::Free(sources) => Origin::Free {
                sources: match sources.get(ref_id) {
                    Some(id) => vec![id.clone()],
                    // Every source of the request, so no right is skipped.
                    None => sources.values().cloned().collect(),
                },
            },
            Origins::Panel { dashboard_id, panel_id, .. } => {
                Origin::Panel { dashboard_id: dashboard_id.clone(), panel_id: panel_id.clone() }
            }
            Origins::Link { key, .. } => Origin::Link { key: key.clone() },
        }
    }
}

/// Who a streamed run holds its large results for, and how.
pub(crate) struct Hold {
    pub owner: Owner,
    pub origins: Origins,
    pub limits: HoldLimits,
    /// Whether what was read before a cancel or a timeout is kept: only for free queries without
    /// steps. A panel's steps and a public link's trimming run on complete answers only.
    pub keep_partial: bool,
    /// Whether the run says nothing while it reads (public links, D18): no `start`, `progress` or
    /// partial `summary` from the raw reads, which may belong to queries visitors do not see;
    /// only a neutral keep-alive. Every other line comes from the trimmed answer.
    pub quiet: bool,
    /// The key of a read other panels may share (`graph_hold::share`).
    pub share: Option<String>,
    /// The owner's earlier result this run stands in for (`?replaces=`), checked to be theirs.
    pub replaces: Option<String>,
}

/// The run behind a stream: it answers like the route it streams.
pub(crate) type Job = Pin<Box<dyn Future<Output = ApiResult<QueryResponse>> + Send>>;

/// The result `replaces` names when `owner` holds it; any other id is left alone.
pub(crate) fn replaced(state: &AppState, owner: &Owner, replaces: Option<&str>) -> Option<String> {
    let id = replaces?;
    state.graph_results.get(id, state.clock.monotonic_ms(), |o| o == owner).ok().map(|_| id.to_string())
}

/// Refuses a new read while the server's memory for held results is full (frame 20); what the
/// read replaces counts as free.
pub(crate) fn check_room(state: &AppState, limits: &HoldLimits, replaces: Option<&str>) -> ApiResult<()> {
    if state.graph_results.has_room_replacing(limits, state.clock.monotonic_ms(), replaces) {
        Ok(())
    } else {
        Err(graph_hold::busy())
    }
}

async fn free(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(params): QueryParams<StreamParams>,
    headers: HeaderMap,
    JsonBody(req): JsonBody<QueryRequest>,
) -> ApiResult<Response> {
    query::check_free(&state, &req).await?;
    let limits = HoldLimits::load(&state, &ctx.org_id).await?;
    let owner = Owner::Person { org_id: ctx.org_id.clone(), user_id: ctx.user.id.clone() };
    let replaces = replaced(&state, &owner, params.replaces.as_deref());
    check_room(&state, &limits, replaces.as_deref())?;
    let refresh = wants_refresh(&headers, req.refresh);
    let sources = req.queries.iter().map(|i| (i.ref_id.clone(), i.datasource_id.clone())).collect();
    // A query with steps is answered only after its steps ran over the complete graph.
    let keep_partial = req.queries.iter().all(|i| i.steps.is_empty());
    let job: Job = {
        let state = state.clone();
        Box::pin(async move { query::run_free(&state, &ctx, refresh, req).await })
    };
    let hold =
        Hold { owner, origins: Origins::Free(sources), limits, keep_partial, quiet: false, share: None, replaces };
    Ok(respond(state, hold, job))
}

async fn panel(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, dashboard_id, panel_id)): Path<(String, String, String)>,
    QueryParams(params): QueryParams<StreamParams>,
    headers: HeaderMap,
    JsonBody(mut req): JsonBody<PanelQueryRequest>,
) -> ApiResult<Response> {
    let model = readable_model(&state, &ctx, &dashboard_id).await?;
    let stored = model.panels.iter().find(|p| p.id == panel_id).cloned().ok_or_else(ApiError::not_found)?;
    // A library panel's queries are its own; the dashboard showing it authorizes them.
    let linked = crate::dashboards::linked_content(&state.db, &ctx.org_id, &stored).await?;
    let shown = linked.unwrap_or(stored);
    // What decides the answer, for panels that share a read: the person, the dashboard as
    // stored, the panel's queries and query options, and the request (a refresh reads the same).
    let share =
        params.share.as_deref().filter(|t| !t.is_empty() && t.chars().count() <= MAX_SHARE_TOKEN).map(|token| {
            let request = PanelQueryRequest { refresh: None, ..req.clone() };
            let content = (
                &shown.targets,
                &shown.transformations,
                &shown.time_from,
                &shown.time_shift,
                &shown.max_data_points,
                &shown.min_interval,
                &shown.cache_timeout,
                &shown.library_panel_id,
                &shown.analysis_id,
                &shown.template_inputs,
                &shown.template_parameters,
            );
            graph_hold::share::key(&(&ctx.org_id, &ctx.user.id, &dashboard_id, token, &model, content, request))
        });
    req.refresh = Some(wants_refresh(&headers, req.refresh));
    let limits = HoldLimits::load(&state, &ctx.org_id).await?;
    let owner = Owner::Person { org_id: ctx.org_id.clone(), user_id: ctx.user.id.clone() };
    let replaces = replaced(&state, &owner, params.replaces.as_deref());
    let found = share.as_deref().and_then(|key| state.graph_results.shares.find(key));
    // A panel answered from another panel's read counts as a run of its own, with the counts it
    // shows, so a dashboard's usage does not depend on which panel led.
    let usage =
        PanelUsage { org_id: ctx.org_id.clone(), dashboard_id: dashboard_id.clone(), panel_id: panel_id.clone() };
    if let (Some(Found::Held(ids)), Some(key)) = (&found, &share) {
        match shared_results(&state, &owner, ids) {
            Some(helds) => {
                for h in &helds {
                    h.add_view(&panel_id);
                }
                release_shown(&state, replaces.as_deref(), ids);
                usage.record(&state, &helds, 0).await;
                return Ok(replay_all(&state, helds).await);
            }
            None => state.graph_results.shares.forget(key),
        }
    }
    let sources: Arc<std::sync::Mutex<BTreeMap<String, String>>> = Arc::default();
    let request = crate::graph_hold::request_key(
        &shown,
        &req.time_range,
        &crate::sharing::current_variables(&model, &req.variables),
    );
    let origins = Origins::Panel {
        dashboard_id: dashboard_id.clone(),
        panel_id: panel_id.clone(),
        sources: sources.clone(),
        request,
    };
    let viewer = panel_id.clone();
    let job: Job = {
        let state = state.clone();
        Box::pin(async move {
            use crate::locks::MutexExt;
            let started = Instant::now();
            let ran = query::run_stored_panel_sourced(&state, &ctx, &model, &shown, req, AllRights::Reader).await;
            if let Ok((_, ran_sources)) = &ran {
                *sources.lock_or_recover() = ran_sources.clone();
            }
            if let Ok((response, _)) = &ran {
                let ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
                let run = crate::usage::PanelRun::of(response, ms);
                crate::usage::record_panel(&state, &ctx.org_id, &dashboard_id, &panel_id, run).await;
            }
            query::for_reader(&state, &ctx, &model, ran).await
        })
    };
    // The panel's steps and its trimming for readers run on complete answers only (M4).
    let hold = Hold { owner, origins, limits, keep_partial: false, quiet: false, share, replaces };
    if let Some(Found::Reading { tap, done }) = found {
        return Ok(follow(state, hold, job, tap, done, viewer, usage));
    }
    check_room(&state, &limits, hold.replaces.as_deref())?;
    Ok(respond(state, hold, job))
}

/// Releases the result a panel's run replaces once the panel shows another panel's shared
/// results instead, unless it is one of them.
fn release_shown(state: &AppState, replaces: Option<&str>, shown: &[String]) {
    if let Some(id) = replaces.filter(|id| !shown.iter().any(|s| s == id)) {
        state.graph_results.remove(id);
    }
}

/// The panel a shared read answers, for its usage.
struct PanelUsage {
    org_id: String,
    dashboard_id: String,
    panel_id: String,
}

impl PanelUsage {
    /// Records a run of the panel answered from shared held results: their nodes and edges, as
    /// a run that read them would count them; `ms` is how long the panel waited for them.
    async fn record(&self, state: &AppState, helds: &[Arc<Held>], ms: i64) {
        let count = helds.iter().map(|h| h.graph.nodes.len() + h.graph.edges.len()).sum::<usize>();
        let run = crate::usage::PanelRun {
            duration_ms: ms,
            rows: i64::try_from(count).unwrap_or(i64::MAX),
            error: false,
            cache: crate::usage::Cache::NotUsed,
        };
        crate::usage::record_panel(state, &self.org_id, &self.dashboard_id, &self.panel_id, run).await;
    }
}

/// The held results `ids` when all are still there for `owner`.
fn shared_results(state: &AppState, owner: &Owner, ids: &[String]) -> Option<Vec<Arc<Held>>> {
    let now = state.clock.monotonic_ms();
    ids.iter().map(|id| state.graph_results.get(id, now, |o| o == owner).ok()).collect()
}

/// A panel that asks while another panel's same read is under way: it shows that read's counts
/// and then answers with its held results. When the read ends with nothing to share (an error,
/// a small answer, a cancel), it reads for itself.
fn follow(
    state: AppState,
    hold: Hold,
    job: Job,
    tap: Arc<StreamTap>,
    mut done: watch::Receiver<Done>,
    panel_id: String,
    usage: PanelUsage,
) -> Response {
    let (tx, rx) = mpsc::channel::<Bytes>(QUEUED_LINES);
    tokio::spawn(crate::audit::carry(async move {
        let started = Instant::now();
        let mut tick = tokio::time::interval(PROGRESS_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut seen: HashMap<String, (usize, usize)> = HashMap::new();
        let ended = loop {
            let now = done.borrow().clone();
            if now != Done::Reading {
                break now;
            }
            tokio::select! {
                () = tx.closed() => return,
                changed = done.changed() => {
                    if changed.is_err() {
                        break Done::Nothing;
                    }
                }
                _ = tick.tick() => {
                    for (ref_id, rt) in tap.refs() {
                        let counts = rt.counts();
                        if seen.get(&ref_id) == Some(&counts) {
                            continue;
                        }
                        seen.insert(ref_id.clone(), counts);
                        let ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                        let progress = json!({
                            "type": "progress", "refId": ref_id, "nodes": counts.0, "edges": counts.1, "ms": ms,
                        });
                        if let Err(mpsc::error::TrySendError::Closed(_)) = tx.try_send(line(&progress)) {
                            return;
                        }
                    }
                }
            }
        };
        if let Done::Held(ids) = ended
            && let Some(helds) = shared_results(&state, &hold.owner, &ids)
        {
            for h in &helds {
                h.add_view(&panel_id);
            }
            release_shown(&state, hold.replaces.as_deref(), &ids);
            let ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
            usage.record(&state, &helds, ms).await;
            for l in replay_lines(&state, helds, None).await {
                if tx.send(l).await.is_err() {
                    return;
                }
            }
            let _ = tx.send(line(&json!({ "type": "done" }))).await;
            return;
        }
        if let Err(e) = check_room(&state, &hold.limits, hold.replaces.as_deref()) {
            let error = crate::datasources::api_error_body(e);
            let _ = tx.send(line(&json!({ "type": "error", "error": error }))).await;
            return;
        }
        drive(state, hold, job, tx).await;
    }));
    body_of(rx)
}

/// One NDJSON line.
pub(crate) fn line(value: &impl Serialize) -> Bytes {
    let mut out = serde_json::to_vec(value).unwrap_or_else(|_| b"{\"type\":\"error\"}".to_vec());
    out.push(b'\n');
    Bytes::from(out)
}

/// The streamed answer of `job`.
pub(crate) fn respond(state: AppState, hold: Hold, job: Job) -> Response {
    let (tx, rx) = mpsc::channel::<Bytes>(QUEUED_LINES);
    tokio::spawn(crate::audit::carry(drive(state, hold, job, tx)));
    body_of(rx)
}

/// A response that hands over the lines put into `rx`.
pub(crate) fn body_of(rx: mpsc::Receiver<Bytes>) -> Response {
    let lines = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|b| (Ok::<_, std::convert::Infallible>(b), rx))
    });
    ndjson(Body::from_stream(lines))
}

/// An NDJSON answer with headers that keep proxies from holding it back or caching it.
pub(crate) fn ndjson(body: Body) -> Response {
    let mut response = Response::new(body);
    *response.status_mut() = StatusCode::OK;
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(NDJSON));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::HeaderName::from_static("x-accel-buffering"), HeaderValue::from_static("no"));
    response
}

/// What the client was told about one query.
struct Announced {
    result_id: String,
    counts: (usize, usize),
    at: Instant,
}

struct Driver {
    state: AppState,
    hold: Hold,
    tx: mpsc::Sender<Bytes>,
    started: Instant,
    announced: HashMap<String, Announced>,
    /// Since the last keep-alive of a quiet run.
    alive: Instant,
    /// The client closed the request or stopped reading for `SEND_WAIT`.
    gone: bool,
    /// The results held for this run, in the order of its answers.
    held: Vec<String>,
}

impl Driver {
    fn ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// Sends a line, waiting at most `SEND_WAIT` for a client that does not read; false once the
    /// client is gone or stopped reading, which ends the run.
    async fn send(&mut self, value: &impl Serialize) -> bool {
        if self.gone {
            return false;
        }
        let sent = matches!(tokio::time::timeout(SEND_WAIT, self.tx.send(line(value))).await, Ok(Ok(())));
        self.gone = !sent;
        sent
    }

    /// Sends a line that may be left out (progress, a partial summary, a keep-alive): dropped
    /// when the client's queue is full, so a slow client never holds up the run.
    fn offer(&mut self, value: &impl Serialize) {
        if let Err(mpsc::error::TrySendError::Closed(_)) = self.tx.try_send(line(value)) {
            self.gone = true;
        }
    }

    /// The id a query's result would be held under; its `start` line on first sight.
    async fn announce(&mut self, ref_id: &str, reading: bool) -> String {
        if let Some(a) = self.announced.get(ref_id) {
            return a.result_id.clone();
        }
        let result_id = self.state.graph_results.new_id();
        let limits = self.hold.limits;
        let start = json!({
            "type": "start",
            "refId": ref_id,
            "resultId": result_id,
            "limits": { "nodes": limits.max_nodes, "edges": limits.max_edges },
        });
        if reading {
            self.offer(&start);
        } else {
            self.send(&start).await;
        }
        self.announced
            .insert(ref_id.to_string(), Announced { result_id: result_id.clone(), counts: (0, 0), at: Instant::now() });
        result_id
    }

    /// Progress lines for the queries that are reading; a quiet run only says it is alive.
    async fn progress(&mut self, tap: &StreamTap) {
        if self.hold.quiet {
            if self.alive.elapsed() >= KEEP_ALIVE {
                self.alive = Instant::now();
                self.offer(&json!({ "type": "progress" }));
            }
            return;
        }
        for (ref_id, rt) in tap.refs() {
            self.announce(&ref_id, true).await;
            let counts = rt.counts();
            let Some(a) = self.announced.get_mut(&ref_id) else { continue };
            if counts == a.counts && a.at.elapsed() < KEEP_ALIVE {
                continue;
            }
            a.counts = counts;
            a.at = Instant::now();
            let ms = self.ms();
            self.offer(&json!({ "type": "progress", "refId": ref_id, "nodes": counts.0, "edges": counts.1, "ms": ms }));
            if counts.0 > HOLD_FROM_NODES || counts.1 > HOLD_FROM_EDGES {
                let summary = groups::reading_summary(&rt.labels());
                self.offer(&summary_line(&ref_id, true, &summary));
            }
        }
    }

    /// Holds what a query read. A complete answer the client receives replaces the result the
    /// run stands in for; what a closed request read (`complete` false) is kept beside it, since
    /// the view still shows that one: it goes only when the client says so.
    fn hold_graph(
        &self,
        ref_id: &str,
        id: String,
        graph: crate::shapes::GraphSet,
        complete: bool,
    ) -> ApiResult<Arc<Held>> {
        let origin = self.hold.origins.of(ref_id);
        let held = Held::new(id, ref_id.to_string(), self.hold.owner.clone(), origin, graph, complete, self.ms())
            .with_source(self.hold.origins.source(ref_id))
            .with_request(self.hold.origins.request());
        let (now, read_at) = (self.state.clock.monotonic_ms(), self.state.clock.now_ms());
        let replaces = self.hold.replaces.as_deref();
        let results = &self.state.graph_results;
        if self.gone {
            results.insert_sparing(held, &self.hold.limits, now, read_at, replaces)
        } else {
            results.insert_replacing(held, &self.hold.limits, now, read_at, replaces)
        }
    }

    /// The lines of one query's answer.
    async fn emit(&mut self, ref_id: &str, outcome: QueryOutcome, rt: Option<Arc<RefTap>>) {
        let result_id = self.announce(ref_id, false).await;
        // The query ended: what its builders drew while reading goes back, so holding the answer
        // takes its bytes once and not twice.
        if let Some(rt) = &rt {
            rt.clear_read();
        }
        // A source whose time ran out keeps what it read (D6).
        let outcome = match outcome {
            QueryOutcome::Err { error } if error.code == "query_timeout" && self.hold.keep_partial => {
                match rt.and_then(|r| r.take_salvage()) {
                    Some(graph) => QueryOutcome::Ok {
                        result: QueryResult::Graph { graph },
                        steps: None,
                        cache: None,
                        elapsed_ms: Some(self.ms()),
                    },
                    None => QueryOutcome::Err { error },
                }
            }
            other => other,
        };
        let (mut graph, steps, cache, elapsed_ms) = match outcome {
            QueryOutcome::Err { error } => {
                self.send(&json!({ "type": "error", "refId": ref_id, "error": error })).await;
                return;
            }
            QueryOutcome::Ok { result: QueryResult::Graph { graph }, steps, cache, elapsed_ms } => {
                (graph, steps, cache, elapsed_ms)
            }
            other => {
                self.send(&json!({ "type": "result", "refId": ref_id, "outcome": other })).await;
                return;
            }
        };
        let notices = graph.notices.clone().unwrap_or_default();
        let complete = !notices.iter().any(|n| n.code == "graph.incomplete");
        let mut end = json!({
            "type": "end",
            "refId": ref_id,
            "nodes": graph.nodes.len(),
            "edges": graph.edges.len(),
            "ms": self.ms(),
            "complete": complete,
            "schema": graph.schema,
        });
        let put = |end: &mut Value, key: &str, value: Option<Value>| {
            if let Some(v) = value {
                end[key] = v;
            }
        };
        put(&mut end, "truncated", graph.truncated.as_ref().and_then(|t| serde_json::to_value(t).ok()));
        put(&mut end, "steps", steps.as_ref().and_then(|s| serde_json::to_value(s).ok()));
        put(&mut end, "cache", cache.as_ref().and_then(|c| serde_json::to_value(c).ok()));
        put(&mut end, "elapsedMs", elapsed_ms.map(Value::from));
        if graph.nodes.len() <= HOLD_FROM_NODES && graph.edges.len() <= HOLD_FROM_EDGES {
            for chunk in graph.nodes.chunks(NODES_PER_LINE) {
                self.send(&json!({ "type": "nodes", "refId": ref_id, "items": chunk })).await;
            }
            for chunk in graph.edges.chunks(EDGES_PER_LINE) {
                self.send(&json!({ "type": "edges", "refId": ref_id, "items": chunk })).await;
            }
            if let Some(paths) = graph.paths.take() {
                self.send(&json!({ "type": "paths", "refId": ref_id, "items": paths })).await;
            }
            if let Some(suggested) = graph.suggested.take() {
                self.send(&json!({ "type": "suggested", "refId": ref_id, "items": suggested })).await;
            }
            self.notices(ref_id, &notices).await;
            end["held"] = Value::Bool(false);
            self.send(&end).await;
            return;
        }
        // A client gone before it learnt the id never asks for it; only a free read without steps
        // (`keep_partial`) is kept, since the client asks for what a closed read kept. A panel's
        // read and a free read with steps hold nothing then.
        if self.gone && !self.hold.keep_partial {
            return;
        }
        let held = match self.hold_graph(ref_id, result_id, graph, complete) {
            Ok(held) => held,
            Err(e) => {
                let error = crate::datasources::api_error_body(e);
                self.send(&json!({ "type": "error", "refId": ref_id, "error": error })).await;
                return;
            }
        };
        self.held.push(held.id.clone());
        let expires = held.expires_in_ms(self.state.clock.monotonic_ms()) / 1000;
        self.send(&json!({ "type": "held", "refId": ref_id, "resultId": held.id, "expiresInS": expires })).await;
        let notices = match overview_of(&self.state, &held, self.hold.origins.link_filters()).await {
            Overview::Refused(e) => {
                let error = crate::datasources::api_error_body(e);
                self.send(&json!({ "type": "error", "refId": ref_id, "error": error })).await;
                end_within(&mut end, None, true);
                Vec::new()
            }
            Overview::Shown { summary, shown, extras } => {
                if extras {
                    self.extras(ref_id, &held).await;
                }
                if let Some(summary) = summary {
                    self.send(&summary_line(ref_id, false, &summary)).await;
                }
                end_within(&mut end, shown.as_ref(), false);
                if shown.is_some() { notices_within_hiding(notices) } else { notices }
            }
        };
        self.notices(ref_id, &notices).await;
        end["held"] = Value::Bool(true);
        end["resultId"] = Value::String(held.id.clone());
        self.send(&end).await;
    }

    /// The paths and suggested edges of a held result: they come with it, as for a small one.
    async fn extras(&mut self, ref_id: &str, held: &Held) {
        for line in extra_lines(ref_id, held) {
            self.send(&line).await;
        }
    }

    async fn notices(&mut self, ref_id: &str, notices: &[crate::shapes::Notice]) {
        for notice in notices {
            let mut v = serde_json::to_value(notice).unwrap_or(Value::Null);
            if let Some(o) = v.as_object_mut() {
                o.insert("type".into(), "notice".into());
                o.insert("refId".into(), ref_id.into());
            }
            self.send(&v).await;
        }
    }
}

/// The `paths` and `suggested` lines of a held result.
fn extra_lines(ref_id: &str, held: &Held) -> Vec<Value> {
    let mut lines = Vec::new();
    if let Some(paths) = &held.graph.paths {
        lines.push(json!({ "type": "paths", "refId": ref_id, "items": paths }));
    }
    if let Some(suggested) = &held.graph.suggested {
        lines.push(json!({ "type": "suggested", "refId": ref_id, "items": suggested }));
    }
    lines
}

/// A `summary` line: the groups of a query's result, `partial` while it is still being read.
pub(crate) fn summary_line(ref_id: &str, partial: bool, summary: &groups::GraphSummary) -> Value {
    let mut v = serde_json::to_value(summary).unwrap_or(Value::Null);
    if let Some(o) = v.as_object_mut() {
        o.insert("type".into(), "summary".into());
        o.insert("refId".into(), ref_id.into());
        o.insert("partial".into(), partial.into());
    }
    v
}

/// The answer for a result a public link's panel already holds (D18): its lines without a read.
/// Its overview and what goes with it keep to the panel's stored `filters`, as when it was read.
pub(crate) async fn replay(state: &AppState, held: Arc<Held>, filters: &LinkFilters) -> Response {
    done_response(replay_lines(state, vec![held], Some(filters)).await)
}

/// The answer of a person's held results without a read (`share`): each one's lines, then `done`.
async fn replay_all(state: &AppState, helds: Vec<Arc<Held>>) -> Response {
    done_response(replay_lines(state, helds, None).await)
}

/// `lines`, then `done`, as one answer.
fn done_response(mut lines: Vec<Bytes>) -> Response {
    lines.push(line(&json!({ "type": "done" })));
    let stream = futures_util::stream::iter(lines.into_iter().map(Ok::<_, std::convert::Infallible>));
    ndjson(Body::from_stream(stream))
}

/// The lines of held results as their read sent them, without `done`; within a public link's
/// panel's stored `filters` (none for members).
async fn replay_lines(state: &AppState, helds: Vec<Arc<Held>>, filters: Option<&LinkFilters>) -> Vec<Bytes> {
    let mut lines = Vec::new();
    for held in helds {
        let ref_id = held.ref_id.clone();
        let expires = held.expires_in_ms(state.clock.monotonic_ms()) / 1000;
        lines.push(line(&json!({ "type": "start", "refId": ref_id, "resultId": held.id })));
        lines.push(line(&json!({ "type": "held", "refId": ref_id, "resultId": held.id, "expiresInS": expires })));
        let overview = overview_of(state, &held, filters).await;
        let mut end = json!({
            "type": "end",
            "refId": ref_id,
            "nodes": held.graph.nodes.len(),
            "edges": held.graph.edges.len(),
            "ms": held.read_ms,
            "complete": held.complete,
            "schema": held.graph.schema,
            "held": true,
            "resultId": held.id,
        });
        if let Some(t) = held.graph.truncated.as_ref().and_then(|t| serde_json::to_value(t).ok()) {
            end["truncated"] = t;
        }
        match overview {
            Overview::Refused(e) => {
                let error = crate::datasources::api_error_body(e);
                lines.push(line(&json!({ "type": "error", "refId": ref_id, "error": error })));
                end_within(&mut end, None, true);
            }
            Overview::Shown { summary, shown, extras } => {
                if extras {
                    lines.extend(extra_lines(&ref_id, &held).iter().map(line));
                }
                if let Some(summary) = summary {
                    lines.push(line(&summary_line(&ref_id, false, &summary)));
                }
                end_within(&mut end, shown.as_ref(), false);
            }
        }
        lines.push(line(&end));
    }
    lines
}

async fn drive(state: AppState, hold: Hold, job: Job, tx: mpsc::Sender<Bytes>) {
    // A run that replaces a held result may read into that result's memory (its room was counted
    // so in `check_room`), until the result is released.
    let loan = hold.replaces.as_deref().and_then(|id| state.graph_results.lend(id));
    let tap = StreamTap::lent(hold.limits.caps(), loan);
    // Other panels with the same read follow this one (`graph_hold::share`); a run that ends
    // early drops the leader, which tells them to read for themselves.
    let leader = hold.share.clone().map(|key| state.graph_results.shares.begin(key, tap.clone()));
    let mut driver = Driver {
        state,
        hold,
        tx: tx.clone(),
        started: Instant::now(),
        announced: HashMap::new(),
        alive: Instant::now(),
        gone: false,
        held: Vec::new(),
    };
    let mut job = Box::pin(crate::graph_hold::tap::run(tap.clone(), job));
    let mut tick = tokio::time::interval(PROGRESS_EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let out = loop {
        tokio::select! {
            out = &mut job => break Some(out),
            () = tx.closed() => break None,
            _ = tick.tick() => {
                driver.progress(&tap).await;
                if driver.gone {
                    break None;
                }
            }
        }
    };
    let Some(out) = out else {
        // The client closed the request: the queries end in their sources, and their builders
        // hand over what they read. It is held under the id the client was told (D6).
        drop(job);
        driver.gone = true;
        if driver.hold.keep_partial {
            for (ref_id, rt) in tap.refs() {
                rt.clear_read();
                let (Some(graph), Some(a)) = (rt.take_salvage(), driver.announced.get(&ref_id)) else { continue };
                if let Err(e) = driver.hold_graph(&ref_id, a.result_id.clone(), graph, false) {
                    tracing::debug!("keeping a cancelled graph result: {}", e.message);
                }
            }
        }
        return;
    };
    match out {
        Ok(response) => {
            let taps: HashMap<String, Arc<RefTap>> = tap.refs().into_iter().collect();
            let answers = response.results.len();
            for (ref_id, outcome) in response.results {
                if driver.gone {
                    // The client stopped reading: nothing more is sent or held.
                    return;
                }
                let rt = taps.get(&ref_id).cloned();
                driver.emit(&ref_id, outcome, rt).await;
            }
            // Shared only when every answer is held: the others would need what went whole.
            if let Some(leader) = leader {
                let all_held = answers > 0 && driver.held.len() == answers;
                leader.finish(all_held.then(|| driver.held.clone()));
            }
            // The new answer is the view's now: what it replaces goes, held or not.
            if let (false, Some(id)) = (driver.gone, &driver.hold.replaces) {
                driver.state.graph_results.remove(id);
            }
        }
        Err(e) => {
            let error = crate::datasources::api_error_body(e);
            driver.send(&json!({ "type": "error", "error": error })).await;
        }
    }
    driver.send(&json!({ "type": "done" })).await;
}

#[cfg(test)]
mod overview_tests {
    use super::*;

    fn notice(code: &str) -> crate::shapes::Notice {
        crate::shapes::Notice {
            severity: crate::shapes::NoticeSeverity::Warning,
            code: code.into(),
            params: Some(BTreeMap::from([("label".to_string(), "Kunde".to_string())])),
            text: code.into(),
        }
    }

    #[test]
    fn failed_work_on_a_hiding_set_refuses_and_on_others_shows_nothing_extra() {
        let failed = || Err(crate::sharing::busy());
        match overview_from(failed(), true) {
            Overview::Refused(e) => assert_eq!(e.reason.map(|r| r.code).as_deref(), Some("sharing.busy")),
            Overview::Shown { .. } => panic!("a failed hiding set must refuse"),
        }
        assert!(matches!(
            overview_from(failed(), false),
            Overview::Shown { summary: None, shown: None, extras: false }
        ));
        // Refused: nothing of the result in the end line.
        let mut end = json!({ "nodes": 6_000, "edges": 50, "schema": { "labels": ["Kunde"], "edgeTypes": ["KAUFT"] } });
        end_within(&mut end, None, true);
        assert_eq!((end["nodes"].as_u64(), end["edges"].as_u64()), (Some(0), Some(0)));
        assert_eq!(end["schema"]["labels"], json!([]));
    }

    #[test]
    fn a_hiding_set_keeps_only_that_the_read_ended_early() {
        let kept = notices_within_hiding(vec![notice("graph.columns_omitted"), notice("graph.incomplete")]);
        assert_eq!(
            kept.iter().map(|n| (n.code.as_str(), n.params.is_none())).collect::<Vec<_>>(),
            [("graph.incomplete", true)]
        );
    }
}
