//! A held graph result (board Graph087, frames 17 to 19; `graph_hold`): its state, its groups,
//! opening a group or pulling out nodes, and search over the whole result. Documented in
//! docs/api/datasources.md, "Held graph results".
//!
//! Nothing here asks a data source. A held result belongs to the person who read it in their
//! organization: someone else's id answers like an unknown one. Every request checks again the
//! right that let it be read (`owned`); without it the result is released. Search texts and
//! values appear in no log.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Serialize;
use serde_json::json;

use super::graph_stream::{line, ndjson};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::authz::{Access, DatasourceAccess, OrgCtx, Permission};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::graph_hold::groups::{self, GraphSummary, OpenRequest, SearchAnswer, SearchRequest, SummaryRequest};
use crate::graph_hold::rows::{Rows, RowsRequest};
use crate::graph_hold::{Gone, Held, Origin, Owner};
use crate::routes::query::readable_model;
use crate::shapes::{GraphSchema, Notice, Truncated};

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
    ]
}

/// The state of a held result.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResultStatus {
    pub id: String,
    pub nodes: usize,
    pub edges: usize,
    /// Its memory on the server, in bytes.
    pub bytes: usize,
    pub complete: bool,
    pub read_at: i64,
    pub read_ms: u64,
    pub expires_in_s: i64,
    pub schema: GraphSchema,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated: Option<Truncated>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notices: Option<Vec<Notice>>,
}

pub(crate) fn status_of(state: &AppState, held: &Held) -> ResultStatus {
    ResultStatus {
        id: held.id.clone(),
        nodes: held.graph.nodes.len(),
        edges: held.graph.edges.len(),
        bytes: held.bytes,
        complete: held.complete,
        read_at: held.read_at_ms,
        read_ms: held.read_ms,
        expires_in_s: held.expires_in_ms(state.clock.monotonic_ms()) / 1000,
        schema: held.graph.schema.clone(),
        truncated: held.graph.truncated.clone(),
        notices: held.graph.notices.clone(),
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
pub(crate) fn opened_body(held: &Held, req: &OpenRequest) -> ApiResult<Vec<axum::body::Bytes>> {
    let opened = groups::open(held, req)?;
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
    Ok(Json(status_of(&state, &held)))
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
    Ok(Json(blocking(held, move |h| groups::summary(h, &req)).await?))
}

async fn open(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<OpenRequest>,
) -> ApiResult<Response> {
    let held = owned(&state, &ctx, &id).await?;
    let lines = blocking(held, move |h| opened_body(h, &req)).await?;
    Ok(lines_response(lines).into_response())
}

async fn search(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<SearchRequest>,
) -> ApiResult<Json<SearchAnswer>> {
    let held = owned(&state, &ctx, &id).await?;
    Ok(Json(blocking(held, move |h| groups::search(h, &req)).await?))
}

/// A page of one of the four tables of a held result (frame 14).
async fn rows(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(req): JsonBody<RowsRequest>,
) -> ApiResult<Json<Rows>> {
    let held = owned(&state, &ctx, &id).await?;
    Ok(Json(blocking(held, move |h| crate::graph_hold::rows::rows(h, &req)).await?))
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
