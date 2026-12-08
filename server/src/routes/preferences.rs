//! The signed-in user's personal preferences: language, theme (mode and its light and dark
//! variant), time zone, week start, regional format, start dashboard and tips
//! (docs/api/shell.md). A preference that is not set follows the server default (`appearance.*`),
//! the browser's time zone, Monday as the first day of the week, or the organization's regional
//! format.

use axum::extract::State;
use axum::http::{HeaderMap, Method};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::folders::double_option;
use super::support::{Actor, audit};
use super::table::{RouteDef, route};
use crate::app::AppState;
use crate::auth::SessionUser;
use crate::authz::{self, Access, OrgCtx, Permission, Resource};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::settings;

pub fn routes() -> Vec<RouteDef> {
    vec![
        route(Method::GET, "/me/preferences", Access::Authenticated, get_preferences),
        route(Method::PATCH, "/me/preferences", Access::Authenticated, update_preferences),
    ]
}

pub const LANGUAGES: &[&str] = &["de", "en"];
pub const THEMES: &[&str] = &["system", "light", "dark", "contrast"];
/// The variants of the theme's light and dark side (board Themes); the mode decides which shows.
pub const LIGHT_VARIANTS: &[&str] = &["light", "paper", "calcite"];
pub const DARK_VARIANTS: &[&str] = &["dark", "graphite", "night"];
pub const WEEK_STARTS: &[&str] = &["monday", "sunday", "saturday"];
/// How dates and times are written, apart from the UI language: ISO 8601 (2026-12-05 14:30),
/// German (05.12.2026), British (05/12/2026) or American (12/5/2026).
pub const REGIONAL_FORMATS: &[&str] = &["iso", "de", "en-GB", "en-US"];
/// What a server or organization may set as the default: a format, or the browser's.
pub const REGIONAL_DEFAULTS: &[&str] = &["browser", "iso", "de", "en-GB", "en-US"];
const MAX_TIME_ZONE_CHARS: usize = 64;
/// How many seen tips are kept; the oldest go first, so a tip seen long ago may show once more.
pub const MAX_SEEN_TIPS: usize = 200;
const MAX_TIP_ID_CHARS: usize = 64;

#[derive(Default, sqlx::FromRow)]
struct Stored {
    language: Option<String>,
    theme: Option<String>,
    theme_light: Option<String>,
    theme_dark: Option<String>,
    time_zone: Option<String>,
    week_start: Option<String>,
    regional_format: Option<String>,
    start_org_id: Option<String>,
    start_dashboard_id: Option<String>,
    show_tips: Option<i64>,
    seen_tips: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartDashboard {
    org_id: String,
    dashboard_id: String,
    title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Defaults {
    language: Value,
    theme: Value,
    theme_light: Value,
    theme_dark: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    /// `null`: the server's default language.
    language: Option<String>,
    /// `null`: the server's default theme.
    theme: Option<String>,
    /// `light`, `paper` or `calcite`; `null`: the server's default light variant.
    theme_light: Option<String>,
    /// `dark`, `graphite` or `night`; `null`: the server's default dark variant.
    theme_dark: Option<String>,
    /// An IANA time zone (`Europe/Berlin`); `null`: the browser's.
    time_zone: Option<String>,
    /// `monday`, `sunday` or `saturday`; `null`: Monday (ISO 8601).
    week_start: Option<String>,
    /// `iso`, `de`, `en-GB` or `en-US`; `null`: the organization's default
    /// (`appearance.regional_format` in `GET /orgs/{orgId}/appearance`).
    regional_format: Option<String>,
    /// Opens when the user enters Kalzit; `null` when unset, or when the dashboard is gone or no
    /// longer readable for them.
    start_dashboard: Option<StartDashboard>,
    /// Whether the UI shows tips; `true` until the user turns them off.
    show_tips: bool,
    /// The ids of the tips the user has seen, oldest first; each tip appears once.
    seen_tips: Vec<String>,
    /// What applies where a preference is not set.
    defaults: Defaults,
}

async fn load(conn: &mut sqlx::AnyConnection, user_id: &str) -> ApiResult<Stored> {
    let row: Option<Stored> = sqlx::query_as(
        "SELECT language, theme, theme_light, theme_dark, time_zone, week_start, regional_format, \
         start_org_id, start_dashboard_id, show_tips, seen_tips FROM user_preferences WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.unwrap_or_default())
}

/// The session of a request and the client's address.
struct Session {
    /// `session::hash_token` of its cookie, for the sign-in rules of the organizations it reaches
    /// into (`auth::org_gate`).
    hash: String,
    /// For the audit entries of server-admin reach (`auth::server_admin::record_visit`).
    address: String,
}

fn session_hash(headers: &HeaderMap, info: &RequestInfo) -> ApiResult<Session> {
    let token = crate::auth::session::read_cookie(headers, info.https).ok_or_else(ApiError::unauthenticated)?;
    Ok(Session { hash: crate::auth::session::hash_token(&token), address: info.client_ip.to_string() })
}

/// The user in `org_id` as a context for resource checks, as a request of the session `session`
/// into the organization would have it (a membership, or a server admin's reach), or `None` when
/// they reach no organization of that id or its sign-in rules refuse the session.
async fn member_ctx(
    state: &AppState,
    user: &SessionUser,
    session: &Session,
    org_id: &str,
) -> ApiResult<Option<OrgCtx>> {
    match super::table::session_org_ctx_for(state, user.clone(), org_id.to_string(), &session.hash, None).await {
        Ok(ctx) => {
            if ctx.via_server_admin() {
                // Recorded as for a request into the organization (`auth::server_admin::record_visit`).
                crate::auth::server_admin::record_visit(state, &ctx, &session.hash, Some(session.address.clone()))
                    .await?;
            }
            Ok(Some(ctx))
        }
        Err(e)
            if e.code == "not_found"
                || crate::auth::org_gate::is_gate_error(&e)
                || crate::auth::server_admin::is_reach_error(&e) =>
        {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// The title of the dashboard if the user may read it and it is not in the trash.
async fn readable_title(
    state: &AppState,
    user: &SessionUser,
    session: &Session,
    org_id: &str,
    id: &str,
) -> ApiResult<Option<String>> {
    let Some(ctx) = member_ctx(state, user, session, org_id).await? else { return Ok(None) };
    let row: Option<(String, Option<i64>)> =
        sqlx::query_as("SELECT title, deleted_at FROM dashboards WHERE org_id = $1 AND id = $2")
            .bind(org_id)
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let Some((title, None)) = row else { return Ok(None) };
    match authz::check_resource(&state.db, &ctx, Permission::DashboardsRead, Resource::Dashboard(id)).await {
        Ok(()) => Ok(Some(title)),
        Err(e) if e.code == "not_found" || e.code == "forbidden" => Ok(None),
        Err(e) => Err(e),
    }
}

async fn defaults(state: &AppState) -> ApiResult<Defaults> {
    Ok(Defaults {
        language: settings::get(state, "appearance.default_language").await?,
        theme: settings::get(state, "appearance.default_theme").await?,
        theme_light: settings::get(state, "appearance.default_theme_light").await?,
        theme_dark: settings::get(state, "appearance.default_theme_dark").await?,
    })
}

/// The start dashboard with its title, if the user may still open it.
async fn start_of(
    state: &AppState,
    user: &SessionUser,
    session: &Session,
    stored: &Stored,
) -> ApiResult<Option<StartDashboard>> {
    let (Some(org_id), Some(dashboard_id)) = (&stored.start_org_id, &stored.start_dashboard_id) else {
        return Ok(None);
    };
    Ok(readable_title(state, user, session, org_id, dashboard_id).await?.map(|title| StartDashboard {
        org_id: org_id.clone(),
        dashboard_id: dashboard_id.clone(),
        title,
    }))
}

/// The stored list of seen tips; anything that is not a list of strings reads as none seen.
fn seen_list(stored: Option<&str>) -> Vec<String> {
    stored.and_then(|text| serde_json::from_str::<Vec<String>>(text).ok()).unwrap_or_default()
}

fn answer(stored: Stored, start_dashboard: Option<StartDashboard>, defaults: Defaults) -> Preferences {
    let seen_tips = seen_list(stored.seen_tips.as_deref());
    Preferences {
        language: stored.language,
        theme: stored.theme,
        theme_light: stored.theme_light,
        theme_dark: stored.theme_dark,
        time_zone: stored.time_zone,
        week_start: stored.week_start,
        regional_format: stored.regional_format,
        start_dashboard,
        show_tips: stored.show_tips != Some(0),
        seen_tips,
        defaults,
    }
}

async fn get_preferences(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
) -> ApiResult<Json<Preferences>> {
    let session = session_hash(&headers, &info)?;
    let stored = load(&mut *state.db.acquire().await?, &user.id).await?;
    let start = start_of(&state, &user, &session, &stored).await?;
    Ok(Json(answer(stored, start, defaults(&state).await?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StartDashboardRef {
    org_id: String,
    dashboard_id: String,
}

/// Each field: absent keeps it, `null` resets it to the default, a value sets it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreferencesPatch {
    #[serde(default, deserialize_with = "double_option")]
    language: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    theme: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    theme_light: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    theme_dark: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    time_zone: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    week_start: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    regional_format: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    start_dashboard: Option<Option<StartDashboardRef>>,
    #[serde(default, deserialize_with = "double_option")]
    show_tips: Option<Option<bool>>,
    /// Tips seen since the last answer; they join the stored list. `null` forgets them all, so
    /// every tip shows again.
    #[serde(default, deserialize_with = "double_option")]
    seen_tips: Option<Option<Vec<String>>>,
}

fn one_of(value: &Option<String>, allowed: &[&str], field: &'static str) -> ApiResult<()> {
    match value {
        Some(v) if !allowed.contains(&v.as_str()) => {
            Err(ApiError::validation(format!("{field} must be one of {}", allowed.join(", "))).with_field(field))
        }
        _ => Ok(()),
    }
}

/// An IANA name such as `Europe/Berlin`, `America/Argentina/Buenos_Aires` or `UTC`. The browser
/// knows the zones; the server only checks the shape, so nothing but a name is ever stored.
pub fn is_time_zone_name(name: &str) -> bool {
    let part = |p: &str| {
        !p.is_empty()
            && p.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
            && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '+'))
    };
    name.len() <= MAX_TIME_ZONE_CHARS && name.split('/').count() <= 3 && name.split('/').all(part)
}

/// A tip id as the UI names its tips (`explore.first-result`): lower case, at most 64 characters.
pub fn is_tip_id(id: &str) -> bool {
    id.len() <= MAX_TIP_ID_CHARS
        && id.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-' | '_'))
}

async fn update_preferences(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Extension(info): Extension<RequestInfo>,
    headers: HeaderMap,
    JsonBody(patch): JsonBody<PreferencesPatch>,
) -> ApiResult<Json<Preferences>> {
    let session = session_hash(&headers, &info)?;
    if let Some(language) = &patch.language {
        one_of(language, LANGUAGES, "language")?;
    }
    if let Some(theme) = &patch.theme {
        one_of(theme, THEMES, "theme")?;
    }
    if let Some(variant) = &patch.theme_light {
        one_of(variant, LIGHT_VARIANTS, "themeLight")?;
    }
    if let Some(variant) = &patch.theme_dark {
        one_of(variant, DARK_VARIANTS, "themeDark")?;
    }
    if let Some(week_start) = &patch.week_start {
        one_of(week_start, WEEK_STARTS, "weekStart")?;
    }
    if let Some(format) = &patch.regional_format {
        one_of(format, REGIONAL_FORMATS, "regionalFormat")?;
    }
    if let Some(Some(zone)) = &patch.time_zone
        && !is_time_zone_name(zone)
    {
        return Err(
            ApiError::validation("timeZone must be a time zone name such as Europe/Berlin").with_field("timeZone")
        );
    }
    if let Some(Some(ids)) = &patch.seen_tips
        && (ids.len() > MAX_SEEN_TIPS || !ids.iter().all(|id| is_tip_id(id)))
    {
        return Err(ApiError::validation(format!(
            "seenTips must be at most {MAX_SEEN_TIPS} tip ids such as explore.first-result"
        ))
        .with_field("seenTips"));
    }
    // Everything the answer needs besides the row is read before the transaction, so it never
    // waits for a second connection while holding the database. A dashboard the user cannot open
    // (another organization, hidden, gone, in the trash) is refused alike, so the answer tells
    // nothing about dashboards they cannot see.
    let defaults = defaults(&state).await?;
    let start_ref = match &patch.start_dashboard {
        Some(start) => start.as_ref().map(|s| (s.org_id.clone(), s.dashboard_id.clone())),
        None => {
            let current = load(&mut *state.db.acquire().await?, &user.id).await?;
            current.start_org_id.zip(current.start_dashboard_id)
        }
    };
    let start_title = match &start_ref {
        Some((org_id, dashboard_id)) => readable_title(&state, &user, &session, org_id, dashboard_id).await?,
        None => None,
    };
    if matches!(patch.start_dashboard, Some(Some(_))) && start_title.is_none() {
        return Err(ApiError::validation("startDashboard is not a dashboard you can open").with_field("startDashboard"));
    }

    let mut fields: Vec<&str> = Vec::new();
    let mut tx = crate::db::begin(&state.db).await?;
    let mut stored = load(&mut tx, &user.id).await?;
    if let Some(language) = patch.language {
        stored.language = language;
        fields.push("language");
    }
    if let Some(theme) = patch.theme {
        stored.theme = theme;
        fields.push("theme");
    }
    if let Some(variant) = patch.theme_light {
        stored.theme_light = variant;
        fields.push("themeLight");
    }
    if let Some(variant) = patch.theme_dark {
        stored.theme_dark = variant;
        fields.push("themeDark");
    }
    if let Some(zone) = patch.time_zone {
        stored.time_zone = zone;
        fields.push("timeZone");
    }
    if let Some(week_start) = patch.week_start {
        stored.week_start = week_start;
        fields.push("weekStart");
    }
    if let Some(format) = patch.regional_format {
        stored.regional_format = format;
        fields.push("regionalFormat");
    }
    if let Some(start) = patch.start_dashboard {
        (stored.start_org_id, stored.start_dashboard_id) = match start {
            Some(s) => (Some(s.org_id), Some(s.dashboard_id)),
            None => (None, None),
        };
        fields.push("startDashboard");
    }
    if let Some(show) = patch.show_tips {
        stored.show_tips = show.map(i64::from);
        fields.push("showTips");
    }
    if let Some(seen) = patch.seen_tips {
        stored.seen_tips = match seen {
            Some(added) => {
                let mut all = seen_list(stored.seen_tips.as_deref());
                for id in added {
                    if !all.contains(&id) {
                        all.push(id);
                    }
                }
                let over = all.len().saturating_sub(MAX_SEEN_TIPS);
                all.drain(..over);
                Some(serde_json::to_string(&all).map_err(|e| ApiError::internal("storing seen tips", e))?)
            }
            None => None,
        };
        fields.push("seenTips");
    }
    let now = state.clock.now_ms();
    sqlx::query(
        "INSERT INTO user_preferences (user_id, language, theme, theme_light, theme_dark, time_zone, \
         week_start, regional_format, start_org_id, start_dashboard_id, show_tips, seen_tips, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) \
         ON CONFLICT (user_id) DO UPDATE SET language = excluded.language, theme = excluded.theme, \
         theme_light = excluded.theme_light, theme_dark = excluded.theme_dark, time_zone = excluded.time_zone, week_start = excluded.week_start, \
         regional_format = excluded.regional_format, start_org_id = excluded.start_org_id, \
         start_dashboard_id = excluded.start_dashboard_id, show_tips = excluded.show_tips, \
         seen_tips = excluded.seen_tips, updated_at = excluded.updated_at",
    )
    .bind(&user.id)
    .bind(&stored.language)
    .bind(&stored.theme)
    .bind(&stored.theme_light)
    .bind(&stored.theme_dark)
    .bind(&stored.time_zone)
    .bind(&stored.week_start)
    .bind(&stored.regional_format)
    .bind(&stored.start_org_id)
    .bind(&stored.start_dashboard_id)
    .bind(stored.show_tips)
    .bind(&stored.seen_tips)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let actor = Actor { user_id: &user.id, info: &info, at_ms: now };
    let summary = json!({ "userId": user.id, "fields": fields });
    audit(&mut tx, &actor, None, "user.preferences_updated", ("user", &user.id), summary).await?;
    // The title read above belongs to the start dashboard stored now, unless another change set a
    // different one in between; then the next read names it.
    let stored_ref = stored.start_org_id.clone().zip(stored.start_dashboard_id.clone());
    let start = match (stored_ref, start_title) {
        (Some((org_id, dashboard_id)), Some(title)) if start_ref == Some((org_id.clone(), dashboard_id.clone())) => {
            Some(StartDashboard { org_id, dashboard_id, title })
        }
        _ => None,
    };
    let reply = answer(stored, start, defaults);
    crate::db::commit(tx).await?;
    Ok(Json(reply))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tip_ids_are_short_lower_case_names() {
        for good in ["explore.first-result", "a", "help.cheat_sheet2"] {
            assert!(is_tip_id(good), "{good}");
        }
        for bad in ["", "Explore", "1tip", "tip id", "tip/../x", &"a".repeat(65)] {
            assert!(!is_tip_id(bad), "{bad}");
        }
    }

    #[test]
    fn time_zone_names_have_the_iana_shape() {
        for good in ["UTC", "Europe/Berlin", "America/Argentina/Buenos_Aires", "Etc/GMT+1", "America/Port-au-Prince"] {
            assert!(is_time_zone_name(good), "{good}");
        }
        for bad in ["", "/", "Europe/", "../etc/passwd", "Europe/Berlin\n", "A/B/C/D", "1Zone", &"a".repeat(65)] {
            assert!(!is_time_zone_name(bad), "{bad}");
        }
    }
}
