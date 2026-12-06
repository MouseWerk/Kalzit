//! Route tables: every API route is declared with its access rule, and the router enforces the
//! rule before the handler runs (docs/ARCHITECTURE.md, "Routes declare their access").

use std::collections::{BTreeMap, HashMap};

use axum::Router;
use axum::extract::{FromRequestParts, Path, Request, State};
use axum::handler::Handler;
use axum::http::request::Parts;
use axum::http::{Method, StatusCode};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{MethodFilter, MethodRouter, on};

use crate::app::AppState;
use crate::auth::{CurrentUser, SessionUser, api_token, server_admin};
use crate::authz::{Access, AccessVia, OrgCtx, Permission, effective_permissions};
use crate::error::ApiError;
use crate::net::RequestInfo;

pub struct RouteDef {
    /// The one HTTP method this route answers; tests call every declared route with it.
    pub method: Method,
    /// Relative to `/api`, with axum path parameters (`/orgs/{orgId}/teams`).
    pub path: &'static str,
    pub access: Access,
    /// The route changes who may see what (grants, roles, members, teams, folders, owners, trash,
    /// plugins, organization settings, AI data rules): once it succeeds, the query cache serves
    /// none of the organization's kept answers any more (none at all for a server route; a new
    /// generation, `datasources::cache::Stamp`).
    pub changes_rights: bool,
    /// The route changes who holds which rights in an organization (members, roles, teams,
    /// invitations, grants, service accounts): API tokens need `rights:automate` for it, and
    /// server-admin reach a confirmation of the second factor within `server_admin::FRESH_MS`.
    pub rights: bool,
    /// Only people may call the route; API tokens are refused (`api_token::refuse_tokens`).
    pub people_only: bool,
    /// The route answers within `http_limits::REQUEST_TIMEOUT`; off for `long_running` routes.
    pub request_timeout: bool,
    handler: MethodRouter<AppState>,
}

/// What the access layer checks besides the route's `Access`.
#[derive(Clone, Copy)]
struct Flags {
    changes_rights: bool,
    rights: bool,
    people_only: bool,
}

/// `route(Method::GET, "/orgs/{orgId}", Access::OrgMember, handler)`. The method router is built
/// here from `method`, so a route cannot answer a method it did not declare.
pub fn route<H, T>(method: Method, path: &'static str, access: Access, handler: H) -> RouteDef
where
    H: Handler<T, AppState>,
    T: 'static,
{
    let filter = MethodFilter::try_from(method.clone()).expect("route tables use standard HTTP methods");
    RouteDef {
        method,
        path,
        access,
        changes_rights: false,
        rights: false,
        people_only: false,
        request_timeout: true,
        handler: on(filter, handler),
    }
}

impl RouteDef {
    /// Sets the request body limit of this route (below or above axum's default of 2 MiB); a larger body answers
    /// `413 payload_too_large` before the handler reads it.
    pub fn body_limit(mut self, bytes: usize) -> Self {
        self.handler = self.handler.layer(axum::extract::DefaultBodyLimit::max(bytes));
        self
    }

    /// Marks a route that changes rights (`changes_rights`).
    pub fn changes_rights(mut self) -> Self {
        self.changes_rights = true;
        self
    }

    /// Marks a route that hands out or takes away rights (`rights`).
    pub fn rights(mut self) -> Self {
        self.rights = true;
        self
    }

    /// Marks a route only people may call (`people_only`).
    pub fn people_only(mut self) -> Self {
        self.people_only = true;
        self
    }

    /// Marks a route that bounds its own work (the query timeout, the AI request timeout), takes an
    /// upload, makes a backup or streams its answer, so the server-wide request timeout does not cut it.
    /// Plain reads, changes and settings keep the timeout.
    pub fn long_running(mut self) -> Self {
        self.request_timeout = false;
        self
    }
}

/// Builds the API router. Several methods on one path may have different access rules, so each
/// method router gets its own layer before they are merged.
#[expect(clippy::disallowed_methods, reason = "this is where route tables become routes, with their access layer")]
pub fn build(defs: Vec<RouteDef>, state: &AppState) -> Router<AppState> {
    let mut by_path: BTreeMap<&'static str, MethodRouter<AppState>> = BTreeMap::new();
    for def in defs {
        let flags = Flags { changes_rights: def.changes_rights, rights: def.rights, people_only: def.people_only };
        let mut layered = def.handler.route_layer(from_fn_with_state((state.clone(), def.access, flags), enforce));
        if def.request_timeout {
            let limit = crate::http_limits::REQUEST_TIMEOUT;
            layered = layered.route_layer(from_fn_with_state(limit, crate::http_limits::request_timeout));
        }
        let merged = match by_path.remove(def.path) {
            Some(existing) => existing.merge(layered),
            None => layered,
        };
        by_path.insert(def.path, merged);
    }
    // A method nobody declared answers in the API's error format, not with an empty 405.
    by_path
        .into_iter()
        .fold(Router::new(), |router, (path, method)| router.route(path, method.fallback(method_not_allowed)))
}

async fn method_not_allowed() -> ApiError {
    ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", "this method is not supported here")
}

/// Sent with the answer of every successful change of rights (`RouteDef::changes_rights`), so the
/// UI reads its own permissions again (docs/api/access.md, "Rights changes").
pub const RIGHTS_CHANGED: &str = "kalzit-rights-changed";

async fn enforce(
    State((state, access, flags)): State<(AppState, Access, Flags)>,
    req: Request,
    next: Next,
) -> Response {
    match authorize(&state, access, flags, req).await {
        Ok(req) if flags.changes_rights => {
            let org_id = req.extensions().get::<OrgCtx>().map(|c| c.org_id.clone());
            // Bumped when the handler ends, also when the client goes away and the request is
            // dropped mid-change, after a commit it can no longer see; not for a refused change.
            let cache = state.datasources.query_cache();
            let mut bump = cache.bump_on_drop(org_id.clone());
            let mut res = run(next, req).await;
            bump.disarm();
            if res.status().is_success() {
                // Tells the UI to read its own permissions again (RG-22): the change may have been
                // to the caller's own role, team or grants.
                res.headers_mut().insert(RIGHTS_CHANGED, axum::http::HeaderValue::from_static("1"));
                // Here, and written for the other servers on the same database before the
                // answer goes out (`cluster`).
                cache.rights_changed_here(org_id.as_deref());
                // A SCIM token whose creator lost the admin permissions is reported (RG-34).
                super::service_accounts::spawn_scim_creator_check(&state, org_id.clone());
                state.cluster.announce(&state.db, crate::cluster::Change::Rights(org_id)).await;
            }
            res
        }
        Ok(req) => run(next, req).await,
        Err(e) => e.into_response(),
    }
}

/// Runs the handler; a request made with an API token runs with the token known to the audit log,
/// so every entry it writes names the token, and one made through server-admin reach marks every
/// entry it writes `viaServerAdmin`.
async fn run(next: Next, req: Request) -> Response {
    if req.extensions().get::<OrgCtx>().is_some_and(OrgCtx::via_server_admin) {
        return crate::audit::as_server_admin(next.run(req)).await;
    }
    match req.extensions().get::<api_token::TokenCaller>().map(api_token::TokenCaller::acting) {
        Some(token) => crate::audit::with_token(token, next.run(req)).await,
        None => next.run(req).await,
    }
}

async fn authorize(state: &AppState, access: Access, flags: Flags, req: Request) -> Result<Request, ApiError> {
    if matches!(access, Access::Public) {
        return Ok(req);
    }
    let (mut parts, body) = req.into_parts();
    // An API token signs the request in as its service account, in its organization only; it
    // goes through the same membership and permission checks as a person.
    if let Some(token) = api_token::bearer(&parts.headers) {
        if !matches!(access, Access::OrgMember | Access::Org(_)) {
            return Err(api_token::org_routes_only());
        }
        let org_id = path_org_id(&mut parts, state).await?;
        let info = parts.extensions.get::<RequestInfo>().cloned().ok_or_else(ApiError::unauthenticated)?;
        let (user, caller) = api_token::authenticate(state, &info, &token, &org_id).await?;
        let ctx = org_ctx(state, user.clone(), org_id).await?;
        if let Access::Org(permission) = access {
            ctx.check(permission)?;
        }
        if flags.people_only {
            api_token::refuse_tokens(Some(&caller))?;
        }
        // Provisioning is the documented way to manage rights from files; a token changes them
        // only when its service account was given `rights:automate` on purpose.
        if flags.rights && !ctx.permissions.contains(&Permission::RightsAutomate) {
            return Err(ApiError::forbidden(
                "API tokens change members, roles, teams, invitations and grants only with rights:automate",
            )
            .because("token.rights_automate"));
        }
        // Only a use that passed every check counts as the token's last use.
        api_token::record_use(state, &caller, &info);
        parts.extensions.insert(ctx);
        parts.extensions.insert(caller);
        parts.extensions.insert(user);
        return Ok(Request::from_parts(parts, body));
    }
    let CurrentUser(user) = CurrentUser::from_request_parts(&mut parts, state).await?;
    match access {
        Access::Public | Access::Authenticated => {}
        Access::ServerAdmin => {
            if user.is_server_admin == 0 {
                return Err(ApiError::forbidden("server administrators only"));
            }
        }
        Access::OrgMember | Access::Org(_) => {
            let org_id = path_org_id(&mut parts, state).await?;
            let secure = parts.extensions.get::<RequestInfo>().is_some_and(|i| i.https);
            let token =
                crate::auth::session::read_cookie(&parts.headers, secure).ok_or_else(ApiError::unauthenticated)?;
            let hash = crate::auth::session::hash_token(&token);
            let declared = match access {
                Access::Org(permission) => Some(permission),
                _ => None,
            };
            let ctx = session_org_ctx_for(state, user.clone(), org_id, &hash, declared).await?;
            if let Access::Org(permission) = access {
                ctx.check(permission)?;
            }
            if ctx.via_server_admin() {
                if flags.rights {
                    server_admin::require_fresh(state, &ctx.user.id, &hash, state.clock.now_ms()).await?;
                }
                let info = parts.extensions.get::<RequestInfo>().cloned().ok_or_else(ApiError::unauthenticated)?;
                server_admin::record_visit(state, &ctx, &hash, Some(info.client_ip.to_string())).await?;
            }
            parts.extensions.insert(ctx);
        }
    }
    parts.extensions.insert(user);
    Ok(Request::from_parts(parts, body))
}

/// The `{orgId}` of the path. Organization ids are canonical UUIDs (lowercase, hyphenated);
/// anything else cannot exist, so it needs no lookup. An organization in the trash answers
/// `not_found`.
async fn path_org_id(parts: &mut Parts, state: &AppState) -> Result<String, ApiError> {
    let Path(params) =
        Path::<HashMap<String, String>>::from_request_parts(parts, state).await.map_err(|_| ApiError::not_found())?;
    let org_id = params.get("orgId").ok_or_else(ApiError::not_found)?.clone();
    if uuid::Uuid::parse_str(&org_id).map(|u| u.hyphenated().to_string()).ok().as_deref() != Some(&org_id) {
        return Err(ApiError::not_found());
    }
    // An organization in the trash is gone for everyone, its members, server admins and its
    // tokens alike, until a server admin restores it (`crate::orgs`).
    if crate::orgs::is_deleted(&state.read_db, &org_id).await? {
        return Err(ApiError::not_found());
    }
    Ok(org_id)
}

/// The caller of a session with the token `token` in `org_id`, as for a route without a declared
/// permission (`session_org_ctx_for`).
pub(crate) async fn session_org_ctx(
    state: &AppState,
    user: SessionUser,
    org_id: String,
    token: &str,
) -> Result<OrgCtx, ApiError> {
    session_org_ctx_for(state, user, org_id, &crate::auth::session::hash_token(token), None).await
}

/// The caller of the session `session_hash` in `org_id`, for a route that needs `declared`:
/// - a member, once the organization's sign-in rules let the session in (`auth::org_gate`);
/// - a server admin through server-admin reach (`auth::server_admin`): always when they are no
///   member, and also when they are a member below owner or the organization's sign-in rules refuse
///   the session, so a weak membership never gives them less than the reach. Without the reach (no
///   second factor proved) a member keeps their membership; the reach's refusal stands when the
///   membership lacks `declared`, the rules' refusal when the rules refuse the session;
/// - everyone else `not_found`, so organization ids cannot be probed.
pub(crate) async fn session_org_ctx_for(
    state: &AppState,
    user: SessionUser,
    org_id: String,
    session_hash: &str,
    declared: Option<Permission>,
) -> Result<OrgCtx, ApiError> {
    let admin = user.is_server_admin != 0;
    let Some(ctx) = member_ctx(state, &user, &org_id).await? else {
        return if admin && !crate::orgs::is_deleted(&state.read_db, &org_id).await? {
            server_admin::reach(state, user, org_id, session_hash, false).await
        } else {
            Err(ApiError::not_found())
        };
    };
    // The rules' refusal, if they refuse the session.
    let refused = match crate::auth::org_gate::check(state, &ctx.user, session_hash, &ctx.org_id, &ctx.role).await {
        Ok(()) => None,
        Err(e) if crate::auth::org_gate::is_gate_error(&e) => Some(e),
        Err(e) => return Err(e),
    };
    if !admin || (refused.is_none() && ctx.role == crate::authz::BuiltinRole::Owner.as_str()) {
        return refused.map_or(Ok(ctx), Err);
    }
    match server_admin::reach(state, user, org_id, session_hash, true).await {
        Ok(reached) => Ok(reached),
        Err(e) if server_admin::is_reach_error(&e) => match refused {
            Some(gate) => Err(gate),
            None if declared.is_some_and(|p| !ctx.permissions.contains(&p)) => Err(e),
            None => Ok(ctx),
        },
        Err(e) => Err(e),
    }
}

/// The caller's membership in `org_id`, never server-admin reach: for API tokens and the creator
/// checks that ask for a membership. Non-members get `not_found`, so organization ids cannot be
/// probed.
pub(crate) async fn org_ctx(state: &AppState, user: SessionUser, org_id: String) -> Result<OrgCtx, ApiError> {
    member_ctx(state, &user, &org_id).await?.ok_or_else(ApiError::not_found)
}

/// The membership of `user` in `org_id` with their current permissions, or `None`. Read through
/// the read pool, so a queue of writers never holds up the check.
pub(crate) async fn member_ctx(state: &AppState, user: &SessionUser, org_id: &str) -> Result<Option<OrgCtx>, ApiError> {
    // No membership counts in an organization in the trash.
    let role: Option<(String,)> = sqlx::query_as(
        "SELECT m.role FROM org_members m JOIN orgs o ON o.id = m.org_id \
         WHERE m.org_id = $1 AND m.user_id = $2 AND o.deleted_at IS NULL",
    )
    .bind(org_id)
    .bind(&user.id)
    .fetch_optional(&state.read_db)
    .await?;
    let Some((role,)) = role else { return Ok(None) };
    let permissions = effective_permissions(&state.read_db, &user.id, org_id, &role).await?;
    Ok(Some(OrgCtx {
        user: user.clone(),
        org_id: org_id.to_string(),
        role,
        permissions,
        at_ms: state.clock.now_ms(),
        via: AccessVia::Member,
        member: true,
    }))
}
