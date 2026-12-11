//! Groups, opening and search on a held result (board Graph087, frames 5 to 9, 12, 13 and 18;
//! decisions D8 to D11 and D17). Grouping is a view, not a step: the result does not change, and
//! nothing here asks a data source.
//!
//! - A level divides by label or by one property, for all nodes or the nodes of one label (D8);
//!   up to `MAX_LEVELS`. A node's first label names its label group.
//! - Text divides into the `MAX_VALUES` most frequent values, "N more" (`~other`) and "without"
//!   (`~none`); numbers into five classes of about equal size; times into years, quarters or
//!   months (D9). A text property with nearly as many values as nodes cannot divide.
//! - Group ids are readable and stable: `g:Kunde/land=DE`, each step `label` or `key=value`, with
//!   `%`, `/` and `=` in names and values percent-encoded.
//! - A summary draws the top level; a group in `expand` is drawn as its next level instead (D11,
//!   when it does not fit the drawing limit). Edges between drawn groups become bundles, one per
//!   direction with their types; edges inside one drawn group are counted with it.
//! - Filters are the filter bar's (`dashboards::graph_filters`), for nodes: what does not match is
//!   left out of groups, bundles, opening and search.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Held;
use crate::dashboards::graph_filters::{FilterCondition, FilterTarget, GraphFilter, GraphFilters, Limits};
use crate::error::{ApiError, ApiResult};
use crate::shapes::{Edge, Node};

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
}

/// The levels and filters a request works with.
#[derive(Clone, Copy, Debug, Default)]
pub struct View<'a> {
    /// Empty: by label alone (D8).
    pub levels: &'a [Level],
    pub filters: Option<&'a GraphFilters>,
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
            pub fn view(&self) -> View<'_> {
                View { levels: &self.levels, filters: self.filters.as_ref() }
            }
        }
    };
}
view_of!(SummaryRequest);
view_of!(OpenRequest);
view_of!(SearchRequest);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphSummary {
    pub levels: Vec<Level>,
    pub groups: Vec<GroupOut>,
    pub bundles: Vec<Bundle>,
    pub totals: Totals,
    pub complete: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GroupKind {
    Label,
    Value,
    Range,
    Period,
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
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    pub from: String,
    pub to: String,
    pub edges: usize,
    pub types: BTreeMap<String, usize>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub nodes: usize,
    pub edges: usize,
    pub groups: usize,
    pub bundles: usize,
    pub inner_edges: usize,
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
}

pub(super) fn invalid(field: &'static str, reason: &'static str, message: impl Into<String>) -> ApiError {
    ApiError::validation(message).with_field(field).because(reason)
}

// ---------------------------------------------------------------------------------------------
// Reading values

/// A scalar read as the filter bar reads it (`ui/src/panels/graph/filters/evaluate.ts`).
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Read {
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

pub(super) fn read_scalar(value: &Value) -> Option<Read> {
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
pub(super) fn text_of(value: &Value) -> Option<String> {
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

/// Node filters the server runs; edge filters, lifetimes and time formats run in the browser
/// only for now.
fn check_filters(filters: &GraphFilters) -> ApiResult<()> {
    filters.check("filters", Limits::CEILING).map_err(|m| invalid("filters", "graph.filter_invalid", m))?;
    for f in &filters.filters {
        let unsupported = matches!(f.target, FilterTarget::Edge { .. })
            || matches!(&f.condition, FilterCondition::Time { until, format, .. } if until.is_some() || format.is_some());
        if unsupported {
            return Err(invalid(
                "filters",
                "graph.filter_unsupported",
                "a held result takes filters on nodes by number, text or time",
            ));
        }
    }
    Ok(())
}

fn passes(condition: &FilterCondition, value: &Read) -> bool {
    match (condition, value) {
        (FilterCondition::Range { min, max }, Read::Number(v)) => {
            min.is_none_or(|m| *v >= m) && max.is_none_or(|m| *v <= m)
        }
        (FilterCondition::Time { from, to, .. }, Read::Time(v)) => {
            from.is_none_or(|m| *v >= m) && to.is_none_or(|m| *v <= m)
        }
        (FilterCondition::Values { values }, Read::Text(v)) => values.iter().any(|c| c == v),
        _ => false,
    }
}

fn node_matches(filter: &GraphFilter, node: &Node, degree: u32) -> bool {
    let FilterTarget::Node { label } = &filter.target else { return true };
    if label.as_ref().is_some_and(|l| !node.labels.contains(l)) {
        return true;
    }
    let values: Vec<Read> = match filter.property.as_str() {
        LABEL_PROPERTY => node.labels.iter().map(|l| Read::Text(l.clone())).collect(),
        DEGREE_PROPERTY => vec![Read::Number(f64::from(degree))],
        key => reads(node.properties.get(key)),
    };
    if values.is_empty() {
        return filter.keep_missing;
    }
    values.iter().any(|v| passes(&filter.condition, v))
}

/// Which nodes pass the filters.
fn kept(held: &Held, filters: Option<&GraphFilters>) -> Vec<bool> {
    let nodes = &held.graph.nodes;
    match filters.filter(|f| !f.filters.is_empty()) {
        None => vec![true; nodes.len()],
        Some(f) => nodes
            .iter()
            .enumerate()
            .map(|(i, n)| f.filters.iter().all(|filter| node_matches(filter, n, held.index.degree[i])))
            .collect(),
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
    Label { keep: HashSet<String> },
    Text { key: String, label: Option<String>, keep: HashSet<String>, others: usize },
    Number { key: String, label: Option<String>, bounds: Vec<f64> },
    Time { key: String, label: Option<String>, unit: TimeUnit },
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
    fn of(level: &Level, held: &Held, keep: &[bool]) -> ApiResult<Self> {
        let nodes = &held.graph.nodes;
        let applies = |label: &Option<String>, n: &Node| label.as_ref().is_none_or(|l| n.labels.contains(l));
        Ok(match level {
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

    /// The step of `node` at this level; `None` when the level does not apply to it.
    fn step(&self, node: &Node) -> Option<Step> {
        let plain =
            |segment: String, kind: GroupKind, caption: String| Step { segment, kind, caption, min: None, max: None };
        match self {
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
            Divider::Label { .. } => None,
            Divider::Text { key, .. } | Divider::Number { key, .. } | Divider::Time { key, .. } => Some(key),
        }
    }

    fn others(&self) -> Option<usize> {
        match self {
            Divider::Text { others, .. } => Some(*others),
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
    if matches!(view.levels.first(), Some(Level::Property { label: Some(_), .. })) {
        return Err(invalid("levels", "graph.level_invalid", "the first level applies to all nodes"));
    }
    Ok(if view.levels.is_empty() { vec![Level::Label] } else { view.levels.to_vec() })
}

/// The nodes of a held result divided by a view's levels: each kept node's steps, top first.
/// Built once per request; a snapshot's freeze builds it once for all its openings
/// (`frozen::freeze`).
pub(super) struct Grouped {
    pub(super) levels: Vec<Level>,
    dividers: Vec<Divider>,
    pub(super) keep: Vec<bool>,
    /// Per node, its group id at each depth it reaches (empty for nodes left out).
    pub(super) paths: Vec<Vec<String>>,
    /// Per group id, how it is shown.
    steps: HashMap<String, (usize, Step)>,
}

impl Grouped {
    pub(super) fn of(held: &Held, view: View<'_>) -> ApiResult<Self> {
        if let Some(f) = view.filters {
            check_filters(f)?;
        }
        let levels = levels_of(view)?;
        let keep = kept(held, view.filters);
        let dividers = levels.iter().map(|l| Divider::of(l, held, &keep)).collect::<ApiResult<Vec<_>>>()?;
        let mut paths = Vec::with_capacity(held.graph.nodes.len());
        let mut steps: HashMap<String, (usize, Step)> = HashMap::new();
        for (node, keep) in held.graph.nodes.iter().zip(&keep) {
            let mut path: Vec<String> = Vec::new();
            if *keep {
                let mut id = String::from("g:");
                for (depth, d) in dividers.iter().enumerate() {
                    let Some(step) = d.step(node) else { break };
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
        Ok(Self { levels, dividers, keep, paths, steps })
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

    /// The depth of group `id`, if the result has it.
    pub(super) fn depth_of(&self, id: &str) -> Option<usize> {
        self.steps.get(id).map(|(d, _)| *d)
    }

    /// Group `id` as a summary shows it, with its counts.
    pub(super) fn group_out(&self, id: &str, nodes: usize, inner_edges: usize, has_next: bool) -> Option<GroupOut> {
        let (depth, step) = self.steps.get(id)?;
        Some(GroupOut {
            id: id.to_string(),
            parent: id.rfind('/').filter(|_| *depth > 0).map(|at| id[..at].to_string()),
            depth: *depth,
            kind: step.kind,
            caption: step.caption.clone(),
            key: self.dividers[*depth].key().map(str::to_string),
            min: step.min,
            max: step.max,
            values: if step.kind == GroupKind::Other { self.dividers[*depth].others() } else { None },
            nodes,
            inner_edges,
            has_next,
        })
    }
}

/// The groups and bundles of a held result as `req` asks (D10, D11).
pub fn summary(held: &Held, req: &SummaryRequest) -> ApiResult<GraphSummary> {
    if req.expand.len() > MAX_EXPAND {
        return Err(
            invalid("expand", "graph.level_invalid", format!("at most {MAX_EXPAND} groups")).param("max", MAX_EXPAND)
        );
    }
    let g = Grouped::of(held, req.view())?;
    summary_in(held, &g, &req.expand)
}

/// `summary` over the groups `g` already divided.
pub(super) fn summary_in(held: &Held, g: &Grouped, expand: &[String]) -> ApiResult<GraphSummary> {
    if expand.len() > MAX_EXPAND {
        return Err(
            invalid("expand", "graph.level_invalid", format!("at most {MAX_EXPAND} groups")).param("max", MAX_EXPAND)
        );
    }
    let expand: HashSet<&str> = expand.iter().map(String::as_str).collect();
    #[derive(Default)]
    struct Count {
        nodes: usize,
        inner: usize,
        next: bool,
    }
    let mut counts: HashMap<&str, Count> = HashMap::new();
    let mut drawn: Vec<Option<&str>> = Vec::with_capacity(g.paths.len());
    for i in 0..g.paths.len() {
        let at = g.drawn(i, &expand);
        if let Some(at) = at {
            let c = counts.entry(at).or_default();
            c.nodes += 1;
            let depth = g.steps[at].0;
            c.next |= g.paths[i].len() > depth + 1;
        }
        drawn.push(at);
    }
    let mut bundles: HashMap<(&str, &str), Bundle> = HashMap::new();
    let mut totals = Totals { nodes: g.keep.iter().filter(|k| **k).count(), ..Totals::default() };
    for (e, &(a, b)) in held.graph.edges.iter().zip(&held.index.ends) {
        let (Some(Some(fa)), Some(Some(fb))) = (drawn.get(a as usize), drawn.get(b as usize)) else { continue };
        totals.edges += 1;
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
            });
            bundle.edges += 1;
            *bundle.types.entry(e.edge_type.clone()).or_default() += 1;
        }
    }
    let mut groups: Vec<GroupOut> =
        counts.into_iter().filter_map(|(id, c)| g.group_out(id, c.nodes, c.inner, c.next)).collect();
    groups.sort_by(|a, b| b.nodes.cmp(&a.nodes).then_with(|| a.id.cmp(&b.id)));
    let mut bundles: Vec<Bundle> = bundles.into_values().collect();
    bundles.sort_by(|a, b| b.edges.cmp(&a.edges).then_with(|| (&a.from, &a.to).cmp(&(&b.from, &b.to))));
    totals.groups = groups.len();
    totals.bundles = bundles.len();
    Ok(GraphSummary { levels: g.levels.clone(), groups, bundles, totals, complete: held.complete })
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
            }
        })
        .collect();
    groups.sort_by(|a, b| b.nodes.cmp(&a.nodes).then_with(|| a.id.cmp(&b.id)));
    let nodes = groups.iter().map(|g| g.nodes).sum();
    let totals = Totals { nodes, groups: groups.len(), ..Totals::default() };
    GraphSummary { levels: vec![Level::Label], groups, bundles: Vec::new(), totals, complete: false }
}

/// The nodes of one group (or the whole result) and pulled-out nodes, best connected first,
/// within the free places (D11, D17).
pub fn open<'a>(held: &'a Held, req: &OpenRequest) -> ApiResult<Opened<'a>> {
    if req.ids.len() > MAX_IDS {
        return Err(invalid("ids", "graph.level_invalid", format!("at most {MAX_IDS} ids")).param("max", MAX_IDS));
    }
    let g = Grouped::of(held, req.view())?;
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
    let mut edges = Vec::new();
    let mut edges_of = 0;
    for (e, &(a, b)) in held.graph.edges.iter().zip(&held.index.ends) {
        if selected.contains(&a) && selected.contains(&b) {
            edges_of += 1;
            if edges.len() < max_edges {
                edges.push(e);
            }
        }
    }
    Ok(Opened {
        nodes: order.iter().map(|i| &held.graph.nodes[*i as usize]).collect(),
        edges,
        nodes_of,
        edges_of,
        missing,
    })
}

/// The edges between the nodes of two groups, both ways, in result order within `max_edges`;
/// `edges_of` counts them all. The groups are named alone: no nodes, no ids, no single group.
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
    let mut edges = Vec::new();
    let mut edges_of = 0;
    for (e, &(from, to)) in held.graph.edges.iter().zip(&held.index.ends) {
        let (from, to) = (from as usize, to as usize);
        if (a[from] && b[to]) || (b[from] && a[to]) {
            edges_of += 1;
            if edges.len() < max_edges {
                edges.push(e);
            }
        }
    }
    Ok(Opened { nodes: Vec::new(), edges, nodes_of: 0, edges_of, missing: 0 })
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
/// result with its filters, each with its group path (D17).
pub fn search(held: &Held, req: &SearchRequest) -> ApiResult<SearchAnswer> {
    let text = req.text.trim();
    if text.is_empty() || text.chars().count() > MAX_SEARCH_CHARS {
        return Err(invalid("text", "graph.search_invalid", format!("search for 1 to {MAX_SEARCH_CHARS} characters")));
    }
    let limit = req.limit.unwrap_or(50).clamp(1, MAX_HITS);
    let needle = text.to_lowercase();
    let g = Grouped::of(held, req.view())?;
    let holds = |value: &Value| -> bool {
        match value {
            Value::Array(items) => items.iter().filter_map(text_of).any(|t| t.to_lowercase().contains(&needle)),
            v => text_of(v).is_some_and(|t| t.to_lowercase().contains(&needle)),
        }
    };
    let mut hits = Vec::new();
    let mut total = 0;
    for (i, node) in held.graph.nodes.iter().enumerate() {
        if !g.keep[i] {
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
