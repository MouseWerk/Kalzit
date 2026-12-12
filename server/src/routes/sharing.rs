//! Public links and snapshots (docs/api/sharing.md; the rules in `sharing`).
//!
//! - Public links: creating needs `dashboards:public`, read on the dashboard and query rights on
//!   every source its panels use, with public sharing on for the server and the organization.
//!   Organization admins (`org:write`) list every link of the organization, everyone else their
//!   own. The creator and the organization's admins change the expiry and revoke; revoking is
//!   final.
//! - Snapshots: an internal one needs `dashboards:share` on the dashboard and is seen by members
//!   who may read the dashboard; a public one needs what a public link needs. Listing, changing
//!   the expiry and revoking follow the links.
//! - Status (active, suspended with its reason, expired, revoked) is shown to the creator and the
//!   organization's admins only. Suspension is not stored: each request finds it anew.
//! - The public routes need no session: the token is the credential. Each counts against the
//!   client address and the token, and every token that does not work answers alike.
//!
//! Creating, changing the expiry and revoking are audited, never with a token.

use std::collections::{BTreeMap, BTreeSet};

use axum::extract::{Path, State};
use axum::http::{HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::{Value, json};
use sha2::Digest;

use super::new_id;
use super::support::{Actor, Paging, QueryParams, audit};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::auth::api_token::{TokenCaller, refuse_tokens};
use crate::authz::{Access, OrgCtx, Permission, Resource, check_resource};
use crate::dashboards::model;
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::routes::query::{
    AllRights, check_variables, readable_model, resolve_variables, run_stored_panel, without_all,
};
use crate::shapes::{Page, PanelQueryRequest, TimeRange};
use crate::sharing::{
    self, Gate, PublicDashboard, SharedPanel, SharedTimeRange, SuspendedReason, current_variables, default_variables,
    panel_sources, public_response, shared_panels, unavailable,
};

pub fn routes() -> Vec<RouteDef> {
    use Access::{OrgMember, Public};
    vec![
        // The switches and limits in effect, for the Share dialog of every member.
        route(Method::GET, "/orgs/{orgId}/sharing", OrgMember, limits),
        route(
            Method::POST,
            "/orgs/{orgId}/dashboards/{dashboardId}/public-links",
            Access::Org(Permission::DashboardsPublic),
            create_link,
        ),
        // Organization admins see and manage every link, everyone else their own (in the handler).
        route(Method::GET, "/orgs/{orgId}/public-links", OrgMember, list_links),
        route(Method::PATCH, "/orgs/{orgId}/public-links/{linkId}", OrgMember, change_link),
        route(Method::POST, "/orgs/{orgId}/public-links/{linkId}/revoke", OrgMember, revoke_link),
        // `dashboards:share` on the dashboard, or `dashboards:public` for a public one; the panels'
        // queries run while the request waits.
        route(Method::POST, "/orgs/{orgId}/dashboards/{dashboardId}/snapshots", OrgMember, create_snapshot)
            .long_running(),
        // Read on the dashboard.
        route(Method::GET, "/orgs/{orgId}/dashboards/{dashboardId}/snapshots", OrgMember, dashboard_snapshots),
        route(Method::GET, "/orgs/{orgId}/snapshots", OrgMember, list_snapshots),
        route(Method::GET, "/orgs/{orgId}/snapshots/{snapshotId}", OrgMember, get_snapshot),
        route(Method::PATCH, "/orgs/{orgId}/snapshots/{snapshotId}", OrgMember, change_snapshot),
        route(Method::POST, "/orgs/{orgId}/snapshots/{snapshotId}/revoke", OrgMember, revoke_snapshot),
        route(Method::GET, "/public/dashboards/{token}", Public, public_link),
        route(Method::POST, "/public/dashboards/{token}/panels/{panelId}/query", Public, public_panel_query)
            .long_running(),
        // A graph panel's stored query as a stream, and the result its link holds for all visitors
        // (board Graph087, D18): groups, opening and search, with the creator's rights each time.
        route(Method::POST, "/public/dashboards/{token}/panels/{panelId}/query/stream", Public, public_panel_stream)
            .long_running(),
        route(Method::GET, "/public/dashboards/{token}/graph/results/{resultId}", Public, public_result_status),
        route(
            Method::POST,
            "/public/dashboards/{token}/graph/results/{resultId}/summary",
            Public,
            public_result_summary,
        )
        .long_running(),
        route(Method::POST, "/public/dashboards/{token}/graph/results/{resultId}/open", Public, public_result_open)
            .long_running(),
        route(Method::POST, "/public/dashboards/{token}/graph/results/{resultId}/search", Public, public_result_search)
            .long_running(),
        route(Method::POST, "/public/dashboards/{token}/graph/results/{resultId}/rows", Public, public_result_rows)
            .long_running(),
        route(Method::GET, "/public/snapshots/{token}", Public, public_snapshot),
    ]
}

async fn public_panel_stream(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path((token, panel_id)): Path<(String, String)>,
    body: Result<JsonBody<PublicPanelQuery>, ApiError>,
) -> Response {
    public(match body {
        Ok(JsonBody(body)) => panel_stream(&state, &info, &token, &panel_id, body).await,
        Err(e) => Err(e),
    })
}

/// A public panel's answer as a stream (`graph_stream`). Its large graph results are held once
/// per link and panel for every visitor: the same stored content, values and range is served from
/// the held result without a read. What a visitor sees is trimmed as for `panel_answer`.
async fn panel_stream(
    state: &AppState,
    info: &RequestInfo,
    token: &str,
    panel_id: &str,
    body: PublicPanelQuery,
) -> ApiResult<Response> {
    use crate::graph_hold::{HoldLimits, Owner};
    use crate::routes::graph_stream::{self, Hold, Job, Origins};
    let (row, link) = open_link(state, info, token).await?;
    let at = link.panels.iter().position(|p| p.panel.id == panel_id).ok_or_else(unavailable)?;
    sharing::check_window(body.time_range, row.max_window_ms, state.clock.now_ms())?;
    let range = sharing::round_range(body.time_range);
    let variables = current_variables(&link.model, &row.variables()?);
    let key = format!("{}:{}:{}", content_hash(&link, at, &variables)?, range.from, range.to);
    // What goes with its groups keeps to the panel's stored filters (D2).
    let filters: graph_stream::LinkFilters =
        crate::dashboards::graph_filters::of_options(&link.panels[at].panel.options)
            .map(crate::graph_hold::groups::held_part)
            .transpose();
    if let Some(held) = state.graph_results.for_link(&row.id, panel_id, &key, state.clock.monotonic_ms()) {
        return Ok(graph_stream::replay(state, held, &filters).await);
    }
    let limits = HoldLimits::load(state, &row.org_id).await?;
    graph_stream::check_room(state, &limits, None)?;
    state.sharing.admit_range(state, &row.id, range)?;
    let slot = state.sharing.public_run(&row.org_id).await?;
    let owner = Owner::Link { org_id: row.org_id.clone(), link_id: row.id.clone(), panel_id: panel_id.to_string() };
    let req = PanelQueryRequest {
        time_range: range,
        cursors: BTreeMap::new(),
        limit: None,
        interval_ms: None,
        max_data_points: None,
        variables,
        refresh: None,
    };
    let job: Job = {
        let state = state.clone();
        let (org_id, dashboard_id, panel_id) = (row.org_id.clone(), row.dashboard_id.clone(), panel_id.to_string());
        Box::pin(async move {
            let _slot = slot;
            let panel = &link.panels[at].panel;
            let started = std::time::Instant::now();
            let run = run_stored_panel(&state, &link.ctx, &link.model, panel, req, AllRights::Query);
            let run = crate::audit::as_server_admin_if(link.ctx.via_server_admin(), run);
            let response = match crate::datasources::with_slot_owner(format!("public:{org_id}"), run).await {
                Ok(response) => response,
                Err(e) if e.code == "busy" => return Err(e),
                Err(_) => return Err(unavailable()),
            };
            let ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
            let run = crate::usage::PanelRun::of(&response, ms);
            crate::usage::record_panel(&state, &org_id, &dashboard_id, &panel_id, run).await;
            // A large graph goes to visitors as the panel draws it: all its nodes in groups (D18).
            let (answer, _) = sharing::shown_response_as(&state, panel, response, sharing::Drawn::Groups).await?;
            Ok(public_response(answer))
        })
    };
    let hold = Hold {
        owner,
        origins: Origins::Link { key, filters },
        limits,
        keep_partial: false,
        quiet: true,
        share: None,
        replaces: None,
    };
    Ok(graph_stream::respond(state.clone(), hold, job))
}

/// The filters of a visitor's request: the panel's stored ones, whatever the visitor sent. A
/// visitor sees what the panel shows (D2), so a filter that hides nodes cannot be left out.
type StoredFilters = Option<crate::dashboards::graph_filters::GraphFilters>;

/// Runs `work` on the result `id` of the link of `token` (`link_result`) for a visitor, for the
/// groups of `levels` (which must be the panel's, `visitor_levels`) and with the panel's stored
/// filters: in one of the organization's visitor slots (`SharingState::public_run`) and the
/// visitors' turns of held-result work, so visitors never keep the organization's members
/// waiting.
async fn visitor_work<T: Send + 'static>(
    state: &AppState,
    info: &RequestInfo,
    token: &str,
    id: &str,
    levels: &[crate::graph_hold::groups::Level],
    work: impl FnOnce(&crate::graph_hold::Held, StoredFilters, &crate::graph_hold::groups::Work) -> ApiResult<T>
    + Send
    + 'static,
) -> ApiResult<T> {
    use super::graph_results::{Lane, blocking_within, work_for};
    let LinkResult { held, org_id, levels: saved, filters: stored } = link_result(state, info, token, id).await?;
    visitor_levels(levels, &saved)?;
    let filters = stored.map(held_filters).transpose()?;
    // The query timeout; the work stops when the visitor goes away (`_cancel`). The filters are
    // the panel's own, checked when it was saved: within the ceilings, not the organization's
    // limits of today, which may have been lowered since (as for a stored panel's members).
    let (mut limits, _cancel) = work_for(state, &org_id).await?;
    limits.limits = crate::dashboards::graph_filters::Limits::CEILING;
    let slot = state.sharing.public_run(&org_id).await?;
    // The organization's slot goes with the work, as the lane's turn does: a visitor who leaves
    // frees neither while the work runs.
    blocking_within(Lane::Visitors, state.sharing.public_wait(), sharing::busy, move || {
        let _slot = slot;
        work(&held, filters, &limits)
    })
    .await
}

/// A public link's held result with the link's organization, and the levels and filters saved
/// with its panel.
struct LinkResult {
    held: std::sync::Arc<crate::graph_hold::Held>,
    org_id: String,
    levels: Vec<crate::graph_hold::groups::Level>,
    filters: StoredFilters,
}

/// The part of a panel's stored filters a visitor's held result works out (`groups::held_part`).
/// A hiding set with a filter that runs in the browser only is refused for this panel
/// (`422 graph.filter_unsupported`): leaving it out would show what the panel hides (D2).
fn held_filters(
    set: crate::dashboards::graph_filters::GraphFilters,
) -> ApiResult<crate::dashboards::graph_filters::GraphFilters> {
    crate::graph_hold::groups::held_part(set).map_err(super::graph_stream::unsupported_filter)
}

/// The result `id` when the link of `token` works now and holds it for one of its panels, with
/// the link's organization and the panel's saved levels and stored filters.
async fn link_result(state: &AppState, info: &RequestInfo, token: &str, id: &str) -> ApiResult<LinkResult> {
    use crate::graph_hold::{Gone, Origin, Owner};
    let (row, link) = open_link(state, info, token).await?;
    let now = state.clock.monotonic_ms();
    let held = state
        .graph_results
        .get(id, now, |o| matches!(o, Owner::Link { link_id, .. } if *link_id == row.id))
        .map_err(Gone::error)?;
    // It must still be what the panel shows: the same stored content and values (M7). A changed
    // dashboard, panel or variable releases it; the next visitor reads again.
    let (mut levels, mut filters) = (Vec::new(), None);
    let current = match &held.owner {
        Owner::Link { panel_id, .. } => match link.panels.iter().position(|p| p.panel.id == *panel_id) {
            Some(at) => {
                let options = &link.panels[at].panel.options;
                levels = crate::dashboards::panel_options::graph_levels(options);
                filters = crate::dashboards::graph_filters::of_options(options);
                Some(content_hash(&link, at, &current_variables(&link.model, &row.variables()?))?)
            }
            None => None,
        },
        Owner::Person { .. } => None,
    };
    let same =
        matches!((&held.origin, current), (Origin::Link { key }, Some(hash)) if key.starts_with(&format!("{hash}:")));
    if !same {
        state.graph_results.remove(id);
        return Err(Gone::Gone.error());
    }
    Ok(LinkResult { held, org_id: row.org_id, levels, filters })
}

/// A hash of what a public link's panel `at` shows: the stored dashboard, the panel and the
/// values of its variables. Part of the key its held result is kept under.
fn content_hash(link: &OpenLink, at: usize, variables: &BTreeMap<String, Value>) -> ApiResult<String> {
    let content = serde_json::to_vec(&(&link.model, &link.panels[at].panel, variables)).map_err(internal)?;
    Ok(hex::encode(sha2::Sha256::digest(&content)))
}

/// Visitors see the groups as the panel shows them (D18, "Gruppieren ändern: nein"): by label,
/// or by the levels saved with the panel (frame 15).
fn visitor_levels(
    levels: &[crate::graph_hold::groups::Level],
    saved: &[crate::graph_hold::groups::Level],
) -> ApiResult<()> {
    use crate::graph_hold::groups::Level;
    let by_label = levels.iter().all(|l| *l == Level::Label) && levels.len() <= 1;
    if by_label || (!saved.is_empty() && levels == saved) {
        Ok(())
    } else {
        Err(ApiError::forbidden("visitors of a public link see the groups as the panel shows them"))
    }
}

async fn public_result_status(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path((token, id)): Path<(String, String)>,
) -> Response {
    let answer = async {
        let LinkResult { held, filters: stored, .. } = link_result(&state, &info, &token, &id).await?;
        let mut status = super::graph_results::status_of(&state, &held);
        // Its counts and schema keep to the panel's stored filters, as its groups do (D2).
        if let Some(set) = stored.map(held_filters).transpose()? {
            let h = held.clone();
            let shown = super::graph_results::blocking_within(
                super::graph_results::Lane::Visitors,
                state.sharing.public_wait(),
                sharing::busy,
                move || crate::graph_hold::groups::shown_of(&h, &set),
            )
            .await?;
            if let Some(shown) = shown {
                (status.nodes, status.edges, status.schema) = (shown.nodes, shown.edges, shown.schema);
                // Nothing that grows with or names what is hidden: no memory, and of the notices
                // only that the read ended early.
                status.bytes = None;
                status.notices = status.notices.map(super::graph_stream::notices_within_hiding);
            }
        }
        Ok::<_, ApiError>(Json(status))
    };
    public(answer.await)
}

async fn public_result_summary(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path((token, id)): Path<(String, String)>,
    body: Result<JsonBody<crate::graph_hold::groups::SummaryRequest>, ApiError>,
) -> Response {
    let answer = async {
        let JsonBody(mut req) = body?;
        let levels = req.levels.clone();
        let summary = visitor_work(&state, &info, &token, &id, &levels, move |h, filters, work| {
            use crate::graph_hold::groups;
            req.filters = filters;
            groups::summary_with(h, &req, groups::no_partitions(), work)
        })
        .await?;
        Ok::<_, ApiError>(Json(summary))
    };
    public(answer.await)
}

async fn public_result_open(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path((token, id)): Path<(String, String)>,
    body: Result<JsonBody<crate::graph_hold::groups::OpenRequest>, ApiError>,
) -> Response {
    let answer = async {
        let JsonBody(mut req) = body?;
        let levels = req.levels.clone();
        let lines = visitor_work(&state, &info, &token, &id, &levels, move |h, filters, work| {
            req.filters = filters;
            super::graph_results::opened_body(h, &req, work)
        })
        .await?;
        Ok::<_, ApiError>(super::graph_results::lines_response(lines))
    };
    public(answer.await)
}

async fn public_result_search(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path((token, id)): Path<(String, String)>,
    body: Result<JsonBody<crate::graph_hold::groups::SearchRequest>, ApiError>,
) -> Response {
    let answer = async {
        let JsonBody(mut req) = body?;
        let levels = req.levels.clone();
        let found = visitor_work(&state, &info, &token, &id, &levels, move |h, filters, work| {
            use crate::graph_hold::groups;
            req.filters = filters;
            groups::search_with(h, &req, groups::no_partitions(), work)
        })
        .await?;
        Ok::<_, ApiError>(Json(found))
    };
    public(answer.await)
}

/// A page of the held result's tables for a visitor (D18): the tables of the groups as the panel
/// shows them.
async fn public_result_rows(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path((token, id)): Path<(String, String)>,
    body: Result<JsonBody<crate::graph_hold::rows::RowsRequest>, ApiError>,
) -> Response {
    let answer = async {
        let JsonBody(mut req) = body?;
        let levels = req.levels.clone();
        let rows = visitor_work(&state, &info, &token, &id, &levels, move |h, filters, work| {
            use crate::graph_hold::{groups, rows};
            // The panel's stored filters, never the visitor's (D2).
            req.filters = filters;
            rows::rows_with(h, &req, groups::no_partitions(), work)
        })
        .await?;
        Ok::<_, ApiError>(Json(rows))
    };
    public(answer.await)
}

/// Where a link or snapshot stands. `expired` and `revoked` ones are deleted 30 days later.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ShareStatus {
    Active,
    /// Not served now (`suspendedReason`); works again once the cause is gone, until it expires.
    Suspended,
    Expired,
    Revoked,
}

/// A public link as its creator and the organization's admins see it; the token is shown once,
/// when the link is made.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PublicLink {
    pub id: String,
    pub dashboard_id: String,
    /// Absent when the caller may not read the dashboard.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub dashboard_title: Option<String>,
    pub created_by: Option<String>,
    pub created_by_name: Option<String>,
    pub created_at: i64,
    pub expires_at: i64,
    /// How far back a visitor may look: any range from `now - maxWindowMs` to now.
    pub max_window_ms: i64,
    /// The range the page opens with.
    pub time_range: SharedTimeRange,
    /// The fixed variable values.
    #[cfg_attr(test, ts(type = "Record<string, unknown>"))]
    pub variables: BTreeMap<String, Value>,
    /// Page loads by visitors; nothing else about them is kept.
    pub views: i64,
    pub last_viewed_at: Option<i64>,
    pub revoked_at: Option<i64>,
    pub status: ShareStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub suspended_reason: Option<SuspendedReason>,
}

/// `POST /orgs/{orgId}/dashboards/{dashboardId}/public-links`: every field may be left out.
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreatePublicLink {
    /// Unix milliseconds; default 30 days from now, at most `sharing.max_expiry_days` from now.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub expires_at: Option<i64>,
    /// Default 7 days; 1 minute up to `sharing.max_expiry_days`.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub max_window_ms: Option<i64>,
    /// Default: the dashboard's range.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub time_range: Option<SharedTimeRange>,
    /// Default: the dashboard's current values. Constants are the dashboard's own.
    #[serde(default)]
    #[cfg_attr(test, ts(optional, type = "Record<string, unknown>"))]
    pub variables: Option<BTreeMap<String, Value>>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CreatedPublicLink {
    pub link: PublicLink,
    /// The link's token, shown this once: the page is `/public/dashboards/{token}`.
    pub token: String,
}

/// `PATCH` of a link or snapshot: a new expiry, at most `sharing.max_expiry_days` from now.
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeExpiry {
    pub expires_at: i64,
}

/// `GET /public/dashboards/{token}`.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PublicLinkView {
    pub dashboard: PublicDashboard,
    pub time_range: SharedTimeRange,
    pub max_window_ms: i64,
    pub expires_at: i64,
    /// The server's clock now: the window is counted from it, so the page counts its ranges from
    /// it too instead of from a browser clock that may be off.
    pub now: i64,
}

/// `POST /public/dashboards/{token}/panels/{panelId}/query`: the time range is all a visitor may
/// choose; any other field is refused.
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PublicPanelQuery {
    pub time_range: TimeRange,
}

/// A snapshot without its contents. `status` and `suspendedReason` only for its creator and the
/// organization's admins.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SnapshotSummary {
    pub id: String,
    pub dashboard_id: String,
    /// Absent when the caller may not read the dashboard.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub dashboard_title: Option<String>,
    /// Absent when the caller may not read the dashboard: by default it is the dashboard's title.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub title: Option<String>,
    pub public: bool,
    pub created_by: Option<String>,
    pub created_by_name: Option<String>,
    pub created_at: i64,
    pub expires_at: i64,
    /// The absolute range the panels ran for.
    pub time_range: TimeRange,
    pub size_bytes: i64,
    pub views: i64,
    pub last_viewed_at: Option<i64>,
    pub revoked_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub status: Option<ShareStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub suspended_reason: Option<SuspendedReason>,
}

/// `POST /orgs/{orgId}/dashboards/{dashboardId}/snapshots`.
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateSnapshot {
    /// Default: the dashboard's title.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub title: Option<String>,
    /// The absolute range every panel runs for.
    pub time_range: TimeRange,
    /// Default: the dashboard's current values.
    #[serde(default)]
    #[cfg_attr(test, ts(optional, type = "Record<string, unknown>"))]
    pub variables: Option<BTreeMap<String, Value>>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub expires_at: Option<i64>,
    /// A public snapshot gets a token; it needs `dashboards:public`. Default `false`.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub public: bool,
    /// What the canvas of a network or hierarchy panel with a held graph result draws, by panel
    /// id (board Graph087, D19): its levels, divided and open groups and pulled-out nodes. The
    /// snapshot keeps that view of the result, not the whole result; a large result of a panel
    /// without one keeps its overview by label.
    #[serde(default)]
    #[cfg_attr(test, ts(optional, type = "Record<string, unknown>"))]
    pub graph_views: Option<BTreeMap<String, crate::graph_hold::frozen::FrozenView>>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CreatedSnapshot {
    pub snapshot: SnapshotSummary,
    /// A public snapshot's token, shown this once: the page is `/public/snapshots/{token}`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub token: Option<String>,
    /// What the snapshot keeps differently from the canvas, by panel: a view frozen by label
    /// instead of its own levels says why (board Graph087, frame 28). The frozen graph carries
    /// the same notice.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<PanelNotice>>", optional))]
    pub notices: Vec<PanelNotice>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PanelNotice {
    pub panel_id: String,
    pub notice: crate::shapes::Notice,
}

/// `GET /orgs/{orgId}/snapshots/{snapshotId}`: the snapshot with the dashboard as it was shared
/// and the frozen answers by panel id.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SnapshotView {
    pub snapshot: SnapshotSummary,
    #[cfg_attr(test, ts(type = "PublicDashboard"))]
    pub dashboard: Box<RawValue>,
    #[cfg_attr(test, ts(type = "Record<string, QueryResponse>"))]
    pub results: Box<RawValue>,
}

/// `GET /public/snapshots/{token}`.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PublicSnapshotView {
    pub title: String,
    pub time_range: TimeRange,
    pub created_at: i64,
    pub expires_at: i64,
    #[cfg_attr(test, ts(type = "PublicDashboard"))]
    pub dashboard: Box<RawValue>,
    #[cfg_attr(test, ts(type = "Record<string, QueryResponse>"))]
    pub results: Box<RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListQuery {
    limit: Option<u32>,
    cursor: Option<String>,
    /// Only the caller's own; organization admins see everyone's without it.
    mine: Option<bool>,
    dashboard_id: Option<String>,
}

pub(super) fn public_off() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "conflict", "public sharing is turned off for this server or organization")
        .because("sharing.public_off")
}

pub(super) fn sources_forbidden() -> ApiError {
    ApiError::forbidden("public sharing needs query rights on every data source of the dashboard's panels")
        .because("sharing.sources_forbidden")
}

pub(super) fn ended(status: ShareStatus) -> ApiError {
    match status {
        ShareStatus::Revoked => ApiError::new(StatusCode::CONFLICT, "conflict", "it was revoked; revoking is final")
            .because("sharing.revoked"),
        _ => ApiError::new(StatusCode::CONFLICT, "conflict", "it has expired").because("sharing.expired"),
    }
}

/// Revoked or expired, before any check of rights: what can no longer change.
pub(super) fn ended_status(revoked_at: Option<i64>, expires_at: i64, now: i64) -> Option<ShareStatus> {
    if revoked_at.is_some() {
        Some(ShareStatus::Revoked)
    } else if expires_at <= now {
        Some(ShareStatus::Expired)
    } else {
        None
    }
}

fn internal(e: impl std::fmt::Display) -> ApiError {
    ApiError::internal("sharing", e)
}

fn raw(text: String) -> ApiResult<Box<RawValue>> {
    RawValue::from_string(text).map_err(internal)
}

/// Whether the caller manages every link and snapshot of the organization.
pub(super) fn manages_all(ctx: &OrgCtx) -> bool {
    ctx.permissions.contains(&Permission::OrgWrite)
}

/// Whether the caller made it or manages all: who sees its status, changes and revokes it.
pub(super) fn manages(ctx: &OrgCtx, created_by: Option<&str>) -> bool {
    manages_all(ctx) || created_by == Some(ctx.user.id.as_str())
}

/// The dashboards among `ids` the caller may read, so lists name only those.
async fn readable_dashboards<'a>(
    state: &AppState,
    ctx: &OrgCtx,
    ids: impl Iterator<Item = &'a str>,
) -> ApiResult<BTreeSet<String>> {
    let mut out = BTreeSet::new();
    let ids: BTreeSet<&str> = ids.collect();
    for id in ids {
        match check_resource(&state.db, ctx, Permission::DashboardsRead, Resource::Dashboard(id)).await {
            Ok(()) => {
                out.insert(id.to_string());
            }
            Err(e) if matches!(e.status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(out)
}

/// The filter of a list: the caller's own rows unless they manage all of them and did not ask
/// for their own, and one dashboard's when named. Empty means no filter.
fn list_filter(ctx: &OrgCtx, q: &ListQuery) -> (String, String) {
    let mine = q.mine == Some(true) || !manages_all(ctx);
    let creator = if mine { ctx.user.id.clone() } else { String::new() };
    (creator, q.dashboard_id.clone().unwrap_or_default())
}

fn audit_actor<'a>(ctx: &'a OrgCtx, info: &'a RequestInfo, now: i64) -> Actor<'a> {
    Actor { user_id: &ctx.user.id, info, at_ms: now }
}

// Public links.

#[derive(sqlx::FromRow)]
struct LinkRow {
    id: String,
    org_id: String,
    dashboard_id: String,
    dashboard_title: String,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    expires_at: i64,
    max_window_ms: i64,
    time_from: String,
    time_to: String,
    variables: String,
    views: i64,
    last_viewed_at: Option<i64>,
    revoked_at: Option<i64>,
}

const LINK_COLUMNS: &str = "SELECT l.id, l.org_id, l.dashboard_id, d.title AS dashboard_title, l.created_by, \
     u.name AS created_by_name, l.created_at, l.expires_at, l.max_window_ms, l.time_from, l.time_to, l.variables, \
     l.views, l.last_viewed_at, l.revoked_at FROM public_links l JOIN dashboards d ON d.id = l.dashboard_id \
     LEFT JOIN users u ON u.id = l.created_by";

impl LinkRow {
    fn variables(&self) -> ApiResult<BTreeMap<String, Value>> {
        serde_json::from_str(&self.variables).map_err(internal)
    }

    fn time_range(&self) -> SharedTimeRange {
        SharedTimeRange { from: self.time_from.clone(), to: self.time_to.clone() }
    }

    fn view(&self, readable: bool, status: (ShareStatus, Option<SuspendedReason>)) -> ApiResult<PublicLink> {
        Ok(PublicLink {
            id: self.id.clone(),
            dashboard_id: self.dashboard_id.clone(),
            dashboard_title: readable.then(|| self.dashboard_title.clone()),
            created_by: self.created_by.clone(),
            created_by_name: self.created_by_name.clone(),
            created_at: self.created_at,
            expires_at: self.expires_at,
            max_window_ms: self.max_window_ms,
            time_range: self.time_range(),
            variables: self.variables()?,
            views: self.views,
            last_viewed_at: self.last_viewed_at,
            revoked_at: self.revoked_at,
            status: status.0,
            suspended_reason: status.1,
        })
    }
}

async fn fetch_link(conn: &mut sqlx::AnyConnection, org_id: &str, id: &str) -> ApiResult<Option<LinkRow>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!("{LINK_COLUMNS} WHERE l.org_id = $1 AND l.id = $2")))
        .bind(org_id)
        .bind(id)
        .fetch_optional(conn)
        .await?)
}

/// A link that works now, with its creator's context, the dashboard and its panels.
struct OpenLink {
    ctx: OrgCtx,
    model: model::DashboardModel,
    panels: Vec<SharedPanel>,
}

pub(super) type Closed = (ShareStatus, Option<SuspendedReason>);

/// Every check a link passes before it is served, or where it stands instead. For visitors
/// (`equalize`) the checks of the creator run for revoked and expired links too, so they cannot
/// tell those apart from a suspended link by how long the answer takes; lists skip that work.
async fn evaluate_link(state: &AppState, row: &LinkRow, equalize: bool) -> ApiResult<Result<OpenLink, Closed>> {
    let ended = ended_status(row.revoked_at, row.expires_at, state.clock.now_ms());
    if let (Some(status), false) = (ended, equalize) {
        return Ok(Err((status, None)));
    }
    let gate = sharing::creator_gate(state, &row.org_id, row.created_by.as_deref(), &row.dashboard_id).await?;
    let open = match gate {
        Gate::Open(ctx, model) => {
            let panels = shared_panels(state, &row.org_id, &model).await?;
            // The sources the link's values pick count, not only the defaults: a creator who may
            // no longer query a picked one, or whose pick went to the trash, suspends the link.
            let values = current_variables(&model, &row.variables()?);
            if sharing::may_query_all(state, &ctx, &shared_sources(&model, &panels, &values)).await?
                && crate::routes::query::picks_hold(state, &ctx, &model, &values).await?
            {
                Ok(OpenLink { ctx: *ctx, model: *model, panels })
            } else {
                Err((ShareStatus::Suspended, Some(SuspendedReason::CreatorRights)))
            }
        }
        Gate::Suspended(reason) => Err((ShareStatus::Suspended, Some(reason))),
    };
    Ok(match ended {
        Some(status) => Err((status, None)),
        None => open,
    })
}

/// The sources a shared dashboard runs: its panels' and those of the options queries that its
/// variables at "All" need (`query::all_sources`). The creator must be able to query them all.
fn shared_sources(
    model: &model::DashboardModel,
    panels: &[SharedPanel],
    values: &BTreeMap<String, Value>,
) -> BTreeSet<String> {
    let uses = Value::Array(panels.iter().map(|p| crate::routes::query::panel_uses(&p.panel)).collect());
    // `$name` targets count with the source the shared values pick (`query::chosen_sources`).
    let chosen = crate::routes::query::chosen_sources(model, values);
    let mut sources = panel_sources(model, panels, &chosen);
    sources.extend(crate::routes::query::all_sources(model, values, &uses));
    sources
}

async fn link_status(state: &AppState, row: &LinkRow) -> ApiResult<Closed> {
    Ok(match evaluate_link(state, row, false).await? {
        Ok(_) => (ShareStatus::Active, None),
        Err(closed) => closed,
    })
}

async fn create_link(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    caller: Option<Extension<TokenCaller>>,
    Path((_, dashboard_id)): Path<(String, String)>,
    JsonBody(body): JsonBody<CreatePublicLink>,
) -> ApiResult<(StatusCode, Json<CreatedPublicLink>)> {
    // Only a signed-in person publishes: an API token is no one to answer for it.
    refuse_tokens(caller.as_deref())?;
    let now = state.clock.now_ms();
    let model = readable_model(&state, &ctx, &dashboard_id).await?;
    if !sharing::public_enabled(&state, &ctx.org_id).await? {
        return Err(public_off());
    }
    let expires_at = sharing::expiry(&state, body.expires_at, now).await?;
    let max_window_ms = sharing::window(body.max_window_ms, sharing::max_expiry_days(&state).await?)?;
    let range = match body.time_range {
        Some(range) => {
            let value = serde_json::to_value(&range).map_err(internal)?;
            model::check_time_range(&value).map_err(|e| {
                ApiError::validation(format!("timeRange {e}")).with_field("timeRange").because("sharing.range_invalid")
            })?;
            range
        }
        None => SharedTimeRange { from: model.time_range.from.clone(), to: model.time_range.to.clone() },
    };
    let variables = body.variables.unwrap_or_else(|| default_variables(&model));
    check_variables(&variables)?;
    // A saved or shared "All" is filled in when the panels run (`expand_all`).
    resolve_variables(&model, &without_all(&model, &variables))?;
    // A data source the shared values pick needs the creator's own query right (as it runs).
    crate::routes::query::picked_sources(&state, &ctx, &model, &variables).await?;
    let panels = shared_panels(&state, &ctx.org_id, &model).await?;
    if !sharing::may_query_all(&state, &ctx, &shared_sources(&model, &panels, &variables)).await? {
        return Err(sources_forbidden());
    }
    let (token, token_hash) = sharing::new_token();
    let id = new_id();
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query(
        "INSERT INTO public_links (id, org_id, dashboard_id, token_hash, created_by, created_at, expires_at, \
         max_window_ms, time_from, time_to, variables) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(&id)
    .bind(&ctx.org_id)
    .bind(&dashboard_id)
    .bind(&token_hash)
    .bind(&ctx.user.id)
    .bind(now)
    .bind(expires_at)
    .bind(max_window_ms)
    .bind(&range.from)
    .bind(&range.to)
    .bind(serde_json::to_string(&variables).map_err(internal)?)
    .execute(&mut *tx)
    .await?;
    let summary = json!({ "dashboardId": dashboard_id, "expiresAt": expires_at, "maxWindowMs": max_window_ms });
    let actor = audit_actor(&ctx, &info, now);
    audit(&mut tx, &actor, Some(&ctx.org_id), "public_link.created", ("public_link", &id), summary).await?;
    let row = fetch_link(&mut tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    let link = row.view(true, (ShareStatus::Active, None))?;
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(CreatedPublicLink { link, token })))
}

/// The sharing switches and limits in effect for an organization (`GET /orgs/{orgId}/sharing`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SharingLimits {
    /// `sharing.public_enabled`.
    server_public: bool,
    /// `sharing.org_public_enabled`; an organization can only turn public sharing off.
    org_public: bool,
    /// `sharing.max_expiry_days`.
    max_expiry_days: i64,
    /// `sharing.snapshot_max_bytes`.
    snapshot_max_bytes: usize,
}

/// What the Share dialog needs to say what is possible, for every member: the settings
/// themselves are readable only with `settings:read`, and these four values are no secret to
/// someone who would meet them as refusals anyway.
async fn limits(State(state): State<AppState>, Extension(ctx): Extension<OrgCtx>) -> ApiResult<Json<SharingLimits>> {
    let server_public = crate::settings::get(&state, "sharing.public_enabled").await?.as_bool().unwrap_or(false);
    let org_public =
        crate::settings::get_org(&state, &ctx.org_id, "sharing.org_public_enabled").await?.as_bool().unwrap_or(true);
    Ok(Json(SharingLimits {
        server_public,
        org_public,
        max_expiry_days: sharing::max_expiry_days(&state).await?,
        snapshot_max_bytes: sharing::snapshot_max_bytes(&state).await?,
    }))
}

async fn list_links(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(q): QueryParams<ListQuery>,
) -> ApiResult<Json<Page<PublicLink>>> {
    let paging = Paging::new(q.limit, q.cursor.as_deref())?;
    let (creator, dashboard) = list_filter(&ctx, &q);
    current_views(&state).await;
    let rows: Vec<LinkRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{LINK_COLUMNS} WHERE l.org_id = $1 AND (l.created_at < $2 OR (l.created_at = $2 AND l.id < $3)) \
         AND ($4 = '' OR l.created_by = $4) AND ($5 = '' OR l.dashboard_id = $5) \
         ORDER BY l.created_at DESC, l.id DESC LIMIT $6"
    )))
    .bind(&ctx.org_id)
    .bind(paging.before_time())
    .bind(paging.before_id())
    .bind(&creator)
    .bind(&dashboard)
    .bind(paging.fetch_limit())
    .fetch_all(&state.db)
    .await?;
    let readable = readable_dashboards(&state, &ctx, rows.iter().map(|r| r.dashboard_id.as_str())).await?;
    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        items.push(row.view(readable.contains(&row.dashboard_id), link_status(&state, row).await?)?);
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
) -> ApiResult<Json<PublicLink>> {
    // Keeping a public link longer is publishing: a person's decision, not a token's.
    refuse_tokens(caller.as_deref())?;
    // The answer shows the views counted so far.
    current_views(&state).await;
    let now = state.clock.now_ms();
    let expires_at = sharing::expiry(&state, Some(body.expires_at), now).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let row = managed_link(&mut tx, &ctx, &id).await?;
    if let Some(status) = ended_status(row.revoked_at, row.expires_at, now) {
        return Err(ended(status));
    }
    sqlx::query("UPDATE public_links SET expires_at = $1 WHERE org_id = $2 AND id = $3")
        .bind(expires_at)
        .bind(&ctx.org_id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let summary = json!({ "dashboardId": row.dashboard_id, "from": row.expires_at, "to": expires_at });
    let actor = audit_actor(&ctx, &info, now);
    audit(&mut tx, &actor, Some(&ctx.org_id), "public_link.expiry_changed", ("public_link", &id), summary).await?;
    let row = fetch_link(&mut tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    crate::db::commit(tx).await?;
    let readable = readable_dashboards(&state, &ctx, std::iter::once(row.dashboard_id.as_str())).await?;
    let status = link_status(&state, &row).await?;
    Ok(Json(row.view(!readable.is_empty(), status)?))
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
    sqlx::query("UPDATE public_links SET revoked_at = $1, revoked_by = $2 WHERE org_id = $3 AND id = $4")
        .bind(now)
        .bind(&ctx.user.id)
        .bind(&ctx.org_id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let summary = json!({ "dashboardId": row.dashboard_id, "createdBy": row.created_by, "views": row.views });
    let actor = audit_actor(&ctx, &info, now);
    audit(&mut tx, &actor, Some(&ctx.org_id), "public_link.revoked", ("public_link", &id), summary).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The headers of every public answer, refusals included: never kept by a browser or proxy,
/// never sent on as a referrer, never indexed.
pub(super) fn public(answer: impl IntoResponse) -> Response {
    let mut res = answer.into_response();
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(HeaderName::from_static("x-robots-tag"), HeaderValue::from_static("noindex"));
    res
}

/// The hash of a public token that exists, counted against the client address and the token; an
/// unknown one counts against the address alone and answers `unavailable`. A token whose row was
/// deleted within 90 days (`share_tombstones`) counts as known, so old links people still open do
/// not use up their address's budget; it answers `unavailable` too.
pub(super) async fn known_token(
    state: &AppState,
    info: &RequestInfo,
    token: &str,
    sql: &'static str,
) -> ApiResult<String> {
    known_token_as(state, info, token, sql, Admission::Page).await
}

/// Which budget a request to a known token counts against.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Admission {
    /// Pages and panel answers (`Sharing::admit_known`).
    Page,
    /// Map images and map information (`Sharing::admit_known_map`).
    Map,
}

async fn known_token_as(
    state: &AppState,
    info: &RequestInfo,
    token: &str,
    sql: &'static str,
    admission: Admission,
) -> ApiResult<String> {
    state.sharing.check_address(state, info)?;
    let found = match sharing::token_hash(token) {
        Some(hash) => {
            let (n,): (i64,) = sqlx::query_as(sql).bind(&hash).fetch_one(&state.db).await?;
            let (gone,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM share_tombstones WHERE token_hash = $1")
                .bind(&hash)
                .fetch_one(&state.db)
                .await?;
            (n > 0 || gone > 0).then_some((hash, n > 0))
        }
        None => None,
    };
    let Some((hash, exists)) = found else {
        state.sharing.unknown(state, info);
        return Err(unavailable());
    };
    match admission {
        Admission::Page => state.sharing.admit_known(state, info, &hash).await?,
        Admission::Map => state.sharing.admit_known_map(state, info, &hash)?,
    }
    if !exists {
        return Err(unavailable());
    }
    Ok(hash)
}

const LINK_EXISTS: &str = "SELECT COUNT(*) FROM public_links WHERE token_hash = $1";
const SNAPSHOT_EXISTS: &str = "SELECT COUNT(*) FROM snapshots WHERE token_hash = $1 AND public = 1";

/// The link of `token` when it works now; `unavailable` for every other token, whatever the
/// reason.
async fn open_link(state: &AppState, info: &RequestInfo, token: &str) -> ApiResult<(LinkRow, OpenLink)> {
    let hash = known_token(state, info, token, LINK_EXISTS).await?;
    open_link_by_hash(state, &hash).await
}

/// The link of a known token's hash when it works now; `unavailable` otherwise.
async fn open_link_by_hash(state: &AppState, hash: &str) -> ApiResult<(LinkRow, OpenLink)> {
    let row: Option<LinkRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!("{LINK_COLUMNS} WHERE l.token_hash = $1")))
        .bind(hash)
        .fetch_optional(&state.db)
        .await?;
    let row = row.ok_or_else(unavailable)?;
    let open = evaluate_link(state, &row, true).await?.map_err(|_| unavailable())?;
    Ok((row, open))
}

/// The id of the link of `token` when it works now and shows a map (a map panel, or a graph
/// panel with the layout "Karte", `crate::map::shows_map`); `unavailable` otherwise, whatever the
/// reason. For the map images such a panel loads besides its data (`routes::map`): a link reaches
/// only what one of its panels needs.
/// Counted in a budget of its own per address and token (`Sharing::admit_known_map`); a link
/// found to show a map is taken as such for `sharing::MAP_LINK_TTL_MS` without checking it again.
pub(super) async fn link_showing_map(state: &AppState, info: &RequestInfo, token: &str) -> ApiResult<String> {
    let hash = known_token_as(state, info, token, LINK_EXISTS, Admission::Map).await?;
    let now = state.clock.monotonic_ms();
    if let Some(link_id) = state.sharing.map_link(&hash, now) {
        return Ok(link_id);
    }
    let (row, link) = open_link_by_hash(state, &hash).await?;
    if link.panels.iter().any(|p| crate::map::shows_map(&p.panel.kind, &p.panel.options)) {
        state.sharing.remember_map_link(&hash, &row.id, now);
        Ok(row.id)
    } else {
        Err(unavailable())
    }
}

/// Writes the page loads counted so far before a list shows them; a failed write leaves them for
/// the next one and the list shows what is written.
pub(super) async fn current_views(state: &AppState) {
    if let Err(e) = sharing::flush_views(state).await {
        tracing::debug!("writing the views of shared dashboards: {}", e.message);
    }
}

async fn public_link(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path(token): Path<String>,
) -> Response {
    public(link_page(&state, &info, &token).await)
}

async fn link_page(state: &AppState, info: &RequestInfo, token: &str) -> ApiResult<Json<PublicLinkView>> {
    let (row, link) = open_link(state, info, token).await?;
    // Counted in memory and written in batches: a page load writes nothing itself.
    state.sharing.count_view(state, sharing::Viewed::Link, &row.id);
    let variables = current_variables(&link.model, &row.variables()?);
    Ok(Json(PublicLinkView {
        dashboard: sharing::public_dashboard(&link.model, &link.panels, &variables),
        time_range: row.time_range(),
        max_window_ms: row.max_window_ms,
        expires_at: row.expires_at,
        now: state.clock.now_ms(),
    }))
}

async fn public_panel_query(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path((token, panel_id)): Path<(String, String)>,
    body: Result<JsonBody<PublicPanelQuery>, ApiError>,
) -> Response {
    public(match body {
        Ok(JsonBody(body)) => panel_answer(&state, &info, &token, &panel_id, body).await,
        Err(e) => Err(e),
    })
}

async fn panel_answer(
    state: &AppState,
    info: &RequestInfo,
    token: &str,
    panel_id: &str,
    body: PublicPanelQuery,
) -> ApiResult<Response> {
    let (row, link) = open_link(state, info, token).await?;
    let panel = link.panels.iter().find(|p| p.panel.id == panel_id).ok_or_else(unavailable)?;
    sharing::check_window(body.time_range, row.max_window_ms, state.clock.now_ms())?;
    let range = sharing::round_range(body.time_range);
    let variables = current_variables(&link.model, &row.variables()?);
    // The same answer for the same dashboard and panel as stored now (variables, constants and
    // linked content included), with the link's values, and range is reused for a while, so
    // visitors cannot make the server run the steps over and over.
    let content = serde_json::to_vec(&(&link.model, &panel.panel, &variables)).map_err(internal)?;
    let key = sharing::ShownKey {
        link_id: row.id.clone(),
        panel_id: panel_id.to_string(),
        content: hex::encode(sha2::Sha256::digest(&content)),
        from: range.from,
        to: range.to,
    };
    let chosen = crate::routes::query::chosen_sources(&link.model, &variables);
    let rights = sharing::ShownRights::of(state, &link.ctx, &link.model, &panel.panel, &chosen);
    if let Some(body) = state.sharing.shown(state, &key, &rights) {
        return Ok(json_body(body));
    }
    let req = PanelQueryRequest {
        time_range: range,
        cursors: BTreeMap::new(),
        limit: None,
        interval_ms: None,
        max_data_points: None,
        variables,
        refresh: None,
    };
    // What runs for visitors is bounded apart from the creator's own work: a link's visitors may
    // run only so many distinct ranges a minute (refused at once, before they could queue), and
    // the organization's visitors only so many answers at once, in slots of their own: a request
    // waits a bounded time behind a bounded number of others, then is refused.
    state.sharing.admit_range(state, &row.id, range)?;
    let _slot = state.sharing.public_run(&row.org_id).await?;
    let owner = format!("public:{}", row.org_id);
    let started = std::time::Instant::now();
    let run = run_stored_panel(state, &link.ctx, &link.model, &panel.panel, req, AllRights::Query);
    // A creator who reaches the organization as server admin: what the run writes is marked so.
    let run = crate::audit::as_server_admin_if(link.ctx.via_server_admin(), run);
    let response = match crate::datasources::with_slot_owner(owner, run).await {
        Ok(response) => response,
        // A busy server says nothing about the link and may be asked again.
        Err(e) if e.code == "busy" => return Err(e),
        // A stored value that no longer fits the dashboard, or an options query for "All" that
        // failed: the link is broken, not the request. Its message, the variable and the source's
        // error are the creator's to see, never a visitor's.
        Err(_) => return Err(unavailable()),
    };
    let ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
    let run = crate::usage::PanelRun::of(&response, ms);
    crate::usage::record_panel(state, &row.org_id, &row.dashboard_id, panel_id, run).await;
    let (answer, keep) = sharing::shown_response(state, &panel.panel, response).await?;
    let body = axum::body::Bytes::from(serde_json::to_vec(&public_response(answer)).map_err(internal)?);
    // Only an answer every query of gave a result is reused; an error is this visitor's alone.
    if keep {
        let budget = sharing::shown_budget(state).await?;
        state.sharing.keep_shown(state, key, rights, body.clone(), budget);
    }
    Ok(json_body(body))
}

/// A JSON answer from its text, kept or just made.
fn json_body(body: axum::body::Bytes) -> Response {
    ([(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))], body).into_response()
}

// Snapshots.

#[derive(sqlx::FromRow)]
struct SnapshotRow {
    id: String,
    org_id: String,
    dashboard_id: String,
    dashboard_title: String,
    title: String,
    public: i64,
    created_by: Option<String>,
    created_by_name: Option<String>,
    created_at: i64,
    expires_at: i64,
    range_from: i64,
    range_to: i64,
    size_bytes: i64,
    views: i64,
    last_viewed_at: Option<i64>,
    revoked_at: Option<i64>,
    datasource_ids: String,
}

const SNAPSHOT_COLUMNS: &str = "SELECT s.id, s.org_id, s.dashboard_id, d.title AS dashboard_title, s.title, \
     s.public, s.created_by, u.name AS created_by_name, s.created_at, s.expires_at, s.range_from, s.range_to, \
     s.size_bytes, s.views, s.last_viewed_at, s.revoked_at, s.datasource_ids FROM snapshots s \
     JOIN dashboards d ON d.id = s.dashboard_id LEFT JOIN users u ON u.id = s.created_by";

impl SnapshotRow {
    fn view(&self, readable: bool, status: Option<Closed>) -> SnapshotSummary {
        SnapshotSummary {
            id: self.id.clone(),
            dashboard_id: self.dashboard_id.clone(),
            dashboard_title: readable.then(|| self.dashboard_title.clone()),
            title: readable.then(|| self.title.clone()),
            public: self.public != 0,
            created_by: self.created_by.clone(),
            created_by_name: self.created_by_name.clone(),
            created_at: self.created_at,
            expires_at: self.expires_at,
            time_range: TimeRange { from: self.range_from, to: self.range_to },
            size_bytes: self.size_bytes,
            views: self.views,
            last_viewed_at: self.last_viewed_at,
            revoked_at: self.revoked_at,
            status: status.map(|s| s.0),
            suspended_reason: status.and_then(|s| s.1),
        }
    }
}

/// Where a snapshot stands. Only a public one can be suspended: an internal one is seen with the
/// viewer's own read right on the dashboard. For visitors (`equalize`) a public one's creator is
/// checked even when it was revoked or has expired, so the time of the answer does not tell those
/// apart; lists skip that work.
async fn snapshot_status(state: &AppState, row: &SnapshotRow, equalize: bool) -> ApiResult<Closed> {
    let ended = ended_status(row.revoked_at, row.expires_at, state.clock.now_ms());
    if row.public == 0 || (ended.is_some() && !equalize) {
        return Ok(ended.map_or((ShareStatus::Active, None), |s| (s, None)));
    }
    let open = match sharing::creator_gate(state, &row.org_id, row.created_by.as_deref(), &row.dashboard_id).await? {
        Gate::Open(ctx, _) => {
            let sources: BTreeSet<String> = serde_json::from_str(&row.datasource_ids).map_err(internal)?;
            if sharing::may_query_all(state, &ctx, &sources).await? {
                (ShareStatus::Active, None)
            } else {
                (ShareStatus::Suspended, Some(SuspendedReason::CreatorRights))
            }
        }
        Gate::Suspended(reason) => (ShareStatus::Suspended, Some(reason)),
    };
    Ok(ended.map_or(open, |s| (s, None)))
}

/// The status of `row` for `ctx`: only its creator and the organization's admins see it.
async fn status_for(state: &AppState, ctx: &OrgCtx, row: &SnapshotRow) -> ApiResult<Option<Closed>> {
    if manages(ctx, row.created_by.as_deref()) { Ok(Some(snapshot_status(state, row, false).await?)) } else { Ok(None) }
}

async fn fetch_snapshot(conn: &mut sqlx::AnyConnection, org_id: &str, id: &str) -> ApiResult<Option<SnapshotRow>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!("{SNAPSHOT_COLUMNS} WHERE s.org_id = $1 AND s.id = $2")))
        .bind(org_id)
        .bind(id)
        .fetch_optional(conn)
        .await?)
}

mod held_snapshot {
    //! Snapshots of graph panels whose results the canvas draws as held groups (board Graph087,
    //! frame 16, D19).

    use std::future::Future;

    use super::{internal, too_large};
    use crate::app::AppState;
    use crate::dashboards::model;
    use crate::error::{ApiError, ApiResult};
    use crate::graph_hold::frozen::{self, FrozenView};
    use crate::graph_hold::{HOLD_FROM_EDGES, HOLD_FROM_NODES, HoldLimits, tap};
    use crate::shapes::{QueryOutcome, QueryResponse, QueryResult};

    /// The panels that read graphs as a stream and draw held results as groups
    /// (`GRAPH_STREAM_PANELS` in `ui/src/features/datasources/reading.ts`).
    pub const GROUPED_PANELS: &[&str] = &["network", "hierarchy"];

    /// Runs `run` as a streamed graph read: within the hold limits of the organization instead
    /// of the source's answer limits, with its memory counted against the held results'. A full
    /// server refuses (`graph.hold_busy`) instead of waiting.
    pub async fn read<T>(state: &AppState, org_id: &str, run: impl Future<Output = T>) -> ApiResult<T> {
        let limits = HoldLimits::load(state, org_id).await?;
        crate::routes::graph_stream::check_room(state, &limits, None)?;
        Ok(tap::run(tap::StreamTap::new(limits.caps()), run).await)
    }

    /// An open group whose closing makes a snapshot fit: id, caption and the bytes closing it
    /// saves, confirmed by freezing the view without it.
    pub type FitBy = (String, String, usize);

    /// The open groups of a frozen view: id, caption and the bytes they seem to add.
    type OpenGroups = Vec<(String, String, usize)>;

    /// Open groups confirmed by freezing again without them, the smallest first (frame 16).
    const MAX_FIT_TRIES: usize = 3;

    /// The text a panel's answer is stored as: a graph too large to go to the browser whole is
    /// frozen as `view` draws it (the first such graph of the panel, as its canvas draws it;
    /// others by label with nothing open), every other answer as it is. When the text is longer
    /// than `room`, with the open group whose closing makes it fit, if one does.
    pub async fn frozen_text(
        state: &AppState,
        response: QueryResponse,
        panel: &model::Panel,
        view: Option<&FrozenView>,
        drawn: frozen::Drawn,
        room: usize,
    ) -> ApiResult<Frozen> {
        use crate::routes::graph_results::{Lane, blocking_in};
        let order: Vec<String> = panel.targets.iter().map(|t| t.ref_id.clone()).collect();
        let view = view.cloned();
        // Within the time queries may take, waiting for a turn included, as a panel's steps
        // (`sharing::shown_response_as`); a request that went away stops the freeze.
        let secs = crate::settings::get(state, "datasources.query_timeout_secs").await?.as_u64().unwrap_or(30);
        let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let _cancel = crate::sharing::CancelOnDrop(cancelled.clone());
        let stop = frozen::Stop::new(secs, cancelled);
        let work = blocking_in(Lane::Members, move || freeze_response(response, &order, view, drawn, room, &stop));
        match tokio::time::timeout(std::time::Duration::from_secs(secs), work).await {
            Ok(done) => done,
            Err(_) => Err(frozen::timed_out(secs)),
        }
    }

    /// A panel's answer as stored: its text, the open group whose closing makes it fit (when
    /// it does not), and why its view was frozen by label, if it was.
    pub type Frozen = (String, Option<FitBy>, Option<crate::shapes::Notice>);

    /// The partitions of `view`'s community and component levels: the ones kept on the held
    /// result the creator's canvas draws (`FrozenView::result`, the creator's own result of this
    /// panel, read for the snapshot's range and values, `request`), when the creator may have
    /// them worked out (`graph_results::may_work_out`).
    /// Nothing is worked out here: a level without a kept partition leaves the view by label.
    pub async fn kept_parts(
        state: &AppState,
        ctx: &crate::authz::OrgCtx,
        dashboard_id: &str,
        panel_id: &str,
        view: &FrozenView,
        request: &str,
    ) -> ApiResult<frozen::Parts> {
        use crate::graph_hold::Origin;
        if !view.levels.iter().any(crate::graph_hold::groups::Level::is_partition) {
            return Ok(frozen::Parts::None);
        }
        let Some(id) = view.result.as_deref() else { return Ok(frozen::Parts::None) };
        let mine = |o: &crate::graph_hold::Owner| crate::routes::graph_results::is_mine(o, ctx);
        let Ok(held) = state.graph_results.get(id, state.clock.monotonic_ms(), mine) else {
            return Ok(frozen::Parts::None);
        };
        if !matches!(&held.origin, Origin::Panel { dashboard_id: d, panel_id: p } if d == dashboard_id && p == panel_id)
        {
            return Ok(frozen::Parts::None);
        }
        // Read for another range or other values, its groups are not the snapshot's.
        if held.request.as_deref() != Some(request) {
            return Ok(frozen::Parts::None);
        }
        match crate::routes::graph_results::may_work_out(state, ctx, &held).await {
            Ok(()) => {}
            Err(e) if e.status == axum::http::StatusCode::FORBIDDEN => return Ok(frozen::Parts::Forbidden),
            Err(e) => return Err(e),
        }
        let mut parts = crate::graph_hold::groups::Partitions::new();
        for (at, level) in view.levels.iter().enumerate() {
            let Some(key) = level.partition_key() else { continue };
            let Some(part) = held.partition(&key) else { return Ok(frozen::Parts::None) };
            parts.insert(at, part);
        }
        Ok(frozen::Parts::Kept { held, parts })
    }

    fn freeze_response(
        response: QueryResponse,
        order: &[String],
        view: Option<FrozenView>,
        drawn: frozen::Drawn,
        room: usize,
        stop: &frozen::Stop,
    ) -> ApiResult<Frozen> {
        let large = |o: &QueryOutcome| {
            matches!(o, QueryOutcome::Ok { result: QueryResult::Graph { graph }, .. }
                if graph.nodes.len() > HOLD_FROM_NODES || graph.edges.len() > HOLD_FROM_EDGES)
        };
        let first = order.iter().find(|r| response.results.get(*r).is_some_and(large)).cloned();
        let mut results = serde_json::Map::new();
        // The view's graph, to freeze it again without one of its open groups.
        let mut drawn_as: Option<(String, frozen::Freezer, OpenGroups)> = None;
        // The panel's filters and partitions go with its first large graph; the filters with
        // every other one too.
        let (filters, filters_refused) = (drawn.filters.clone(), drawn.filters_refused);
        let mut drawn = Some(drawn);
        let mut notice = None;
        for (ref_id, outcome) in response.results {
            if !large(&outcome) {
                results.insert(ref_id, serde_json::to_value(&outcome).map_err(internal)?);
                continue;
            }
            let QueryOutcome::Ok { result: QueryResult::Graph { graph }, .. } = outcome else { continue };
            let complete = !graph.notices.iter().flatten().any(|n| n.code == "graph.incomplete");
            let mine = first.as_deref() == Some(ref_id.as_str());
            let fallback = FrozenView::default();
            let shown = if mine { view.as_ref().unwrap_or(&fallback) } else { &fallback };
            let with = if mine {
                drawn.take().unwrap_or_default()
            } else {
                frozen::Drawn { filters: filters.clone(), filters_refused, ..frozen::Drawn::default() }
            };
            let freezer = frozen::Freezer::new(graph, complete, shown, with)?;
            let frozen = freezer.freeze(stop)?;
            results
                .insert(ref_id.clone(), serde_json::json!({ "result": { "shape": "graph", "graph": frozen.graph } }));
            if mine {
                notice = freezer.notice().cloned();
                drawn_as = Some((ref_id, freezer, frozen.groups));
            }
        }
        let mut out = serde_json::Map::new();
        out.insert("results".into(), serde_json::Value::Object(results));
        if let Some(options) = response.panel_options {
            out.insert("panelOptions".into(), serde_json::to_value(options).map_err(internal)?);
        }
        // The length first, so the held graph goes before the text is made when the text fits.
        let len = json_len(&out)?;
        // `take()`, not `drawn_as`: a guarded arm moves its value only when the guard holds, so the
        // held graph would live on through `to_string` when the text fits (the common case). The
        // taken value is dropped at the end of this statement, before the text is made.
        let fit = match drawn_as.take() {
            Some((ref_id, freezer, groups)) if len > room => {
                let now = json_len(&out["results"][&ref_id]["result"]["graph"])?;
                fit_by(&freezer, now, &groups, len - room, stop)?
            }
            _ => None,
        };
        Ok((serde_json::to_string(&out).map_err(internal)?, fit, notice))
    }

    /// The length of `value` as JSON text, without making the text.
    fn json_len(value: &impl serde::Serialize) -> ApiResult<usize> {
        struct Count(usize);
        impl std::io::Write for Count {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0 += bytes.len();
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut count = Count(0);
        serde_json::to_writer(&mut count, value).map_err(internal)?;
        Ok(count.0)
    }

    /// The smallest open group whose closing saves at least `over` bytes of the frozen graph that
    /// takes `now` bytes: the groups that seem to, smallest first, each frozen again without it
    /// (closing a group gives the edges between the others more room, so its own bytes are not
    /// all it saves), at most `MAX_FIT_TRIES`. The size is known already, so running out of time
    /// here only means no group is named: a try starts only while a quarter of the time is left,
    /// and stops an eighth before the freeze's own end. A request that went away still ends it.
    fn fit_by(
        freezer: &frozen::Freezer,
        now: usize,
        groups: &[(String, String, usize)],
        over: usize,
        stop: &frozen::Stop,
    ) -> ApiResult<Option<FitBy>> {
        let mut seem: Vec<&(String, String, usize)> = groups.iter().filter(|g| g.2 >= over).collect();
        seem.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
        let inner = stop.sooner(stop.total() / 8);
        for (group, caption, _) in seem.into_iter().take(MAX_FIT_TRIES) {
            if stop.left() < stop.total() / 4 {
                break;
            }
            let without = match freezer.without(group, &inner) {
                Ok(without) => without,
                Err(_) if !stop.is_cancelled() && inner.left().is_zero() => break,
                Err(e) => return Err(e),
            };
            let saved = now.saturating_sub(json_len(&without.graph)?);
            if saved >= over {
                return Ok(Some((group.clone(), caption.clone(), saved)));
            }
        }
        Ok(None)
    }

    /// `sharing.snapshot_too_large`, naming the open group of `panel_id` whose closing makes the
    /// snapshot fit (`frozen_text`), if one does (frame 16, "Snapshot zu groß").
    pub fn too_large_by(max: usize, size: usize, panel_id: &str, fit: Option<&FitBy>) -> ApiError {
        match fit.filter(|g| size.saturating_sub(g.2) <= max) {
            Some((group, caption, bytes)) => too_large(max)
                .param("size", size)
                .param("panelId", panel_id)
                .param("group", group)
                .param("groupCaption", caption)
                .param("groupBytes", bytes),
            None => too_large(max).param("size", size),
        }
    }

    #[cfg(test)]
    mod tests {
        use std::collections::BTreeMap;

        use serde_json::json;

        use super::*;
        use crate::shapes::{Edge, GraphSet, Node};

        /// Ten nodes each of A, B and C; 20 edges join A to C and 20 join B to C.
        fn three() -> GraphSet {
            let node = |i: usize, label: &str| Node {
                id: format!("n{i:02}"),
                labels: vec![label.to_string()],
                properties: BTreeMap::from([("name".to_string(), json!(format!("{label} {i:02}")))]),
            };
            let edge = |i: usize, from: usize, to: usize| Edge {
                id: format!("e{i:02}"),
                edge_type: "KAUFT".into(),
                from: format!("n{from:02}"),
                to: format!("n{to:02}"),
                properties: BTreeMap::new(),
            };
            let nodes = (0..30).map(|i| node(i, ["A", "B", "C"][i / 10])).collect();
            let edges = (0..40).map(|i| edge(i, i % 20, 20 + i % 10)).collect();
            GraphSet { nodes, edges, ..GraphSet::default() }
        }

        #[test]
        fn the_group_named_to_close_is_confirmed_by_freezing_without_it() {
            // A and B come first; C, opened with 10 free edges, gives each pair 5 of its 20.
            let open = |group: &str, edges: Option<usize>| frozen::OpenView {
                group: group.into(),
                max: 10,
                partial: false,
                edges,
            };
            let view = FrozenView {
                open: vec![open("g:A", None), open("g:B", None), open("g:C", Some(10))],
                ..FrozenView::default()
            };
            let stop = frozen::Stop::new(60, std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));
            let freezer = frozen::Freezer::new(three(), true, &view, frozen::Drawn::default()).unwrap();
            let frozen = freezer.freeze(&stop).unwrap();
            let now = serde_json::to_string(&frozen.graph).unwrap().len();
            let size = |group: &str| frozen.groups.iter().find(|g| g.0 == group).unwrap().2;
            // Closing A gives its 5 edges to B and C: it saves less than its own bytes.
            let without_a = serde_json::to_string(&freezer.without("g:A", &stop).unwrap().graph).unwrap().len();
            let saved_a = now - without_a;
            assert!(saved_a < size("g:A"), "saved {saved_a}, counted {}", size("g:A"));
            // So a cap A only seems to meet names C, the group whose closing really saves enough.
            let over = saved_a + 1;
            assert!(size("g:A") >= over && size("g:B") >= over);
            // A and B are tried first (they seem smaller) and each saves less than is needed.
            assert!(size("g:A") <= size("g:C") && size("g:B") <= size("g:C"));
            let without_b = serde_json::to_string(&freezer.without("g:B", &stop).unwrap().graph).unwrap().len();
            assert!(now - without_b < over, "B saves {}", now - without_b);
            let fit = fit_by(&freezer, now, &frozen.groups, over, &stop).unwrap().unwrap();
            assert_eq!(fit.0, "g:C");
            let without_c = serde_json::to_string(&freezer.without("g:C", &stop).unwrap().graph).unwrap().len();
            assert_eq!(fit.2, now - without_c);
            // When no group's closing saves enough, none is named.
            assert!(fit_by(&freezer, now, &frozen.groups, now, &stop).unwrap().is_none());
            assert!(!too_large_by(10, 20, "g1", None).reason.unwrap().params.contains_key("group"));
        }

        #[test]
        fn confirming_a_group_gives_up_on_time_but_not_on_a_request_that_went_away() {
            let open = |group: &str, edges: Option<usize>| frozen::OpenView {
                group: group.into(),
                max: 10,
                partial: false,
                edges,
            };
            let view = FrozenView {
                open: vec![open("g:A", None), open("g:B", None), open("g:C", Some(10))],
                ..FrozenView::default()
            };
            let freezer = frozen::Freezer::new(three(), true, &view, frozen::Drawn::default()).unwrap();
            let frozen = freezer.freeze(&frozen::Stop::never()).unwrap();
            let now = json_len(&frozen.graph).unwrap();
            // Less than a quarter of the time left: the size is known, so no group, no 504.
            let late = frozen::Stop::with_left(60, std::time::Duration::from_secs(10), false);
            assert!(fit_by(&freezer, now, &frozen.groups, 1, &late).unwrap().is_none());
            // Time up inside a try (a stop of no time passes the quarter check): no group either.
            let up = frozen::Stop::with_left(0, std::time::Duration::ZERO, false);
            assert!(fit_by(&freezer, now, &frozen.groups, 1, &up).unwrap().is_none());
            // The request went away: the freeze ends with it.
            let gone = frozen::Stop::with_left(60, std::time::Duration::from_secs(60), true);
            assert_eq!(fit_by(&freezer, now, &frozen.groups, 1, &gone).err().unwrap().code, "query_timeout");
            // With time and the request there, the smallest group that saves 1 byte is named.
            let fine = frozen::Stop::with_left(60, std::time::Duration::from_secs(60), false);
            assert!(fit_by(&freezer, now, &frozen.groups, 1, &fine).unwrap().is_some());
        }
    }
}

fn too_large(max: usize) -> ApiError {
    ApiError::validation(format!("the snapshot would be larger than {max} bytes"))
        .because("sharing.snapshot_too_large")
        .param("max", max)
}

async fn create_snapshot(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    caller: Option<Extension<TokenCaller>>,
    Path((_, dashboard_id)): Path<(String, String)>,
    JsonBody(body): JsonBody<CreateSnapshot>,
) -> ApiResult<(StatusCode, Json<CreatedSnapshot>)> {
    let now = state.clock.now_ms();
    if body.public {
        // Only a signed-in person publishes: an API token is no one to answer for it.
        refuse_tokens(caller.as_deref())?;
    }
    let model = readable_model(&state, &ctx, &dashboard_id).await?;
    if body.public {
        ctx.check(Permission::DashboardsPublic)?;
        if !sharing::public_enabled(&state, &ctx.org_id).await? {
            return Err(public_off());
        }
    } else {
        check_resource(&state.db, &ctx, Permission::DashboardsShare, Resource::Dashboard(&dashboard_id)).await?;
    }
    let title = match &body.title {
        Some(raw) => super::clean_name(raw, "title")?,
        None => model.title.clone(),
    };
    crate::datasources::check_range(body.time_range)?;
    // An internal snapshot is for people who could open the dashboard anyway: it stays a week
    // unless asked for longer.
    let default_days = if body.public { sharing::DEFAULT_EXPIRY_DAYS } else { sharing::DEFAULT_INTERNAL_SNAPSHOT_DAYS };
    let expires_at = sharing::expiry_or(&state, body.expires_at, now, default_days).await?;
    // Every snapshot runs all panel queries and keeps its results: the organization's caps are
    // checked before anything runs (and again before it is stored), and each person's snapshots
    // are counted once the cheap checks passed.
    let caps = sharing::snapshot_caps(&state).await?;
    sharing::check_snapshot_caps(&mut *state.db.acquire().await?, &ctx.org_id, caps, 0).await?;
    let variables = body.variables.clone().unwrap_or_else(|| default_variables(&model));
    check_variables(&variables)?;
    // A saved or shared "All" is filled in when the panels run (`expand_all`).
    resolve_variables(&model, &without_all(&model, &variables))?;
    // A data source the shared values pick needs the creator's own query right (as it runs).
    crate::routes::query::picked_sources(&state, &ctx, &model, &variables).await?;
    let panels = shared_panels(&state, &ctx.org_id, &model).await?;
    let sources = shared_sources(&model, &panels, &variables);
    if body.public && !sharing::may_query_all(&state, &ctx, &sources).await? {
        return Err(sources_forbidden());
    }
    let max = sharing::snapshot_max_bytes(&state).await?;
    let dashboard = serde_json::to_string(&sharing::public_dashboard(&model, &panels, &variables)).map_err(internal)?;
    let mut size = dashboard.len();
    if size > max {
        return Err(too_large(max));
    }
    let views = body.graph_views.clone().unwrap_or_default();
    for (panel_id, view) in &views {
        view.check()?;
        // A view draws no more than its panel's places (board Graph087, D19).
        let panel = panels.iter().find(|p| p.panel.id == *panel_id);
        if let Some(p) = panel {
            view.check_places(sharing::node_limit(&p.panel))?;
        }
        // A public snapshot keeps the panel's groups, by label or by its saved levels: groups by
        // another property would show its values, which the panel may not show (D2).
        if body.public {
            let saved =
                panel.map(|p| crate::dashboards::panel_options::graph_levels(&p.panel.options)).unwrap_or_default();
            view.check_visitor_levels(&saved)?;
        }
    }
    state.sharing.admit_snapshot(&state, &ctx.user.id)?;
    // The answers by panel id, written out as they come so the size is known before the next runs.
    let mut results = String::from("{");
    let mut notices = Vec::new();
    // What the panels are read for, to match the creator's held results (`kept_parts`).
    let values = sharing::current_variables(&model, &variables);
    for p in panels.iter().filter(|p| !p.panel.targets.is_empty()) {
        // Each value takes at least two bytes of JSON, so a query never needs more rows than half
        // of what is left: one panel cannot hold more than the cap in memory.
        let rows = u32::try_from((max - size) / 2).unwrap_or(u32::MAX).max(1);
        let req = PanelQueryRequest {
            time_range: body.time_range,
            cursors: BTreeMap::new(),
            limit: Some(rows),
            interval_ms: None,
            max_data_points: None,
            variables: variables.clone(),
            refresh: None,
        };
        let rights = if body.public { AllRights::Query } else { AllRights::Reader };
        // A network or hierarchy panel reads as the canvas does (a stream within the hold limits)
        // and keeps a large result as the view its canvas draws (board Graph087, D19).
        let grouped = held_snapshot::GROUPED_PANELS.contains(&p.panel.kind.as_str());
        let run = run_stored_panel(&state, &ctx, &model, &p.panel, req, rights);
        let ran = if grouped { held_snapshot::read(&state, &ctx.org_id, run).await? } else { run.await };
        // A failed "All" keeps its source's words only for a creator who may read or query that
        // source (`query::for_reader`); the answers themselves are stored neutral below.
        let response = match ran {
            Ok(response) => response,
            Err(e) => return Err(crate::routes::query::reader_request_error(&state, &ctx, &model, e).await?),
        };
        let drawn = if grouped { sharing::Drawn::Groups } else { sharing::Drawn::Nodes };
        let response = public_response(sharing::shown_response_as(&state, &p.panel, response, drawn).await?.0);
        let key = serde_json::to_string(&p.panel.id).map_err(internal)?;
        let (text, fit) = if grouped {
            // The bytes the panel's text may take for the snapshot to fit.
            let room = max.saturating_sub(size + key.len() + 2);
            let view = views.get(&p.panel.id);
            // The panel's stored filters (D2: it holds only what the panel shows) and the
            // partitions the creator's canvas draws its community and component levels with.
            // A hiding set a held result cannot work out keeps nothing of the graph (D2), and
            // the snapshot says so for this panel; the others are kept as they are.
            let (filters, filters_refused) = match crate::dashboards::graph_filters::of_options(&p.panel.options)
                .map(crate::graph_hold::groups::held_part)
            {
                Some(Ok(set)) => (Some(set), false),
                Some(Err(_)) => (None, true),
                None => (None, false),
            };
            let parts = match view {
                Some(view) => {
                    let request = crate::graph_hold::request_key(&p.panel, &body.time_range, &values);
                    held_snapshot::kept_parts(&state, &ctx, &dashboard_id, &p.panel.id, view, &request).await?
                }
                None => crate::graph_hold::frozen::Parts::None,
            };
            let drawn = crate::graph_hold::frozen::Drawn { filters, parts, filters_refused };
            let (text, fit, by_label) =
                held_snapshot::frozen_text(&state, response, &p.panel, view, drawn, room).await?;
            if let Some(notice) = by_label {
                notices.push(PanelNotice { panel_id: p.panel.id.clone(), notice });
            }
            (text, fit)
        } else {
            (serde_json::to_string(&response).map_err(internal)?, None)
        };
        size += key.len() + text.len() + 2;
        if size > max {
            return Err(held_snapshot::too_large_by(max, size, &p.panel.id, fit.as_ref()));
        }
        if results.len() > 1 {
            results.push(',');
        }
        results.push_str(&key);
        results.push(':');
        results.push_str(&text);
    }
    results.push('}');
    let size_bytes = i64::try_from(dashboard.len() + results.len()).unwrap_or(i64::MAX);
    let (token, token_hash) = if body.public {
        let (token, hash) = sharing::new_token();
        (Some(token), Some(hash))
    } else {
        (None, None)
    };
    let id = new_id();
    let mut tx = crate::db::begin(&state.db).await?;
    // Concurrent snapshots of one organization are stored one after the other, so together they
    // stay within the caps.
    crate::authz::lock_org(&mut tx, &ctx.org_id).await?;
    sharing::check_snapshot_caps(&mut tx, &ctx.org_id, caps, size_bytes).await?;
    sqlx::query(
        "INSERT INTO snapshots (id, org_id, dashboard_id, title, public, token_hash, created_by, created_at, \
         expires_at, range_from, range_to, model, results, datasource_ids, size_bytes) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)",
    )
    .bind(&id)
    .bind(&ctx.org_id)
    .bind(&dashboard_id)
    .bind(&title)
    .bind(i64::from(body.public))
    .bind(token_hash.as_deref())
    .bind(&ctx.user.id)
    .bind(now)
    .bind(expires_at)
    .bind(body.time_range.from)
    .bind(body.time_range.to)
    .bind(&dashboard)
    .bind(&results)
    .bind(serde_json::to_string(&sources).map_err(internal)?)
    .bind(size_bytes)
    .execute(&mut *tx)
    .await?;
    let summary = json!({ "dashboardId": dashboard_id, "public": body.public, "expiresAt": expires_at,
                          "sizeBytes": size_bytes });
    let actor = audit_actor(&ctx, &info, now);
    audit(&mut tx, &actor, Some(&ctx.org_id), "snapshot.created", ("snapshot", &id), summary).await?;
    let row = fetch_snapshot(&mut tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    let snapshot = row.view(true, Some((ShareStatus::Active, None)));
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(CreatedSnapshot { snapshot, token, notices })))
}

/// One page of snapshots. `open_only` leaves out revoked and expired ones (the per-dashboard list
/// readers see).
async fn snapshot_page(
    state: &AppState,
    ctx: &OrgCtx,
    paging: &Paging,
    creator: &str,
    dashboard: &str,
    open_only: bool,
) -> ApiResult<Page<SnapshotSummary>> {
    current_views(state).await;
    let open = if open_only { "AND s.revoked_at IS NULL AND s.expires_at > $7" } else { "AND $7 = $7" };
    let rows: Vec<SnapshotRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{SNAPSHOT_COLUMNS} WHERE s.org_id = $1 AND (s.created_at < $2 OR (s.created_at = $2 AND s.id < $3)) \
         AND ($4 = '' OR s.created_by = $4) AND ($5 = '' OR s.dashboard_id = $5) {open} \
         ORDER BY s.created_at DESC, s.id DESC LIMIT $6"
    )))
    .bind(&ctx.org_id)
    .bind(paging.before_time())
    .bind(paging.before_id())
    .bind(creator)
    .bind(dashboard)
    .bind(paging.fetch_limit())
    .bind(state.clock.now_ms())
    .fetch_all(&state.db)
    .await?;
    let readable = readable_dashboards(state, ctx, rows.iter().map(|r| r.dashboard_id.as_str())).await?;
    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        items.push(row.view(readable.contains(&row.dashboard_id), status_for(state, ctx, row).await?));
    }
    Ok(paging.page(items, |s: &SnapshotSummary| (s.created_at, s.id.as_str())))
}

async fn list_snapshots(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    QueryParams(q): QueryParams<ListQuery>,
) -> ApiResult<Json<Page<SnapshotSummary>>> {
    let paging = Paging::new(q.limit, q.cursor.as_deref())?;
    let (creator, dashboard) = list_filter(&ctx, &q);
    Ok(Json(snapshot_page(&state, &ctx, &paging, &creator, &dashboard, false).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DashboardListQuery {
    limit: Option<u32>,
    cursor: Option<String>,
}

/// The open snapshots of one dashboard, for everyone who may read it: what they could open.
async fn dashboard_snapshots(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, dashboard_id)): Path<(String, String)>,
    QueryParams(q): QueryParams<DashboardListQuery>,
) -> ApiResult<Json<Page<SnapshotSummary>>> {
    let paging = Paging::new(q.limit, q.cursor.as_deref())?;
    if !crate::authz::resource_exists(&state.db, &ctx.org_id, Resource::Dashboard(&dashboard_id)).await? {
        return Err(ApiError::not_found());
    }
    check_resource(&state.db, &ctx, Permission::DashboardsRead, Resource::Dashboard(&dashboard_id)).await?;
    Ok(Json(snapshot_page(&state, &ctx, &paging, "", &dashboard_id, true).await?))
}

async fn get_snapshot(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<Json<SnapshotView>> {
    let now = state.clock.now_ms();
    let row =
        fetch_snapshot(&mut *state.db.acquire().await?, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    if ended_status(row.revoked_at, row.expires_at, now).is_some() {
        return Err(ApiError::not_found());
    }
    check_resource(&state.db, &ctx, Permission::DashboardsRead, Resource::Dashboard(&row.dashboard_id)).await?;
    let (dashboard, results): (String, String) =
        sqlx::query_as("SELECT model, results FROM snapshots WHERE org_id = $1 AND id = $2")
            .bind(&ctx.org_id)
            .bind(&id)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(ApiError::not_found)?;
    state.sharing.count_view(&state, sharing::Viewed::Snapshot, &id);
    let status = status_for(&state, &ctx, &row).await?;
    Ok(Json(SnapshotView { snapshot: row.view(true, status), dashboard: raw(dashboard)?, results: raw(results)? }))
}

/// A snapshot the caller manages. Members who may read the dashboard see its snapshots, but
/// change and revoke only their own.
async fn managed_snapshot(
    state: &AppState,
    conn: &mut sqlx::AnyConnection,
    ctx: &OrgCtx,
    id: &str,
) -> ApiResult<SnapshotRow> {
    let row = fetch_snapshot(conn, &ctx.org_id, id).await?.ok_or_else(ApiError::not_found)?;
    if !manages(ctx, row.created_by.as_deref()) {
        let readable = readable_dashboards(state, ctx, std::iter::once(row.dashboard_id.as_str())).await?;
        return Err(if readable.is_empty() {
            ApiError::not_found()
        } else {
            ApiError::forbidden("only its creator or an organization admin changes or revokes a snapshot")
        });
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
) -> ApiResult<Json<SnapshotSummary>> {
    // Keeping a snapshot longer is a person's decision, not a token's.
    refuse_tokens(caller.as_deref())?;
    // The answer shows the views counted so far.
    current_views(&state).await;
    let now = state.clock.now_ms();
    let expires_at = sharing::expiry(&state, Some(body.expires_at), now).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let row = managed_snapshot(&state, &mut tx, &ctx, &id).await?;
    if let Some(status) = ended_status(row.revoked_at, row.expires_at, now) {
        return Err(ended(status));
    }
    sqlx::query("UPDATE snapshots SET expires_at = $1 WHERE org_id = $2 AND id = $3")
        .bind(expires_at)
        .bind(&ctx.org_id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let summary = json!({ "dashboardId": row.dashboard_id, "from": row.expires_at, "to": expires_at });
    let actor = audit_actor(&ctx, &info, now);
    audit(&mut tx, &actor, Some(&ctx.org_id), "snapshot.expiry_changed", ("snapshot", &id), summary).await?;
    let row = fetch_snapshot(&mut tx, &ctx.org_id, &id).await?.ok_or_else(ApiError::not_found)?;
    crate::db::commit(tx).await?;
    let readable = readable_dashboards(&state, &ctx, std::iter::once(row.dashboard_id.as_str())).await?;
    let status = snapshot_status(&state, &row, false).await?;
    Ok(Json(row.view(!readable.is_empty(), Some(status))))
}

async fn revoke_snapshot(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    let row = managed_snapshot(&state, &mut tx, &ctx, &id).await?;
    if row.revoked_at.is_some() {
        return Err(ended(ShareStatus::Revoked));
    }
    // The frozen results and the dashboard as shared go at once: nobody can open them again, and
    // the bytes no longer count against the organization's cap. The row stays listed until the
    // cleanup deletes it.
    sqlx::query(
        "UPDATE snapshots SET revoked_at = $1, revoked_by = $2, results = '{}', model = '{}' WHERE org_id = $3 AND id = $4",
    )
        .bind(now)
        .bind(&ctx.user.id)
        .bind(&ctx.org_id)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let summary = json!({ "dashboardId": row.dashboard_id, "public": row.public != 0, "createdBy": row.created_by,
                          "views": row.views });
    let actor = audit_actor(&ctx, &info, now);
    audit(&mut tx, &actor, Some(&ctx.org_id), "snapshot.revoked", ("snapshot", &id), summary).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn public_snapshot(
    State(state): State<AppState>,
    Extension(info): Extension<RequestInfo>,
    Path(token): Path<String>,
) -> Response {
    public(public_snapshot_page(&state, &info, &token).await)
}

async fn public_snapshot_page(
    state: &AppState,
    info: &RequestInfo,
    token: &str,
) -> ApiResult<Json<PublicSnapshotView>> {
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
    let (dashboard, results): (String, String) = sqlx::query_as("SELECT model, results FROM snapshots WHERE id = $1")
        .bind(&row.id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(unavailable)?;
    state.sharing.count_view(state, sharing::Viewed::Snapshot, &row.id);
    Ok(Json(PublicSnapshotView {
        title: row.title,
        time_range: TimeRange { from: row.range_from, to: row.range_to },
        created_at: row.created_at,
        expires_at: row.expires_at,
        dashboard: raw(dashboard)?,
        results: raw(results)?,
    }))
}
