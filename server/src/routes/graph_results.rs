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
            Ok(model) => model.panels.iter().any(|p| p.id == *panel_id),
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

/// Runs `work` off the request threads in a turn of `lane`.
pub(crate) async fn blocking_in<T: Send + 'static>(
    lane: Lane,
    work: impl FnOnce() -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    fn cpus() -> usize {
        std::thread::available_parallelism().map_or(2, std::num::NonZeroUsize::get)
    }
    static MEMBERS: std::sync::LazyLock<tokio::sync::Semaphore> =
        std::sync::LazyLock::new(|| tokio::sync::Semaphore::new(cpus().clamp(2, 8)));
    static VISITORS: std::sync::LazyLock<tokio::sync::Semaphore> =
        std::sync::LazyLock::new(|| tokio::sync::Semaphore::new((cpus() / 2).clamp(1, 4)));
    let turns = match lane {
        Lane::Members => &*MEMBERS,
        Lane::Visitors => &*VISITORS,
    };
    let _turn = turns.acquire().await.map_err(|e| ApiError::internal("graph results", e))?;
    tokio::task::spawn_blocking(work).await.map_err(|e| ApiError::internal("graph results", e))?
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
