//! Built-in and custom roles of an organization (docs/api/access.md, "Roles").

use std::collections::BTreeSet;

use axum::extract::{Path, State};
use axum::http::{Method, StatusCode};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::support::{Actor, QueryParams, audit, clean_text, conflict, is_unique_violation};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::authz::{
    Access, BuiltinRole, OrgCtx, Permission, RoleInfo, ensure_holds, lock_org, lock_role, resolve_role,
};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::shapes::Page;

/// Bounds the roles list, which is answered in one page.
pub(crate) const MAX_CUSTOM_ROLES: i64 = 100;
pub(crate) const MAX_DESCRIPTION_CHARS: usize = 500;

pub fn routes() -> Vec<RouteDef> {
    use Access::Org;
    use Permission::{RolesRead, RolesWrite};
    vec![
        route(Method::GET, "/orgs/{orgId}/roles", Org(RolesRead), list),
        route(Method::POST, "/orgs/{orgId}/roles", Org(RolesWrite), create).changes_rights().rights(),
        route(Method::PATCH, "/orgs/{orgId}/roles/{roleId}", Org(RolesWrite), update).changes_rights().rights(),
        route(Method::DELETE, "/orgs/{orgId}/roles/{roleId}", Org(RolesWrite), delete).changes_rights().rights(),
        route(Method::GET, "/orgs/{orgId}/roles/{roleId}/holders", Org(RolesRead), holders),
    ]
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Role {
    /// The built-in name or the custom role's id; what members and teams store as their role.
    id: String,
    name: String,
    description: String,
    builtin: bool,
    permissions: Vec<&'static str>,
    /// `null` for built-in roles.
    created_at: Option<i64>,
}

fn names(permissions: &BTreeSet<Permission>) -> Vec<&'static str> {
    permissions.iter().map(|p| p.as_str()).collect()
}

/// Built-ins first (strongest first), then custom roles by name. The list is bounded by
/// `MAX_CUSTOM_ROLES`, so it is one page.
async fn list(State(state): State<AppState>, Extension(ctx): Extension<OrgCtx>) -> ApiResult<Json<Page<Role>>> {
    let mut items: Vec<Role> = BuiltinRole::ALL
        .iter()
        .map(|r| Role {
            id: r.as_str().into(),
            name: r.as_str().into(),
            description: String::new(),
            builtin: true,
            permissions: names(&r.permissions()),
            created_at: None,
        })
        .collect();
    let mut custom: Vec<(String, String, String, i64)> =
        sqlx::query_as("SELECT id, name, description, created_at FROM roles WHERE org_id = $1")
            .bind(&ctx.org_id)
            .fetch_all(&state.db)
            .await?;
    custom.sort_by(|a, b| crate::collation::compare(&a.1, &b.1).then_with(|| a.0.cmp(&b.0)));
    for (id, name, description, created_at) in custom {
        let permissions = resolve_role(&state.db, &ctx.org_id, &id).await?.map(|r| r.permissions).unwrap_or_default();
        items.push(Role {
            id,
            name,
            description,
            builtin: false,
            permissions: names(&permissions),
            created_at: Some(created_at),
        });
    }
    Ok(Json(Page { items, next_cursor: None }))
}

pub(crate) fn parse_permissions(raw: &[String]) -> ApiResult<BTreeSet<Permission>> {
    raw.iter()
        .map(|p| match Permission::parse(p) {
            // Owners alone may delete the organization; a custom role would make owners outside
            // the last-owner rule.
            Some(Permission::OrgDelete) => {
                Err(ApiError::validation("org:delete belongs to owners only").with_field("permissions"))
            }
            Some(permission) => Ok(permission),
            None => Err(ApiError::validation(format!("unknown permission {p}")).with_field("permissions")),
        })
        .collect()
}

pub(crate) fn clean_role_name(raw: &str) -> ApiResult<String> {
    let name = super::clean_name(raw, "name").map_err(|e| e.with_field("name"))?;
    // A custom role called "Admin" next to the built-in admin would mislead whoever assigns it.
    if BuiltinRole::parse(&name.to_lowercase()).is_some() {
        return Err(ApiError::validation("a built-in role has this name").with_field("name"));
    }
    Ok(name)
}

fn duplicate_name() -> ApiError {
    conflict("a role with this name exists already").with_field("name")
}

async fn load(conn: &mut sqlx::AnyConnection, org_id: &str, role_id: &str) -> ApiResult<Role> {
    let row: Option<(String, String, i64)> =
        sqlx::query_as("SELECT name, description, created_at FROM roles WHERE org_id = $1 AND id = $2")
            .bind(org_id)
            .bind(role_id)
            .fetch_optional(&mut *conn)
            .await?;
    let Some((name, description, created_at)) = row else { return Err(ApiError::not_found()) };
    let permissions = resolve_role(&mut *conn, org_id, role_id).await?.map(|r| r.permissions).unwrap_or_default();
    Ok(Role {
        id: role_id.into(),
        name,
        description,
        builtin: false,
        permissions: names(&permissions),
        created_at: Some(created_at),
    })
}

async fn write_permissions(
    conn: &mut sqlx::AnyConnection,
    role_id: &str,
    permissions: &BTreeSet<Permission>,
) -> ApiResult<()> {
    sqlx::query("DELETE FROM role_permissions WHERE role_id = $1").bind(role_id).execute(&mut *conn).await?;
    for p in permissions {
        sqlx::query("INSERT INTO role_permissions (role_id, permission) VALUES ($1, $2)")
            .bind(role_id)
            .bind(p.as_str())
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateRequest {
    name: String,
    #[serde(default)]
    description: String,
    permissions: Vec<String>,
}

async fn create(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(req): JsonBody<CreateRequest>,
) -> ApiResult<(StatusCode, Json<Role>)> {
    let name = clean_role_name(&req.name)?;
    let description =
        clean_text(&req.description, "description", MAX_DESCRIPTION_CHARS).map_err(|e| e.with_field("description"))?;
    let permissions = parse_permissions(&req.permissions)?;
    ensure_holds(&ctx.permissions, &permissions)?;

    let id = super::new_id();
    let now = state.clock.now_ms();
    let mut tx = crate::db::begin(&state.db).await?;
    lock_org(&mut tx, &ctx.org_id).await?;
    let (count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM roles WHERE org_id = $1").bind(&ctx.org_id).fetch_one(&mut *tx).await?;
    if count >= MAX_CUSTOM_ROLES {
        return Err(conflict(format!("an organization can have at most {MAX_CUSTOM_ROLES} custom roles")));
    }
    sqlx::query(
        "INSERT INTO roles (id, org_id, name, name_key, description, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(&id)
    .bind(&ctx.org_id)
    .bind(&name)
    .bind(name.to_lowercase())
    .bind(&description)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| if is_unique_violation(&e) { duplicate_name() } else { e.into() })?;
    write_permissions(&mut tx, &id, &permissions).await?;
    let actor = Actor { user_id: &ctx.user.id, info: &info, at_ms: now };
    let summary = json!({ "roleId": id, "permissions": names(&permissions) });
    audit(&mut tx, &actor, Some(&ctx.org_id), "role.created", ("role", &id), summary).await?;
    let role = load(&mut tx, &ctx.org_id, &id).await?;
    crate::db::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(role)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateRequest {
    name: Option<String>,
    description: Option<String>,
    permissions: Option<Vec<String>>,
}

/// The custom role `role_id` of the organization. Built-in roles cannot be changed, nor can roles
/// a provisioning set manages (unless unlocked).
async fn custom_role(conn: &mut sqlx::AnyConnection, org_id: &str, role_id: &str) -> ApiResult<RoleInfo> {
    if BuiltinRole::parse(role_id).is_some() {
        return Err(ApiError::forbidden("built-in roles cannot be changed"));
    }
    crate::provisioning::ensure_editable(&mut *conn, org_id, crate::provisioning::ResourceKind::Role, role_id).await?;
    // Locked, so a member cannot be given the role while it is changed or deleted.
    lock_role(conn, org_id, role_id).await?.ok_or_else(ApiError::not_found)
}

async fn update(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, role_id)): Path<(String, String)>,
    JsonBody(req): JsonBody<UpdateRequest>,
) -> ApiResult<Json<Role>> {
    let name = req.name.as_deref().map(clean_role_name).transpose()?;
    let description = req
        .description
        .as_deref()
        .map(|d| clean_text(d, "description", MAX_DESCRIPTION_CHARS).map_err(|e| e.with_field("description")))
        .transpose()?;
    let permissions = req.permissions.as_deref().map(parse_permissions).transpose()?;

    let mut tx = crate::db::begin(&state.db).await?;
    lock_org(&mut tx, &ctx.org_id).await?;
    let current = custom_role(&mut tx, &ctx.org_id, &role_id).await?;
    // Changing a role changes the rights of everyone holding it, in both directions.
    ensure_holds(&ctx.permissions, &current.permissions)?;
    let mut fields = Vec::new();
    if let Some(name) = &name {
        sqlx::query("UPDATE roles SET name = $1, name_key = $2 WHERE org_id = $3 AND id = $4")
            .bind(name)
            .bind(name.to_lowercase())
            .bind(&ctx.org_id)
            .bind(&role_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| if is_unique_violation(&e) { duplicate_name() } else { e.into() })?;
        fields.push("name");
    }
    if let Some(description) = &description {
        sqlx::query("UPDATE roles SET description = $1 WHERE org_id = $2 AND id = $3")
            .bind(description)
            .bind(&ctx.org_id)
            .bind(&role_id)
            .execute(&mut *tx)
            .await?;
        fields.push("description");
    }
    if let Some(permissions) = &permissions {
        ensure_holds(&ctx.permissions, permissions)?;
        write_permissions(&mut tx, &role_id, permissions).await?;
        fields.push("permissions");
    }
    if !fields.is_empty() {
        let actor = Actor { user_id: &ctx.user.id, info: &info, at_ms: state.clock.now_ms() };
        let mut summary = json!({ "roleId": role_id, "fields": fields });
        if let Some(permissions) = &permissions {
            summary["permissions"] = json!(names(permissions));
        }
        audit(&mut tx, &actor, Some(&ctx.org_id), "role.updated", ("role", &role_id), summary).await?;
    }
    let role = load(&mut tx, &ctx.org_id, &role_id).await?;
    crate::db::commit(tx).await?;
    Ok(Json(role))
}

/// Who holds a role: members (people), teams and service accounts (RG-43). Names of people only
/// for those who may read the members (`users:read`); the others get the counts.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Holders {
    member_count: i64,
    members: Option<Vec<Holder>>,
    teams: Vec<Holder>,
    service_accounts: Vec<Holder>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Holder {
    id: String,
    name: String,
}

async fn holders(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Path((_, role_id)): Path<(String, String)>,
) -> ApiResult<Json<Holders>> {
    if BuiltinRole::parse(&role_id).is_none() {
        let mut conn = state.db.acquire().await?;
        custom_role(&mut conn, &ctx.org_id, &role_id).await?;
    }
    // Technical accounts only for those who manage members, as in the members list (RG-41).
    let shows_technical = ctx.permissions.contains(&Permission::UsersWrite);
    let people: Vec<Holder> = sqlx::query_as(
        "SELECT u.id, u.name FROM org_members m JOIN users u ON u.id = m.user_id \
         WHERE m.org_id = $1 AND m.role = $2 AND u.service_account = 0 AND (u.technical = 0 OR $3 = 1) \
         ORDER BY u.name, u.id",
    )
    .bind(&ctx.org_id)
    .bind(&role_id)
    .bind(i64::from(shows_technical))
    .fetch_all(&state.db)
    .await?;
    let teams: Vec<Holder> = sqlx::query_as(
        "SELECT t.id, t.name FROM team_roles r JOIN teams t ON t.id = r.team_id \
         WHERE t.org_id = $1 AND r.role = $2 ORDER BY t.name, t.id",
    )
    .bind(&ctx.org_id)
    .bind(&role_id)
    .fetch_all(&state.db)
    .await?;
    let service_accounts: Vec<Holder> = sqlx::query_as(
        "SELECT u.id, u.name FROM org_members m JOIN users u ON u.id = m.user_id \
         WHERE m.org_id = $1 AND m.role = $2 AND u.service_account = 1 ORDER BY u.name, u.id",
    )
    .bind(&ctx.org_id)
    .bind(&role_id)
    .fetch_all(&state.db)
    .await?;
    let member_count = i64::try_from(people.len()).unwrap_or(i64::MAX);
    let members = ctx.permissions.contains(&Permission::UsersRead).then_some(people);
    Ok(Json(Holders { member_count, members, teams, service_accounts }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DeleteQuery {
    /// The role its holders (members, service accounts, teams) get instead; without it a role
    /// that members still hold is refused.
    move_to: Option<String>,
}

async fn delete(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    Path((_, role_id)): Path<(String, String)>,
    QueryParams(q): QueryParams<DeleteQuery>,
) -> ApiResult<StatusCode> {
    let mut tx = crate::db::begin(&state.db).await?;
    lock_org(&mut tx, &ctx.org_id).await?;
    let current = custom_role(&mut tx, &ctx.org_id, &role_id).await?;
    ensure_holds(&ctx.permissions, &current.permissions)?;
    // The role the holders move to: one the caller may give (they hold all of it), never the role
    // itself. Owners are made by owners only, which `ensure_holds` keeps (`org:delete`).
    let target = match q.move_to.as_deref() {
        None => None,
        Some(key) if key == role_id => {
            return Err(ApiError::validation("move the holders to another role").with_field("moveTo"));
        }
        // Owners are made one by one: never in bulk, never for service accounts or teams.
        Some("owner") => {
            return Err(ApiError::validation("holders cannot be moved to the owner role").with_field("moveTo"));
        }
        Some(key) => {
            let role = lock_role(&mut tx, &ctx.org_id, key)
                .await?
                .ok_or_else(|| ApiError::validation("no such role").with_field("moveTo"))?;
            ensure_holds(&ctx.permissions, &role.permissions)?;
            Some(role)
        }
    };
    // Members whose org role this is would be left with no role; they get another one first, or
    // the one named in `moveTo`.
    let (holders,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM org_members WHERE org_id = $1 AND role = $2")
        .bind(&ctx.org_id)
        .bind(&role_id)
        .fetch_one(&mut *tx)
        .await?;
    if holders > 0 && target.is_none() {
        return Err(conflict("members still have this role; give them another role first"));
    }
    // Who moves, for the audit entry (people and service accounts, and teams).
    let mut moved_users: Vec<String> = Vec::new();
    let mut moved_teams: Vec<String> = Vec::new();
    if target.is_some() {
        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT user_id FROM org_members WHERE org_id = $1 AND role = $2 ORDER BY user_id")
                .bind(&ctx.org_id)
                .bind(&role_id)
                .fetch_all(&mut *tx)
                .await?;
        moved_users = rows.into_iter().map(|(id,)| id).collect();
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT r.team_id FROM team_roles r JOIN teams t ON t.id = r.team_id \
             WHERE t.org_id = $1 AND r.role = $2 ORDER BY r.team_id",
        )
        .bind(&ctx.org_id)
        .bind(&role_id)
        .fetch_all(&mut *tx)
        .await?;
        moved_teams = rows.into_iter().map(|(id,)| id).collect();
    }
    if let Some(target) = &target {
        sqlx::query("UPDATE org_members SET role = $1 WHERE org_id = $2 AND role = $3")
            .bind(&target.key)
            .bind(&ctx.org_id)
            .bind(&role_id)
            .execute(&mut *tx)
            .await?;
        // A team that had both keeps the target once.
        sqlx::query(
            "INSERT INTO team_roles (team_id, role) SELECT r.team_id, $1 FROM team_roles r \
             JOIN teams t ON t.id = r.team_id WHERE t.org_id = $2 AND r.role = $3 \
             AND NOT EXISTS (SELECT 1 FROM team_roles o WHERE o.team_id = r.team_id AND o.role = $1)",
        )
        .bind(&target.key)
        .bind(&ctx.org_id)
        .bind(&role_id)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("DELETE FROM team_roles WHERE role = $1 AND team_id IN (SELECT id FROM teams WHERE org_id = $2)")
        .bind(&role_id)
        .bind(&ctx.org_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM resource_grants WHERE org_id = $1 AND subject_type = 'role' AND subject_id = $2")
        .bind(&ctx.org_id)
        .bind(&role_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM roles WHERE org_id = $1 AND id = $2")
        .bind(&ctx.org_id)
        .bind(&role_id)
        .execute(&mut *tx)
        .await?;
    let actor = Actor { user_id: &ctx.user.id, info: &info, at_ms: state.clock.now_ms() };
    let summary = match &target {
        Some(target) => json!({
            "roleId": role_id,
            "movedTo": target.key,
            "members": holders,
            "movedUserIds": moved_users,
            "movedTeamIds": moved_teams,
        }),
        None => json!({ "roleId": role_id }),
    };
    audit(&mut tx, &actor, Some(&ctx.org_id), "role.deleted", ("role", &role_id), summary).await?;
    crate::db::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}
