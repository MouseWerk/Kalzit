//! Jira (Cloud, and Data Center or Server), read through its REST API: issues found by JQL in
//! their native shapes. Each result kind has one fixed shape: issues, a time series of created
//! and resolved issues, sprints and worklogs are `frame`, issue links are `graph` (`links`), and
//! versions and issues as annotations are `frame` in the annotation form (`marks`); see board
//! `Jira.dc.html`.
//!
//! Read-only by construction: the client (`api`) can only call a fixed list of reading endpoints
//! and the query form has no path, method or body of its own. Variables go into JQL only as
//! escaped JQL text (`jql`). Whoever may query the source sees what its Jira account sees; Kalzit
//! checks its own rights on the source, not Jira's rights per person.

pub mod api;
pub mod jql;
pub mod links;
pub mod marks;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Datelike, NaiveDate, TimeZone, Timelike, Utc};
use chrono_tz::Tz;
use futures_util::{StreamExt as _, TryStreamExt as _};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::OnceCell;

use self::api::{Client, Cursor, Deployment, Endpoint, MAX_SMALL_RESPONSE, Run, Target};
use super::frame::{Column, FrameBuilder};
use super::{
    Connection, DataSourcePlugin, DefaultValue, Detail, FieldError, Health, Kind, SettingField, SettingType,
    SourceError, SourceQuery, SourceSchema,
};
use crate::shapes::{FieldType, NoticeSeverity, QueryResult, Shape};

const SETTINGS: &[SettingField] = &[
    SettingField::new("deployment", "datasources.settings.jiraDeployment", SettingType::Select)
        .options(&["cloud", "datacenter"])
        .default(DefaultValue::Text("cloud"))
        .required()
        .target(),
    SettingField::new("url", "datasources.settings.jiraUrl", SettingType::String).target().required(),
    SettingField::new("email", "datasources.settings.jiraEmail", SettingType::String)
        .target()
        .when("deployment", "cloud"),
    SettingField::new("apiToken", "datasources.settings.jiraApiToken", SettingType::String)
        .secret()
        .when("deployment", "cloud"),
    SettingField::new("scopedToken", "datasources.settings.jiraScopedToken", SettingType::Bool)
        .target()
        .when("deployment", "cloud"),
    SettingField::new("personalAccessToken", "datasources.settings.jiraPersonalAccessToken", SettingType::String)
        .secret()
        .when("deployment", "datacenter"),
    SettingField::new("caCert", "datasources.settings.caCert", SettingType::Text)
        .target()
        .when("deployment", "datacenter"),
    super::tls::SKIP_VERIFY_FIELD.when("deployment", "datacenter"),
    SettingField::new("maxIssues", "datasources.settings.jiraMaxIssues", SettingType::Number)
        .default(DefaultValue::Number(DEFAULT_MAX_ISSUES as u64)),
    SettingField::new("hideWorklogPeople", "datasources.settings.jiraHideWorklogPeople", SettingType::Bool),
];

/// Issues one query reads unless the source or the query says otherwise (D11).
pub const DEFAULT_MAX_ISSUES: usize = 1_000;
/// The server's highest limit for one query.
pub const MAX_ISSUES: usize = 10_000;
/// Issues a time series counts at most; more stop the query with a sentence (D6).
pub const MAX_SERIES_ISSUES: usize = 10_000;
/// Worklog entries one query reads at most.
pub const MAX_WORKLOGS: usize = 5_000;
/// Sprints one query lists at most, the newest first.
pub const MAX_SPRINTS: usize = 100;
/// Boards the schema lists.
const MAX_BOARDS: usize = 500;
/// Projects in the version picker.
const MAX_PROJECTS: usize = 500;
/// Issues per search page of a wide table (D11).
const PAGE: usize = 100;
/// Issues per search page when the query asks for few, small fields: Data Center's default
/// largest page (`jira.search.views.default.max`); Cloud answers fewer when it wants to and the
/// cursor follows (owner decision 2026-12-11 on D11, PERF-J1).
const PAGE_NARROW: usize = 1_000;
/// A table with more fields than this, or with one of `WIDE_FIELDS`, reads pages of `PAGE`.
const NARROW_FIELDS: usize = 10;
/// Fields whose values can be long texts or lists.
const WIDE_FIELDS: &[&str] = &["description", "comment", "attachment", "environment", "changelog"];
/// Pages or issues one query reads at the same time; the source's gate bounds all its queries
/// together (`api::GATE_SLOTS`).
const PARALLEL: usize = api::GATE_SLOTS;
/// Fields and boards are kept this long per source (board frame 5).
const SCHEMA_TTL: Duration = Duration::from_secs(600);
/// Data Center releases Kalzit is tested with start here (LTS 10.3; older ones are not refused).
const TESTED_DC: (u64, u64) = (10, 3);
/// The fields an issue table shows when the query names none.
pub const DEFAULT_FIELDS: &[&str] = &["summary", "status", "priority", "assignee", "created"];

pub fn kind() -> Kind {
    Kind { name: "Jira", hint_key: "datasources.kinds.jira.hint", settings: SETTINGS, plugin: Arc::new(Jira) }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    #[serde(default = "cloud")]
    deployment: String,
    url: String,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    scoped_token: bool,
    #[serde(default)]
    ca_cert: Option<String>,
    #[serde(default)]
    tls_skip_verify: Option<bool>,
    #[serde(default)]
    max_issues: Option<u64>,
    #[serde(default)]
    hide_worklog_people: bool,
}

fn cloud() -> String {
    "cloud".into()
}

/// What a query asks for: one result kind and its options.
#[derive(Deserialize, Serialize, Default, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraQuery {
    #[serde(default)]
    pub result: ResultKind,
    #[serde(default)]
    pub jql: String,
    /// Issues: the fields as columns, by id (`summary`, `customfield_10016`).
    #[serde(default)]
    pub fields: Vec<String>,
    /// Issues and worklogs: at most this many issues (default: the source's limit).
    #[serde(default)]
    pub limit: Option<u64>,
    /// Time series: the series to count.
    #[serde(default)]
    pub series: Vec<Series>,
    /// Time series: the bucket size.
    #[serde(default)]
    pub interval: Interval,
    /// Sprints: the board.
    #[serde(default)]
    pub board: Option<u64>,
    /// Sprints: which states.
    #[serde(default)]
    pub sprint_state: SprintState,
    /// Links: draw the issue links (default on).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_edges: Option<bool>,
    /// Links: draw parents and subtasks (default on).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hierarchy: Option<bool>,
    /// Links: show linked issues the JQL does not match (default on).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub neighbours: Option<bool>,
    /// Versions: the project, by key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// Versions: released ones or all with a date.
    #[serde(default)]
    pub versions: marks::VersionChoice,
    /// Versions and events: how a row becomes an annotation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mapping: Option<marks::Mapping>,
}

#[derive(Deserialize, Serialize, Default, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ResultKind {
    #[default]
    Issues,
    Timeseries,
    Sprints,
    Worklogs,
    /// Issue links as a graph.
    Links,
    /// A project's versions as annotations.
    Versions,
    /// Issues of a JQL as annotations.
    Events,
}

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Series {
    Created,
    Resolved,
    Open,
}

#[derive(Deserialize, Serialize, Default, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Interval {
    Hour,
    #[default]
    Day,
    Week,
}

#[derive(Deserialize, Serialize, Default, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SprintState {
    #[default]
    All,
    Active,
    Closed,
    Future,
}

impl SprintState {
    fn param(self) -> &'static str {
        match self {
            SprintState::All => "active,closed,future",
            SprintState::Active => "active",
            SprintState::Closed => "closed",
            SprintState::Future => "future",
        }
    }
}

/// A field as `GET /field` lists it.
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct JiraField {
    pub id: String,
    pub name: String,
    /// `schema.type`: `string`, `number`, `datetime`, `date`, `user`, `array`, `option`, ...
    #[serde(rename = "type", default)]
    pub ty: String,
    /// `schema.items` of a list field.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub items: String,
    #[serde(default)]
    pub custom: bool,
}

/// A project as the version picker lists it.
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct JiraProject {
    pub key: String,
    pub name: String,
}

/// A board as Agile lists it.
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct JiraBoard {
    pub id: u64,
    pub name: String,
    #[serde(rename = "type", default)]
    pub ty: String,
}

/// What a source keeps between queries: the client, the account's time zone and the fields.
pub struct Shared {
    pub api: Client,
    tz: OnceCell<Tz>,
    fields: tokio::sync::Mutex<Option<(Instant, Arc<Vec<JiraField>>)>>,
    max_issues: usize,
    hide_people: bool,
}

pub struct Jira;

pub async fn shared(conn: &Connection) -> Result<Arc<Shared>, SourceError> {
    conn.shared(|| async {
        let s: Settings = conn.settings_as()?;
        let deployment = Deployment::parse(&s.deployment).ok_or_else(|| {
            SourceError::failed("settings.stored_invalid", "the stored deployment is not cloud or datacenter")
        })?;
        let api = Client::open(
            conn,
            Target {
                url: &s.url,
                deployment,
                email: s.email.as_deref(),
                scoped: s.scoped_token,
                ca_cert: s.ca_cert.filter(|c| !c.trim().is_empty()),
                skip_verify: s.tls_skip_verify == Some(true),
            },
        )?;
        Ok(Shared {
            api,
            tz: OnceCell::new(),
            fields: tokio::sync::Mutex::new(None),
            max_issues: s.max_issues.map_or(DEFAULT_MAX_ISSUES, |m| (m as usize).clamp(1, MAX_ISSUES)),
            hide_people: s.hide_worklog_people,
        })
    })
    .await
}

impl Shared {
    fn require_auth(&self) -> Result<(), SourceError> {
        if self.api.has_auth() {
            return Ok(());
        }
        let (field, what) = match self.api.deployment() {
            Deployment::Cloud => ("apiToken", "the email of the Jira account and an API token"),
            Deployment::DataCenter => ("personalAccessToken", "a personal access token"),
        };
        Err(SourceError::failed("jira.credentials_missing", format!("the source needs {what}")).with("field", field))
    }

    /// The account's time zone, which JQL dates are read in; UTC when Jira names none. Queries
    /// that ask at the same time share one request.
    async fn tz(&self, run: &Run<'_>) -> Result<Tz, SourceError> {
        let tz = self
            .tz
            .get_or_try_init(|| async {
                let me = self.api.get(&Endpoint::Myself, None, MAX_SMALL_RESPONSE, run).await?;
                Ok::<_, SourceError>(me["timeZone"].as_str().and_then(|z| z.parse::<Tz>().ok()).unwrap_or(Tz::UTC))
            })
            .await?;
        Ok(*tz)
    }

    /// The fields, read again after ten minutes.
    pub async fn fields(&self, run: &Run<'_>) -> Result<Arc<Vec<JiraField>>, SourceError> {
        let mut cached = self.fields.lock().await;
        if let Some((at, fields)) = cached.as_ref()
            && at.elapsed() < SCHEMA_TTL
        {
            return Ok(fields.clone());
        }
        let list = self.api.get(&Endpoint::Fields, None, MAX_SMALL_RESPONSE, run).await?;
        let fields: Vec<JiraField> = list
            .as_array()
            .ok_or_else(api::not_jira)?
            .iter()
            .filter_map(|f| {
                Some(JiraField {
                    id: f["id"].as_str()?.to_string(),
                    name: f["name"].as_str().unwrap_or_default().to_string(),
                    ty: f["schema"]["type"].as_str().unwrap_or_default().to_string(),
                    items: f["schema"]["items"].as_str().unwrap_or_default().to_string(),
                    custom: f["custom"].as_bool().unwrap_or(false),
                })
            })
            .collect();
        let fields = Arc::new(fields);
        *cached = Some((Instant::now(), fields.clone()));
        Ok(fields)
    }
}

#[async_trait::async_trait]
impl DataSourcePlugin for Jira {
    fn kind(&self) -> &'static str {
        "jira"
    }

    fn shapes(&self) -> &'static [Shape] {
        &[Shape::Frame, Shape::Graph]
    }

    fn check_settings(&self, settings: &Value) -> Result<(), FieldError> {
        let s = Settings::deserialize(settings)
            .map_err(|e| FieldError::new("settings", "settings.invalid", e.to_string()).with("detail", e))?;
        let deployment = Deployment::parse(&s.deployment).ok_or_else(|| {
            FieldError::new("deployment", "settings.invalid", "the deployment is cloud or datacenter")
        })?;
        // Plain http:// is allowed, as for every source; the form warns that the token then travels
        // unencrypted.
        api::site_url(&s.url).map_err(|d| FieldError { field: "url", detail: d.with("field", "url") })?;
        if deployment == Deployment::Cloud && s.email.as_deref().is_none_or(|e| e.trim().is_empty()) {
            return Err(FieldError::new("email", "jira.email_required", "Jira Cloud needs the email of the account"));
        }
        // The switch is a Data Center field; Jira Cloud has a public certificate and keeps the check.
        if deployment == Deployment::Cloud && super::tls::skips_verify(settings) {
            return Err(FieldError::new(
                "tlsSkipVerify",
                "jira.tls_skip_cloud",
                "Jira Cloud always checks the certificate",
            ));
        }
        if let Some(max) = s.max_issues
            && !(1..=MAX_ISSUES as u64).contains(&max)
        {
            return Err(FieldError::new(
                "maxIssues",
                "jira.max_issues_range",
                format!("the limit is 1 to {MAX_ISSUES} issues"),
            )
            .with("max", MAX_ISSUES));
        }
        super::check_pem("caCert", s.ca_cert.as_deref())?;
        Ok(())
    }

    /// The server's details, the account, the projects it sees and whether Jira Software is
    /// there (the test calls `serverInfo`, `myself` and the project list).
    async fn health(&self, conn: &Connection) -> Health {
        match check(conn).await {
            Ok(h) => h,
            Err(e) => Health::failed(&e),
        }
    }

    async fn schema(&self, conn: &Connection) -> Result<SourceSchema, SourceError> {
        let s = shared(conn).await?;
        s.require_auth()?;
        let budget = super::frame::ResponseBudget::new(MAX_SMALL_RESPONSE * 4);
        let run = Run::new(&budget, Duration::from_secs(30));
        let fields = s.fields(&run).await?;
        let boards = match boards(&s, &run).await {
            Ok(b) => b,
            Err(SourceError::Failed(d)) if d.reason == "jira.no_software" => Vec::new(),
            Err(e) => return Err(e),
        };
        let projects = projects(&s, &run).await.unwrap_or_default();
        Ok(SourceSchema::Jira { fields: fields.as_ref().clone(), boards, projects })
    }

    async fn query(&self, conn: &Connection, req: SourceQuery) -> Result<QueryResult, SourceError> {
        let q: JiraQuery = req.parse()?;
        let s = shared(conn).await?;
        s.require_auth()?;
        let timeout = req.limits.timeout;
        match tokio::time::timeout(timeout, run_query(&s, &q, &req)).await {
            Ok(result) => result,
            Err(_) => Err(SourceError::Timeout(timeout.as_secs())),
        }
    }
}

async fn check(conn: &Connection) -> Result<Health, SourceError> {
    let s = shared(conn).await?;
    let budget = super::frame::ResponseBudget::new(MAX_SMALL_RESPONSE * 4);
    let run = Run::new(&budget, Duration::from_secs(30));
    let info = s.api.get(&Endpoint::ServerInfo, None, MAX_SMALL_RESPONSE, &run).await?;
    let detected = match info["deploymentType"].as_str() {
        Some("Cloud") => Deployment::Cloud,
        Some("Server" | "DataCenter") => Deployment::DataCenter,
        _ => return Err(api::not_jira()),
    };
    let version = info["version"].as_str().unwrap_or_default().to_string();
    if detected != s.api.deployment() {
        return Err(SourceError::failed(
            "jira.wrong_deployment",
            format!(
                "this is {} {version}, but the source is set to {}",
                detected.product(),
                s.api.deployment().product()
            ),
        )
        .with("field", "deployment")
        .with("detected", if detected == Deployment::Cloud { "cloud" } else { "datacenter" })
        .with("version", &version));
    }
    s.require_auth()?;
    let me = s.api.get(&Endpoint::Myself, None, MAX_SMALL_RESPONSE, &run).await?;
    let user = me["displayName"].as_str().unwrap_or_default().to_string();
    if let Some(tz) = me["timeZone"].as_str().and_then(|z| z.parse::<Tz>().ok()) {
        let _ = s.tz.set(tz);
    }
    let projects = s.api.get(&Endpoint::Projects, None, MAX_SMALL_RESPONSE, &run).await?;
    let visible = match s.api.deployment() {
        Deployment::Cloud => projects["total"].as_u64().unwrap_or(0),
        Deployment::DataCenter => projects.as_array().map_or(0, |p| p.len() as u64),
    };
    let software = match s.api.get(&Endpoint::Boards { start_at: 0 }, None, MAX_SMALL_RESPONSE, &run).await {
        Ok(_) => true,
        Err(SourceError::Failed(d)) if d.reason == "jira.no_software" || d.reason == "jira.not_visible" => false,
        Err(e) => return Err(e),
    };
    let mut health = Health::connected(s.api.deployment().product(), &version, false);
    health.detail = health.detail.with("user", &user).with("projects", visible).with("software", software);
    if !software {
        health = health.with_warning(Detail::new(
            "jira.no_software",
            "this Jira has no boards: sprints need Jira Software, or the source's account sees no board",
        ));
    }
    if let Ok(perms) = s.api.get(&Endpoint::CanCreate, None, MAX_SMALL_RESPONSE, &run).await
        && perms["permissions"]["CREATE_ISSUES"]["havePermission"].as_bool() == Some(true)
    {
        health = health.with_warning(Detail::new(
            "jira.account_can_write",
            "this account may also write in Jira; Kalzit never writes through this source, but an account that only reads is better",
        ));
    }
    if detected == Deployment::DataCenter && version_below(&info, TESTED_DC) {
        health = health.with_warning(
            Detail::new(
                "jira.version_untested",
                format!(
                    "Kalzit is not tested with Jira {version}; it is tested with Data Center {}.{} and newer",
                    TESTED_DC.0, TESTED_DC.1
                ),
            )
            .with("version", &version),
        );
    }
    Ok(health)
}

fn version_below(info: &Value, (major, minor): (u64, u64)) -> bool {
    let n = info["versionNumbers"].as_array();
    let at = |i: usize| n.and_then(|n| n.get(i)).and_then(Value::as_u64);
    match (at(0), at(1)) {
        (Some(a), Some(b)) => (a, b) < (major, minor),
        _ => false,
    }
}

async fn boards(s: &Shared, run: &Run<'_>) -> Result<Vec<JiraBoard>, SourceError> {
    let mut out = Vec::new();
    let mut start_at = 0;
    loop {
        let page = s.api.get(&Endpoint::Boards { start_at }, None, MAX_SMALL_RESPONSE, run).await?;
        let values = page["values"].as_array().cloned().unwrap_or_default();
        for b in &values {
            if let (Some(id), Some(name)) = (b["id"].as_u64(), b["name"].as_str()) {
                out.push(JiraBoard { id, name: name.to_string(), ty: b["type"].as_str().unwrap_or_default().into() });
            }
        }
        start_at += values.len();
        if values.is_empty() || page["isLast"].as_bool() != Some(false) || out.len() >= MAX_BOARDS {
            break;
        }
    }
    out.truncate(MAX_BOARDS);
    Ok(out)
}

/// The query's issue limit: its own, else the source's, never above the server's.
pub fn limit(q: &JiraQuery, s_max: usize) -> Result<usize, SourceError> {
    match q.limit {
        None => Ok(s_max),
        Some(n) if (1..=MAX_ISSUES as u64).contains(&n) => Ok(n as usize),
        Some(n) => {
            Err(SourceError::rejected("jira.limit_range", format!("the limit is 1 to {MAX_ISSUES} issues, not {n}"))
                .with("max", MAX_ISSUES))
        }
    }
}

/// What a query kind builds: a frame, or the graph of the links.
enum Built {
    Frame(FrameBuilder),
    Graph(crate::shapes::GraphSet),
}

async fn run_query(s: &Shared, q: &JiraQuery, req: &SourceQuery) -> Result<QueryResult, SourceError> {
    let run = Run::new(&req.limits.budget, req.limits.timeout);
    // The account's time zone is needed first only where the JQL holds the time range;
    // otherwise its request goes out with the first search page (PERF-J1).
    let ranged = q.result == ResultKind::Timeseries || q.jql.contains("$__");
    let tz = if ranged { s.tz(&run).await? } else { Tz::UTC };
    let range = jql::Range::new(req.range.from, req.range.to, tz);
    let text = jql::expand(&q.jql, req, &range)?;
    let work = async {
        Ok(match q.result {
            ResultKind::Issues => Built::Frame(issues(s, q, req, &text, &run).await?),
            ResultKind::Timeseries => Built::Frame(timeseries(s, q, req, &text, &range, tz, &run).await?),
            ResultKind::Sprints => Built::Frame(sprints(s, q, &text, &run).await?),
            ResultKind::Worklogs => Built::Frame(worklogs(s, q, req, &text, &run).await?),
            ResultKind::Versions => Built::Frame(marks::versions(s, q, req, &run).await?),
            ResultKind::Events => Built::Frame(marks::events(s, q, req, &text, &run).await?),
            ResultKind::Links => Built::Graph(links::links(s, q, req, &text, &run).await?),
        })
    };
    let (_, built) = tokio::try_join!(s.tz(&run), work)?;
    let mut frame = match built {
        Built::Frame(frame) => frame,
        Built::Graph(graph) => {
            let mut result = QueryResult::Graph { graph };
            for d in run_notices(&run) {
                result.add_notice(crate::shapes::Notice {
                    severity: NoticeSeverity::Info,
                    code: d.reason.to_string(),
                    params: (!d.params.is_empty()).then_some(d.params),
                    text: d.message,
                });
            }
            return Ok(result);
        }
    };
    frame.executed_query(run.executed().join("\n\n"));
    for d in run_notices(&run) {
        frame.notice(NoticeSeverity::Info, d);
    }
    Ok(QueryResult::Frame { frame: frame.finish() })
}

/// What every answer says about its run: how long Jira made it wait, and how many requests.
fn run_notices(run: &Run<'_>) -> Vec<Detail> {
    let mut out = Vec::new();
    let waited = run.waited();
    if !waited.is_zero() {
        // At least a second once Jira made the query wait at all.
        let secs = waited.as_secs().max(1);
        out.push(
            Detail::new("jira.waited", format!("Jira slowed Kalzit down; it waited {secs} s as Jira asked"))
                .with("seconds", secs),
        );
    }
    let requests = run.requests();
    out.push(Detail::new("jira.requests", format!("{requests} requests to Jira")).with("requests", requests));
    out
}

/// The projects the account sees, by key and name, for the version picker (at most 500).
async fn projects(s: &Shared, run: &Run<'_>) -> Result<Vec<JiraProject>, SourceError> {
    let mut out = Vec::new();
    let mut start_at = 0;
    loop {
        let page = s.api.get(&Endpoint::ProjectPage { start_at }, None, MAX_SMALL_RESPONSE, run).await?;
        let (values, last) = match &page {
            Value::Array(all) => (all.clone(), true),
            other => {
                (other["values"].as_array().cloned().unwrap_or_default(), other["isLast"].as_bool().unwrap_or(true))
            }
        };
        let got = values.len();
        out.extend(values.iter().filter_map(|p| {
            Some(JiraProject {
                key: p["key"].as_str()?.to_string(),
                name: p["name"].as_str().unwrap_or_default().to_string(),
            })
        }));
        start_at += got;
        if last || got == 0 || out.len() >= MAX_PROJECTS {
            out.truncate(MAX_PROJECTS);
            return Ok(out);
        }
    }
}

/// Issues per page for these fields: large pages for narrow ones, `PAGE` for wide tables.
fn page_size(fields: &[String]) -> usize {
    if fields.len() <= NARROW_FIELDS && !fields.iter().any(|f| WIDE_FIELDS.contains(&f.as_str())) {
        PAGE_NARROW
    } else {
        PAGE
    }
}

/// The issues of a search until `max` or the end. Answers them, whether more were left, and
/// Jira's total when it named one. Cloud's token pages go one after another; Data Center names
/// its total on the first page, and the other pages then go out together (`PARALLEL`).
async fn search(
    s: &Shared,
    jql: &str,
    fields: &[String],
    max: usize,
    run: &Run<'_>,
) -> Result<(Vec<Value>, bool, Option<u64>), SourceError> {
    match s.api.deployment() {
        Deployment::Cloud => search_by_token(s, jql, fields, max, run).await,
        Deployment::DataCenter => search_by_offset(s, jql, fields, max, run).await,
    }
}

/// One Data Center page from `start` with at most `size` issues, and the total it names.
async fn page_at(
    s: &Shared,
    jql: &str,
    fields: &[String],
    start: usize,
    size: usize,
    run: &Run<'_>,
) -> Result<(Vec<Value>, u64), SourceError> {
    let body = api::search_body(Deployment::DataCenter, jql, fields, size, &Cursor::StartAt(start));
    let page = s.api.get(&Endpoint::Search, Some(&body), run.budget.remaining(), run).await?;
    let issues = page["issues"].as_array().cloned().ok_or_else(api::not_jira)?;
    Ok((issues, page["total"].as_u64().unwrap_or(0)))
}

async fn search_by_offset(
    s: &Shared,
    jql: &str,
    fields: &[String],
    max: usize,
    run: &Run<'_>,
) -> Result<(Vec<Value>, bool, Option<u64>), SourceError> {
    let asked = page_size(fields).min(max).max(1);
    let (mut out, total) = page_at(s, jql, fields, 0, asked, run).await?;
    // The site may answer fewer than asked (its own largest page): that is the step.
    let step = out.len();
    let end = usize::try_from(total).unwrap_or(usize::MAX).min(max);
    if step > 0 && step < end {
        let starts: Vec<usize> = (step..end).step_by(step).collect();
        let mut pages = futures_util::stream::iter(starts.into_iter().map(|at| {
            let size = step.min(end - at);
            async move { page_at(s, jql, fields, at, size, run).await.map(|(issues, _)| (at, size, issues)) }
        }))
        .buffered(PARALLEL);
        while let Some((at, size, issues)) = pages.try_next().await? {
            let got = issues.len();
            out.extend(issues);
            // A short page in the middle (issues moved meanwhile): read the gap in order.
            let mut from = at + got;
            let to = at + size;
            while got < size && from < to {
                let (more, _) = page_at(s, jql, fields, from, to - from, run).await?;
                if more.is_empty() {
                    break;
                }
                from += more.len();
                out.extend(more);
            }
        }
    }
    let more = out.len() >= max && total as usize > max;
    out.truncate(max);
    Ok((out, more, Some(total)))
}

async fn search_by_token(
    s: &Shared,
    jql: &str,
    fields: &[String],
    max: usize,
    run: &Run<'_>,
) -> Result<(Vec<Value>, bool, Option<u64>), SourceError> {
    let d = Deployment::Cloud;
    let size = page_size(fields);
    let mut cursor = Cursor::first(d);
    let mut out: Vec<Value> = Vec::new();
    let mut total = None;
    loop {
        let page_size = size.min(max - out.len()).max(1);
        let body = api::search_body(d, jql, fields, page_size, &cursor);
        let remaining = run.budget.remaining();
        let page = s.api.get(&Endpoint::Search, Some(&body), remaining, run).await?;
        if let Some(t) = page["total"].as_u64() {
            total = Some(t);
        }
        let issues = page["issues"].as_array().cloned().ok_or_else(api::not_jira)?;
        let got = issues.len();
        out.extend(issues);
        let next = cursor.next(&page, got);
        if out.len() >= max {
            out.truncate(max);
            let more = next.is_some();
            return Ok((out, more, total));
        }
        match next {
            Some(n) => cursor = n,
            None => return Ok((out, false, total)),
        }
    }
}

/// How many issues a JQL matches: Cloud's approximate count, Data Center's total.
async fn count(s: &Shared, jql: &str, run: &Run<'_>) -> Result<u64, SourceError> {
    let jql = jql::without_order(jql);
    match s.api.deployment() {
        Deployment::Cloud => {
            let a = s.api.get(&Endpoint::Count, Some(&json!({ "jql": jql })), MAX_SMALL_RESPONSE, run).await?;
            a["count"].as_u64().ok_or_else(api::not_jira)
        }
        Deployment::DataCenter => {
            let body = json!({ "jql": jql, "fields": ["key"], "maxResults": 0, "startAt": 0 });
            let a = s.api.get(&Endpoint::Search, Some(&body), MAX_SMALL_RESPONSE, run).await?;
            a["total"].as_u64().ok_or_else(api::not_jira)
        }
    }
}

fn truncated_notice(frame: &mut FrameBuilder, max: usize, total: Option<u64>) {
    let mut d = Detail::new(
        "jira.issue_limit",
        match total {
            Some(t) => format!("only the first {max} of about {t} issues are read; filter more narrowly or raise the query's limit (up to {MAX_ISSUES})"),
            None => format!("only the first {max} issues are read; filter more narrowly or raise the query's limit (up to {MAX_ISSUES})"),
        },
    )
    .with("limit", max)
    .with("max", MAX_ISSUES);
    if let Some(t) = total {
        d = d.with("total", t);
    }
    frame.mark_truncated(d);
}

async fn issues(
    s: &Shared,
    q: &JiraQuery,
    req: &SourceQuery,
    text: &str,
    run: &Run<'_>,
) -> Result<FrameBuilder, SourceError> {
    let max = limit(q, s.max_issues)?;
    let wanted: Vec<String> = if q.fields.is_empty() {
        DEFAULT_FIELDS.iter().map(|f| f.to_string()).collect()
    } else {
        q.fields.iter().map(|f| f.trim().to_string()).filter(|f| !f.is_empty() && f != "key").collect()
    };
    if let Some(bad) =
        wanted.iter().find(|f| !f.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')))
    {
        return Err(SourceError::rejected("jira.field_invalid", format!("{bad} is no field id")).with("field", bad));
    }
    // The fields and the first page at the same time.
    let (known, (found, more, total)) = tokio::try_join!(s.fields(run), search(s, text, &wanted, max, run))?;
    let by_id: BTreeMap<&str, &JiraField> = known.iter().map(|f| (f.id.as_str(), f)).collect();
    let mut columns = vec![key_column(s)];
    for id in &wanted {
        let f = by_id.get(id.as_str()).copied();
        let mut c = Column::new(f.map_or(id.clone(), |f| f.name.clone()), Some(column_type(f, id)));
        c.labels = Some(BTreeMap::from([("field".to_string(), id.clone())]));
        columns.push(c);
    }
    let rows_max = max.min(req.limits.max_rows.max(1));
    let mut frame = FrameBuilder::new(columns, rows_max, req.limits.budget.clone());
    let mut cut = more;
    for issue in &found {
        let mut row = vec![json!(issue["key"].as_str().unwrap_or_default())];
        for id in &wanted {
            let f = by_id.get(id.as_str()).copied();
            row.push(cell(column_type(f, id), &issue["fields"][id]));
        }
        if !frame.push_row(row) {
            cut = true;
            break;
        }
    }
    if cut {
        let total = match total {
            Some(t) => Some(t),
            None => count(s, text, run).await.ok(),
        };
        truncated_notice(&mut frame, max.min(rows_max), total);
    }
    if found.is_empty() {
        frame.notice(NoticeSeverity::Info, Detail::new("jira.no_issues", "the JQL is valid but matches no issue"));
    }
    if let Some(unknown) = wanted.iter().find(|id| !by_id.contains_key(id.as_str())) {
        frame.notice(
            NoticeSeverity::Warning,
            Detail::new("jira.field_unknown", format!("Jira knows no field {unknown}")).with("field", unknown),
        );
    }
    Ok(frame)
}

/// The key column, with the address issues open at (`<site>/browse/<key>`).
fn key_column(s: &Shared) -> Column {
    let mut c = Column::new("key", Some(FieldType::String));
    if let Ok(browse) = s.api.site().join("browse/") {
        c.labels = Some(BTreeMap::from([("link".to_string(), browse.to_string())]));
    }
    c
}

/// The type of a field's column, from Jira's schema.
pub fn column_type(f: Option<&JiraField>, id: &str) -> FieldType {
    let ty = f.map_or(
        match id {
            "created" | "updated" | "resolutiondate" | "lastViewed" | "statuscategorychangedate" => "datetime",
            "duedate" => "date",
            "labels" | "components" | "fixVersions" | "versions" => "array",
            _ => "string",
        },
        |f| f.ty.as_str(),
    );
    match ty {
        "datetime" => FieldType::Time,
        "date" => FieldType::Date,
        "number" => FieldType::Number,
        "array" => FieldType::Json,
        "timetracking" | "progress" | "any" => FieldType::Json,
        _ => FieldType::String,
    }
}

/// One cell of an issue field in its column's type.
pub fn cell(ty: FieldType, v: &Value) -> Value {
    if v.is_null() {
        return Value::Null;
    }
    match ty {
        FieldType::Time => v.as_str().and_then(parse_time).map_or(Value::Null, |ms| json!(ms)),
        FieldType::Date => v.as_str().and_then(parse_date).map_or(Value::Null, |ms| json!(ms)),
        FieldType::Number => match v {
            Value::Number(n) => n.as_f64().map_or(Value::Null, super::graph::float_value),
            Value::String(t) => t.parse::<f64>().map_or(Value::Null, super::graph::float_value),
            _ => Value::Null,
        },
        FieldType::Json => match v {
            Value::Array(items) => Value::Array(items.iter().map(|i| json!(label(i))).collect()),
            other => other.clone(),
        },
        _ => json!(label(v)),
    }
}

/// The text a value of an issue field reads as: its name, value or display name; rich text
/// (Cloud's document format) as plain text.
pub fn label(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => String::new(),
        Value::Array(items) => items.iter().map(label).collect::<Vec<_>>().join(", "),
        Value::Object(o) => {
            if o.get("type").and_then(Value::as_str) == Some("doc") {
                return adf_text(v).trim().to_string();
            }
            for key in ["displayName", "name", "value", "key"] {
                if let Some(t) = o.get(key).and_then(Value::as_str) {
                    return t.to_string();
                }
            }
            v.to_string()
        }
    }
}

/// The text of an Atlassian document: text nodes in order, blocks on their own lines.
pub fn adf_text(v: &Value) -> String {
    let mut out = String::new();
    fn walk(v: &Value, out: &mut String) {
        if let Some(t) = v["text"].as_str() {
            out.push_str(t);
        }
        if v["type"] == "hardBreak" {
            out.push('\n');
        }
        if let Some(children) = v["content"].as_array() {
            for c in children {
                walk(c, out);
            }
        }
        if matches!(v["type"].as_str(), Some("paragraph" | "heading" | "listItem" | "codeBlock" | "blockquote"))
            && !out.ends_with('\n')
        {
            out.push('\n');
        }
    }
    walk(v, &mut out);
    out
}

/// Jira's time (`2026-12-05T08:12:00.000+0100`) as Unix milliseconds.
pub fn parse_time(t: &str) -> Option<i64> {
    DateTime::parse_from_str(t, "%Y-%m-%dT%H:%M:%S%.f%z")
        .or_else(|_| DateTime::parse_from_rfc3339(t))
        .ok()
        .map(|d| d.timestamp_millis())
}

/// Jira's date (`2026-12-05`) as Unix milliseconds of midnight UTC.
pub fn parse_date(t: &str) -> Option<i64> {
    let d = NaiveDate::parse_from_str(t, "%Y-%m-%d").ok()?;
    Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis())
}

/// The start of the bucket a time falls in, in the account's time zone.
fn bucket(ms: i64, interval: Interval, tz: Tz) -> i64 {
    let at =
        tz.timestamp_millis_opt(ms).single().unwrap_or_else(|| Utc.timestamp_millis_opt(0).unwrap().with_timezone(&tz));
    let day = at.date_naive();
    let start = match interval {
        Interval::Hour => day.and_hms_opt(at.hour(), 0, 0),
        Interval::Day => day.and_hms_opt(0, 0, 0),
        Interval::Week => {
            (day - chrono::Duration::days(i64::from(day.weekday().num_days_from_monday()))).and_hms_opt(0, 0, 0)
        }
    };
    start.and_then(|naive| tz.from_local_datetime(&naive).earliest()).map_or(ms, |d| d.timestamp_millis())
}

fn step(interval: Interval) -> i64 {
    match interval {
        Interval::Hour => 3_600_000,
        Interval::Day => 86_400_000,
        Interval::Week => 7 * 86_400_000,
    }
}

async fn timeseries(
    s: &Shared,
    q: &JiraQuery,
    req: &SourceQuery,
    text: &str,
    range: &jql::Range,
    tz: Tz,
    run: &Run<'_>,
) -> Result<FrameBuilder, SourceError> {
    let mut series: Vec<Series> =
        if q.series.is_empty() { vec![Series::Created, Series::Resolved] } else { q.series.clone() };
    series.sort();
    series.dedup();
    let in_range = format!("({} OR {})", range.condition("created"), range.condition("resolved"));
    let wrapped = jql::and(&jql::without_order(text), &in_range);
    let fields = vec!["created".to_string(), "resolutiondate".to_string()];
    let (found, more, total) = search(s, &wrapped, &fields, MAX_SERIES_ISSUES, run).await?;
    if more {
        let n = total.map_or_else(|| format!("more than {MAX_SERIES_ISSUES}"), |t| t.to_string());
        return Err(SourceError::rejected(
            "jira.series_too_many",
            format!(
                "the JQL matches {n} issues; a time series counts at most {MAX_SERIES_ISSUES}, filter more narrowly"
            ),
        )
        .with("max", MAX_SERIES_ISSUES)
        .with("total", n));
    }
    // Buckets over the whole range, empty ones as zero.
    let first = bucket(req.range.from, q.interval, tz);
    let mut times = Vec::new();
    let mut t = first;
    while t <= req.range.to && times.len() < 100_000 {
        times.push(t);
        // Whole hours are the same everywhere; days and weeks follow the zone's clock changes.
        let next = match q.interval {
            Interval::Hour => t + step(q.interval),
            _ => bucket(t + step(q.interval) + 3 * 3_600_000, q.interval, tz),
        };
        t = if next > t { next } else { t + step(q.interval) };
    }
    let index = |ms: i64| -> Option<usize> {
        if ms < req.range.from || ms > req.range.to {
            return None;
        }
        let b = bucket(ms, q.interval, tz);
        times.binary_search(&b).ok()
    };
    let mut created = vec![0u64; times.len()];
    let mut resolved = vec![0u64; times.len()];
    for issue in &found {
        if let Some(i) = issue["fields"]["created"].as_str().and_then(parse_time).and_then(index) {
            created[i] += 1;
        }
        if let Some(i) = issue["fields"]["resolutiondate"].as_str().and_then(parse_time).and_then(index) {
            resolved[i] += 1;
        }
    }
    let open_start = if series.contains(&Series::Open) {
        let before =
            format!("created < \"{}\" AND (resolution is EMPTY OR resolved >= \"{}\")", range.from, range.from);
        Some(count(s, &jql::and(&jql::without_order(text), &before), run).await?)
    } else {
        None
    };
    let mut columns = vec![Column::new("time", Some(FieldType::Time))];
    for se in &series {
        let name = match se {
            Series::Created => "created",
            Series::Resolved => "resolved",
            Series::Open => "open",
        };
        columns.push(Column::new(name, Some(FieldType::Number)));
    }
    let mut frame = FrameBuilder::new(columns, times.len().max(1), req.limits.budget.clone());
    let mut open = open_start.unwrap_or(0) as i64;
    for (i, t) in times.iter().enumerate() {
        open += created[i] as i64 - resolved[i] as i64;
        let mut row = vec![json!(t)];
        for se in &series {
            row.push(match se {
                Series::Created => json!(created[i]),
                Series::Resolved => json!(resolved[i]),
                Series::Open => json!(open.max(0)),
            });
        }
        if !frame.push_row(row) {
            break;
        }
    }
    frame.notice(
        NoticeSeverity::Info,
        Detail::new(
            "jira.counted",
            format!(
                "Kalzit read the time fields of {} issues and counted them on the server, per {} in {tz}",
                found.len(),
                interval_name(q.interval)
            ),
        )
        .with("issues", found.len())
        .with("interval", interval_name(q.interval))
        .with("timeZone", tz),
    );
    Ok(frame)
}

fn interval_name(i: Interval) -> &'static str {
    match i {
        Interval::Hour => "hour",
        Interval::Day => "day",
        Interval::Week => "week",
    }
}

async fn sprints(s: &Shared, q: &JiraQuery, text: &str, run: &Run<'_>) -> Result<FrameBuilder, SourceError> {
    let board = q.board.ok_or_else(|| SourceError::rejected("jira.board_missing", "choose a board for the sprints"))?;
    let mut list: Vec<Value> = Vec::new();
    let mut start_at = 0;
    loop {
        let e = Endpoint::Sprints { board, state: q.sprint_state.param().to_string(), start_at };
        let page = s.api.get(&e, None, MAX_SMALL_RESPONSE, run).await.map_err(|e| match e {
            SourceError::Failed(d) if d.reason == "jira.not_visible" => api::no_software(),
            other => other,
        })?;
        let values = page["values"].as_array().cloned().unwrap_or_default();
        start_at += values.len();
        list.extend(values);
        if page["isLast"].as_bool() != Some(false) || start_at == 0 || list.len() >= 10 * MAX_SPRINTS {
            break;
        }
    }
    // The newest sprints first; the board lists them oldest first.
    list.reverse();
    let capped = list.len() > MAX_SPRINTS;
    list.truncate(MAX_SPRINTS);
    let filter = jql::without_order(text);
    let done_jql = jql::and(&filter, "statusCategory = Done");
    let columns = vec![
        Column::new("sprint", Some(FieldType::String)),
        Column::new("state", Some(FieldType::String)),
        Column::new("start", Some(FieldType::Time)),
        Column::new("end", Some(FieldType::Time)),
        Column::new("completed", Some(FieldType::Time)),
        Column::new("issues", Some(FieldType::Number)),
        Column::new("done", Some(FieldType::Number)),
        Column::new("goal", Some(FieldType::String)),
        Column::new("id", Some(FieldType::Number)),
    ];
    let mut frame = FrameBuilder::new(columns, MAX_SPRINTS, run.budget.clone());
    for sp in &list {
        let Some(id) = sp["id"].as_u64() else { continue };
        let all = s
            .api
            .get(&Endpoint::SprintCount { sprint: id, jql: filter.clone() }, None, MAX_SMALL_RESPONSE, run)
            .await?;
        let done = s
            .api
            .get(&Endpoint::SprintCount { sprint: id, jql: done_jql.clone() }, None, MAX_SMALL_RESPONSE, run)
            .await?;
        let time = |k: &str| sp[k].as_str().and_then(parse_time).map_or(Value::Null, |ms| json!(ms));
        let row = vec![
            json!(sp["name"].as_str().unwrap_or_default()),
            json!(sp["state"].as_str().unwrap_or_default()),
            time("startDate"),
            time("endDate"),
            time("completeDate"),
            json!(all["total"].as_u64().unwrap_or(0)),
            json!(done["total"].as_u64().unwrap_or(0)),
            sp["goal"].as_str().filter(|g| !g.is_empty()).map_or(Value::Null, |g| json!(g)),
            json!(id),
        ];
        if !frame.push_row(row) {
            break;
        }
    }
    if list.is_empty() {
        frame.notice(NoticeSeverity::Info, Detail::new("jira.no_sprints", "the board has no sprint in these states"));
    }
    if capped {
        frame.notice(
            NoticeSeverity::Warning,
            Detail::new("jira.sprint_limit", format!("only the newest {MAX_SPRINTS} sprints are listed"))
                .with("max", MAX_SPRINTS),
        );
    }
    Ok(frame)
}

async fn worklogs(
    s: &Shared,
    q: &JiraQuery,
    req: &SourceQuery,
    text: &str,
    run: &Run<'_>,
) -> Result<FrameBuilder, SourceError> {
    let max = limit(q, s.max_issues)?;
    let fields = vec!["worklog".to_string()];
    let (found, more, _) = search(s, text, &fields, max, run).await?;
    let tz = s.tz(run).await?;
    let (from, to) = (req.range.from, req.range.to);
    let mut entries: Vec<(String, Value)> = Vec::new();
    let mut cut = false;
    // An issue whose embedded list is cut reads its own pages; several issues at the same time,
    // in order, and none past the entries the query keeps (PERF-J2).
    let found_ref = &found;
    let mut lists = futures_util::stream::iter((0..found.len()).map(|i| async move {
        let issue = &found_ref[i];
        let key = issue["key"].as_str().unwrap_or_default().to_string();
        let embedded = &issue["fields"]["worklog"];
        let shown = embedded["worklogs"].as_array().cloned().unwrap_or_default();
        let total = embedded["total"].as_u64().unwrap_or(shown.len() as u64) as usize;
        if total <= shown.len() {
            return Ok::<_, SourceError>((key, shown));
        }
        let mut all = Vec::new();
        let mut start_at = 0;
        loop {
            let e = Endpoint::Worklogs { issue: key.clone(), start_at, after_ms: from, before_ms: to };
            let page = s.api.get(&e, None, run.budget.remaining(), run).await?;
            let values = page["worklogs"].as_array().cloned().unwrap_or_default();
            start_at += values.len();
            all.extend(values);
            let total = page["total"].as_u64().unwrap_or(0) as usize;
            if start_at >= total || start_at == 0 || all.len() >= MAX_WORKLOGS {
                break;
            }
        }
        Ok((key, all))
    }))
    .buffered(PARALLEL);
    'issues: while let Some((key, list)) = lists.try_next().await? {
        for w in list {
            let started = w["started"].as_str().and_then(parse_time);
            if started.is_none_or(|t| t < from || t > to) {
                continue;
            }
            if entries.len() >= MAX_WORKLOGS {
                cut = true;
                break 'issues;
            }
            entries.push((key.clone(), w));
        }
    }
    entries.sort_by_key(|(_, w)| std::cmp::Reverse(w["started"].as_str().and_then(parse_time).unwrap_or(0)));
    let duration = |w: &Value| w["timeSpentSeconds"].as_f64().unwrap_or(0.0);
    let mut frame = if s.hide_people {
        // Per issue and day, without names (D12).
        let mut sums: BTreeMap<(String, i64), f64> = BTreeMap::new();
        for (key, w) in &entries {
            let t = w["started"].as_str().and_then(parse_time).unwrap_or(0);
            *sums.entry((key.clone(), bucket(t, Interval::Day, tz))).or_default() += duration(w);
        }
        let mut seconds = Column::new("duration", Some(FieldType::Number));
        seconds.labels = Some(BTreeMap::from([("unit".to_string(), "s".to_string())]));
        let columns =
            vec![Column::new("issue", Some(FieldType::String)), Column::new("day", Some(FieldType::Time)), seconds];
        let mut frame = FrameBuilder::new(columns, MAX_WORKLOGS, req.limits.budget.clone());
        let mut rows: Vec<_> = sums.into_iter().collect();
        rows.sort_by_key(|((k, d), _)| (std::cmp::Reverse(*d), k.clone()));
        for ((key, day), secs) in rows {
            if !frame.push_row(vec![json!(key), json!(day), super::graph::float_value(secs)]) {
                break;
            }
        }
        frame.notice(
            NoticeSeverity::Info,
            Detail::new("jira.people_hidden", "people are hidden at this source: time per issue and day"),
        );
        frame
    } else {
        let mut seconds = Column::new("duration", Some(FieldType::Number));
        seconds.labels = Some(BTreeMap::from([("unit".to_string(), "s".to_string())]));
        let columns = vec![
            Column::new("issue", Some(FieldType::String)),
            Column::new("person", Some(FieldType::String)),
            Column::new("started", Some(FieldType::Time)),
            seconds,
            Column::new("comment", Some(FieldType::String)),
        ];
        let mut frame = FrameBuilder::new(columns, MAX_WORKLOGS, req.limits.budget.clone());
        for (key, w) in &entries {
            let comment = match &w["comment"] {
                Value::Null => Value::Null,
                c => json!(label(c)),
            };
            let row = vec![
                json!(key),
                json!(label(&w["author"])),
                w["started"].as_str().and_then(parse_time).map_or(Value::Null, |t| json!(t)),
                super::graph::float_value(duration(w)),
                comment,
            ];
            if !frame.push_row(row) {
                break;
            }
        }
        frame
    };
    if cut {
        frame.mark_truncated(
            Detail::new("jira.worklog_limit", format!("only the first {MAX_WORKLOGS} worklog entries are read"))
                .with("max", MAX_WORKLOGS),
        );
    } else if more {
        truncated_notice(&mut frame, max, None);
    }
    Ok(frame)
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod perf_tests;
