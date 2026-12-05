//! Public links and public snapshots of explorations (board Graph084, frames 14 and 15;
//! docs/api/explorations.md, "Public links and public snapshots"): the rules of the dashboards'
//! (docs/api/sharing.md, `routes::sharing`) on an exploration.
//!
//! - A public link needs `dashboards:public`, read on the exploration and query rights on its
//!   sources, with public sharing on for the server and the organization. Every visit runs the
//!   stored query and steps with the rights the creator holds at that moment, like a dashboard's
//!   public live link (no answer is kept between visits),
//!   after the token, expiry, revocation, the switches and the creator's rights were checked.
//! - A public snapshot (`POST …/snapshots` with `public`, `routes::explorations`) needs the same
//!   and holds only what a public answer holds.
//! - A public answer holds only what the drawing shows (rule D2, `sharing::shown_response`), the
//!   view by the ids of that answer (no selection), and with `notes` the notes on its nodes
//!   without their authors. No source name, query text, error text or key the drawing does not
//!   show leaves the server.
//! - Lists, the expiry and revoking follow the dashboards' links: the creator and the
//!   organization's admins (`org:write`). Creating, changing the expiry and revoking are audited
//!   on the exploration, never with a token.

use std::collections::{BTreeMap, BTreeSet};

use axum::extract::{Path, State};
use axum::http::{Method, StatusCode};
use axum::response::Response;
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::analyses::event;
use super::explorations::current_graph;
use super::new_id;
use super::sharing::{
    ChangeExpiry, Closed, ShareStatus, current_views, ended, ended_status, known_token, manages, manages_all, public,
    public_off, sources_forbidden,
};
use super::support::{Paging, QueryParams};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::audit;
use crate::auth::api_token::{TokenCaller, refuse_tokens};
use crate::authz::{self, Access, OrgCtx, Permission, Resource};
use crate::error::{ApiError, ApiResult};
use crate::explorations::{self, View};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::saved_analyses::{self, AnalysisModel};
use crate::shapes::{GraphSet, Page, QueryOutcome, QueryResponse, QueryResult, TimeRange};
use crate::sharing::{self, PublicPanel, SharedPanel, SuspendedReason, Viewed, unavailable};

pub fn routes() -> Vec<RouteDef> {
    use Access::{OrgMember, Public};
    vec![
        // `dashboards:public` and read on the exploration decide, checked in the handler.
        route(Method::POST, "/orgs/{orgId}/analyses/{analysisId}/public-links", OrgMember, create_link).long_running(),
        route(Method::GET, "/orgs/{orgId}/exploration-links", OrgMember, list_links),
        route(Method::PATCH, "/orgs/{orgId}/exploration-links/{linkId}", OrgMember, change_link),
        route(Method::POST, "/orgs/{orgId}/exploration-links/{linkId}/revoke", OrgMember, revoke_link),
        route(Method::GET, "/orgs/{orgId}/exploration-snapshots", OrgMember, list_snapshots),
        route(Method::PATCH, "/orgs/{orgId}/exploration-snapshots/{snapshotId}", OrgMember, change_snapshot),
        route(Method::POST, "/orgs/{orgId}/exploration-snapshots/{snapshotId}/revoke", OrgMember, revoke_snapshot),
        route(Method::GET, "/public/explorations/{token}", Public, public_link).long_running(),
        route(Method::GET, "/public/exploration-snapshots/{token}", Public, public_snapshot),
    ]
}

fn internal(e: impl std::fmt::Display) -> ApiError {
    ApiError::internal("exploration_sharing", e)
}

// ---- what visitors get ----

/// A note as visitors see it: on a node of the answer, without its author.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicNote {
    /// The node's id in the answer.
    pub node_id: String,
    pub text: String,
    pub created_at: i64,
    /// When it was last changed; `null` while unchanged.
    pub updated_at: Option<i64>,
}

/// An exploration as people without an account see it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicExploration {
    pub title: String,
    /// The graph panel it is drawn with, as a public dashboard shows a panel
    /// (`sharing::PublicPanel`): options without links.
    pub panel: Value,
    /// The answer as the panel draws it, by the panel's reference id (`sharing::public_response`).
    pub response: QueryResponse,
    /// Positions, pins, what is hidden and the camera, by the ids of `response`.
    pub view: View,
    /// The notes on the answer's nodes, when the link or snapshot gives them along.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<Vec<PublicNote>>,
    /// `false` when a part could not be loaded (a step failed, or a node was not found again):
    /// the page says the graph is not complete. A snapshot is always complete.
    pub complete: bool,
    /// Of the nodes the exploration names, how many were found again (`named` for a snapshot).
    pub found: usize,
    pub named: usize,
    /// When the answer was loaded (a link) or the snapshot made.
    pub loaded_at: i64,
}

/// `GET /public/explorations/{token}` and `GET /public/exploration-snapshots/{token}`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Served<'a> {
    #[serde(flatten)]
    exploration: &'a PublicExploration,
    expires_at: i64,
    now: i64,
}

/// What a public answer is made of.
pub(super) struct Parts {
    pub panel: Value,
    pub response: QueryResponse,
    pub view: View,
    pub notes: Option<Vec<PublicNote>>,
}

/// The notes on nodes of `graph`, by the node's id there, without their authors; notes whose node
/// is not in `graph` (or not uniquely) are left out.
async fn notes_on(state: &AppState, org_id: &str, analysis_id: &str, graph: &GraphSet) -> ApiResult<Vec<PublicNote>> {
    type Row = (String, Option<String>, String, String, i64, Option<i64>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT node_label, node_key, node_value, body, created_at, updated_at FROM exploration_notes \
         WHERE org_id = $1 AND analysis_id = $2 ORDER BY created_at, id",
    )
    .bind(org_id)
    .bind(analysis_id)
    .fetch_all(&state.db)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(label, key, value, text, created_at, updated_at)| {
            let value: Value = serde_json::from_str(&value).ok()?;
            let node = explorations::find_node(graph, &label, key.as_deref(), &value)?;
            Some(PublicNote { node_id: node.id.clone(), text, created_at, updated_at })
        })
        .collect())
}

/// `graph` as a visitor gets it: the exploration's panel steps run on the server, only what the
/// panel shows kept (`sharing::shown_response`, `sharing::public_response`), `view` (by the ids
/// of `graph`) and with `notes` the notes, both on the nodes left.
pub(super) async fn public_parts(
    state: &AppState,
    org_id: &str,
    analysis_id: &str,
    model: &AnalysisModel,
    graph: GraphSet,
    view: &View,
    notes: bool,
) -> ApiResult<Parts> {
    let dashboard = model.as_dashboard()?;
    let panel = dashboard.panels.first().cloned().ok_or_else(|| internal("the exploration has no panel"))?;
    // What the view hides is not shown, so it does not go out: hidden nodes, hidden edges and
    // the edges and paths at a hidden node, before the panel's own cut.
    let graph = without_hidden(graph, view);
    // Notes find their nodes by keys the drawing may not show: before the panel's cut.
    let notes = if notes { Some(notes_on(state, org_id, analysis_id, &graph).await?) } else { None };
    let ref_id = panel.targets.iter().find(|t| !t.hide).map_or_else(|| "A".to_string(), |t| t.ref_id.clone());
    let mut results = BTreeMap::new();
    results.insert(
        ref_id,
        QueryOutcome::Ok { result: QueryResult::Graph { graph }, steps: None, cache: None, elapsed_ms: None },
    );
    let (shown, _) = sharing::shown_response(state, &panel, QueryResponse { results, panel_options: None }).await?;
    let response = sharing::public_response(shown);
    let kept: BTreeSet<String> = response
        .results
        .values()
        .filter_map(|outcome| match outcome {
            QueryOutcome::Ok { result: QueryResult::Graph { graph }, .. } => Some(graph),
            _ => None,
        })
        .flat_map(|graph| graph.nodes.iter().map(|n| n.id.clone()))
        .collect();
    let public_panel: PublicPanel = sharing::public_dashboard(&dashboard, &[SharedPanel { panel }], &BTreeMap::new())
        .panels
        .into_iter()
        .next()
        .ok_or_else(|| internal("the exploration has no panel"))?;
    let public_panel = serde_json::to_value(&public_panel).map_err(internal)?;
    // Nothing hidden is left to name.
    let view = View { hidden: Vec::new(), hidden_edges: Vec::new(), ..view.within(&kept) };
    Ok(Parts {
        panel: public_panel,
        response,
        view,
        notes: notes.map(|list| list.into_iter().filter(|n| kept.contains(&n.node_id)).collect()),
    })
}

/// The graph without what `view` hides: its hidden nodes, its hidden edges (by ends and type),
/// the edges at a hidden node, and the paths and suggestions through any of them.
pub(super) fn without_hidden(mut graph: GraphSet, view: &View) -> GraphSet {
    if view.hidden.is_empty() && view.hidden_edges.is_empty() {
        return graph;
    }
    let hidden: BTreeSet<&str> = view.hidden.iter().map(String::as_str).collect();
    let hidden_edges: BTreeSet<(&str, &str, &str)> =
        view.hidden_edges.iter().map(|e| (e.from.as_str(), e.to.as_str(), e.edge_type.as_str())).collect();
    let shown = |edge: &crate::shapes::Edge| {
        !hidden.contains(edge.from.as_str())
            && !hidden.contains(edge.to.as_str())
            && !hidden_edges.contains(&(edge.from.as_str(), edge.to.as_str(), edge.edge_type.as_str()))
    };
    graph.nodes.retain(|n| !hidden.contains(n.id.as_str()));
    let gone: BTreeSet<String> = graph.edges.iter().filter(|e| !shown(e)).map(|e| e.id.clone()).collect();
    graph.edges.retain(|e| shown(e));
    if let Some(suggested) = graph.suggested.as_mut() {
        suggested.retain(|e| shown(e));
    }
    if let Some(paths) = graph.paths.as_mut() {
        paths.retain(|p| {
            p.nodes.iter().all(|n| !hidden.contains(n.as_str())) && p.edges.iter().all(|e| !gone.contains(e))
        });
    }
    graph
}

// ---- who may serve it ----

/// A link or public snapshot that may be served now: the creator's context and the exploration.
pub(super) struct Open {
    ctx: OrgCtx,
    model: AnalysisModel,
    title: String,
}

/// The sources an exploration asks: its queries' and the explorer's.
pub(super) fn sources_of(model: &AnalysisModel) -> BTreeSet<String> {
    let mut sources: BTreeSet<String> = model.targets.iter().map(|t| t.datasource_id.clone()).collect();
    if let Some(e) = &model.exploration {
        sources.insert(e.datasource_id.clone());
    }
    sources
}

/// What a public link or snapshot of an exploration needs on every request: public sharing on
/// for the server and the organization, and a creator who is still a member, still holds
/// `dashboards:public`, may still read the exploration (not in the trash) and query its sources
/// (`sources`, or the exploration's own). The caller checks expiry and revocation.
async fn gate(
    state: &AppState,
    org_id: &str,
    created_by: Option<&str>,
    analysis_id: &str,
    sources: Option<&BTreeSet<String>>,
) -> ApiResult<Result<Open, SuspendedReason>> {
    if !sharing::public_enabled(state, org_id).await? {
        return Ok(Err(SuspendedReason::SharingOff));
    }
    let Some(ctx) = sharing::creator_ctx(state, org_id, created_by).await? else {
        return Ok(Err(SuspendedReason::CreatorRemoved));
    };
    if !ctx.permissions.contains(&Permission::DashboardsPublic) {
        return Ok(Err(SuspendedReason::CreatorRights));
    }
    let row: Option<(String, String, Option<i64>)> =
        sqlx::query_as("SELECT title, body, deleted_at FROM analyses WHERE org_id = $1 AND id = $2")
            .bind(org_id)
            .bind(analysis_id)
            .fetch_optional(&state.db)
            .await?;
    let Some((title, body, deleted_at)) = row else {
        return Ok(Err(SuspendedReason::CreatorRights));
    };
    if deleted_at.is_some() {
        return Ok(Err(SuspendedReason::ExplorationTrashed));
    }
    match authz::check_resource(&state.db, &ctx, Permission::AnalysesRead, Resource::Analysis(analysis_id)).await {
        Ok(()) => {}
        Err(e) if matches!(e.status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN) => {
            return Ok(Err(SuspendedReason::CreatorRights));
        }
        Err(e) => return Err(e),
    }
    let model = saved_analyses::stored(&body)?;
    if model.exploration.is_none() {
        return Ok(Err(SuspendedReason::CreatorRights));
    }
    let needed = sources.cloned().unwrap_or_else(|| sources_of(&model));
    if !sharing::may_query_all(state, &ctx, &needed).await? {
        return Ok(Err(SuspendedReason::CreatorRights));
    }
    Ok(Ok(Open { ctx, model, title }))
}

/// Every check before a link or public snapshot is served, or where it stands instead. For
/// visitors (`equalize`) the creator's checks run for revoked and expired ones too, so they cannot
/// tell those apart by how long the answer takes; lists skip that work.
async fn evaluate(
    state: &AppState,
    share: &ShareRow<'_>,
    sources: Option<&BTreeSet<String>>,
    equalize: bool,
) -> ApiResult<Result<Open, Closed>> {
    let ended = ended_status(share.revoked_at, share.expires_at, state.clock.now_ms());
    if let (Some(status), false) = (ended, equalize) {
        return Ok(Err((status, None)));
    }
    let open = gate(state, share.org_id, share.created_by, share.analysis_id, sources)
        .await?
        .map_err(|reason| (ShareStatus::Suspended, Some(reason)));
    Ok(match ended {
        Some(status) => Err((status, None)),
        None => open,
    })
}

/// The parts of a link or snapshot row the checks read.
struct ShareRow<'a> {
    org_id: &'a str,
    analysis_id: &'a str,
    created_by: Option<&'a str>,
    expires_at: i64,
    revoked_at: Option<i64>,
}

/// The analyses among `ids` the caller may read, so lists name only those.
async fn readable(state: &AppState, ctx: &OrgCtx, ids: impl Iterator<Item = String>) -> ApiResult<BTreeSet<String>> {
    let mut out = BTreeSet::new();
    for id in ids.collect::<BTreeSet<_>>() {
        match authz::check_resource(&state.db, ctx, Permission::AnalysesRead, Resource::Analysis(&id)).await {
            Ok(()) => {
                out.insert(id);
            }
            Err(e) if matches!(e.status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListQuery {
    limit: Option<u32>,
    cursor: Option<String>,
    /// Only the caller's own; organization admins see everyone's without it.
    mine: Option<bool>,
    analysis_id: Option<String>,
}

/// The caller's own rows unless they manage all and did not ask for their own, and one
/// exploration's when named. Empty means no filter.
fn list_filter(ctx: &OrgCtx, q: &ListQuery) -> (String, String) {
    let mine = q.mine == Some(true) || !manages_all(ctx);
    let creator = if mine { ctx.user.id.clone() } else { String::new() };
    (creator, q.analysis_id.clone().unwrap_or_default())
}

// ---- public links ----

/// A public link to an exploration as its creator and the organization's admins see it; the
/// token is shown once, when the link is made.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplorationLink {
    id: String,
    analysis_id: String,
    /// Absent when the caller may not read the exploration.
    #[serde(skip_serializing_if = "Option::is_none")]
    analysis_title: Option<String>,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    expires_at: i64,
    /// Whether the notes go along (without their authors).
    notes: bool,
    /// Page loads by visitors; nothing else about them is kept.
    views: i64,
    last_viewed_at: Option<i64>,
    revoked_at: Option<i64>,
    /// When the last run for visitors left a part out (a step failed or a node was not found
    /// again); `null` once a run is complete again. Visitors are told only that the graph is
    /// not complete.
    failed_at: Option<i64>,
    status: ShareStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    suspended_reason: Option<SuspendedReason>,
}

#[derive(Serialize)]
pub struct CreatedLink {
    link: ExplorationLink,
    token: String,
}

/// `POST /orgs/{orgId}/analyses/{analysisId}/public-links`: both fields may be left out.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewLink {
    /// Unix milliseconds; default 30 days from now, at most `sharing.max_expiry_days` from now.
    #[serde(default)]
    expires_at: Option<i64>,
    /// Gives the notes along, without their authors.
    #[serde(default)]
    notes: bool,
}

#[derive(sqlx::FromRow)]
struct LinkRow {
    id: String,
    org_id: String,
    analysis_id: String,
    analysis_title: String,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    expires_at: i64,
    notes: i64,
    views: i64,
    last_viewed_at: Option<i64>,
    revoked_at: Option<i64>,
    failed_at: Option<i64>,
}

const LINK_COLUMNS: &str = "SELECT l.id, l.org_id, l.analysis_id, a.title AS analysis_title, l.created_by, \
     u.name AS created_by_name, l.created_at, l.expires_at, l.notes, l.views, l.last_viewed_at, l.revoked_at, \
     l.failed_at FROM exploration_links l JOIN analyses a ON a.id = l.analysis_id \
     LEFT JOIN users u ON u.id = l.created_by";

const LINK_EXISTS: &str = "SELECT COUNT(*) FROM exploration_links WHERE token_hash = $1";

impl LinkRow {
    fn share(&self) -> ShareRow<'_> {
        ShareRow {
            org_id: &self.org_id,
            analysis_id: &self.analysis_id,
            created_by: self.created_by.as_deref(),
            expires_at: self.expires_at,
            revoked_at: self.revoked_at,
        }
    }

    fn view(&self, readable: bool, status: Closed) -> ExplorationLink {
        ExplorationLink {
            id: self.id.clone(),
            analysis_id: self.analysis_id.clone(),
            analysis_title: readable.then(|| self.analysis_title.clone()),
            created_by: self.created_by.clone(),
            created_by_name: self.created_by_name.clone(),
            created_at: self.created_at,
            expires_at: self.expires_at,
            notes: self.notes != 0,
            views: self.views,
            last_viewed_at: self.last_viewed_at,
            revoked_at: self.revoked_at,
            failed_at: self.failed_at,
            status: status.0,
            suspended_reason: status.1,
        }
    }
}

async fn fetch_link(conn: &mut sqlx::AnyConnection, org_id: &str, id: &str) -> ApiResult<Option<LinkRow>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!("{LINK_COLUMNS} WHERE l.org_id = $1 AND l.id = $2")))
        .bind(org_id)
        .bind(id)
        .fetch_optional(conn)
        .await?)
}

async fn link_status(state: &AppState, row: &LinkRow) -> ApiResult<Closed> {
    Ok(match evaluate(state, &row.share(), None, false).await? {
        Ok(_) => (ShareStatus::Active, None),
        Err(closed) => closed,
    })
}

/// The exploration in the path as the caller reads it, live: `404` when they cannot see it, when
/// it is in the trash or no exploration.
async fn readable_exploration(state: &AppState, ctx: &OrgCtx, id: &str) -> ApiResult<AnalysisModel> {
    let row = super::analyses::load(state, ctx, id, Permission::AnalysesRead).await?;
    if row.deleted_at.is_some() {
        return Err(ApiError::not_found());
    }
    let model = saved_analyses::stored(&row.body)?;
    if model.exploration.is_none() {
        return Err(ApiError::not_found());
    }
    Ok(model)
}

/// What making something public needs besides read on the exploration: a person (no API
/// token), `dashboards:public`, the switches on and query rights on the exploration's sources.
pub(super) async fn check_public(
    state: &AppState,
    ctx: &OrgCtx,
    caller: Option<&TokenCaller>,
    model: &AnalysisModel,
) -> ApiResult<()> {
    // Only a signed-in person publishes: an API token is no one to answer for it.
    refuse_tokens(caller)?;
    ctx.check(Permission::DashboardsPublic)?;
    if !sharing::public_enabled(state, &ctx.org_id).await? {
        return Err(public_off());
    }
    if !sharing::may_query_all(state, ctx, &sources_of(model)).await? {
        return Err(sources_forbidden());
    }
    Ok(())
}

async fn create_link(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    caller: Option<Extension<TokenCaller>>,
    Path((_, analysis_id)): Path<(String, String)>,
    JsonBody(body): JsonBody<NewLink>,
) -> ApiResult<(StatusCode, Json<CreatedLink>)> {
    let model = readable_exploration(&state, &ctx, &analysis_id).await?;
    check_public(&state, &ctx, caller.as_deref(), &model).await?;
    let now = state.clock.now_ms();
    let expires_at = sharing::expiry(&state, body.expires_at, now).await?;
    let (token, token_hash) = sharing::new_token();
    let id = new_id();
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query(
        "INSERT INTO exploration_links (id, org_id, analysis_id, token_hash, created_by, created_at, expires_at, \
         notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(&id)
    .bind(&ctx.org_id)
    .bind(&analysis_id)
    .bind(&token_hash)
    .bind(&ctx.user.id)
    .bind(now)
    .bind(expires_at)
    .bind(i64::from(body.notes))
    .execute(&mut *tx)
    .await?;
    let summary = json!({ "linkId": id, "expiresAt": expires_at, "notes": body.notes });
    audit::record(&mut tx, &event(&ctx, &info, "exploration.public_link_created", &analysis_id, summary, now)).await?;
    let row = fetch_link(&mut tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(CreatedLink { link: row.view(true, (ShareStatus::Active, None)), token })))
}

async fn list_links(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(q): QueryParams<ListQuery>,
) -> ApiResult<Json<Page<ExplorationLink>>> {
    let paging = Paging::new(q.limit, q.cursor.as_deref())?;
    let (creator, analysis) = list_filter(&ctx, &q);
    current_views(&state).await;
    let rows: Vec<LinkRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{LINK_COLUMNS} WHERE l.org_id = $1 AND (l.created_at < $2 OR (l.created_at = $2 AND l.id < $3)) \
         AND ($4 = '' OR l.created_by = $4) AND ($5 = '' OR l.analysis_id = $5) \
         ORDER BY l.created_at DESC, l.id DESC LIMIT $6"
    )))
    .bind(&ctx.org_id)
    .bind(paging.before_time())
    .bind(paging.before_id())
    .bind(&creator)
    .bind(&analysis)
    .bind(paging.fetch_limit())
    .fetch_all(&state.db)
    .await?;
    let readable = readable(&state, &ctx, rows.iter().map(|r| r.analysis_id.clone())).await?;
    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        items.push(row.view(readable.contains(&row.analysis_id), link_status(&state, row).await?));
    }
    Ok(Json(paging.page(items, |l| (l.created_at, l.id.as_str()))))
}

/// A link the caller manages; someone else's does not exist for a member who cannot list it.
async fn managed_link(conn: &mut sqlx::AnyConnection, ctx: &OrgCtx, id: &str) -> ApiResult<LinkRow> {
    let row = fetch_link(conn, &ctx.org_id, id).await?.ok_or_else(ApiError::not_found)?;
    if !manages(ctx, row.created_by.as_deref()) {
        return Err(ApiError::not_found());
    }
    Ok(row)
}

async fn change_link(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    caller: Option<Extension<TokenCaller>>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(body): JsonBody<ChangeExpiry>,
) -> ApiResult<Json<ExplorationLink>> {
    // Keeping a public link longer is publishing: a person's decision, not a token's.
    refuse_tokens(caller.as_deref())?;
    current_views(&state).await;
    let now = state.clock.now_ms();
    let expires_at = sharing::expiry(&state, Some(body.expires_at), now).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let row = managed_link(&mut tx, &ctx, &id).await?;
    if let Some(status) = ended_status(row.revoked_at, row.expires_at, now) {
        return Err(ended(status));
    }
    sqlx::query("UPDATE exploration_links SET expires_at = $1 WHERE org_id = $2 AND id = $3")
        .bind(expires_at)
        .bind(&ctx.org_id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let summary = json!({ "linkId": id, "from": row.expires_at, "to": expires_at });
    let action = "exploration.public_link_expiry_changed";
    audit::record(&mut tx, &event(&ctx, &info, action, &row.analysis_id, summary, now)).await?;
    let row = fetch_link(&mut tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    crate::db::commit(tx).await?;
    let readable = readable(&state, &ctx, std::iter::once(row.analysis_id.clone())).await?;
    let status = link_status(&state, &row).await?;
    Ok(Json(row.view(!readable.is_empty(), status)))
}

async fn revoke_link(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    let row = managed_link(&mut tx, &ctx, &id).await?;
    if row.revoked_at.is_some() {
        return Err(ended(ShareStatus::Revoked));
    }
    sqlx::query("UPDATE exploration_links SET revoked_at = $1, revoked_by = $2 WHERE org_id = $3 AND id = $4")
        .bind(now)
        .bind(&ctx.user.id)
        .bind(&ctx.org_id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let summary = json!({ "linkId": id, "createdBy": row.created_by, "views": row.views });
    let action = "exploration.public_link_revoked";
    audit::record(&mut tx, &event(&ctx, &info, action, &row.analysis_id, summary, now)).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The range a link runs: the exploration's own, else the last six hours, as of `now`.
fn live_range(model: &AnalysisModel, now: i64) -> ApiResult<TimeRange> {
    match &model.time_range {
        Some(range) => {
            crate::reports::range::resolve_range(&range.from, &range.to, now, chrono_tz::UTC).map_err(|_| unavailable())
        }
        None => Ok(TimeRange { from: now.saturating_sub(6 * 3_600_000), to: now }),
    }
}

async fn public_link(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path(token): Path<String>,
) -> Response {
    public(link_page(&state, &info, &token).await)
}

async fn link_page(state: &AppState, info: &RequestInfo, token: &str) -> ApiResult<Json<Value>> {
    let hash = known_token(state, info, token, LINK_EXISTS).await?;
    let row: Option<LinkRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!("{LINK_COLUMNS} WHERE l.token_hash = $1")))
        .bind(&hash)
        .fetch_optional(&state.db)
        .await?;
    let row = row.ok_or_else(unavailable)?;
    let open = evaluate(state, &row.share(), None, true).await?.map_err(|_| unavailable())?;
    // Counted in memory and written in batches: a page load writes nothing itself.
    state.sharing.count_view(state, Viewed::ExplorationLink, &row.id);
    let now = state.clock.now_ms();
    let answer = run_link(state, &row, &open, now).await?;
    let served = Served { exploration: &answer, expires_at: row.expires_at, now };
    Ok(Json(serde_json::to_value(&served).map_err(internal)?))
}

/// Runs the exploration for the link's visitors with its creator's rights, in the organization's
/// slots for visitors, and notes for the creator whether a part was left out.
async fn run_link(state: &AppState, row: &LinkRow, open: &Open, now: i64) -> ApiResult<PublicExploration> {
    let e = open.model.exploration.as_ref().ok_or_else(unavailable)?;
    let range = live_range(&open.model, now)?;
    let _slot = state.sharing.public_run(&row.org_id).await?;
    let owner = format!("public:{}", row.org_id);
    let run = current_graph(state, &open.ctx, &open.model, range);
    // A creator who reaches the organization as server admin: what the run writes is marked so.
    let run = crate::audit::as_server_admin_if(open.ctx.via_server_admin(), run);
    let ran = crate::datasources::with_slot_owner(owner, run).await;
    let (graph, complete) = match ran {
        Ok(ran) => ran,
        // A busy server says nothing about the link and may be asked again.
        Err(e) if e.code == "busy" => return Err(e),
        // Nothing loaded: the creator sees when in their list; visitors only that it is not
        // available.
        Err(_) => {
            note_failure(state, &row.id, Some(now)).await?;
            return Err(unavailable());
        }
    };
    let ids = e.ids_in(&graph);
    let complete = complete && ids.len() == e.nodes.len();
    let view = e.view.moved(&ids);
    let parts = public_parts(state, &row.org_id, &row.analysis_id, &open.model, graph, &view, row.notes != 0).await?;
    if !complete || row.failed_at.is_some() {
        note_failure(state, &row.id, (!complete).then_some(now)).await?;
    }
    Ok(PublicExploration {
        title: open.title.clone(),
        panel: parts.panel,
        response: parts.response,
        view: parts.view,
        notes: parts.notes,
        complete,
        found: ids.len(),
        named: e.nodes.len(),
        loaded_at: now,
    })
}

async fn note_failure(state: &AppState, link_id: &str, at: Option<i64>) -> ApiResult<()> {
    sqlx::query("UPDATE exploration_links SET failed_at = $1 WHERE id = $2")
        .bind(at)
        .bind(link_id)
        .execute(&state.db)
        .await?;
    Ok(())
}

// ---- public snapshots ----

/// A snapshot of an exploration in the lists of shares: internal and public ones.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplorationSnapshotShare {
    id: String,
    analysis_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    analysis_title: Option<String>,
    title: String,
    public: bool,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    expires_at: i64,
    size_bytes: i64,
    views: i64,
    last_viewed_at: Option<i64>,
    revoked_at: Option<i64>,
    status: ShareStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    suspended_reason: Option<SuspendedReason>,
}

#[derive(sqlx::FromRow)]
struct SnapshotRow {
    id: String,
    org_id: String,
    analysis_id: String,
    analysis_title: String,
    title: String,
    public: i64,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    expires_at: i64,
    size_bytes: i64,
    views: i64,
    last_viewed_at: Option<i64>,
    revoked_at: Option<i64>,
    datasource_ids: String,
}

const SNAPSHOT_COLUMNS: &str = "SELECT s.id, s.org_id, s.analysis_id, a.title AS analysis_title, s.title, s.public, \
     s.created_by, u.name AS created_by_name, s.created_at, s.expires_at, s.size_bytes, s.views, s.last_viewed_at, \
     s.revoked_at, s.datasource_ids FROM exploration_snapshots s JOIN analyses a ON a.id = s.analysis_id \
     LEFT JOIN users u ON u.id = s.created_by";

const SNAPSHOT_EXISTS: &str = "SELECT COUNT(*) FROM exploration_snapshots WHERE token_hash = $1 AND public = 1";

impl SnapshotRow {
    fn share(&self) -> ShareRow<'_> {
        ShareRow {
            org_id: &self.org_id,
            analysis_id: &self.analysis_id,
            created_by: self.created_by.as_deref(),
            expires_at: self.expires_at,
            revoked_at: self.revoked_at,
        }
    }

    fn sources(&self) -> ApiResult<BTreeSet<String>> {
        serde_json::from_str(&self.datasource_ids).map_err(internal)
    }

    fn view(&self, readable: bool, status: Closed) -> ExplorationSnapshotShare {
        ExplorationSnapshotShare {
            id: self.id.clone(),
            analysis_id: self.analysis_id.clone(),
            analysis_title: readable.then(|| self.analysis_title.clone()),
            title: self.title.clone(),
            public: self.public != 0,
            created_by: self.created_by.clone(),
            created_by_name: self.created_by_name.clone(),
            created_at: self.created_at,
            expires_at: self.expires_at,
            size_bytes: self.size_bytes,
            views: self.views,
            last_viewed_at: self.last_viewed_at,
            revoked_at: self.revoked_at,
            status: status.0,
            suspended_reason: status.1,
        }
    }
}

/// Where a snapshot stands: an internal one is active until it ends; a public one passes the
/// checks of a public link, with query rights on the sources it came from.
async fn snapshot_status(state: &AppState, row: &SnapshotRow, equalize: bool) -> ApiResult<Closed> {
    if row.public == 0 {
        let now = state.clock.now_ms();
        return Ok((ended_status(row.revoked_at, row.expires_at, now).unwrap_or(ShareStatus::Active), None));
    }
    Ok(match evaluate(state, &row.share(), Some(&row.sources()?), equalize).await? {
        Ok(_) => (ShareStatus::Active, None),
        Err(closed) => closed,
    })
}

async fn fetch_snapshot(conn: &mut sqlx::AnyConnection, org_id: &str, id: &str) -> ApiResult<Option<SnapshotRow>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!("{SNAPSHOT_COLUMNS} WHERE s.org_id = $1 AND s.id = $2")))
        .bind(org_id)
        .bind(id)
        .fetch_optional(conn)
        .await?)
}

async fn list_snapshots(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(q): QueryParams<ListQuery>,
) -> ApiResult<Json<Page<ExplorationSnapshotShare>>> {
    let paging = Paging::new(q.limit, q.cursor.as_deref())?;
    let (creator, analysis) = list_filter(&ctx, &q);
    current_views(&state).await;
    let rows: Vec<SnapshotRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{SNAPSHOT_COLUMNS} WHERE s.org_id = $1 AND (s.created_at < $2 OR (s.created_at = $2 AND s.id < $3)) \
         AND ($4 = '' OR s.created_by = $4) AND ($5 = '' OR s.analysis_id = $5) \
         ORDER BY s.created_at DESC, s.id DESC LIMIT $6"
    )))
    .bind(&ctx.org_id)
    .bind(paging.before_time())
    .bind(paging.before_id())
    .bind(&creator)
    .bind(&analysis)
    .bind(paging.fetch_limit())
    .fetch_all(&state.db)
    .await?;
    let readable = readable(&state, &ctx, rows.iter().map(|r| r.analysis_id.clone())).await?;
    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        items.push(row.view(readable.contains(&row.analysis_id), snapshot_status(&state, row, false).await?));
    }
    Ok(Json(paging.page(items, |s| (s.created_at, s.id.as_str()))))
}

async fn managed_snapshot(conn: &mut sqlx::AnyConnection, ctx: &OrgCtx, id: &str) -> ApiResult<SnapshotRow> {
    let row = fetch_snapshot(conn, &ctx.org_id, id).await?.ok_or_else(ApiError::not_found)?;
    if !manages(ctx, row.created_by.as_deref()) {
        return Err(ApiError::not_found());
    }
    Ok(row)
}

async fn change_snapshot(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    caller: Option<Extension<TokenCaller>>,
    Path((_, id)): Path<(String, String)>,
    JsonBody(body): JsonBody<ChangeExpiry>,
) -> ApiResult<Json<ExplorationSnapshotShare>> {
    refuse_tokens(caller.as_deref())?;
    current_views(&state).await;
    let now = state.clock.now_ms();
    let expires_at = sharing::expiry(&state, Some(body.expires_at), now).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let row = managed_snapshot(&mut tx, &ctx, &id).await?;
    if let Some(status) = ended_status(row.revoked_at, row.expires_at, now) {
        return Err(ended(status));
    }
    sqlx::query("UPDATE exploration_snapshots SET expires_at = $1 WHERE org_id = $2 AND id = $3")
        .bind(expires_at)
        .bind(&ctx.org_id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let summary = json!({ "snapshotId": id, "from": row.expires_at, "to": expires_at });
    let action = "exploration.snapshot_expiry_changed";
    audit::record(&mut tx, &event(&ctx, &info, action, &row.analysis_id, summary, now)).await?;
    let row = fetch_snapshot(&mut tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    crate::db::commit(tx).await?;
    let readable = readable(&state, &ctx, std::iter::once(row.analysis_id.clone())).await?;
    let status = snapshot_status(&state, &row, false).await?;
    Ok(Json(row.view(!readable.is_empty(), status)))
}

async fn revoke_snapshot(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    let row = managed_snapshot(&mut tx, &ctx, &id).await?;
    if row.revoked_at.is_some() {
        return Err(ended(ShareStatus::Revoked));
    }
    // What it held goes at once; the row stays for the lists until it is deleted with the others.
    sqlx::query(
        "UPDATE exploration_snapshots SET revoked_at = $1, revoked_by = $2, graph = '{}', view = '{}', notes = NULL, \
         panel = NULL WHERE org_id = $3 AND id = $4",
    )
    .bind(now)
    .bind(&ctx.user.id)
    .bind(&ctx.org_id)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    let summary = json!({ "snapshotId": id, "public": row.public != 0, "views": row.views });
    let action = "exploration.snapshot_revoked";
    audit::record(&mut tx, &event(&ctx, &info, action, &row.analysis_id, summary, now)).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// What a public snapshot keeps besides the graph: the panel it is drawn with, the panel options
/// the server set (`QueryResponse::panel_options`) and the reference id of the answer.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredPanel {
    pub panel: Value,
    pub ref_id: String,
    #[serde(default)]
    pub panel_options: Option<Value>,
}

/// A public snapshot's parts as stored: the graph the drawing shows, the panel, the view and the
/// notes (`Parts`); `snapshot_failed` when the answer holds no graph.
pub(super) fn stored_parts(parts: Parts) -> ApiResult<(GraphSet, StoredPanel, View, Option<Vec<PublicNote>>)> {
    let panel_options = parts.response.panel_options.clone();
    let (ref_id, graph) = parts
        .response
        .results
        .into_iter()
        .find_map(|(ref_id, outcome)| match outcome {
            QueryOutcome::Ok { result: QueryResult::Graph { graph }, .. } => Some((ref_id, graph)),
            _ => None,
        })
        .ok_or_else(|| {
            ApiError::validation("the exploration loaded no graph to keep").because("exploration.snapshot_failed")
        })?;
    Ok((graph, StoredPanel { panel: parts.panel, ref_id, panel_options }, parts.view, parts.notes))
}

async fn public_snapshot(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path(token): Path<String>,
) -> Response {
    public(snapshot_page(&state, &info, &token).await)
}

async fn snapshot_page(state: &AppState, info: &RequestInfo, token: &str) -> ApiResult<Json<Value>> {
    let hash = known_token(state, info, token, SNAPSHOT_EXISTS).await?;
    let row: Option<SnapshotRow> =
        sqlx::query_as(sqlx::AssertSqlSafe(format!("{SNAPSHOT_COLUMNS} WHERE s.token_hash = $1 AND s.public = 1")))
            .bind(&hash)
            .fetch_optional(&state.db)
            .await?;
    let row = row.ok_or_else(unavailable)?;
    if snapshot_status(state, &row, true).await?.0 != ShareStatus::Active {
        return Err(unavailable());
    }
    let stored: Option<(String, String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT graph, view, notes, panel FROM exploration_snapshots WHERE id = $1")
            .bind(&row.id)
            .fetch_optional(&state.db)
            .await?;
    let (graph, view, notes, panel) = stored.ok_or_else(unavailable)?;
    let panel: StoredPanel = serde_json::from_str(panel.as_deref().ok_or_else(unavailable)?).map_err(internal)?;
    let graph: GraphSet = serde_json::from_str(&graph).map_err(internal)?;
    let view: View = serde_json::from_str(&view).map_err(internal)?;
    let notes: Option<Vec<PublicNote>> = notes.as_deref().map(serde_json::from_str).transpose().map_err(internal)?;
    state.sharing.count_view(state, Viewed::ExplorationSnapshot, &row.id);
    let nodes = graph.nodes.len();
    let mut results = BTreeMap::new();
    results.insert(
        panel.ref_id,
        QueryOutcome::Ok { result: QueryResult::Graph { graph }, steps: None, cache: None, elapsed_ms: None },
    );
    let answer = PublicExploration {
        title: row.title.clone(),
        panel: panel.panel,
        response: QueryResponse { results, panel_options: panel.panel_options },
        view,
        notes,
        complete: true,
        found: nodes,
        named: nodes,
        loaded_at: row.created_at,
    };
    let served = Served { exploration: &answer, expires_at: row.expires_at, now: state.clock.now_ms() };
    Ok(Json(serde_json::to_value(&served).map_err(internal)?))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::shapes::{GraphSchema, Node};

    fn graph() -> GraphSet {
        let node = |id: &str, label: &str, props: Value| Node {
            id: id.into(),
            labels: vec![label.into()],
            properties: serde_json::from_value(props).unwrap(),
        };
        GraphSet {
            nodes: vec![
                node("n1", "Kunde", json!({ "kundennr": "K-1", "name": "Anna" })),
                node("n2", "Kunde", json!({ "kundennr": { "$type": "int64", "value": "7" }, "name": "Ben" })),
                node("n3", "Lieferant", json!({ "name": "Süd" })),
            ],
            edges: vec![],
            paths: None,
            schema: GraphSchema { labels: vec![], edge_types: vec![], property_keys: Default::default() },
            truncated: None,
            notices: None,
            suggested: None,
        }
    }

    #[test]
    fn stored_nodes_are_found_again_by_their_keys() {
        let e: explorations::Exploration = serde_json::from_value(json!({
            "datasourceId": "ds",
            "keys": { "Kunde": "kundennr", "Lieferant": null },
            "nodes": [
                { "id": "old-1", "label": "Kunde", "value": "K-1" },
                { "id": "old-2", "label": "Kunde", "value": 7 },
                { "id": "n3", "label": "Lieferant" },
                { "id": "old-9", "label": "Kunde", "value": "K-9" }
            ],
            "view": {
                "positions": [{ "id": "old-1", "x": 1.0, "y": 2.0 }, { "id": "old-9", "x": 0.0, "y": 0.0 }],
                "pinned": ["old-2"],
                "selected": ["old-1"],
                "hiddenEdges": [{ "from": "old-1", "to": "n3", "type": "LIEFERT" }]
            }
        }))
        .unwrap();
        let g = graph();
        let ids = e.ids_in(&g);
        assert_eq!(ids.get("old-1").map(String::as_str), Some("n1"));
        assert_eq!(ids.get("old-2").map(String::as_str), Some("n2"), "an int64 key matches its number");
        assert_eq!(ids.get("n3").map(String::as_str), Some("n3"), "without a key by the internal id");
        assert!(!ids.contains_key("old-9"), "a node not found again is left out");
        let view = e.view.moved(&ids);
        assert_eq!(view.positions.len(), 1);
        assert_eq!(view.positions[0].id, "n1");
        assert_eq!(view.pinned, ["n2"]);
        assert!(view.selected.is_empty(), "the selection belongs to whoever looks");
        assert_eq!(view.hidden_edges[0].from, "n1");
        let kept: BTreeSet<String> = ["n2".to_string()].into();
        assert!(view.within(&kept).positions.is_empty());
        assert!(view.within(&kept).hidden_edges.is_empty());
    }

    #[test]
    fn a_key_two_nodes_share_finds_none() {
        let mut g = graph();
        g.nodes[1].properties.insert("kundennr".into(), json!("K-1"));
        assert!(explorations::find_node(&g, "Kunde", Some("kundennr"), &json!("K-1")).is_none());
    }

    #[test]
    fn what_the_view_hides_is_left_out() {
        let edge = |id: &str, ty: &str, from: &str, to: &str| crate::shapes::Edge {
            id: id.into(),
            edge_type: ty.into(),
            from: from.into(),
            to: to.into(),
            properties: Default::default(),
        };
        let mut g = graph();
        g.edges = vec![
            edge("e1", "KAUFT", "n1", "n3"),
            edge("e2", "KAUFT", "n2", "n3"),
            edge("e3", "LIEFERT", "n3", "n1"),
            edge("e4", "KENNT", "n1", "n2"),
        ];
        g.suggested = Some(vec![edge("s1", "KENNT", "n2", "n3"), edge("s2", "KENNT", "n3", "n1")]);
        g.paths = Some(vec![
            crate::shapes::GraphPath { nodes: vec!["n1".into(), "n3".into()], edges: vec!["e1".into()], values: None },
            crate::shapes::GraphPath { nodes: vec!["n3".into(), "n1".into()], edges: vec!["e3".into()], values: None },
            crate::shapes::GraphPath { nodes: vec!["n1".into(), "n2".into()], edges: vec!["e4".into()], values: None },
        ]);
        let view: View = serde_json::from_value(json!({
            "hidden": ["n2"],
            "hiddenEdges": [{ "from": "n3", "to": "n1", "type": "LIEFERT" }]
        }))
        .unwrap();
        let shown = without_hidden(g.clone(), &view);
        let ids = |items: Vec<&str>| items.into_iter().map(String::from).collect::<Vec<_>>();
        assert_eq!(shown.nodes.iter().map(|n| n.id.clone()).collect::<Vec<_>>(), ids(vec!["n1", "n3"]));
        assert_eq!(shown.edges.iter().map(|e| e.id.clone()).collect::<Vec<_>>(), ids(vec!["e1"]));
        let suggested: Vec<String> = shown.suggested.unwrap().iter().map(|e| e.id.clone()).collect();
        assert_eq!(suggested, ids(vec!["s2"]), "a suggestion at a hidden node goes too");
        let paths = shown.paths.unwrap();
        assert_eq!(paths.len(), 1, "paths through a hidden node or edge go");
        assert_eq!(paths[0].edges, ids(vec!["e1"]));
        // An edge of another type between the same ends stays.
        let mut other = g.clone();
        other.edges.push(edge("e5", "BERÄT", "n3", "n1"));
        let shown = without_hidden(other, &view);
        assert!(shown.edges.iter().any(|e| e.id == "e5"));
        // Nothing hidden: the graph as it is.
        assert_eq!(without_hidden(g.clone(), &View::default()).edges.len(), 4);
    }
}
