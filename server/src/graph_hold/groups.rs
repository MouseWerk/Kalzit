//! Groups, opening and search on a held result (board Graph087, frames 5 to 9, 12, 13 and 18;
//! decisions D8 to D11 and D17). Grouping is a view, not a step: the result does not change, and
//! nothing here asks a data source.
//!
//! - A level divides by label, by one property, by community (Louvain or Leiden) or by connected
//!   component, for all nodes or the nodes of one label (D8); up to `MAX_LEVELS`. A node's first
//!   label names its label group.
//! - Text divides into the `MAX_VALUES` most frequent values, "N more" (`~other`) and "without"
//!   (`~none`); numbers into five classes of about equal size; times into years, quarters or
//!   months (D9). A text property with nearly as many values as nodes cannot divide.
//! - Communities and components are worked out once per held result and level on the whole result
//!   (the nodes the level applies to and the edges between them), never on a filtered part, so
//!   their names stay while filters change: `C 1` is the largest, then by size; the
//!   `MAX_VALUES` largest are groups, the rest "N more". The partition comes from outside
//!   (`Partitions`): the step's way of computing (`routes::graph_results`, D10), in the source's
//!   library or here (`partition_on_server`), with the same code as the step of 0.8.2.
//! - Group ids are readable and stable: `g:Kunde/land=DE/c=1`, each step `label` or `key=value`,
//!   with `%`, `/` and `=` in names and values percent-encoded.
//! - A summary draws the top level; a group in `expand` is drawn as its next level instead (D11,
//!   when it does not fit the drawing limit). Edges between drawn groups become bundles, one per
//!   direction with their types; edges inside one drawn group are counted with it.
//! - Filters are the filter bar's (`dashboards::graph_filters`), on nodes and edges (board
//!   Graph087, frame 13). Hiding leaves out what does not match from groups, bundles, opening and
//!   search; dimming keeps the groups and says per group and bundle how much matches, and an
//!   opening names the nodes and edges to draw faded. Search finds only what matches, in both.
//!   A filter whose property no element of its target has rests, as in the filter bar.
//! - `distribution` answers the filter bar's and the time bar's questions on the whole result:
//!   which properties there are (the catalog) and one property's histogram or values.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Held;
use crate::analysis::algo::{Budget, Topo, community};
use crate::analysis::steps::Control;
use crate::analysis::{CommunityAlgorithm, StepKind};
use crate::dashboards::graph_filters::{FilterCondition, FilterMode, FilterTarget, GraphFilter, GraphFilters, Limits};
use crate::datasources::detail::Detail;
use crate::error::{ApiError, ApiResult};
use crate::shapes::{Edge, Node, RanIn};

/// The key nodes without a label are counted under while grouping; no real label is it (a
/// control character, which ids always encode).
pub const NO_LABEL: &str = "\u{1}none";
/// The id segments of the groups without a label or value and of the rest. Real labels and
/// values never collide with them: `encode` escapes `~` (`%7E`).
const NONE: &str = "~none";
const OTHER: &str = "~other";
/// Levels of nesting (D8).
pub const MAX_LEVELS: usize = 3;
/// Groups per level before "N more" (D9; board frame 20, "Gruppen je Ebene").
pub const MAX_VALUES: usize = 12;
/// Number classes (D9).
const NUMBER_CLASSES: usize = 5;
/// A text property with more distinct values than this share of its nodes does not divide.
const DISTINCT_SHARE: f64 = 0.9;
/// ... unless it has fewer nodes than this.
const DISTINCT_MIN_NODES: usize = 50;
/// The drawing limit (D13): what one opening sends at most.
pub const DRAW_MAX_NODES: usize = 20_000;
pub const DRAW_MAX_EDGES: usize = 100_000;
/// Groups drawn by their next level in one summary, and nodes pulled out by id in one opening.
pub const MAX_EXPAND: usize = 500;
pub const MAX_IDS: usize = 1_000;
/// Search hits per answer, and the longest search text.
pub const MAX_HITS: usize = 200;
const MAX_SEARCH_CHARS: usize = 200;
const MAX_KEY_CHARS: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TimeUnit {
    Year,
    Quarter,
    Month,
}

/// One level of grouping.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "by", rename_all = "lowercase", deny_unknown_fields)]
pub enum Level {
    Label,
    Property {
        key: String,
        /// Only the nodes of this label divide at this level; the others end at the level above.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        /// Read the values as times and divide by this unit.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unit: Option<TimeUnit>,
    },
    /// The communities of the step of 0.8.2 (board Graph087, frame 5).
    Community {
        #[serde(default)]
        algorithm: Detection,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// What hangs together: the weakly connected components.
    Component {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
}

/// How a community level finds its communities: the two modularity methods of the step.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Detection {
    #[default]
    Louvain,
    Leiden,
}

impl Level {
    /// The label a level is limited to, if any.
    fn only(&self) -> Option<&String> {
        match self {
            Level::Label => None,
            Level::Property { label, .. } | Level::Community { label, .. } | Level::Component { label } => {
                label.as_ref()
            }
        }
    }

    /// Whether the level needs a partition worked out first (`Partitions`).
    pub fn is_partition(&self) -> bool {
        matches!(self, Level::Community { .. } | Level::Component { .. })
    }

    /// What names a level's partition in a held result's store: the same for the same level.
    pub fn partition_key(&self) -> Option<String> {
        self.is_partition().then(|| serde_json::to_string(self).unwrap_or_default())
    }

    /// The step of 0.8.2 that computes this level's partition on its own.
    pub fn step_kind(&self) -> Option<StepKind> {
        let algorithm = match self {
            Level::Community { algorithm: Detection::Louvain, .. } => CommunityAlgorithm::Louvain,
            Level::Community { algorithm: Detection::Leiden, .. } => CommunityAlgorithm::Leiden,
            Level::Component { .. } => CommunityAlgorithm::WeaklyConnected,
            _ => return None,
        };
        Some(StepKind::Communities {
            frame: "A".into(),
            algorithm,
            weight: None,
            name: None,
            max_iterations: None,
            resolution: None,
            seed: None,
        })
    }
}

/// A community or component level worked out on a held result.
#[derive(Debug, PartialEq)]
pub struct Partition {
    /// Per node of the result: the place of its community by size (0 the largest), `u32::MAX`
    /// where the level does not apply.
    pub rank: Vec<u32>,
    /// Communities in all.
    pub count: usize,
    /// Where it was worked out, and why not in the source's library when it could have been.
    pub ran_in: RanIn,
    pub reason: Option<String>,
}

/// The partitions of a request's levels, by the level's place.
pub type Partitions = HashMap<usize, Arc<Partition>>;

/// Where a level's partition was worked out, as the summary says it (the badge of frame 5).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelPlace {
    pub level: usize,
    pub ran_in: RanIn,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub communities: usize,
}

/// The levels and filters a request works with.
#[derive(Clone, Copy, Debug, Default)]
pub struct View<'a> {
    /// Empty: by label alone (D8).
    pub levels: &'a [Level],
    pub filters: Option<&'a GraphFilters>,
    /// The partitions of its community and component levels.
    pub partitions: Option<&'a Partitions>,
}

/// The bounds of one request's work on a held result: how many filters and values it takes, and
/// when it stops (the query timeout, or the request going away).
pub struct Work {
    pub limits: Limits,
    pub control: Control,
}

impl Work {
    /// Only the fixed ceilings: for tests and the server's own summaries.
    pub fn unbounded() -> Self {
        Self { limits: Limits::CEILING, control: Control::unbounded() }
    }
}

/// A filter's or level's work stopped: the time limit as `query_timeout`, a cancelled request
/// and anything else as a `validation` of `field`.
pub fn work_error(detail: Detail, field: &'static str) -> ApiError {
    let e = if detail.reason == "steps.timeout" {
        ApiError::new(axum::http::StatusCode::GATEWAY_TIMEOUT, "query_timeout", detail.message)
    } else {
        ApiError::validation(detail.message).with_field(field)
    };
    e.with_reason(detail.reason, detail.params)
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SummaryRequest {
    #[serde(default)]
    pub levels: Vec<Level>,
    #[serde(default)]
    pub filters: Option<GraphFilters>,
    /// Groups drawn by their next level.
    #[serde(default)]
    pub expand: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenRequest {
    #[serde(default)]
    pub levels: Vec<Level>,
    #[serde(default)]
    pub filters: Option<GraphFilters>,
    /// The group to open; absent opens the whole result.
    #[serde(default)]
    pub group: Option<String>,
    /// Single nodes to pull out by id, also from closed groups (D17).
    #[serde(default)]
    pub ids: Vec<String>,
    /// The free places on the canvas, at most the drawing limit.
    #[serde(default)]
    pub max_nodes: Option<usize>,
    #[serde(default)]
    pub max_edges: Option<usize>,
    /// When the group holds more nodes than `max_nodes`: its best connected ones instead of a
    /// refusal.
    #[serde(default)]
    pub partial: bool,
    /// Two open groups: only the edges between their nodes, in both directions, within
    /// `max_edges` (the bundled arcs between open groups, board Graph087 frame 11). No nodes.
    #[serde(default)]
    pub between: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchRequest {
    #[serde(default)]
    pub levels: Vec<Level>,
    #[serde(default)]
    pub filters: Option<GraphFilters>,
    pub text: String,
    #[serde(default)]
    pub limit: Option<usize>,
}

macro_rules! view_of {
    ($t:ty) => {
        impl $t {
            pub fn view<'a>(&'a self, partitions: &'a Partitions) -> View<'a> {
                View { levels: &self.levels, filters: self.filters.as_ref(), partitions: Some(partitions) }
            }
        }
    };
}
view_of!(SummaryRequest);
view_of!(OpenRequest);
view_of!(SearchRequest);

/// The empty set of partitions, for requests without community or component levels.
pub fn no_partitions() -> &'static Partitions {
    static NONE: std::sync::LazyLock<Partitions> = std::sync::LazyLock::new(HashMap::new);
    &NONE
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphSummary {
    pub levels: Vec<Level>,
    pub groups: Vec<GroupOut>,
    pub bundles: Vec<Bundle>,
    pub totals: Totals,
    pub complete: bool,
    /// Where the community and component levels were worked out.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub places: Vec<LevelPlace>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GroupKind {
    Label,
    Value,
    Range,
    Period,
    Community,
    Component,
    Other,
    None,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupOut {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    pub depth: usize,
    pub kind: GroupKind,
    /// The label, the value or the period; empty for `other` and `none` (the UI words them).
    pub caption: String,
    /// The property a value, range or period group is about.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// The class bounds of a range group.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    /// How many values an `other` group stands for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub values: Option<usize>,
    pub nodes: usize,
    pub inner_edges: usize,
    /// Whether the group divides further at the next level.
    pub has_next: bool,
    /// With dimming filters: how many of its nodes match ("31.360 von 78.400").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched: Option<usize>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    pub from: String,
    pub to: String,
    pub edges: usize,
    pub types: BTreeMap<String, usize>,
    /// With dimming filters: how many of its edges match, with both their ends.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched: Option<usize>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub nodes: usize,
    pub edges: usize,
    pub groups: usize,
    pub bundles: usize,
    pub inner_edges: usize,
    /// With filters: the nodes and edges that match, of all in the result ("N von M passen").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_nodes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_edges: Option<usize>,
    /// The nodes and edges of the whole result, whatever the filters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub all_nodes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub all_edges: Option<usize>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub node: Node,
    /// The node's group at each level, top first.
    pub path: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchAnswer {
    pub hits: Vec<Hit>,
    pub total: usize,
}

/// What one opening sends: nodes, the edges among them and the counts for "N of M".
#[derive(Debug, PartialEq)]
pub struct Opened<'a> {
    pub nodes: Vec<&'a Node>,
    pub edges: Vec<&'a Edge>,
    /// Nodes of the group (and pulled out) and edges among them in all.
    pub nodes_of: usize,
    pub edges_of: usize,
    /// Ids asked for that the result does not hold.
    pub missing: usize,
    /// With dimming filters: the ids of the sent nodes and edges that do not match.
    pub faded_nodes: Vec<&'a str>,
    pub faded_edges: Vec<&'a str>,
}

fn invalid(field: &'static str, reason: &'static str, message: impl Into<String>) -> ApiError {
    ApiError::validation(message).with_field(field).because(reason)
}

// ---------------------------------------------------------------------------------------------
// Reading values

/// A scalar read as the filter bar reads it (`ui/src/panels/graph/filters/evaluate.ts`).
#[derive(Clone, Debug, PartialEq)]
enum Read {
    Number(f64),
    Time(f64),
    Text(String),
}

fn is_date_text(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 10
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[7] == b'-'
        && b[8..10].iter().all(u8::is_ascii_digit)
        && (b.len() == 10 || b[10] == b'T' || b[10] == b' ')
}

/// A date or a point in time as text, in Unix ms. A text without a zone is read as UTC (the
/// filter bar reads it on the account's wall clock).
fn parse_time(text: &str) -> Option<f64> {
    if let Ok(t) = chrono::DateTime::parse_from_rfc3339(text) {
        return Some(t.timestamp_millis() as f64);
    }
    for format in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M"] {
        if let Ok(t) = chrono::NaiveDateTime::parse_from_str(text, format) {
            return Some(t.and_utc().timestamp_millis() as f64);
        }
    }
    chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .map(|t| t.and_utc().timestamp_millis() as f64)
}

fn read_scalar(value: &Value) -> Option<Read> {
    match value {
        Value::Null | Value::Array(_) => None,
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()).map(Read::Number),
        Value::Bool(b) => Some(Read::Text(b.to_string())),
        Value::String(s) if s.trim().is_empty() => None,
        Value::String(s) => {
            if is_date_text(s)
                && let Some(t) = parse_time(s)
            {
                return Some(Read::Time(t));
            }
            Some(Read::Text(s.clone()))
        }
        Value::Object(o) => {
            let kind = o.get("$type").and_then(Value::as_str)?;
            let inner = o.get("value")?;
            match kind {
                "int64" | "decimal" | "float" => {
                    let n = match inner {
                        Value::Number(n) => n.as_f64(),
                        Value::String(s) => s.parse::<f64>().ok(),
                        _ => None,
                    };
                    n.filter(|f| f.is_finite()).map(Read::Number)
                }
                "date" | "dateTime" | "localDateTime" => inner.as_str().and_then(parse_time).map(Read::Time),
                _ => text_of(inner).map(Read::Text),
            }
        }
    }
}

/// The text of a scalar, for search and text groups.
fn text_of(value: &Value) -> Option<String> {
    match value {
        Value::Null | Value::Array(_) => None,
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Object(o) => o.get("value").and_then(text_of),
    }
}

fn reads(value: Option<&Value>) -> Vec<Read> {
    match value {
        Some(Value::Array(items)) => items.iter().filter_map(read_scalar).collect(),
        Some(v) => read_scalar(v).into_iter().collect(),
        None => Vec::new(),
    }
}

// ---------------------------------------------------------------------------------------------
// Filters

const LABEL_PROPERTY: &str = "@label";
const DEGREE_PROPERTY: &str = "@degree";
const TYPE_PROPERTY: &str = "@type";

/// Whether a filter runs in the browser only, for results it holds: a lifetime (`until`) or a time
/// read from other values (`format`), which a held result does not take.
pub fn browser_only(filter: &GraphFilter) -> bool {
    matches!(&filter.condition, FilterCondition::Time { until, format, .. } if until.is_some() || format.is_some())
}

/// The part of a panel's stored filters a held result works out, as the canvas sends it
/// (`heldFilters` in `ui/src/panels/graph/held/heldSteps.ts`): dimming ones without those that run
/// in the browser only (they would only fade). A hiding set that holds one is refused with that
/// filter's place in the set (not its id, which the panel's author named): leaving it out would
/// show what the panel hides (D2).
pub fn held_part(set: GraphFilters) -> Result<GraphFilters, usize> {
    if set.mode == FilterMode::Hide {
        return match set.filters.iter().position(browser_only) {
            Some(at) => Err(at),
            None => Ok(set),
        };
    }
    Ok(GraphFilters { filters: set.filters.into_iter().filter(|f| !browser_only(f)).collect(), ..set })
}

/// Filters on nodes and edges by number, text or time; lifetimes (`until`) and times read from
/// other values (`format`) run in the browser only, for results it holds (`browser_only`).
/// `limits` are the organization's (`graph_filters::Limits::load`), or the ceilings for a
/// panel's stored filters, which were checked when the panel was saved.
fn check_filters(filters: &GraphFilters, limits: Limits) -> ApiResult<()> {
    filters.check("filters", limits).map_err(|m| invalid("filters", "graph.filter_invalid", m))?;
    for f in &filters.filters {
        if browser_only(f) {
            return Err(invalid(
                "filters",
                "graph.filter_unsupported",
                "a held result takes filters by number, text or time, without lifetimes or read formats",
            )
            .param("filter", &f.id));
        }
    }
    Ok(())
}

/// A filter's condition made ready to test many values: a list of values as a set, so each test
/// costs the same however long the list is.
enum Test<'a> {
    Range { min: Option<f64>, max: Option<f64> },
    Time { from: Option<f64>, to: Option<f64> },
    Values(HashSet<&'a str>),
}

impl<'a> Test<'a> {
    fn of(condition: &'a FilterCondition) -> Self {
        match condition {
            FilterCondition::Range { min, max } => Test::Range { min: *min, max: *max },
            FilterCondition::Time { from, to, .. } => Test::Time { from: *from, to: *to },
            FilterCondition::Values { values } => Test::Values(values.iter().map(String::as_str).collect()),
        }
    }

    fn passes(&self, value: &Read) -> bool {
        match (self, value) {
            (Test::Range { min, max }, Read::Number(v)) => min.is_none_or(|m| *v >= m) && max.is_none_or(|m| *v <= m),
            (Test::Time { from, to }, Read::Time(v)) => from.is_none_or(|m| *v >= m) && to.is_none_or(|m| *v <= m),
            (Test::Values(values), Read::Text(v)) => values.contains(v.as_str()),
            _ => false,
        }
    }

    /// Whether a value is of the kind the condition reads (numbers, text or times).
    fn reads(&self, value: &Read) -> bool {
        matches!(
            (self, value),
            (Test::Range { .. }, Read::Number(_))
                | (Test::Time { .. }, Read::Time(_))
                | (Test::Values(_), Read::Text(_))
        )
    }
}

/// The values of a node's property as a filter reads them; `None` when the node is not in the
/// filter's target.
fn node_values(target: &FilterTarget, property: &str, node: &Node, degree: u32) -> Option<Vec<Read>> {
    let FilterTarget::Node { label } = target else { return None };
    if label.as_ref().is_some_and(|l| !node.labels.contains(l)) {
        return None;
    }
    Some(match property {
        LABEL_PROPERTY => node.labels.iter().map(|l| Read::Text(l.clone())).collect(),
        DEGREE_PROPERTY => vec![Read::Number(f64::from(degree))],
        key => reads(node.properties.get(key)),
    })
}

/// The values of an edge's property as a filter reads them; `None` when the edge is not in the
/// filter's target.
fn edge_values(target: &FilterTarget, property: &str, edge: &Edge) -> Option<Vec<Read>> {
    let FilterTarget::Edge { edge_type } = target else { return None };
    if edge_type.as_ref().is_some_and(|t| *t != edge.edge_type) {
        return None;
    }
    Some(match property {
        TYPE_PROPERTY => vec![Read::Text(edge.edge_type.clone())],
        key => reads(edge.properties.get(key)),
    })
}

fn matches_values(filter: &GraphFilter, test: &Test, values: Option<Vec<Read>>, rules: Rules) -> bool {
    match verdict(test, values, rules) {
        Verdict::Outside | Verdict::In => true,
        Verdict::Missing => filter.keep_missing,
        Verdict::Out => false,
    }
}

/// One element against one filter.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Verdict {
    /// Not in the filter's target: the filter does not speak about it.
    Outside,
    /// Without a value (on the canvas: without a value of the kind the filter reads).
    Missing,
    In,
    Out,
}

fn verdict(test: &Test, values: Option<Vec<Read>>, rules: Rules) -> Verdict {
    let Some(mut values) = values else { return Verdict::Outside };
    if rules == Rules::Canvas {
        // Values of another kind count as none (`verdict` in `filters/evaluate.ts`).
        values.retain(|v| test.reads(v));
    }
    if values.is_empty() {
        Verdict::Missing
    } else if values.iter().any(|v| test.passes(v)) {
        Verdict::In
    } else {
        Verdict::Out
    }
}

/// Whether a filter narrows anything (`narrows` in `ui/src/panels/graph/filters/model.ts`): on the
/// canvas an open range or an empty list lets everything through.
fn narrows(condition: &FilterCondition) -> bool {
    match condition {
        FilterCondition::Values { values } => !values.is_empty(),
        FilterCondition::Range { min, max } | FilterCondition::Time { from: min, to: max, .. } => {
            min.is_some() || max.is_some()
        }
    }
}

/// How filters are worked out: as on a held result (its groups, opening and search), or as the
/// canvas works them out on a whole result it draws itself (`evaluateFilters` in
/// `ui/src/panels/graph/filters/evaluate.ts`): there an open filter lets everything through,
/// values of another kind count as none, and a node is left out when an edge filter reads some of
/// its edges and none of them passes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Rules {
    Held,
    Canvas,
}

/// What a hiding set lets through of a held result, for what goes with its groups to people who
/// see only what the panel shows (a public link's stream and status): the nodes and edges left,
/// and the schema of those alone (a label or edge type that is all hidden is not named). `None`
/// for a set that hides nothing, which leaves everything as it is.
pub struct Shown {
    pub nodes: usize,
    pub edges: usize,
    pub schema: crate::shapes::GraphSchema,
}

pub fn shown_of(held: &Held, filters: &GraphFilters) -> ApiResult<Option<Shown>> {
    let passes = Passes::of(held, Some(filters), &Control::unbounded()).map_err(|d| work_error(d, "filters"))?;
    if !(passes.active && passes.hide) {
        return Ok(None);
    }
    let mut labels: HashSet<&str> = HashSet::new();
    let mut nodes = 0;
    for (i, node) in held.graph.nodes.iter().enumerate() {
        if !passes.left_out(i) {
            nodes += 1;
            labels.extend(node.labels.iter().map(String::as_str));
        }
    }
    let mut types: HashSet<&str> = HashSet::new();
    let mut edges = 0;
    for (k, (edge, (a, b))) in held.graph.edges.iter().zip(&held.index.ends).enumerate() {
        let end_kept = |at: u32| (at as usize) < held.graph.nodes.len() && !passes.left_out(at as usize);
        if !passes.edge_left_out(k) && end_kept(*a) && end_kept(*b) {
            edges += 1;
            types.insert(edge.edge_type.as_str());
        }
    }
    let schema = &held.graph.schema;
    let schema = crate::shapes::GraphSchema {
        labels: schema.labels.iter().filter(|l| labels.contains(l.as_str())).cloned().collect(),
        edge_types: schema.edge_types.iter().filter(|t| types.contains(t.as_str())).cloned().collect(),
        property_keys: schema
            .property_keys
            .iter()
            .filter(|(k, _)| labels.contains(k.as_str()) || types.contains(k.as_str()))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
    };
    Ok(Some(Shown { nodes, edges, schema }))
}

/// What a hiding set leaves out of a graph the server sends whole to people who see only what the
/// panel shows (a public link's or a snapshot's graph at or below `HOLD_FROM_NODES` and
/// `HOLD_FROM_EDGES`; D2): the ids of the nodes it hides and of the edges it hides or that have a
/// hidden end, worked out as the canvas works them out on the graph it draws (`Rules::Canvas`).
/// `None` for a dimming set or one that hides nothing: everything stays as it is.
pub struct LeftOut {
    pub nodes: HashSet<String>,
    pub edges: HashSet<String>,
}

/// `LeftOut` of `graph` (the nodes and edges the canvas draws, merged as it merges them); stops
/// with `control`.
pub fn left_out_on_canvas(
    graph: &crate::shapes::GraphSet,
    filters: &GraphFilters,
    control: &Control,
) -> Result<Option<LeftOut>, Detail> {
    if filters.mode != FilterMode::Hide {
        return Ok(None);
    }
    let index = super::Index::of(graph);
    let passes = Passes::over(graph, &index, Some(filters), control, Rules::Canvas)?;
    if !passes.active {
        return Ok(None);
    }
    let nodes =
        graph.nodes.iter().enumerate().filter(|(i, _)| passes.left_out(*i)).map(|(_, node)| node.id.clone()).collect();
    let gone = |at: u32| (at as usize) >= graph.nodes.len() || passes.left_out(at as usize);
    let edges = graph
        .edges
        .iter()
        .zip(&index.ends)
        .enumerate()
        .filter(|(k, (_, (a, b)))| passes.edge_left_out(*k) || gone(*a) || gone(*b))
        .map(|(_, (edge, _))| edge.id.clone())
        .collect();
    Ok(Some(LeftOut { nodes, edges }))
}

/// What the filters let through, worked out once per request.
struct Passes {
    /// Per node and per edge: whether it passes every filter about it (an edge's ends aside).
    nodes: Vec<bool>,
    edges: Vec<bool>,
    /// Whether any filter narrows the result.
    active: bool,
    /// Whether what does not match is left out (else it is dimmed).
    hide: bool,
}

impl Passes {
    /// Stops with `control` (the query timeout, or the request going away): the filters run over
    /// the whole result.
    fn of(held: &Held, filters: Option<&GraphFilters>, control: &Control) -> Result<Self, Detail> {
        Self::over(&held.graph, &held.index, filters, control, Rules::Held)
    }

    /// `of` on a graph with its index, by `rules`.
    fn over(
        graph: &crate::shapes::GraphSet,
        index: &super::Index,
        filters: Option<&GraphFilters>,
        control: &Control,
        rules: Rules,
    ) -> Result<Self, Detail> {
        let (n, m) = (graph.nodes.len(), graph.edges.len());
        let hide = filters.is_some_and(|f| f.mode == FilterMode::Hide);
        let all = |active| Self { nodes: vec![true; n], edges: vec![true; m], active, hide };
        let Some(f) = filters.filter(|f| !f.filters.is_empty()) else { return Ok(all(false)) };
        let degree = &index.degree;
        // A filter whose property no element of its target has rests (the filter bar's
        // "missing"), kept for a result that has it.
        let present = |filter: &GraphFilter| -> Result<bool, Detail> {
            let has = |values: Option<Vec<Read>>| values.is_some_and(|v| !v.is_empty());
            match filter.target {
                FilterTarget::Node { .. } => {
                    for (i, node) in graph.nodes.iter().enumerate() {
                        control.every(i)?;
                        if has(node_values(&filter.target, &filter.property, node, degree[i])) {
                            return Ok(true);
                        }
                    }
                }
                FilterTarget::Edge { .. } => {
                    for (k, e) in graph.edges.iter().enumerate() {
                        control.every(k)?;
                        if has(edge_values(&filter.target, &filter.property, e)) {
                            return Ok(true);
                        }
                    }
                }
            }
            Ok(false)
        };
        let mut working: Vec<(&GraphFilter, Test)> = Vec::new();
        for filter in &f.filters {
            if (rules == Rules::Held || narrows(&filter.condition)) && present(filter)? {
                working.push((filter, Test::of(&filter.condition)));
            }
        }
        if working.is_empty() {
            return Ok(all(false));
        }
        let mut nodes = Vec::with_capacity(n);
        for (i, node) in graph.nodes.iter().enumerate() {
            control.every(i)?;
            nodes.push(working.iter().all(|(filter, test)| {
                matches_values(filter, test, node_values(&filter.target, &filter.property, node, degree[i]), rules)
            }));
        }
        let mut edges = Vec::with_capacity(m);
        for (k, e) in graph.edges.iter().enumerate() {
            control.every(k)?;
            edges.push(working.iter().all(|(filter, test)| {
                matches_values(filter, test, edge_values(&filter.target, &filter.property, e), rules)
            }));
        }
        if rules == Rules::Canvas {
            // On the canvas an edge filter speaks about the ends of the edges it reads too: a node
            // with such edges and none that passes is left out. An edge without a value that
            // stays tells nothing about its ends.
            for (filter, test) in working.iter().filter(|(f, _)| matches!(f.target, FilterTarget::Edge { .. })) {
                let mut reads = vec![false; n];
                let mut kept = vec![false; n];
                for (k, (e, (a, b))) in graph.edges.iter().zip(&index.ends).enumerate() {
                    control.every(k)?;
                    let ok = match verdict(test, edge_values(&filter.target, &filter.property, e), rules) {
                        Verdict::Outside => continue,
                        Verdict::Missing if filter.keep_missing => continue,
                        Verdict::Missing | Verdict::Out => false,
                        Verdict::In => true,
                    };
                    for end in [*a, *b] {
                        let end = end as usize;
                        if end < n {
                            reads[end] = true;
                            kept[end] |= ok;
                        }
                    }
                }
                for (i, node) in nodes.iter_mut().enumerate() {
                    if reads[i] && !kept[i] {
                        *node = false;
                    }
                }
            }
        }
        Ok(Self { nodes, edges, active: true, hide })
    }

    /// Whether the edge at `k` with its ends at `a` and `b` matches: itself and both ends.
    fn edge_matches(&self, k: usize, a: u32, b: u32) -> bool {
        self.edges[k]
            && self.nodes.get(a as usize).copied().unwrap_or(false)
            && self.nodes.get(b as usize).copied().unwrap_or(false)
    }

    /// Whether the dimming counts ("N of M") are asked for.
    fn dims(&self) -> bool {
        self.active && !self.hide
    }

    /// Whether the node at `i` is left out (hiding filters only).
    fn left_out(&self, i: usize) -> bool {
        self.active && self.hide && !self.nodes[i]
    }

    /// Whether the edge at `k` is left out by its own filters (hiding filters only).
    fn edge_left_out(&self, k: usize) -> bool {
        self.active && self.hide && !self.edges[k]
    }
}

// ---------------------------------------------------------------------------------------------
// Levels

fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '%' | '/' | '=' | '~' => out.push_str(&format!("%{:02X}", c as u32)),
            c if c.is_control() => {
                let mut buf = [0u8; 4];
                for b in c.encode_utf8(&mut buf).bytes() {
                    out.push_str(&format!("%{b:02X}"));
                }
            }
            c => out.push(c),
        }
    }
    out
}

fn number_text(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e15 { format!("{}", v as i64) } else { format!("{v}") }
}

/// What one level makes of a node: the step of its group id and how the group is shown.
#[derive(Clone, Debug, PartialEq)]
struct Step {
    segment: String,
    kind: GroupKind,
    caption: String,
    min: Option<f64>,
    max: Option<f64>,
}

/// One level, ready to divide nodes.
enum Divider {
    Label {
        keep: HashSet<String>,
    },
    Text {
        key: String,
        label: Option<String>,
        keep: HashSet<String>,
        others: usize,
    },
    Number {
        key: String,
        label: Option<String>,
        bounds: Vec<f64>,
    },
    Time {
        key: String,
        label: Option<String>,
        unit: TimeUnit,
    },
    /// Communities (`c=`) or components (`k=`) by their place in size.
    Partition {
        key: &'static str,
        kind: GroupKind,
        part: Arc<Partition>,
        others: usize,
    },
}

/// The order of groups (board Graph087, frames 5 and 7): the largest first, and the collecting
/// groups ("N weitere", then "ohne …") after the named ones, however large they are.
fn group_order(a: &GroupOut, b: &GroupOut) -> std::cmp::Ordering {
    let rank = |g: &GroupOut| match g.kind {
        GroupKind::Other => 1,
        GroupKind::None => 2,
        _ => 0,
    };
    rank(a).cmp(&rank(b)).then_with(|| b.nodes.cmp(&a.nodes)).then_with(|| a.id.cmp(&b.id))
}

fn first_label(node: &Node) -> &str {
    node.labels.first().map_or(NO_LABEL, String::as_str)
}

fn top(counts: HashMap<String, usize>) -> (HashSet<String>, usize) {
    let mut all: Vec<(String, usize)> = counts.into_iter().collect();
    all.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let others = all.len().saturating_sub(MAX_VALUES);
    (all.into_iter().take(MAX_VALUES).map(|(k, _)| k).collect(), others)
}

impl Divider {
    fn of(level: &Level, at: usize, held: &Held, keep: &[bool], partitions: &Partitions) -> ApiResult<Self> {
        let nodes = &held.graph.nodes;
        let applies = |label: &Option<String>, n: &Node| label.as_ref().is_none_or(|l| n.labels.contains(l));
        Ok(match level {
            Level::Community { .. } | Level::Component { .. } => {
                let Some(part) = partitions.get(&at).cloned() else {
                    return Err(ApiError::internal("graph groups", format!("no partition for level {at}")));
                };
                if part.rank.len() != nodes.len() {
                    return Err(ApiError::internal("graph groups", "a partition of another result"));
                }
                let (key, kind) = if matches!(level, Level::Community { .. }) {
                    ("c", GroupKind::Community)
                } else {
                    ("k", GroupKind::Component)
                };
                let others = part.count.saturating_sub(MAX_VALUES);
                Divider::Partition { key, kind, part, others }
            }
            Level::Label => {
                let mut counts: HashMap<String, usize> = HashMap::new();
                for (n, _) in nodes.iter().zip(keep).filter(|(_, k)| **k) {
                    let label = first_label(n);
                    if label != NO_LABEL {
                        *counts.entry(label.to_string()).or_default() += 1;
                    }
                }
                Divider::Label { keep: top(counts).0 }
            }
            Level::Property { key, label, unit } => {
                if key.is_empty() || key.chars().count() > MAX_KEY_CHARS {
                    return Err(invalid("levels", "graph.level_invalid", "a property level needs a key"));
                }
                let mut texts: HashMap<String, usize> = HashMap::new();
                let mut numbers: Vec<f64> = Vec::new();
                let mut count = 0usize;
                for (n, _) in nodes.iter().zip(keep).filter(|(n, k)| **k && applies(label, n)) {
                    let Some(value) = n.properties.get(key) else { continue };
                    count += 1;
                    match read_scalar(value) {
                        Some(Read::Number(v)) => numbers.push(v),
                        Some(_) => {
                            if let Some(t) = text_of(value) {
                                *texts.entry(t).or_default() += 1;
                            }
                        }
                        None => {}
                    }
                }
                if let Some(unit) = unit {
                    Divider::Time { key: key.clone(), label: label.clone(), unit: *unit }
                } else if !numbers.is_empty() && numbers.len() * 2 >= count {
                    numbers.sort_by(f64::total_cmp);
                    let mut bounds: Vec<f64> =
                        (0..=NUMBER_CLASSES).map(|i| numbers[((numbers.len() - 1) * i) / NUMBER_CLASSES]).collect();
                    bounds.dedup();
                    Divider::Number { key: key.clone(), label: label.clone(), bounds }
                } else {
                    if count >= DISTINCT_MIN_NODES && texts.len() as f64 > DISTINCT_SHARE * count as f64 {
                        return Err(invalid(
                            "levels",
                            "graph.property_unsuitable",
                            "the property has nearly as many values as nodes and cannot divide them",
                        )
                        .param("key", key));
                    }
                    let (keep, others) = top(texts);
                    Divider::Text { key: key.clone(), label: label.clone(), keep, others }
                }
            }
        })
    }

    /// The step of `node` (at `i` in the result) at this level; `None` when the level does not
    /// apply to it.
    fn step(&self, i: usize, node: &Node) -> Option<Step> {
        let plain =
            |segment: String, kind: GroupKind, caption: String| Step { segment, kind, caption, min: None, max: None };
        match self {
            Divider::Partition { key, kind, part, .. } => {
                let rank = *part.rank.get(i)?;
                if rank == u32::MAX {
                    return None;
                }
                Some(if (rank as usize) < MAX_VALUES {
                    let n = (rank + 1).to_string();
                    plain(format!("{key}={n}"), *kind, n)
                } else {
                    plain(format!("{key}={OTHER}"), GroupKind::Other, String::new())
                })
            }
            Divider::Label { keep } => {
                let label = first_label(node);
                Some(if label == NO_LABEL {
                    plain(NONE.into(), GroupKind::None, String::new())
                } else if keep.contains(label) {
                    plain(encode(label), GroupKind::Label, label.to_string())
                } else {
                    plain(OTHER.into(), GroupKind::Other, String::new())
                })
            }
            Divider::Text { key, label, keep, .. } => {
                if label.as_ref().is_some_and(|l| !node.labels.contains(l)) {
                    return None;
                }
                let prefix = format!("{}=", encode(key));
                Some(match node.properties.get(key).and_then(text_of) {
                    None => plain(format!("{prefix}{NONE}"), GroupKind::None, String::new()),
                    Some(t) if keep.contains(&t) => plain(format!("{prefix}{}", encode(&t)), GroupKind::Value, t),
                    Some(_) => plain(format!("{prefix}{OTHER}"), GroupKind::Other, String::new()),
                })
            }
            Divider::Number { key, label, bounds } => {
                if label.as_ref().is_some_and(|l| !node.labels.contains(l)) {
                    return None;
                }
                let prefix = format!("{}=", encode(key));
                let value = match node.properties.get(key).and_then(read_scalar) {
                    Some(Read::Number(v)) => v,
                    _ => return Some(plain(format!("{prefix}{NONE}"), GroupKind::None, String::new())),
                };
                // The class whose upper bound is the first at or above the value; the last class
                // includes its upper bound.
                let classes = bounds.len().saturating_sub(1).max(1);
                let at = bounds.iter().skip(1).position(|b| value < *b).unwrap_or(classes - 1);
                let (lo, hi) = (bounds[at.min(bounds.len() - 1)], bounds[(at + 1).min(bounds.len() - 1)]);
                let caption = format!("{}..{}", number_text(lo), number_text(hi));
                Some(Step {
                    segment: format!("{prefix}{}", encode(&caption)),
                    kind: GroupKind::Range,
                    caption,
                    min: Some(lo),
                    max: Some(hi),
                })
            }
            Divider::Time { key, label, unit } => {
                if label.as_ref().is_some_and(|l| !node.labels.contains(l)) {
                    return None;
                }
                let prefix = format!("{}=", encode(key));
                let at = match node.properties.get(key).and_then(read_scalar) {
                    Some(Read::Time(t)) => chrono::DateTime::from_timestamp_millis(t as i64),
                    _ => None,
                };
                let Some(at) = at else {
                    return Some(plain(format!("{prefix}{NONE}"), GroupKind::None, String::new()));
                };
                use chrono::Datelike;
                let caption = match unit {
                    TimeUnit::Year => format!("{}", at.year()),
                    TimeUnit::Quarter => format!("{}-Q{}", at.year(), (at.month0() / 3) + 1),
                    TimeUnit::Month => format!("{}-{:02}", at.year(), at.month()),
                };
                Some(plain(format!("{prefix}{}", encode(&caption)), GroupKind::Period, caption))
            }
        }
    }

    fn key(&self) -> Option<&str> {
        match self {
            Divider::Label { .. } | Divider::Partition { .. } => None,
            Divider::Text { key, .. } | Divider::Number { key, .. } | Divider::Time { key, .. } => Some(key),
        }
    }

    fn others(&self) -> Option<usize> {
        match self {
            Divider::Text { others, .. } | Divider::Partition { others, .. } => Some(*others),
            _ => None,
        }
    }
}

/// The levels of a request: by label alone when none are given; at most `MAX_LEVELS`.
fn levels_of(view: View<'_>) -> ApiResult<Vec<Level>> {
    if view.levels.len() > MAX_LEVELS {
        return Err(
            invalid("levels", "graph.level_invalid", format!("at most {MAX_LEVELS} levels")).param("max", MAX_LEVELS)
        );
    }
    // The top level groups every node: a level for one label only can come below it.
    if view.levels.first().is_some_and(|l| l.only().is_some()) {
        return Err(invalid("levels", "graph.level_invalid", "the first level applies to all nodes"));
    }
    if let Some(Level::Property { key, .. }) = view
        .levels
        .iter()
        .find(|l| matches!(l, Level::Property { key, .. } if key.is_empty() || key.chars().count() > MAX_KEY_CHARS))
    {
        return Err(invalid("levels", "graph.level_invalid", "a property level needs a key").param("key", key));
    }
    if view.levels.iter().filter_map(Level::only).any(|l| l.chars().count() > MAX_KEY_CHARS) {
        return Err(invalid("levels", "graph.level_invalid", "a label is too long"));
    }
    Ok(if view.levels.is_empty() { vec![Level::Label] } else { view.levels.to_vec() })
}

/// The levels of a request as they are checked before anything is worked out for them.
pub fn checked_levels(levels: &[Level]) -> ApiResult<Vec<Level>> {
    levels_of(View { levels, filters: None, partitions: None })
}

/// The nodes of a held result divided by a view's levels: each kept node's steps, top first.
/// Built once per request; a snapshot's freeze builds it once for all its openings
/// (`frozen::freeze`).
pub(super) struct Grouped {
    levels: Vec<Level>,
    dividers: Vec<Divider>,
    /// Per node: whether it is in the view at all (hiding filters leave nodes out).
    keep: Vec<bool>,
    passes: Passes,
    /// Per node, its group id at each depth it reaches (empty for nodes left out).
    paths: Vec<Vec<String>>,
    /// Per group id, how it is shown.
    steps: HashMap<String, (usize, Step)>,
}

impl Grouped {
    pub(super) fn of(held: &Held, view: View<'_>, work: &Work) -> ApiResult<Self> {
        if let Some(f) = view.filters {
            check_filters(f, work.limits)?;
        }
        let levels = levels_of(view)?;
        let passes = Passes::of(held, view.filters, &work.control).map_err(|d| work_error(d, "filters"))?;
        let keep: Vec<bool> = (0..held.graph.nodes.len()).map(|i| !passes.left_out(i)).collect();
        let partitions: &Partitions = view.partitions.unwrap_or(no_partitions());
        let dividers = levels
            .iter()
            .enumerate()
            .map(|(at, l)| Divider::of(l, at, held, &keep, partitions))
            .collect::<ApiResult<Vec<_>>>()?;
        let mut paths = Vec::with_capacity(held.graph.nodes.len());
        let mut steps: HashMap<String, (usize, Step)> = HashMap::new();
        for (i, (node, keep)) in held.graph.nodes.iter().zip(&keep).enumerate() {
            let mut path: Vec<String> = Vec::new();
            if *keep {
                let mut id = String::from("g:");
                for (depth, d) in dividers.iter().enumerate() {
                    let Some(step) = d.step(i, node) else { break };
                    if depth > 0 {
                        id.push('/');
                    }
                    id.push_str(&step.segment);
                    if !steps.contains_key(&id) {
                        steps.insert(id.clone(), (depth, step));
                    }
                    path.push(id.clone());
                }
            }
            paths.push(path);
        }
        Ok(Self { levels, dividers, keep, passes, paths, steps })
    }

    /// The group path of the node `id` (top first, as a search hit gives it); `None` for a node
    /// the result does not hold or the view leaves out.
    pub(super) fn path_of(&self, held: &Held, id: &str) -> Option<&[String]> {
        let i = *held.index.by_id.get(id)? as usize;
        self.keep[i].then(|| self.paths[i].as_slice())
    }

    /// The drawn group of node `i`: its top group, or deeper while the group above is expanded.
    fn drawn<'a>(&'a self, i: usize, expand: &HashSet<&str>) -> Option<&'a str> {
        let path = &self.paths[i];
        let mut at = path.first()?;
        for next in &path[1..] {
            if !expand.contains(at.as_str()) {
                break;
            }
            at = next;
        }
        Some(at)
    }
}

/// The groups and bundles of a held result as `req` asks (D10, D11), without community or
/// component levels.
pub fn summary(held: &Held, req: &SummaryRequest) -> ApiResult<GraphSummary> {
    summary_with(held, req, no_partitions(), &Work::unbounded())
}

/// `summary` with the partitions of the request's community and component levels, within `work`.
pub fn summary_with(
    held: &Held,
    req: &SummaryRequest,
    partitions: &Partitions,
    work: &Work,
) -> ApiResult<GraphSummary> {
    if req.expand.len() > MAX_EXPAND {
        return Err(
            invalid("expand", "graph.level_invalid", format!("at most {MAX_EXPAND} groups")).param("max", MAX_EXPAND)
        );
    }
    let g = Grouped::of(held, req.view(partitions), work)?;
    summary_in(held, &g, &req.expand, partitions)
}

/// `summary` over the groups `g` already divided, with the partitions its community and
/// component levels were divided by (for where each was worked out).
pub(super) fn summary_in(
    held: &Held,
    g: &Grouped,
    expand: &[String],
    partitions: &Partitions,
) -> ApiResult<GraphSummary> {
    if expand.len() > MAX_EXPAND {
        return Err(
            invalid("expand", "graph.level_invalid", format!("at most {MAX_EXPAND} groups")).param("max", MAX_EXPAND)
        );
    }
    let expand: HashSet<&str> = expand.iter().map(String::as_str).collect();
    let dims = g.passes.dims();
    #[derive(Default)]
    struct Count {
        nodes: usize,
        inner: usize,
        next: bool,
        matched: usize,
    }
    let mut counts: HashMap<&str, Count> = HashMap::new();
    let mut drawn: Vec<Option<&str>> = Vec::with_capacity(g.paths.len());
    for i in 0..g.paths.len() {
        let at = g.drawn(i, &expand);
        if let Some(at) = at {
            let c = counts.entry(at).or_default();
            c.nodes += 1;
            c.matched += usize::from(g.passes.nodes[i]);
            let depth = g.steps[at].0;
            c.next |= g.paths[i].len() > depth + 1;
        }
        drawn.push(at);
    }
    let mut bundles: HashMap<(&str, &str), Bundle> = HashMap::new();
    let mut totals = Totals { nodes: g.keep.iter().filter(|k| **k).count(), ..Totals::default() };
    let mut matched_edges = 0;
    for (k, (e, &(a, b))) in held.graph.edges.iter().zip(&held.index.ends).enumerate() {
        let (Some(Some(fa)), Some(Some(fb))) = (drawn.get(a as usize), drawn.get(b as usize)) else { continue };
        if g.passes.edge_left_out(k) {
            continue;
        }
        totals.edges += 1;
        let matched = g.passes.edge_matches(k, a, b);
        matched_edges += usize::from(matched);
        if fa == fb {
            if let Some(c) = counts.get_mut(fa) {
                c.inner += 1;
            }
            totals.inner_edges += 1;
        } else {
            let bundle = bundles.entry((fa, fb)).or_insert_with(|| Bundle {
                from: fa.to_string(),
                to: fb.to_string(),
                edges: 0,
                types: BTreeMap::new(),
                matched: dims.then_some(0),
            });
            bundle.edges += 1;
            if let Some(m) = bundle.matched.as_mut() {
                *m += usize::from(matched);
            }
            *bundle.types.entry(e.edge_type.clone()).or_default() += 1;
        }
    }
    let mut groups: Vec<GroupOut> = counts
        .into_iter()
        .map(|(id, c)| {
            let (depth, step) = &g.steps[id];
            GroupOut {
                id: id.to_string(),
                parent: id.rfind('/').filter(|_| *depth > 0).map(|at| id[..at].to_string()),
                depth: *depth,
                kind: step.kind,
                caption: step.caption.clone(),
                key: g.dividers[*depth].key().map(str::to_string),
                min: step.min,
                max: step.max,
                values: if step.kind == GroupKind::Other { g.dividers[*depth].others() } else { None },
                nodes: c.nodes,
                inner_edges: c.inner,
                has_next: c.next,
                matched: dims.then_some(c.matched),
            }
        })
        .collect();
    groups.sort_by(group_order);
    let mut bundles: Vec<Bundle> = bundles.into_values().collect();
    bundles.sort_by(|a, b| b.edges.cmp(&a.edges).then_with(|| (&a.from, &a.to).cmp(&(&b.from, &b.to))));
    totals.groups = groups.len();
    totals.bundles = bundles.len();
    if g.passes.active {
        totals.matched_nodes = Some(g.passes.nodes.iter().filter(|m| **m).count());
        totals.matched_edges = Some(if dims { matched_edges } else { totals.edges });
        totals.all_nodes = Some(held.graph.nodes.len());
        totals.all_edges = Some(held.graph.edges.len());
    }
    let places = g
        .levels
        .iter()
        .enumerate()
        .filter_map(|(at, _)| {
            let part = partitions.get(&at)?;
            Some(LevelPlace { level: at, ran_in: part.ran_in, reason: part.reason.clone(), communities: part.count })
        })
        .collect();
    Ok(GraphSummary { levels: g.levels.clone(), groups, bundles, totals, complete: held.complete, places })
}

/// The label groups of a result being read (board frame 3: growing groups while reading).
pub fn reading_summary(labels: &BTreeMap<String, usize>) -> GraphSummary {
    let mut groups: Vec<GroupOut> = labels
        .iter()
        .map(|(label, &nodes)| {
            let none = label == NO_LABEL;
            GroupOut {
                id: format!("g:{}", if none { NONE.to_string() } else { encode(label) }),
                parent: None,
                depth: 0,
                kind: if none { GroupKind::None } else { GroupKind::Label },
                caption: if none { String::new() } else { label.clone() },
                key: None,
                min: None,
                max: None,
                values: None,
                nodes,
                inner_edges: 0,
                has_next: false,
                matched: None,
            }
        })
        .collect();
    groups.sort_by(group_order);
    let nodes = groups.iter().map(|g| g.nodes).sum();
    let totals = Totals { nodes, groups: groups.len(), ..Totals::default() };
    GraphSummary {
        levels: vec![Level::Label],
        groups,
        bundles: Vec::new(),
        totals,
        complete: false,
        places: Vec::new(),
    }
}

/// The nodes of one group (or the whole result) and pulled-out nodes, best connected first,
/// within the free places (D11, D17), without community or component levels.
pub fn open<'a>(held: &'a Held, req: &OpenRequest) -> ApiResult<Opened<'a>> {
    open_with(held, req, no_partitions(), &Work::unbounded())
}

/// `open` with the partitions of the request's community and component levels, within `work`.
pub fn open_with<'a>(held: &'a Held, req: &OpenRequest, partitions: &Partitions, work: &Work) -> ApiResult<Opened<'a>> {
    if req.ids.len() > MAX_IDS {
        return Err(invalid("ids", "graph.level_invalid", format!("at most {MAX_IDS} ids")).param("max", MAX_IDS));
    }
    let g = Grouped::of(held, req.view(partitions), work)?;
    open_in(held, &g, req)
}

/// `open` within the groups `g` already divided by `req`'s levels and filters.
pub(super) fn open_in<'a>(held: &'a Held, g: &Grouped, req: &OpenRequest) -> ApiResult<Opened<'a>> {
    let max_nodes = req.max_nodes.unwrap_or(DRAW_MAX_NODES).min(DRAW_MAX_NODES);
    let max_edges = req.max_edges.unwrap_or(DRAW_MAX_EDGES).min(DRAW_MAX_EDGES);
    if req.ids.len() > MAX_IDS {
        return Err(invalid("ids", "graph.level_invalid", format!("at most {MAX_IDS} ids")).param("max", MAX_IDS));
    }
    if !req.between.is_empty() {
        return between(held, g, req, max_edges);
    }
    let mut members: Vec<u32> = Vec::new();
    if let Some(group) = &req.group {
        let Some((depth, _)) = g.steps.get(group) else {
            return Err(invalid("group", "graph.group_unknown", "the result has no such group"));
        };
        for (i, path) in g.paths.iter().enumerate() {
            if path.get(*depth) == Some(group) {
                members.push(i as u32);
            }
        }
    } else if req.ids.is_empty() {
        members.extend((0..g.paths.len()).filter(|i| g.keep[*i]).map(|i| i as u32));
    }
    let mut chosen: HashSet<u32> = HashSet::new();
    let mut missing = 0;
    let mut pulled: Vec<u32> = Vec::new();
    for id in &req.ids {
        match held.index.by_id.get(id) {
            Some(&i) if g.keep[i as usize] => {
                if chosen.insert(i) {
                    pulled.push(i);
                }
            }
            _ => missing += 1,
        }
    }
    let extra: Vec<u32> = members.iter().copied().filter(|i| !chosen.contains(i)).collect();
    // All that was asked for: the pulled-out nodes and the group's others.
    let nodes_of = pulled.len() + extra.len();
    if pulled.len() > max_nodes {
        if !req.partial {
            return Err(too_many(pulled.len() + extra.len(), max_nodes, false));
        }
        pulled.truncate(max_nodes);
    }
    let room = max_nodes - pulled.len();
    if extra.len() > room && !req.partial {
        let depth = req.group.as_ref().and_then(|id| g.steps.get(id)).map_or(0, |(d, _)| *d);
        let next = req.group.is_some() && depth + 1 < g.dividers.len();
        return Err(too_many(extra.len(), room, next));
    }
    let mut ranked = extra;
    ranked.sort_by(|a, b| held.index.degree[*b as usize].cmp(&held.index.degree[*a as usize]).then(a.cmp(b)));
    ranked.truncate(room);
    let mut order = pulled;
    order.extend(ranked);
    let selected: HashSet<u32> = order.iter().copied().collect();
    let dims = g.passes.dims();
    let mut edges = Vec::new();
    let mut faded_edges = Vec::new();
    let mut edges_of = 0;
    for (k, (e, &(a, b))) in held.graph.edges.iter().zip(&held.index.ends).enumerate() {
        if selected.contains(&a) && selected.contains(&b) && !g.passes.edge_left_out(k) {
            edges_of += 1;
            if edges.len() < max_edges {
                edges.push(e);
                if dims && !g.passes.edge_matches(k, a, b) {
                    faded_edges.push(e.id.as_str());
                }
            }
        }
    }
    let faded_nodes = if dims {
        order
            .iter()
            .filter(|i| !g.passes.nodes[**i as usize])
            .map(|i| held.graph.nodes[*i as usize].id.as_str())
            .collect()
    } else {
        Vec::new()
    };
    Ok(Opened {
        nodes: order.iter().map(|i| &held.graph.nodes[*i as usize]).collect(),
        edges,
        nodes_of,
        edges_of,
        missing,
        faded_nodes,
        faded_edges,
    })
}

/// The edges between the nodes of two groups, both ways, in result order within `max_edges`;
/// `edges_of` counts them all. The groups are named alone: no nodes, no ids, no single group.
/// Hiding filters leave edges out as when a group opens; dimming ones name the faded edges.
fn between<'a>(held: &'a Held, g: &Grouped, req: &OpenRequest, max_edges: usize) -> ApiResult<Opened<'a>> {
    let [first, second] = req.between.as_slice() else {
        return Err(invalid("between", "graph.level_invalid", "between names exactly two groups"));
    };
    if req.group.is_some() || !req.ids.is_empty() || first == second {
        return Err(invalid("between", "graph.level_invalid", "between names two other groups and nothing else"));
    }
    let side = |group: &String| -> ApiResult<Vec<bool>> {
        let Some((depth, _)) = g.steps.get(group) else {
            return Err(invalid("between", "graph.group_unknown", "the result has no such group"));
        };
        Ok(g.paths.iter().map(|path| path.get(*depth) == Some(group)).collect())
    };
    let (a, b) = (side(first)?, side(second)?);
    let dims = g.passes.dims();
    let mut edges = Vec::new();
    let mut faded_edges = Vec::new();
    let mut edges_of = 0;
    for (k, (e, &(from, to))) in held.graph.edges.iter().zip(&held.index.ends).enumerate() {
        let (i, j) = (from as usize, to as usize);
        if ((a[i] && b[j]) || (b[i] && a[j])) && !g.passes.edge_left_out(k) {
            edges_of += 1;
            if edges.len() < max_edges {
                edges.push(e);
                if dims && !g.passes.edge_matches(k, from, to) {
                    faded_edges.push(e.id.as_str());
                }
            }
        }
    }
    Ok(Opened { nodes: Vec::new(), edges, nodes_of: 0, edges_of, missing: 0, faded_nodes: Vec::new(), faded_edges })
}

/// `graph.draw_budget`: `nodes` do not fit into `max` free places; `next` whether the group divides
/// further.
fn too_many(nodes: usize, max: usize, next: bool) -> ApiError {
    ApiError::new(
        axum::http::StatusCode::CONFLICT,
        "conflict",
        "the group does not fit into the free places on the canvas",
    )
    .because("graph.draw_budget")
    .param("nodes", nodes)
    .param("max", max)
    .param("next", next)
}

/// Nodes whose labels or property values hold `text` (case does not matter), over the whole
/// result with its filters, each with its group path (D17); without community or component levels.
pub fn search(held: &Held, req: &SearchRequest) -> ApiResult<SearchAnswer> {
    search_with(held, req, no_partitions(), &Work::unbounded())
}

/// `search` with the partitions of the request's community and component levels. Only what
/// matches the filters is found, whether they hide or dim.
pub fn search_with(held: &Held, req: &SearchRequest, partitions: &Partitions, work: &Work) -> ApiResult<SearchAnswer> {
    let text = req.text.trim();
    if text.is_empty() || text.chars().count() > MAX_SEARCH_CHARS {
        return Err(invalid("text", "graph.search_invalid", format!("search for 1 to {MAX_SEARCH_CHARS} characters")));
    }
    let limit = req.limit.unwrap_or(50).clamp(1, MAX_HITS);
    let needle = text.to_lowercase();
    let g = Grouped::of(held, req.view(partitions), work)?;
    let holds = |value: &Value| -> bool {
        match value {
            Value::Array(items) => items.iter().filter_map(text_of).any(|t| t.to_lowercase().contains(&needle)),
            v => text_of(v).is_some_and(|t| t.to_lowercase().contains(&needle)),
        }
    };
    let mut hits = Vec::new();
    let mut total = 0;
    for (i, node) in held.graph.nodes.iter().enumerate() {
        if !g.keep[i] || !g.passes.nodes[i] {
            continue;
        }
        let found =
            node.labels.iter().any(|l| l.to_lowercase().contains(&needle)) || node.properties.values().any(holds);
        if found {
            total += 1;
            if hits.len() < limit {
                hits.push(Hit { node: node.clone(), path: g.paths[i].clone() });
            }
        }
    }
    Ok(SearchAnswer { hits, total })
}

// ---------------------------------------------------------------------------------------------
// Communities and components

/// The nodes a partition level works on: those it applies to (its label), in the whole result.
pub fn partition_members(held: &Held, level: &Level) -> Vec<bool> {
    let only = level.only();
    held.graph.nodes.iter().map(|n| only.is_none_or(|l| n.labels.contains(l))).collect()
}

/// The topology of the `members` and the edges between them, as the steps read a result: every
/// edge once, weight 1. Answers the topology and each place's node in the result.
pub fn members_topo(held: &Held, members: &[bool]) -> (Topo, Vec<u32>) {
    let mut local = vec![u32::MAX; members.len()];
    let mut global = Vec::new();
    for (i, m) in members.iter().enumerate() {
        if *m {
            local[i] = global.len() as u32;
            global.push(i as u32);
        }
    }
    let (mut edge_at, mut ends) = (Vec::new(), Vec::new());
    for (at, &(a, b)) in held.index.ends.iter().enumerate() {
        let (Some(&la), Some(&lb)) = (local.get(a as usize), local.get(b as usize)) else { continue };
        if la == u32::MAX || lb == u32::MAX {
            continue;
        }
        edge_at.push(at);
        ends.push((la as usize, lb as usize));
    }
    let weight = vec![1.0; ends.len()];
    (Topo::from_edges(global.len(), edge_at, ends, weight), global)
}

/// Numbers communities by size: per node of the result, the place of its community (0 the
/// largest, ties by the first node in the result's order), `u32::MAX` outside the members.
/// `found` holds the community of each member in `global`'s order.
pub fn rank_partition(found: &[usize], global: &[u32], nodes: usize) -> (Vec<u32>, usize) {
    let mut sizes: HashMap<usize, (usize, usize)> = HashMap::new();
    for (place, c) in found.iter().enumerate() {
        let e = sizes.entry(*c).or_insert((0, place));
        e.0 += 1;
    }
    let mut order: Vec<(usize, (usize, usize))> = sizes.into_iter().collect();
    order.sort_by(|a, b| b.1.0.cmp(&a.1.0).then(a.1.1.cmp(&b.1.1)));
    let place_of: HashMap<usize, u32> = order.iter().enumerate().map(|(r, (c, _))| (*c, r as u32)).collect();
    let mut rank = vec![u32::MAX; nodes];
    for (place, c) in found.iter().enumerate() {
        if let Some(&g) = global.get(place) {
            rank[g as usize] = place_of[c];
        }
    }
    (rank, order.len())
}

/// Refuses a partition level above the limits of graph steps (`algo::check_counts`).
pub fn check_partition(level: &Level, topo: &Topo, control: &Control) -> Result<(), Detail> {
    let Some(kind) = level.step_kind() else { return Ok(()) };
    crate::analysis::algo::check_counts(&kind, topo.n, topo.m(), &control.algorithm_limits())
}

/// A community or component level worked out here, with the step's own code: Louvain or Leiden
/// (resolution 1, as the step without parameters) or the weakly connected components. Stops when
/// `control` says so (the request went away, the time ran out).
pub fn partition_on_server(held: &Held, level: &Level, control: &Control) -> Result<(Vec<u32>, usize), Detail> {
    let members = partition_members(held, level);
    let (topo, global) = members_topo(held, &members);
    check_partition(level, &topo, control)?;
    let budget = Budget::new(control);
    let found = match level {
        Level::Community { algorithm, .. } => {
            let algorithm = match algorithm {
                Detection::Louvain => CommunityAlgorithm::Louvain,
                Detection::Leiden => CommunityAlgorithm::Leiden,
            };
            community::run(&topo, algorithm, None, 1.0, &budget)?
        }
        Level::Component { .. } => community::weakly_connected(&topo),
        _ => return Err(Detail::new("graph.level_invalid", "not a community or component level")),
    };
    Ok(rank_partition(&found, &global, held.graph.nodes.len()))
}

// ---------------------------------------------------------------------------------------------
// Distribution: the filter bar's and the time bar's numbers on the whole result

/// Bars of a histogram at most, as the filter bar draws them (`filters/evaluate.ts`, `MAX_BINS`).
pub const MAX_BINS: usize = 24;
/// Text values one answer lists, the most frequent first.
pub const MAX_LISTED_VALUES: usize = 200;
/// Properties one catalog names at most.
pub const MAX_CATALOG: usize = 500;
/// Distinct texts counted per property before the count stops (it says "more than").
const MAX_DISTINCT: usize = 10_000;

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DistributionRequest {
    /// The nodes of one label or the edges of one type, or all of them; with `property`.
    #[serde(default)]
    pub target: Option<FilterTarget>,
    /// Without it, the catalog: every filterable property of the result.
    #[serde(default)]
    pub property: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ValueKind {
    Number,
    Text,
    Time,
}

/// One filterable property, as the filter bar's catalog lists it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub target: FilterTarget,
    pub property: String,
    pub kind: ValueKind,
    pub in_scope: usize,
    pub with_value: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    pub distinct: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bin {
    pub from: f64,
    pub to: f64,
    pub count: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueCount {
    pub value: String,
    pub count: usize,
}

/// One property's values over the whole result.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Distribution {
    pub kind: ValueKind,
    pub in_scope: usize,
    pub with_value: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bins: Vec<Bin>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub values: Vec<ValueCount>,
    /// Distinct text values in all; the list holds at most `MAX_LISTED_VALUES`.
    pub distinct: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum DistributionAnswer {
    Catalog { catalog: Vec<CatalogEntry> },
    One(Distribution),
}

/// What one property of one target holds, while counting.
#[derive(Default)]
struct Tally {
    in_scope: usize,
    numbers: usize,
    times: usize,
    texts: usize,
    min_number: Option<f64>,
    max_number: Option<f64>,
    min_time: Option<f64>,
    max_time: Option<f64>,
    distinct: HashSet<String>,
}

impl Tally {
    fn add(&mut self, values: &[Read]) {
        self.in_scope += 1;
        let (mut number, mut time, mut text) = (false, false, false);
        for v in values {
            match v {
                Read::Number(x) => {
                    number = true;
                    self.min_number = Some(self.min_number.map_or(*x, |m| m.min(*x)));
                    self.max_number = Some(self.max_number.map_or(*x, |m| m.max(*x)));
                }
                Read::Time(x) => {
                    time = true;
                    self.min_time = Some(self.min_time.map_or(*x, |m| m.min(*x)));
                    self.max_time = Some(self.max_time.map_or(*x, |m| m.max(*x)));
                }
                Read::Text(s) => {
                    text = true;
                    if self.distinct.len() < MAX_DISTINCT {
                        self.distinct.insert(s.clone());
                    }
                }
            }
        }
        self.numbers += usize::from(number);
        self.times += usize::from(time);
        self.texts += usize::from(text);
    }

    /// The kind most of its elements have, as the filter bar picks it: numbers, then times, then
    /// text on a tie.
    fn kind(&self) -> Option<ValueKind> {
        let mut best: Option<(ValueKind, usize)> = None;
        for (kind, count) in
            [(ValueKind::Number, self.numbers), (ValueKind::Time, self.times), (ValueKind::Text, self.texts)]
        {
            if count > 0 && best.is_none_or(|(_, c)| count > c) {
                best = Some((kind, count));
            }
        }
        best.map(|(k, _)| k)
    }

    fn entry(&self, target: FilterTarget, property: String) -> Option<CatalogEntry> {
        let kind = self.kind()?;
        let (with_value, min, max) = match kind {
            ValueKind::Number => (self.numbers, self.min_number, self.max_number),
            ValueKind::Time => (self.times, self.min_time, self.max_time),
            ValueKind::Text => (self.texts, None, None),
        };
        Some(CatalogEntry {
            target,
            property,
            kind,
            in_scope: self.in_scope,
            with_value,
            min,
            max,
            distinct: self.distinct.len(),
        })
    }
}

fn target_key(target: &FilterTarget) -> (u8, String) {
    match target {
        FilterTarget::Node { label } => (0, label.clone().unwrap_or_default()),
        FilterTarget::Edge { edge_type } => (1, edge_type.clone().unwrap_or_default()),
    }
}

/// Every filterable property of the result: per node label its properties, per edge type its
/// own, then the label and degree of all nodes and the type of all edges (as `filterCatalog`).
/// Lists of lists and maps, which no filter reads, are left out.
pub fn catalog(held: &Held, control: &Control) -> ApiResult<Vec<CatalogEntry>> {
    let mut tallies: BTreeMap<((u8, String), String), (FilterTarget, Tally)> = BTreeMap::new();
    let mut add = |target: FilterTarget, property: &str, values: Vec<Read>| {
        if values.is_empty() {
            return;
        }
        let key = (target_key(&target), property.to_string());
        tallies.entry(key).or_insert_with(|| (target, Tally::default())).1.add(&values);
    };
    for (i, node) in held.graph.nodes.iter().enumerate() {
        control.every(i).map_err(|d| work_error(d, "property"))?;
        for label in &node.labels {
            for (key, value) in &node.properties {
                add(FilterTarget::Node { label: Some(label.clone()) }, key, reads(Some(value)));
            }
        }
    }
    for (k, edge) in held.graph.edges.iter().enumerate() {
        control.every(k).map_err(|d| work_error(d, "property"))?;
        for (key, value) in &edge.properties {
            add(FilterTarget::Edge { edge_type: Some(edge.edge_type.clone()) }, key, reads(Some(value)));
        }
    }
    let mut out: Vec<CatalogEntry> = tallies
        .into_iter()
        .filter_map(|((_, property), (target, tally))| tally.entry(target, property))
        .filter(|e| e.property.chars().count() <= MAX_KEY_CHARS)
        .take(MAX_CATALOG)
        .collect();
    for (target, property) in [
        (FilterTarget::Node { label: None }, LABEL_PROPERTY),
        (FilterTarget::Node { label: None }, DEGREE_PROPERTY),
        (FilterTarget::Edge { edge_type: None }, TYPE_PROPERTY),
    ] {
        let req = DistributionRequest { target: Some(target.clone()), property: Some(property.into()) };
        if let DistributionAnswer::One(d) = distribution_with(held, &req, control)?
            && d.with_value > 0
        {
            out.push(CatalogEntry {
                target,
                property: property.into(),
                kind: d.kind,
                in_scope: d.in_scope,
                with_value: d.with_value,
                min: d.bins.first().map(|b| b.from),
                max: d.bins.last().map(|b| b.to),
                distinct: d.distinct,
            });
        }
    }
    Ok(out)
}

/// Equal steps between the smallest and the largest value, as the filter bar's histogram.
fn histogram(values: &[f64]) -> Vec<Bin> {
    let (Some(min), Some(max)) = (values.iter().copied().reduce(f64::min), values.iter().copied().reduce(f64::max))
    else {
        return Vec::new();
    };
    if min == max {
        return vec![Bin { from: min, to: max, count: values.len() }];
    }
    let count = ((values.len() as f64).sqrt().ceil() as usize * 2).clamp(1, MAX_BINS);
    let step = (max - min) / count as f64;
    let mut bins: Vec<Bin> = (0..count)
        .map(|i| Bin {
            from: min + i as f64 * step,
            to: if i == count - 1 { max } else { min + (i + 1) as f64 * step },
            count: 0,
        })
        .collect();
    for v in values {
        let at = (((v - min) / step).floor() as usize).min(count - 1);
        bins[at].count += 1;
    }
    bins
}

/// The catalog (no property) or one property's histogram or values over the whole result.
pub fn distribution(held: &Held, req: &DistributionRequest) -> ApiResult<DistributionAnswer> {
    distribution_with(held, req, &Control::unbounded())
}

/// `distribution` within `control`: it scans the whole result, so a request that went away or ran
/// out of time stops (`steps.cancelled`, `steps.timeout`).
pub fn distribution_with(held: &Held, req: &DistributionRequest, control: &Control) -> ApiResult<DistributionAnswer> {
    let Some(property) = &req.property else {
        return Ok(DistributionAnswer::Catalog { catalog: catalog(held, control)? });
    };
    if property.is_empty() || property.chars().count() > MAX_KEY_CHARS {
        return Err(invalid("property", "graph.filter_invalid", "name a property of 1 to 200 characters"));
    }
    let target = req.target.clone().unwrap_or(FilterTarget::Node { label: None });
    let mut tally = Tally::default();
    let mut all: Vec<Vec<Read>> = Vec::new();
    match &target {
        FilterTarget::Node { .. } => {
            for (i, node) in held.graph.nodes.iter().enumerate() {
                control.every(i).map_err(|d| work_error(d, "property"))?;
                if let Some(values) = node_values(&target, property, node, held.index.degree[i]) {
                    tally.add(&values);
                    all.push(values);
                }
            }
        }
        FilterTarget::Edge { .. } => {
            for (k, edge) in held.graph.edges.iter().enumerate() {
                control.every(k).map_err(|d| work_error(d, "property"))?;
                if let Some(values) = edge_values(&target, property, edge) {
                    tally.add(&values);
                    all.push(values);
                }
            }
        }
    }
    let Some(kind) = tally.kind() else {
        return Ok(DistributionAnswer::One(Distribution {
            kind: ValueKind::Text,
            in_scope: tally.in_scope,
            with_value: 0,
            bins: Vec::new(),
            values: Vec::new(),
            distinct: 0,
        }));
    };
    let mut numbers = Vec::new();
    let mut texts: HashMap<&str, usize> = HashMap::new();
    for values in &all {
        for v in values {
            match (kind, v) {
                (ValueKind::Number, Read::Number(x)) | (ValueKind::Time, Read::Time(x)) => numbers.push(*x),
                (ValueKind::Text, Read::Text(s)) => *texts.entry(s.as_str()).or_default() += 1,
                _ => {}
            }
        }
    }
    let with_value = match kind {
        ValueKind::Number => tally.numbers,
        ValueKind::Time => tally.times,
        ValueKind::Text => tally.texts,
    };
    let distinct = texts.len();
    let mut values: Vec<ValueCount> =
        texts.into_iter().map(|(value, count)| ValueCount { value: value.to_string(), count }).collect();
    values.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
    values.truncate(MAX_LISTED_VALUES);
    Ok(DistributionAnswer::One(Distribution {
        kind,
        in_scope: tally.in_scope,
        with_value,
        bins: histogram(&numbers),
        values,
        distinct,
    }))
}
