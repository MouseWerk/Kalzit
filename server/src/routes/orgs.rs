//! The organization itself, as its members see it.

use axum::extract::State;
use axum::http::Method;
use axum::{Extension, Json};
use serde::Serialize;

use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::authz::{Access, AccessVia, OrgCtx};
use crate::error::ApiResult;

pub fn routes() -> Vec<RouteDef> {
    vec![route(Method::GET, "/orgs/{orgId}", Access::OrgMember, current)]
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgView {
    id: String,
    name: String,
    role: String,
    /// What the caller may do here, so the UI can hide what would be refused anyway. The server
    /// checks every request regardless.
    permissions: Vec<&'static str>,
    /// How the caller reached the organization: `member`, or `serverAdmin` (their server-admin
    /// flag, with every permission; docs/api/access.md, "Server admins in every organization").
    via: AccessVia,
    /// Whether the caller is a member here; a server admin working through their reach may not be.
    member: bool,
}

async fn current(State(state): State<AppState>, Extension(ctx): Extension<OrgCtx>) -> ApiResult<Json<OrgView>> {
    let (name,): (String,) =
        sqlx::query_as("SELECT name FROM orgs WHERE id = $1").bind(&ctx.org_id).fetch_one(&state.db).await?;
    Ok(Json(OrgView {
        id: ctx.org_id,
        name,
        role: ctx.role,
        permissions: ctx.permissions.iter().map(|p| p.as_str()).collect(),
        via: ctx.via,
        member: ctx.member,
    }))
}
