//! Saved analyses: the model of an Explore query saved under a name (its queries, analysis steps
//! and chosen visualization) and the checks a save goes through. The routes live in
//! `routes/analyses.rs`; docs/api/analyses.md describes the API.
//!
//! The model is JSON with its own `schemaVersion`, migrated on read one step per version like a
//! dashboard's (docs/ARCHITECTURE.md, "Dashboards"). Its queries, steps and visualization are
//! checked as one panel of a dashboard would be: an analysis that saves is one that a dashboard
//! panel can show, and "Add to dashboard" needs no second set of rules.
//!
//! A dashboard panel can link an analysis (`analysisId`, like a library panel's
//! `libraryPanelId`): the panel runs the analysis's current queries and steps with its own
//! visualization and title, and reading the dashboard authorizes running them. Whoever adds a link must be able to read the
//! analysis and query its sources (its queries count as the dashboard's own). An analysis that
//! dashboards link cannot go to the trash (`409`, reason `analysis.in_use`).
//!
//! An analysis with `parameters` is a search template ("Kunden von $firma"): whoever may read it
//! runs it with their own values for those parameters and nothing else. Each value takes the
//! declared type first (`pattern::coerce`) and then reaches the queries as any variable does in
//! that query language: as a bound parameter in SQL, Cypher, GSQL and graph patterns, and as
//! escaped text where a language has no parameters (PromQL, LogQL; docs/api/datasources.md,
//! "Variables"). The parameters of a graph pattern target count as declared too. A parameter
//! may offer its choices ("Auswahl aus Werten", `pattern::Choices`): the values of one property,
//! read with a fixed query of the template, at most `pattern::MAX_CHOICES`.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::AnyPool;

use crate::authz::{self, OrgCtx, Permission, Resource};
use crate::dashboards::model::{self, DashboardModel, Target, TimeRange};
use crate::datasources::pattern::{self, Pattern, PatternParameter};
use crate::error::{ApiError, ApiResult};

/// The model version this server writes. Version 1 holds the steps in the form of dashboard model
/// version 2 (`dashboards::model::SCHEMA_VERSION`); a change there that touches panels, targets or
/// steps needs a step here too.
pub const SCHEMA_VERSION: u64 = 1;

/// `STEPS[i]` turns a model of schemaVersion `i + 1` into `i + 2`; each step has its own test.
const STEPS: &[model::Step] = &[];

/// The id of the one panel an analysis is checked and run as.
pub const PANEL_ID: &str = "analysis";

/// At least one query: an analysis without one shows nothing.
const MIN_TARGETS: usize = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisModel {
    pub schema_version: u64,
    pub title: String,
    /// What the analysis answers, in a sentence or two.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The range the analysis opens with; `null` (or left out) follows the time range in use
    /// where it is opened. A run always names its range.
    #[serde(default)]
    pub time_range: Option<TimeRange>,
    /// The queries, each in its data source's own form, read by the steps by `refId`.
    pub targets: Vec<Target>,
    /// Analysis steps (docs/api/settings-dashboards.md, "Analysis steps"), as a panel's
    /// `transformations`.
    #[serde(default)]
    pub steps: Vec<Value>,
    pub visualization: Visualization,
    /// The parameters of a search template, asked for when it runs (`$name` in its queries).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parameters: Vec<PatternParameter>,
    /// The explorer's steps, keys and view: the analysis is an exploration ("Erkundung",
    /// `crate::explorations`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exploration: Option<crate::explorations::Exploration>,
}

/// How the result is shown: a panel type with its options and field options.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Visualization {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default = "empty_object")]
    pub options: Value,
    #[serde(default = "empty_object")]
    pub field_config: Value,
}

fn empty_object() -> Value {
    Value::Object(Default::default())
}

/// What the server writes next to a pattern target of a saved analysis (`{ text, values }`: the
/// query text and the values of its own literal parameters), so everyone who may run a search
/// template can read what it runs (owner decision 2026-11-28). Only the server writes it
/// (`routes::analyses`); it is never run.
pub const PATTERN_SHOWN: &str = "shown";

/// The graph pattern of a target (`{"pattern": {...}}`), if it is one.
fn target_pattern(t: &Target) -> Option<Result<Pattern, serde_json::Error>> {
    t.query.get("pattern").map(|p| serde_json::from_value(p.clone()))
}

impl AnalysisModel {
    /// The template's parameters: those declared, then those of its pattern targets not declared.
    pub fn template_parameters(&self) -> Vec<PatternParameter> {
        let mut out = self.parameters.clone();
        for t in &self.targets {
            if let Some(Ok(p)) = target_pattern(t) {
                for param in p.parameters {
                    if !out.iter().any(|o| o.name == param.name) {
                        out.push(param);
                    }
                }
            }
        }
        out
    }

    /// The given values of the template's parameters in their declared types (pasted lists split);
    /// a value that does not fit is `422` on `variables`.
    /// A fixed parameter ("Fester Wert") always has its stored value, whatever the run gives.
    pub fn typed_values(&self, variables: &mut BTreeMap<String, Value>, max_values: usize) -> ApiResult<()> {
        for p in self.template_parameters() {
            if let Some(fixed) = &p.fixed {
                variables.insert(p.name.clone(), fixed.clone());
            }
            if let Some(v) = variables.get_mut(&p.name) {
                *v = pattern::coerce(&p.name, p.ty, v, max_values).map_err(|d| {
                    ApiError::validation(d.message).with_field("variables").with_reason(d.reason, d.params)
                })?;
            }
        }
        Ok(())
    }

    /// The data source a parameter's choices are read from: the pattern target that declares the
    /// parameter, else the target its `choices.refId` names. Never a guess.
    pub fn choices_source(&self, name: &str) -> Option<&str> {
        let declaring = self
            .targets
            .iter()
            .find(|t| matches!(target_pattern(t), Some(Ok(p)) if p.parameters.iter().any(|p| p.name == name)));
        let named = || {
            let p = self.parameters.iter().find(|p| p.name == name)?;
            let ref_id = p.choices.as_ref()?.ref_id.as_deref()?;
            self.targets.iter().find(|t| t.ref_id == ref_id)
        };
        declaring.or_else(named).map(|t| t.datasource_id.as_str())
    }

    /// The list parameters its patterns take: the only lists that may be longer than any
    /// variable's (`routes::query::MAX_LIST_VALUES`), up to the server's largest list.
    pub fn pattern_lists(&self) -> BTreeSet<String> {
        self.targets.iter().flat_map(|t| pattern::list_parameters(&t.query)).collect()
    }

    /// The analysis without the query texts of its pattern targets (`PATTERN_SHOWN`): what a save
    /// is compared by, and what a request may send (the server writes the texts itself).
    pub fn without_pattern_texts(&self) -> Self {
        let mut out = self.clone();
        for t in &mut out.targets {
            if t.query.get("pattern").is_some()
                && let Some(query) = t.query.as_object_mut()
            {
                query.remove(PATTERN_SHOWN);
            }
        }
        out
    }

    /// The analysis as a dashboard with one panel (`PANEL_ID`), for the dashboard's checks and
    /// query routes.
    pub fn as_dashboard(&self) -> ApiResult<DashboardModel> {
        serde_json::from_value(self.dashboard_json()).map_err(|e| ApiError::internal("analyses", e))
    }

    /// The analysis as the one panel it is shown as, inside a dashboard (a linked panel) or alone.
    pub fn as_panel(&self) -> ApiResult<model::Panel> {
        self.as_dashboard()?
            .panels
            .into_iter()
            .next()
            .ok_or_else(|| ApiError::internal("analyses", "the analysis has no panel"))
    }

    fn dashboard_json(&self) -> Value {
        let mut panel = json!({
            "id": PANEL_ID,
            "type": self.visualization.kind,
            "title": "",
            "grid": { "x": 0, "y": 0, "w": model::GRID_COLUMNS, "h": 8 },
            "targets": self.targets,
            "transformations": self.steps,
            "options": self.visualization.options,
            "fieldConfig": self.visualization.field_config,
        });
        if let Some(description) = &self.description {
            panel["description"] = json!(description);
        }
        // The template's parameters are free values (text boxes): bound, never names.
        let variables: Vec<Value> = self
            .template_parameters()
            .into_iter()
            .map(|p| {
                let mut v = json!({ "name": p.name, "type": "textbox" });
                if let Some(label) = p.label {
                    v["label"] = json!(label);
                }
                v
            })
            .collect();
        json!({
            "schemaVersion": model::SCHEMA_VERSION,
            "title": self.title,
            // Without a range of its own the checks need one; it is never stored or run.
            "timeRange": self.time_range.clone().unwrap_or(TimeRange { from: "now-6h".into(), to: "now".into() }),
            "variables": variables,
            "panels": [panel],
        })
    }
}

/// Messages of the dashboard checks name the panel's place; this names the analysis's.
fn rename(message: String) -> String {
    message
        .replace("model.panels[0].transformations", "model.steps")
        .replace("model.panels[0].options", "model.visualization.options")
        .replace("model.panels[0].fieldConfig", "model.visualization.fieldConfig")
        .replace("model.panels[0].type", "model.visualization.type")
        .replace("model.panels[0]", "model")
}

pub fn migrate(raw: Value) -> Result<Value, String> {
    model::migrate_with(raw, STEPS, SCHEMA_VERSION)
}

/// Migrates a stored or submitted model to `SCHEMA_VERSION`, parses it and checks it as a
/// dashboard panel (size, title, time range, queries, steps). Visualization options are left to
/// `check_visualization`, which writes run on top.
pub fn parse(raw: Value) -> Result<AnalysisModel, String> {
    let current = migrate(raw)?;
    let analysis: AnalysisModel = serde_json::from_value(current).map_err(|e| format!("model: {e}"))?;
    if analysis.schema_version != SCHEMA_VERSION {
        return Err(format!("model.schemaVersion must be {SCHEMA_VERSION}"));
    }
    if analysis.targets.len() < MIN_TARGETS {
        return Err("model.targets needs at least one query".into());
    }
    check_parameters(&analysis)?;
    check_exploration(&analysis)?;
    model::parse(analysis.dashboard_json()).map_err(rename)?;
    Ok(analysis)
}

/// An exploration within the fixed bounds (`explorations::Exploration::check`; the organization's
/// limits are the routes'), shown as a graph and asking one of the analysis's own sources, so the
/// query right checked for the queries covers the steps' source too. A search template is no
/// exploration: its steps would name nodes of one set of values.
fn check_exploration(analysis: &AnalysisModel) -> Result<(), String> {
    let Some(e) = &analysis.exploration else { return Ok(()) };
    e.check(crate::explorations::MAX_STEPS_CEILING)?;
    if analysis.visualization.kind != crate::map::NETWORK_PANEL {
        return Err(format!("model.visualization.type must be {} for an exploration", crate::map::NETWORK_PANEL));
    }
    if !analysis.targets.iter().any(|t| t.datasource_id == e.datasource_id) {
        return Err("model.exploration.datasourceId must be the source of one of model.targets".into());
    }
    if !analysis.template_parameters().is_empty() {
        return Err("model.exploration is not allowed in a search template".into());
    }
    Ok(())
}

/// Template parameters: valid, distinct names, at most `pattern::MAX_PARAMETERS`; every pattern
/// target valid, its parameters of the type the analysis declares for them.
fn check_parameters(analysis: &AnalysisModel) -> Result<(), String> {
    if analysis.parameters.len() > pattern::MAX_PARAMETERS {
        return Err(format!("model.parameters has more than {} entries", pattern::MAX_PARAMETERS));
    }
    for (i, p) in analysis.parameters.iter().enumerate() {
        if !pattern::is_alias(&p.name) {
            return Err(format!(
                "model.parameters[{i}].name must be letters, digits and _, starting with a letter, not a keyword"
            ));
        }
        if analysis.parameters[..i].iter().any(|o| o.name == p.name) {
            return Err(format!("model.parameters[{i}].name {} is declared twice", p.name));
        }
        if let Some(fixed) = &p.fixed {
            if p.choices.is_some() {
                return Err(format!("model.parameters[{i}] has a fixed value, so it offers no choices"));
            }
            pattern::coerce(&p.name, p.ty, fixed, pattern::MAX_VALUES_CEILING)
                .map_err(|d| format!("model.parameters[{i}].fixed: {}", d.message))?;
        }
        if let Some(c) = &p.choices {
            c.check().map_err(|d| format!("model.parameters[{i}].choices: {}", d.message))?;
            // The values come from one named source: a pattern target that declares the
            // parameter, or the target `refId` names.
            let declared = analysis
                .targets
                .iter()
                .any(|t| matches!(target_pattern(t), Some(Ok(pat)) if pat.parameters.iter().any(|x| x.name == p.name)));
            let named = c.ref_id.as_deref().is_some_and(|r| analysis.targets.iter().any(|t| t.ref_id == r));
            if !declared && !named {
                return Err(format!(
                    "model.parameters[{i}].choices.refId must name the target whose data source holds the values"
                ));
            }
        }
    }
    for (i, t) in analysis.targets.iter().enumerate() {
        let Some(parsed) = target_pattern(t) else { continue };
        let place = format!("model.targets[{i}].query.pattern");
        let p = parsed.map_err(|e| format!("{place}: {e}"))?;
        p.check().map_err(|d| format!("{place}: {}", d.message))?;
        for param in &p.parameters {
            if analysis.parameters.iter().any(|o| o.name == param.name && o.ty != param.ty) {
                return Err(format!("{place}: the parameter {} has another type in model.parameters", param.name));
            }
        }
    }
    Ok(())
}

/// Checks the visualization's options and field options, unless they are the same as in
/// `previous` (the stored model): a stored analysis that predates a rule can still be saved while
/// its visualization is left as it is, as with dashboards. A plugin panel is checked against the
/// options its manifest declares, while the plugin may be shown (`panels`).
pub fn check_visualization(
    panels: &crate::plugins::panels::PanelRegistry,
    analysis: &AnalysisModel,
    previous: Option<&AnalysisModel>,
) -> ApiResult<()> {
    let model = analysis.as_dashboard()?;
    let previous = previous.map(AnalysisModel::as_dashboard).transpose()?;
    // The reason of a dashboard panel's options, named after the analysis.
    model::check_panel_options(&model, previous.as_ref()).map_err(|(_, detail)| {
        let detail = rename(detail);
        ApiError::validation(detail.clone())
            .with_field("model")
            .because("dashboards.panel_options")
            .param("panel", &analysis.title)
            .param("detail", detail)
    })?;
    crate::plugins::panels::check_dashboard_options(panels, &model, previous.as_ref()).map_err(|r| {
        let detail = rename(r.detail.clone());
        r.into_error(&analysis.title, detail)
    })
}

/// The filters of a graph visualization within the organization's limits, unless they are the
/// same as in `previous` (`dashboards::graph_filters::check_dashboard`).
pub async fn check_filters(
    state: &crate::app::AppState,
    org_id: &str,
    analysis: &AnalysisModel,
    previous: Option<&AnalysisModel>,
) -> ApiResult<()> {
    let model = analysis.as_dashboard()?;
    let previous = previous.map(AnalysisModel::as_dashboard).transpose()?;
    let limits = crate::dashboards::graph_filters::Limits::load(state, org_id).await?;
    crate::dashboards::graph_filters::check_dashboard(&model, previous.as_ref(), limits)
}

/// Saving needs the right to query every data source the new or changed queries use, exactly as
/// for a dashboard's stored queries (`dashboards::check_dashboard_sources`): whoever may read the
/// analysis runs them later without that right of their own.
pub async fn check_sources(
    db: &AnyPool,
    ctx: &OrgCtx,
    analysis: &AnalysisModel,
    previous: Option<&AnalysisModel>,
) -> ApiResult<()> {
    // The texts next to patterns are the server's own: no change of the queries.
    let previous = previous.map(|p| p.without_pattern_texts().as_dashboard()).transpose()?;
    let analysis = analysis.without_pattern_texts().as_dashboard()?;
    crate::dashboards::check_dashboard_sources(db, ctx, &analysis, previous.as_ref()).await
}

/// An analysis as a dashboard that links it reads it: enough to draw and run the panel.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedAnalysis {
    pub id: String,
    pub title: String,
    pub version: i64,
    pub model: Value,
}

/// What links need of a stored analysis.
#[derive(Clone, Debug, sqlx::FromRow)]
struct LinkRow {
    id: String,
    folder_id: Option<String>,
    title: String,
    body: String,
    version: i64,
    deleted_at: Option<i64>,
    team_only: i64,
}

async fn fetch_link<'e, E: sqlx::Executor<'e, Database = sqlx::Any>>(
    db: E,
    org_id: &str,
    id: &str,
) -> ApiResult<Option<LinkRow>> {
    Ok(sqlx::query_as(
        "SELECT id, folder_id, title, body, version, deleted_at, team_only FROM analyses WHERE org_id = $1 AND id = $2",
    )
    .bind(org_id)
    .bind(id)
    .fetch_optional(db)
    .await?)
}

/// A stored model, migrated and parsed. A model this server cannot read is an operator problem.
pub fn stored(raw: &str) -> ApiResult<AnalysisModel> {
    let value: Value = serde_json::from_str(raw).map_err(|e| ApiError::internal("analyses", e))?;
    parse(value).map_err(|e| ApiError::internal("analyses", e))
}

/// The panel a dashboard's linked slot shows: the analysis's queries, steps and visualization in
/// the slot's place. Reading the dashboard is what authorizes it, as for a library panel; the
/// caller checked that. A purged analysis is `not_found` (a slot left pointing at it shows that).
pub async fn linked_panel(db: &AnyPool, org_id: &str, slot: &model::Panel) -> ApiResult<model::Panel> {
    let id = slot.analysis_id.as_deref().ok_or_else(ApiError::not_found)?;
    let row = fetch_link(db, org_id, id).await?.ok_or_else(ApiError::not_found)?;
    let analysis = stored(&row.body)?;
    let mut panel = analysis.as_panel()?;
    apply_inputs(&analysis, slot, &mut panel);
    panel.id = slot.id.clone();
    panel.grid = slot.grid;
    panel.title = slot.title.clone();
    // The query options belong to the slot, as its look does: the analysis has none.
    panel.max_data_points = slot.max_data_points;
    panel.min_interval.clone_from(&slot.min_interval);
    panel.cache_timeout.clone_from(&slot.cache_timeout);
    panel.hide_time_note = slot.hide_time_note;
    Ok(panel)
}

/// A search template's inputs as the slot binds them; the template's fixed values win over the
/// slot's (`routes::query::stored_items` applies them).
fn apply_inputs(analysis: &AnalysisModel, slot: &model::Panel, panel: &mut model::Panel) {
    panel.template_inputs.clone_from(&slot.template_inputs);
    panel.template_parameters = analysis.template_parameters();
    for p in &panel.template_parameters {
        if let Some(fixed) = &p.fixed {
            panel
                .template_inputs
                .insert(p.name.clone(), model::TemplateInput { variable: None, value: Some(fixed.clone()) });
        }
    }
}

/// A dashboard's template inputs as a save changes them: each panel whose link or inputs differ
/// from the stored version names only inputs its search template has, and a fixed value fits the
/// parameter's type and the server's largest list (`max_values`, the admin's
/// `datasources.pattern_max_values`). A missing analysis is the reference check's to report.
pub async fn check_template_inputs(
    db: &AnyPool,
    org_id: &str,
    dashboard: &DashboardModel,
    previous: Option<&DashboardModel>,
    max_values: usize,
) -> ApiResult<()> {
    for (i, p) in dashboard.panels.iter().enumerate() {
        let (Some(id), false) = (p.analysis_id.as_deref(), p.template_inputs.is_empty()) else { continue };
        let before = previous.and_then(|m| m.panels.iter().find(|o| o.id == p.id));
        if before.is_some_and(|o| o.analysis_id == p.analysis_id && o.template_inputs == p.template_inputs) {
            continue;
        }
        let Some(row) = fetch_link(db, org_id, id).await? else { continue };
        let analysis = stored(&row.body)?;
        let parameters = analysis.template_parameters();
        let pattern_lists = analysis.pattern_lists();
        for (name, input) in &p.template_inputs {
            let place = format!("model.panels[{i}].templateInputs.{name}");
            let refuse = |message: String| Err(ApiError::validation(message).with_field("model"));
            let Some(param) = parameters.iter().find(|x| &x.name == name) else {
                return refuse(format!("{place}: the search template has no input {name}"));
            };
            // Only a list a pattern takes may be long, as when it runs.
            let max = if pattern_lists.contains(name) {
                max_values
            } else {
                max_values.min(crate::routes::query::MAX_LIST_VALUES)
            };
            if let Some(value) = &input.value
                && let Err(d) = pattern::coerce(name, param.ty, value, max)
            {
                let message = format!("{place}.value: {}", d.message);
                return Err(ApiError::validation(message).with_field("model").with_reason(d.reason, d.params));
            }
        }
    }
    Ok(())
}

/// The fixed values of a template's parameters within the server's largest list (`max_values`,
/// the admin's `datasources.pattern_max_values`), checked when it is saved. A maximum lowered
/// later makes a run refuse the list (`pattern.too_many_values`), never cut it.
pub fn check_fixed_values(analysis: &AnalysisModel, max_values: usize) -> ApiResult<()> {
    // Only a list a pattern takes may be long; every other list holds what any variable may
    // (`routes::query::MAX_LIST_VALUES`), so a save refuses what every run would.
    let pattern_lists = analysis.pattern_lists();
    for (i, p) in analysis.parameters.iter().enumerate() {
        if let Some(fixed) = &p.fixed {
            let max = if pattern_lists.contains(&p.name) {
                max_values
            } else {
                max_values.min(crate::routes::query::MAX_LIST_VALUES)
            };
            pattern::coerce(&p.name, p.ty, fixed, max).map_err(|d| {
                ApiError::validation(format!("model.parameters[{i}].fixed: {}", d.message))
                    .with_field("model")
                    .with_reason(d.reason, d.params)
            })?;
        }
    }
    Ok(())
}

/// The analyses `ids` names that exist in the organization, for a dashboard's answer. Reading the
/// dashboard is what shows them, as it runs the dashboard's stored queries: a viewer need not see
/// the analysis's folder.
pub async fn linked_analyses(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    ids: &BTreeSet<&str>,
) -> ApiResult<BTreeMap<String, LinkedAnalysis>> {
    let mut out = BTreeMap::new();
    for id in ids {
        let Some(row) = fetch_link(&mut *conn, org_id, id).await? else { continue };
        // One unreadable analysis leaves its slot empty instead of the whole dashboard failing.
        let model = match stored(&row.body)
            .and_then(|m| serde_json::to_value(m).map_err(|e| ApiError::internal("analyses", e)))
        {
            Ok(model) => model,
            Err(e) => {
                tracing::warn!("analysis {id} cannot be read, its slots stay empty: {}", e.message);
                continue;
            }
        };
        out.insert(row.id.clone(), LinkedAnalysis { id: row.id, title: row.title, version: row.version, model });
    }
    Ok(out)
}

/// The stored queries of the analyses a dashboard links, as (data source, query text); they count
/// as the dashboard's own (`dashboards::check_dashboard_sources`). A missing or unreadable one has
/// none; the reference check reports a missing one.
pub async fn linked_queries(db: &AnyPool, org_id: &str, ids: &BTreeSet<&str>) -> ApiResult<BTreeSet<(String, String)>> {
    let mut out = BTreeSet::new();
    for id in ids {
        let Some(row) = fetch_link(db, org_id, id).await? else { continue };
        match stored(&row.body) {
            // The graph steps run with their query in the data source, so they are part of it.
            Ok(m) => out.extend(m.targets.into_iter().map(|t| {
                let steps = crate::routes::query::graph_steps_of(&m.steps, &t.ref_id);
                (t.datasource_id, serde_json::json!([t.query, steps]).to_string())
            })),
            Err(e) => tracing::warn!("analysis {id} cannot be read, its queries are left out: {}", e.message),
        }
    }
    Ok(out)
}

fn missing(id: &str) -> ApiError {
    ApiError::validation(format!("analysis {id} does not exist")).with_field("model")
}

/// Every analysis the dashboard links and `previous` (the stored version) did not must exist in
/// the organization, be outside the trash and be readable by the caller (`analyses:read`); one
/// they cannot see is `422 validation` on `model`, as if it did not exist.
pub async fn check_references(
    db: &AnyPool,
    ctx: &OrgCtx,
    dashboard: &DashboardModel,
    previous: Option<&DashboardModel>,
) -> ApiResult<()> {
    let known = previous.map(DashboardModel::analysis_ids).unwrap_or_default();
    for id in dashboard.analysis_ids().difference(&known) {
        let row = fetch_link(db, &ctx.org_id, id).await?.ok_or_else(|| missing(id))?;
        if row.deleted_at.is_some() {
            return Err(missing(id));
        }
        match authz::check_resource(db, ctx, Permission::AnalysesRead, Resource::Analysis(id)).await {
            Ok(()) => {}
            Err(e) if e.code == "not_found" || e.code == "forbidden" => return Err(missing(id)),
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Inside the save's transaction, after the organization's lock: every analysis the save adds is
/// still there and outside the trash. Trashing an analysis takes the same lock before it counts
/// the uses, so either the trash sees this save's link and refuses, or this check refuses the save.
pub async fn recheck_added(conn: &mut sqlx::AnyConnection, org_id: &str, ids: &BTreeSet<&str>) -> ApiResult<()> {
    for id in ids {
        let row = fetch_link(&mut *conn, org_id, id).await?.ok_or_else(|| missing(id))?;
        if row.deleted_at.is_some() {
            return Err(missing(id));
        }
    }
    Ok(())
}

/// The audience rule of links: a dashboard shows an analysis to everyone who reads the dashboard,
/// so it may link only an analysis whose audience is not narrower than the dashboard's. A team-only
/// analysis is never linked; one that a restricted folder (a team space included) governs is
/// linked only by dashboards that the same restricted folder governs. Open analyses go anywhere.
pub fn audience_fits(
    tree: &crate::folders::Tree,
    analysis_folder: Option<&str>,
    analysis_team_only: bool,
    dashboard_folder: Option<&str>,
) -> bool {
    if analysis_team_only {
        return false;
    }
    match analysis_folder.and_then(|f| tree.governing(f)) {
        None => true,
        Some(governing) => dashboard_folder.and_then(|f| tree.governing(f)) == Some(governing),
    }
}

/// Inside the save's transaction after the organization's lock: every analysis in `ids` fits the
/// audience of a dashboard at `place` (`audience_fits`), for everyone, org admins included, since
/// the dashboard's readers would see what the analysis's audience rule keeps from them (`403`).
pub async fn recheck_audience(
    conn: &mut sqlx::AnyConnection,
    ctx: &OrgCtx,
    place: Option<&str>,
    ids: &BTreeSet<&str>,
) -> ApiResult<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let tree = crate::folders::Tree::load(&mut *conn, ctx).await?;
    for id in ids {
        let Some(row) = fetch_link(&mut *conn, &ctx.org_id, id).await? else { continue };
        if !audience_fits(&tree, row.folder_id.as_deref(), row.team_only != 0, place) {
            return Err(ApiError::forbidden(format!(
                "analysis {id} is team only or lies in a restricted folder or team space; a dashboard links it \
                 only inside that folder, where its readers may see it"
            )));
        }
    }
    Ok(())
}

/// Records which analyses the dashboard's current version links, inside the save's transaction.
pub async fn sync_uses(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    dashboard_id: &str,
    dashboard: &DashboardModel,
) -> ApiResult<()> {
    sqlx::query("DELETE FROM analysis_uses WHERE dashboard_id = $1").bind(dashboard_id).execute(&mut *conn).await?;
    for id in dashboard.analysis_ids() {
        sqlx::query("INSERT INTO analysis_uses (org_id, analysis_id, dashboard_id) VALUES ($1, $2, $3)")
            .bind(org_id)
            .bind(id)
            .bind(dashboard_id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Records which data sources the analysis's current version queries, inside the save's
/// transaction.
pub async fn sync_sources(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    analysis_id: &str,
    analysis: &AnalysisModel,
) -> ApiResult<()> {
    sqlx::query("DELETE FROM analysis_sources WHERE analysis_id = $1").bind(analysis_id).execute(&mut *conn).await?;
    let ids: BTreeSet<&str> = analysis.targets.iter().map(|t| t.datasource_id.as_str()).collect();
    for id in ids {
        sqlx::query("INSERT INTO analysis_sources (org_id, analysis_id, datasource_id) VALUES ($1, $2, $3)")
            .bind(org_id)
            .bind(analysis_id)
            .bind(id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid() -> Value {
        json!({
            "schemaVersion": 1,
            "title": "Umsatz je Land",
            "timeRange": { "from": "now-7d", "to": "now" },
            "targets": [{ "refId": "A", "datasourceId": "ds", "query": { "sql": "SELECT 1" } }],
            "steps": [{ "id": "s1", "type": "reduce", "frame": "A", "fields": ["amount"], "stats": ["sum"] }],
            "visualization": { "type": "table" }
        })
    }

    #[test]
    fn a_valid_model_round_trips_with_defaults() {
        let a = parse(valid()).unwrap();
        assert_eq!(a.visualization.options, json!({}));
        let back = serde_json::to_value(&a).unwrap();
        assert_eq!(parse(back).unwrap(), a);
        let d = a.as_dashboard().unwrap();
        assert_eq!(d.panels.len(), 1);
        assert_eq!(d.panels[0].targets, a.targets);
        assert_eq!(d.panels[0].transformations, a.steps);
    }

    #[test]
    fn errors_name_the_place_in_the_analysis() {
        let cases = [
            (json!({ "title": "" }), "model.title"),
            (json!({ "targets": [] }), "model.targets"),
            (json!({ "timeRange": { "from": "gestern", "to": "now" } }), "model.timeRange"),
            (
                json!({ "steps": [{ "id": "s1", "type": "reduce", "frame": "B", "fields": ["amount"], "stats": ["sum"] }] }),
                "model.steps[0]",
            ),
            (json!({ "visualization": { "type": " " } }), "model.visualization.type"),
            (json!({ "dashboard": true }), "model:"),
            (json!({ "schemaVersion": 2 }), "model.schemaVersion"),
        ];
        for (change, place) in cases {
            let mut raw = valid();
            for (k, v) in change.as_object().unwrap() {
                raw[k] = v.clone();
            }
            let e = parse(raw).unwrap_err();
            assert!(e.starts_with(place), "{change}: {e}");
        }
        // Two queries with one refId cannot be told apart by the steps.
        let mut raw = valid();
        raw["targets"] = json!([
            { "refId": "A", "datasourceId": "ds", "query": {} },
            { "refId": "A", "datasourceId": "ds", "query": {} }
        ]);
        assert!(parse(raw).unwrap_err().contains("model.targets[1].refId"));
    }

    #[test]
    fn a_fixed_parameter_always_runs_with_its_stored_value() {
        let mut raw = valid();
        raw["parameters"] = json!([
            { "name": "land", "type": "string" },
            { "name": "mindestbetrag", "type": "integer", "fixed": "10" }
        ]);
        let a = parse(raw.clone()).unwrap();
        let mut given: BTreeMap<String, Value> =
            [("land".into(), json!("DE")), ("mindestbetrag".into(), json!(99_999))].into();
        a.typed_values(&mut given, 10).unwrap();
        assert_eq!(given["mindestbetrag"], json!(10));
        assert_eq!(given["land"], json!("DE"));
        // Nothing given: the fixed value is there all the same.
        let mut none = BTreeMap::new();
        a.typed_values(&mut none, 10).unwrap();
        assert_eq!(none, BTreeMap::from([("mindestbetrag".to_string(), json!(10))]));
        // A fixed value of another type, or one with choices, is refused at save.
        raw["parameters"][1]["fixed"] = json!("viel");
        assert!(parse(raw.clone()).unwrap_err().starts_with("model.parameters[1].fixed"));
        raw["parameters"][1]["fixed"] = json!(1);
        raw["parameters"][1]["choices"] = json!({ "label": "Kunde", "property": "betrag", "refId": "A" });
        assert!(parse(raw).unwrap_err().contains("offers no choices"));
    }

    #[test]
    fn a_fixed_list_fits_the_servers_largest_list_at_save() {
        let mut raw = valid();
        raw["parameters"] = json!([{ "name": "ids", "type": "stringList", "fixed": ["a", "b", "c"] }]);
        let a = parse(raw).unwrap();
        assert!(check_fixed_values(&a, 3).is_ok());
        let e = check_fixed_values(&a, 2).unwrap_err();
        assert_eq!(e.field, Some("model"));
        assert_eq!(e.reason.map(|r| r.code), Some("pattern.too_many_values".to_string()));
        // A list no pattern takes holds what any variable may, however large the server's.
        let many: Vec<String> = (0..1001).map(|i| i.to_string()).collect();
        let mut raw = valid();
        raw["parameters"] = json!([{ "name": "ids", "type": "stringList", "fixed": many }]);
        let text = parse(raw).unwrap();
        let e = check_fixed_values(&text, 100_000).unwrap_err();
        assert_eq!(e.reason.map(|r| r.code), Some("pattern.too_many_values".to_string()));
        // The same list in a pattern's list parameter may be as long as the server allows.
        let mut raw = valid();
        raw["targets"][0]["query"] = json!({ "pattern": {
            "nodes": [{ "id": "n", "ids": { "param": "ids" } }],
            "parameters": [{ "name": "ids", "type": "idList" }]
        } });
        raw["parameters"] =
            json!([{ "name": "ids", "type": "idList", "fixed": (0..1001).map(|i| i.to_string()).collect::<Vec<_>>() }]);
        raw["steps"] = json!([]);
        assert!(check_fixed_values(&parse(raw).unwrap(), 100_000).is_ok());
    }

    #[test]
    fn a_linked_template_takes_the_slots_inputs_and_its_own_fixed_values() {
        let mut raw = valid();
        raw["parameters"] = json!([
            { "name": "land", "type": "string" },
            { "name": "grenze", "type": "integer", "fixed": 5 }
        ]);
        let analysis = parse(raw).unwrap();
        let mut slot = analysis.as_panel().unwrap();
        slot.analysis_id = Some("a1".into());
        slot.template_inputs = BTreeMap::from([
            ("land".to_string(), model::TemplateInput { variable: Some("region".into()), value: None }),
            ("grenze".to_string(), model::TemplateInput { variable: None, value: Some(json!(1)) }),
        ]);
        let mut panel = analysis.as_panel().unwrap();
        apply_inputs(&analysis, &slot, &mut panel);
        assert_eq!(panel.template_inputs["land"].variable.as_deref(), Some("region"));
        assert_eq!(panel.template_inputs["grenze"].value, Some(json!(5)));
        // The template's parameters go with the panel, so a run types the bound values.
        assert_eq!(panel.template_parameters.len(), 2);
    }

    #[test]
    fn visualization_options_are_checked_only_when_they_change() {
        let mut raw = valid();
        raw["visualization"] = json!({ "type": "timeseries", "options": { "lineWidth": 9 } });
        let bad = parse(raw).unwrap();
        let panels = crate::plugins::panels::PanelRegistry::default();
        let e = check_visualization(&panels, &bad, None).unwrap_err();
        assert_eq!(e.field, Some("model"));
        assert!(e.message.starts_with("model.visualization.options.lineWidth"), "{}", e.message);
        // The stored model had it already: a save that leaves it alone passes.
        assert!(check_visualization(&panels, &bad, Some(&bad)).is_ok());
        assert!(check_visualization(&panels, &parse(valid()).unwrap(), None).is_ok());
    }

    #[test]
    fn plugin_visualization_options_are_checked_against_the_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let panels = crate::plugins::panels::PanelRegistry::default();
        panels.insert("dev.example.tile", crate::plugins::panels::options_panel_for_tests(dir.path()));
        let mut raw = valid();
        raw["visualization"] = json!({ "type": "dev.example.tile", "options": { "decimals": 11 } });
        let bad = parse(raw).unwrap();
        let e = check_visualization(&panels, &bad, None).unwrap_err();
        let reason = e.reason.as_ref().unwrap();
        assert_eq!(reason.code, "dashboards.plugin_panel_options");
        assert_eq!(reason.params["panel"], "Umsatz je Land");
        assert_eq!(reason.params["plugin"], "dev.example.tile");
        assert_eq!(reason.params["code"], "panel.option_invalid");
        assert!(e.message.starts_with("model.visualization.options.decimals"), "{}", e.message);
        assert!(check_visualization(&panels, &bad, Some(&bad)).is_ok());
    }
}
