//! The stored parts of an alert rule as the API takes them and the evaluation reads them: the
//! query copy, the reduce step per shape, the condition, labels and the behavior on no data and
//! errors (docs/api/alerting.md, "Rules"). Everything here is checked before a rule is saved;
//! what is stored always parses again.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{ApiError, ApiResult};

/// The query a rule runs: the source's own query, the visible steps after it and fixed values of
/// the variables it uses, as `QueryItem` takes them (`shapes::QueryItem`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleQuery {
    pub query: Value,
    #[serde(default)]
    pub steps: Vec<Value>,
    #[serde(default)]
    pub variables: BTreeMap<String, Value>,
}

pub const MAX_QUERY_BYTES: usize = 64 * 1024;
pub const MAX_STEPS: usize = 20;
pub const MAX_VARIABLES: usize = 50;

impl RuleQuery {
    pub fn check(&self) -> ApiResult<()> {
        if self.query.is_null() {
            return Err(invalid("query", "the query is required", "alerts.query_invalid"));
        }
        if self.steps.len() > MAX_STEPS || self.variables.len() > MAX_VARIABLES {
            return Err(invalid(
                "query",
                format!("a rule's query has at most {MAX_STEPS} steps and {MAX_VARIABLES} variables"),
                "alerts.query_invalid",
            ));
        }
        let bytes = serde_json::to_vec(self).map(|v| v.len()).unwrap_or(usize::MAX);
        if bytes > MAX_QUERY_BYTES {
            return Err(invalid(
                "query",
                format!("the query may have at most {MAX_QUERY_BYTES} bytes"),
                "alerts.query_invalid",
            ));
        }
        Ok(())
    }
}

/// How a `frame` series becomes one number.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FrameFunction {
    Last,
    Min,
    Max,
    Mean,
    Sum,
    Count,
}

/// How a field of `documents` becomes one number.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DocumentFunction {
    First,
    Min,
    Max,
    Mean,
    Sum,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DocumentMode {
    /// The number of documents in the result.
    Count,
    /// A field's value over `path`, reduced with `function`.
    Field,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GraphCount {
    Nodes,
    Edges,
    Paths,
}

/// What the reduce step measures on a graph, the "Messgröße" (board Graph088, frame 4). Every
/// measure gives one number; only `countPerLabel` gives one instance per label or edge type.
/// The measures that read a step name it by its id (`step`) and read what that step wrote into
/// the graph, wherever it ran (in the database's library or on the Kalzit server).
///
/// The third group of the board, against a stored baseline ("Vergleichsstand": new and gone
/// nodes, new paths, changed communities, the largest increase), comes with the baseline and is
/// not accepted yet.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GraphMeasure {
    /// Nodes, edges or paths of the result (`count`), optionally only of one label or type.
    #[default]
    Count,
    /// Nodes per label or edges per type (`count`): one instance per label or type.
    CountPerLabel,
    /// The number of communities (or components) a communities step found.
    Communities,
    /// The number of nodes in the largest of them.
    LargestCommunityNodes,
    /// The highest, lowest or mean value, or the sum (`function`), of a number a step attached
    /// to the nodes (`property`, the step's own when absent).
    NodeValue,
    /// The number of nodes whose value is above or below (`beyond`) `threshold`.
    NodesBeyond,
    /// The cycles a cycles step listed.
    Cycles,
    /// The edges a bridges step marked as bridges.
    Bridges,
    /// The nodes an articulation points step marked.
    ArticulationPoints,
}

impl GraphMeasure {
    fn is_count(&self) -> bool {
        *self == GraphMeasure::Count
    }

    /// Whether the measure reads a step of the rule's query.
    pub fn reads_step(self) -> bool {
        !matches!(self, GraphMeasure::Count | GraphMeasure::CountPerLabel)
    }

    /// The stored name (`largestCommunityNodes`).
    pub fn name(self) -> &'static str {
        match self {
            GraphMeasure::Count => "count",
            GraphMeasure::CountPerLabel => "countPerLabel",
            GraphMeasure::Communities => "communities",
            GraphMeasure::LargestCommunityNodes => "largestCommunityNodes",
            GraphMeasure::NodeValue => "nodeValue",
            GraphMeasure::NodesBeyond => "nodesBeyond",
            GraphMeasure::Cycles => "cycles",
            GraphMeasure::Bridges => "bridges",
            GraphMeasure::ArticulationPoints => "articulationPoints",
        }
    }
}

/// How the values a step attached to the nodes become one number (`nodeValue`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeFunction {
    Max,
    Min,
    Mean,
    Sum,
}

/// Which side of the threshold counts (`nodesBeyond`): strictly above or strictly below.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Beyond {
    Above,
    Below,
}

/// The reduce step of a `graph` result: a measure and what it needs.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GraphReduce {
    #[serde(default, skip_serializing_if = "GraphMeasure::is_count")]
    pub measure: GraphMeasure,
    /// What `count` and `countPerLabel` count.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<GraphCount>,
    /// `count` only: keeps only nodes with that label or edges of that type.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The id of the step a measure reads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    /// `nodeValue` and `nodesBeyond`: the node property the step wrote; its first when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub property: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub function: Option<NodeFunction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beyond: Option<Beyond>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold: Option<f64>,
}

impl GraphReduce {
    /// A count of nodes, edges or paths, optionally of one label or edge type.
    pub fn count(count: GraphCount, label: Option<&str>) -> Self {
        Self { count: Some(count), label: label.map(str::to_string), ..Self::default() }
    }

    /// A measure that reads the step `step`.
    pub fn of_step(measure: GraphMeasure, step: &str) -> Self {
        Self { measure, step: Some(step.to_string()), ..Self::default() }
    }
}

/// The reduce step, by the shape of the query's result. Its JSON carries `shape`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "shape", rename_all = "camelCase", deny_unknown_fields)]
pub enum Reduce {
    /// Each series (numeric field with its labels) becomes an instance.
    Frame { function: FrameFunction },
    /// One instance per rule.
    #[serde(rename_all = "camelCase")]
    Documents {
        mode: DocumentMode,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        function: Option<DocumentFunction>,
    },
    /// One instance per rule, but one per label or edge type for `countPerLabel`.
    Graph(GraphReduce),
}

const MAX_PATH_CHARS: usize = 256;
const MAX_GRAPH_LABEL_CHARS: usize = 128;
const MAX_STEP_ID_CHARS: usize = 64;

/// What a graph step leaves in the graph that a measure can read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StepOutput {
    /// A community or component number per node, under this property.
    Partition(String),
    /// Numbers per node, under these properties (the first is the step's main one).
    Numbers(Vec<String>),
    /// A true or false per edge.
    EdgeFlag(String),
    /// A true or false per node.
    NodeFlag(String),
    /// Cycles as the graph's paths, and a flag per node.
    Cycles(String),
    /// Nothing a measure reads.
    Other,
}

/// What `kind` leaves in the graph, under the names it writes (its `name`, else its default).
pub fn step_output(kind: &crate::analysis::StepKind) -> StepOutput {
    use crate::analysis::{AlongWhat, CommunityAlgorithm, StepKind};
    let named = |given: &Option<String>, default: &str| given.clone().unwrap_or_else(|| default.to_string());
    match kind {
        StepKind::Communities { algorithm, name, .. } => {
            let components =
                matches!(algorithm, CommunityAlgorithm::WeaklyConnected | CommunityAlgorithm::StronglyConnected);
            StepOutput::Partition(named(name, if components { "component" } else { "community" }))
        }
        StepKind::Degree { name, .. } => StepOutput::Numbers(vec![named(name, "degree")]),
        StepKind::Centrality { measure, name, .. } => {
            StepOutput::Numbers(vec![named(name, crate::analysis::algo::measure_name(*measure))])
        }
        StepKind::KCore { name, .. } => StepOutput::Numbers(vec![named(name, "core")]),
        StepKind::Triangles { name, clustering, .. } => {
            StepOutput::Numbers(vec![named(name, "triangles"), named(clustering, "clustering")])
        }
        StepKind::Reachable { name, .. } => StepOutput::Numbers(vec![named(name, "distance")]),
        StepKind::Paths { name, .. } => StepOutput::Numbers(vec![named(name, "path_order")]),
        StepKind::AggregateAlong { along: AlongWhat::Neighbours, name, .. } => StepOutput::Numbers(vec![name.clone()]),
        StepKind::Bridges { name, .. } => StepOutput::EdgeFlag(named(name, "bridge")),
        StepKind::ArticulationPoints { name, .. } => StepOutput::NodeFlag(named(name, "articulation")),
        StepKind::Cycles { name, .. } => StepOutput::Cycles(named(name, "in_cycle")),
        _ => StepOutput::Other,
    }
}

/// Whether a step that leaves `output` is one `measure` reads.
fn fits(measure: GraphMeasure, output: &StepOutput) -> bool {
    match measure {
        GraphMeasure::Count | GraphMeasure::CountPerLabel => true,
        GraphMeasure::Communities | GraphMeasure::LargestCommunityNodes => matches!(output, StepOutput::Partition(_)),
        GraphMeasure::NodeValue | GraphMeasure::NodesBeyond => matches!(output, StepOutput::Numbers(_)),
        GraphMeasure::Cycles => matches!(output, StepOutput::Cycles(_)),
        GraphMeasure::Bridges => matches!(output, StepOutput::EdgeFlag(_)),
        GraphMeasure::ArticulationPoints => matches!(output, StepOutput::NodeFlag(_)),
    }
}

/// The steps of a rule's query: steps of its one query (`A`) that run with it, graph and trace
/// steps only, as the scheduled evaluation runs them.
pub fn rule_steps(steps: &[Value]) -> ApiResult<Vec<crate::analysis::Step>> {
    if steps.is_empty() {
        return Ok(Vec::new());
    }
    let frames = std::collections::BTreeSet::from(["A"]);
    let parsed = crate::analysis::check_steps(steps, &frames, "query.steps")
        .map_err(|e| invalid("query", e, "alerts.steps_invalid"))?;
    if let Some(i) = parsed.iter().position(|s| !s.kind.runs_with_query()) {
        return Err(invalid(
            "query",
            format!("query.steps[{i}]: a rule runs graph and trace steps only"),
            "alerts.steps_invalid",
        ));
    }
    Ok(parsed)
}

/// The step a graph measure reads and what it leaves: `None` for the measures that read none.
/// An error when the step is not among `steps` (or disabled), or is not one the measure reads.
pub fn measure_step<'a>(
    graph: &GraphReduce,
    steps: &'a [crate::analysis::Step],
) -> Result<Option<(usize, &'a crate::analysis::Step, StepOutput)>, &'static str> {
    let Some(id) = graph.step.as_deref() else {
        return Ok(None);
    };
    let (index, step) =
        steps.iter().enumerate().find(|(_, s)| s.id == id && !s.disabled).ok_or("alerts.measure_step_missing")?;
    let output = step_output(&step.kind);
    if !fits(graph.measure, &output) {
        return Err("alerts.measure_step_invalid");
    }
    if let (Some(property), StepOutput::Numbers(names)) = (&graph.property, &output)
        && !names.contains(property)
    {
        return Err("alerts.measure_step_invalid");
    }
    Ok(Some((index, step, output)))
}

/// One step of a document field path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PathStep {
    /// `.name`: a key of an object; digits only (`.0`) also index an array.
    Key(String),
    /// `[n]`: an array element.
    Index(usize),
}

/// A document field path, the one syntax for saving and evaluating a rule: `$`, then one or more
/// `.name` steps, each optionally followed by `[n]` indexes (`$.queue.depth`, `$.items[0].price`,
/// `$.items.0.price`). Names are not empty and hold no `.`, `[`, `]`, whitespace or control
/// characters. `None` for anything else (`queue.depth`, `$.a.`, `$.a..b`, `$..a`, `$.a[x]`).
pub fn parse_path(path: &str) -> Option<Vec<PathStep>> {
    if path.chars().count() > MAX_PATH_CHARS {
        return None;
    }
    let rest = path.strip_prefix("$.")?;
    let mut steps = Vec::new();
    for part in rest.split('.') {
        let (name, mut indexes) = match part.find('[') {
            Some(at) => (&part[..at], &part[at..]),
            None => (part, ""),
        };
        if name.is_empty() || name.chars().any(|c| c.is_control() || c.is_whitespace() || c == ']') {
            return None;
        }
        steps.push(PathStep::Key(name.to_string()));
        while !indexes.is_empty() {
            let inner = indexes.strip_prefix('[')?;
            let end = inner.find(']')?;
            let digits = &inner[..end];
            if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            steps.push(PathStep::Index(digits.parse().ok()?));
            indexes = &inner[end + 1..];
        }
    }
    Some(steps)
}

impl Reduce {
    pub fn parse(value: &Value) -> ApiResult<Self> {
        let reduce: Reduce = serde_json::from_value(value.clone())
            .map_err(|e| invalid("reduce", format!("reduce: {e}"), "alerts.reduce_invalid"))?;
        reduce.check()?;
        Ok(reduce)
    }

    fn check(&self) -> ApiResult<()> {
        match self {
            Reduce::Frame { .. } => Ok(()),
            Reduce::Documents { mode: DocumentMode::Count, path: None, function: None } => Ok(()),
            Reduce::Documents { mode: DocumentMode::Count, .. } => {
                Err(invalid("reduce", "counting documents takes no path or function", "alerts.reduce_invalid"))
            }
            Reduce::Documents { mode: DocumentMode::Field, path: Some(path), function: Some(_) } => {
                if parse_path(path).is_some() {
                    Ok(())
                } else {
                    Err(invalid(
                        "reduce",
                        format!("path is a field path like $.queue.depth, at most {MAX_PATH_CHARS} characters"),
                        "alerts.reduce_path_invalid",
                    ))
                }
            }
            Reduce::Documents { mode: DocumentMode::Field, .. } => {
                Err(invalid("reduce", "a field value needs a path and a function", "alerts.reduce_invalid"))
            }
            Reduce::Graph(graph) => graph.check(),
        }
    }

    /// The checks that need the rule's steps: a graph measure that reads a step names one of
    /// them, enabled and of a kind it reads (`alerts.measure_step_missing`,
    /// `alerts.measure_step_invalid`).
    pub fn check_steps(&self, steps: &[crate::analysis::Step]) -> ApiResult<()> {
        let Reduce::Graph(graph) = self else {
            return Ok(());
        };
        measure_step(graph, steps).map(|_| ()).map_err(|reason| {
            let message = if reason == "alerts.measure_step_missing" {
                "the measure reads a step the query does not have (or has turned off)"
            } else {
                "the measure cannot read that step"
            };
            invalid("reduce", message, reason)
        })
    }
}

impl GraphReduce {
    fn check(&self) -> ApiResult<()> {
        let bad = |message: &str| Err(invalid("reduce", message.to_string(), "alerts.reduce_invalid"));
        let text_ok = |text: &str, max: usize| {
            !text.trim().is_empty() && text.chars().count() <= max && !text.chars().any(char::is_control)
        };
        if let Some(label) = &self.label
            && !text_ok(label, MAX_GRAPH_LABEL_CHARS)
        {
            return bad(&format!("label needs 1 to {MAX_GRAPH_LABEL_CHARS} characters"));
        }
        if let Some(step) = &self.step
            && !text_ok(step, MAX_STEP_ID_CHARS)
        {
            return bad(&format!("step is a step id of 1 to {MAX_STEP_ID_CHARS} characters"));
        }
        if let Some(property) = &self.property
            && !text_ok(property, MAX_GRAPH_LABEL_CHARS)
        {
            return bad(&format!("property needs 1 to {MAX_GRAPH_LABEL_CHARS} characters"));
        }
        let has = (
            self.count.is_some(),
            self.label.is_some(),
            self.step.is_some(),
            self.property.is_some(),
            self.function.is_some(),
            self.beyond.is_some() || self.threshold.is_some(),
        );
        match self.measure {
            GraphMeasure::Count => match (self.count, has) {
                (Some(GraphCount::Paths), (_, true, ..)) => bad("paths are counted without a label"),
                (Some(_), (_, _, false, false, false, false)) => Ok(()),
                _ => bad("counting takes count (nodes, edges or paths) and an optional label only"),
            },
            GraphMeasure::CountPerLabel => match (self.count, has) {
                (Some(GraphCount::Nodes | GraphCount::Edges), (_, false, false, false, false, false)) => Ok(()),
                _ => bad("counting per label or type takes count (nodes or edges) only"),
            },
            GraphMeasure::NodeValue => match has {
                (false, false, true, _, true, false) => Ok(()),
                _ => bad("a node value takes step, function and an optional property"),
            },
            GraphMeasure::NodesBeyond => match (has, self.beyond, self.threshold) {
                ((false, false, true, _, false, true), Some(_), Some(t)) if t.is_finite() => Ok(()),
                _ => bad("nodes beyond a threshold take step, beyond, a finite threshold and an optional property"),
            },
            GraphMeasure::Communities
            | GraphMeasure::LargestCommunityNodes
            | GraphMeasure::Cycles
            | GraphMeasure::Bridges
            | GraphMeasure::ArticulationPoints => match has {
                (false, false, true, false, false, false) => Ok(()),
                _ => bad("this measure takes the step it reads only"),
            },
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Op {
    Gt,
    Gte,
    Lt,
    Lte,
    Eq,
    Ne,
    /// Below `low` or above `high`.
    Outside,
    /// From `low` to `high`, both included.
    Inside,
}

/// The condition against fixed numbers: `value` for the comparisons, `low` and `high` for
/// `outside` and `inside`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Condition {
    pub op: Op,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub low: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub high: Option<f64>,
}

impl Condition {
    pub fn parse(value: &Value) -> ApiResult<Self> {
        let condition: Condition = serde_json::from_value(value.clone())
            .map_err(|e| invalid("condition", format!("condition: {e}"), "alerts.condition_invalid"))?;
        let finite = |v: Option<f64>| v.is_some_and(f64::is_finite);
        let ok = match condition.op {
            Op::Outside | Op::Inside => {
                condition.value.is_none()
                    && finite(condition.low)
                    && finite(condition.high)
                    && condition.low < condition.high
            }
            _ => finite(condition.value) && condition.low.is_none() && condition.high.is_none(),
        };
        if !ok {
            return Err(invalid(
                "condition",
                "a comparison takes one finite value; outside and inside take low below high",
                "alerts.condition_invalid",
            ));
        }
        Ok(condition)
    }

    /// Whether `x` meets the condition.
    pub fn holds(&self, x: f64) -> bool {
        let value = self.value.unwrap_or(f64::NAN);
        let (low, high) = (self.low.unwrap_or(f64::NAN), self.high.unwrap_or(f64::NAN));
        match self.op {
            Op::Gt => x > value,
            Op::Gte => x >= value,
            Op::Lt => x < value,
            Op::Lte => x <= value,
            Op::Eq => x == value,
            Op::Ne => x != value,
            Op::Outside => x < low || x > high,
            Op::Inside => x >= low && x <= high,
        }
    }
}

/// What a rule's instance becomes when the query has no data.
pub const NO_DATA_STATES: &[&str] = &["no_data", "ok", "firing"];
/// What it becomes when the evaluation fails: the error state, or the last state kept.
pub const ERROR_STATES: &[&str] = &["error", "keep"];
/// The states of an instance.
pub const STATES: &[&str] = &["ok", "pending", "firing", "no_data", "error"];

pub const MAX_LABELS: usize = 20;
const MAX_LABEL_NAME_CHARS: usize = 64;
const MAX_LABEL_VALUE_CHARS: usize = 256;
/// Every instance carries the rule's name under this label; rules cannot set it themselves.
pub const RULE_NAME_LABEL: &str = "alertname";

/// A label name: a letter or `_`, then letters, digits and `_`.
/// Locks the rule's row inside the caller's transaction (as an evaluation does first) and checks
/// the right to query the source it has now, read through the transaction (it may hold
/// `lock_org`, so it must not wait for a second connection): a change that read the rule before
/// another one moved it is checked against the source it moved to. The data source rights of
/// admins never rest on their reach into team content, so nothing is audited here. Answers that
/// source; `checked` is the source already checked, for which nothing is read again.
pub async fn lock_and_check_source(
    conn: &mut sqlx::AnyConnection,
    ctx: &crate::authz::OrgCtx,
    rule_id: &str,
    checked: &str,
) -> crate::error::ApiResult<String> {
    sqlx::query("UPDATE alert_rules SET version = version WHERE id = $1").bind(rule_id).execute(&mut *conn).await?;
    let (locked,): (String,) = sqlx::query_as("SELECT datasource_id FROM alert_rules WHERE id = $1")
        .bind(rule_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(crate::error::ApiError::not_found)?;
    if locked != checked {
        let access = crate::authz::DatasourceAccess::load_in(&mut *conn, ctx).await?;
        if !access.allows(crate::authz::Permission::DatasourcesQuery, &locked) {
            return Err(crate::error::ApiError::forbidden(
                "changing this rule needs the right to query its data source",
            )
            .because("alerts.datasource_forbidden"));
        }
    }
    Ok(locked)
}

pub fn is_label_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
        && name.len() <= MAX_LABEL_NAME_CHARS
}

pub fn check_labels(labels: &BTreeMap<String, String>) -> ApiResult<()> {
    if labels.len() > MAX_LABELS {
        return Err(invalid("labels", format!("a rule has at most {MAX_LABELS} labels"), "alerts.labels_invalid"));
    }
    for (name, value) in labels {
        if !is_label_name(name) || name == RULE_NAME_LABEL || name.starts_with("__") {
            return Err(invalid(
                "labels",
                format!("{name} is not a label name (letters, digits and _, not alertname or __...)"),
                "alerts.labels_invalid",
            ));
        }
        if value.is_empty() || value.chars().count() > MAX_LABEL_VALUE_CHARS || value.chars().any(char::is_control) {
            return Err(invalid(
                "labels",
                format!("the value of {name} needs 1 to {MAX_LABEL_VALUE_CHARS} characters"),
                "alerts.labels_invalid",
            ));
        }
    }
    Ok(())
}

pub fn invalid(field: &'static str, message: impl Into<String>, reason: &'static str) -> ApiError {
    ApiError::validation(message).with_field(field).because(reason)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reduce_steps_follow_the_shape() {
        for ok in [
            json!({ "shape": "frame", "function": "last" }),
            json!({ "shape": "documents", "mode": "count" }),
            json!({ "shape": "documents", "mode": "field", "path": "$.queue.depth", "function": "max" }),
            json!({ "shape": "graph", "count": "paths" }),
            json!({ "shape": "graph", "count": "nodes", "label": "Dienst" }),
        ] {
            let parsed = Reduce::parse(&ok).unwrap_or_else(|e| panic!("{ok}: {}", e.message));
            assert_eq!(serde_json::to_value(&parsed).unwrap(), ok, "round trip");
        }
        for bad in [
            json!({ "function": "last" }),
            json!({ "shape": "frame", "function": "median" }),
            json!({ "shape": "frame", "function": "last", "extra": 1 }),
            json!({ "shape": "documents", "mode": "count", "path": "$.a" }),
            json!({ "shape": "documents", "mode": "field", "function": "max" }),
            json!({ "shape": "documents", "mode": "field", "path": "queue.depth", "function": "max" }),
            json!({ "shape": "documents", "mode": "field", "path": "$.a", "function": "count" }),
            json!({ "shape": "graph", "count": "paths", "label": "X" }),
            json!({ "shape": "graph", "count": "edges", "label": " " }),
            json!({ "shape": "table" }),
        ] {
            assert!(Reduce::parse(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn graph_measures_take_what_they_need_only() {
        for ok in [
            json!({ "shape": "graph", "measure": "countPerLabel", "count": "nodes" }),
            json!({ "shape": "graph", "measure": "countPerLabel", "count": "edges" }),
            json!({ "shape": "graph", "measure": "communities", "step": "s1" }),
            json!({ "shape": "graph", "measure": "largestCommunityNodes", "step": "s1" }),
            json!({ "shape": "graph", "measure": "nodeValue", "step": "s2", "function": "max" }),
            json!({ "shape": "graph", "measure": "nodeValue", "step": "s2", "function": "mean", "property": "clustering" }),
            json!({ "shape": "graph", "measure": "nodesBeyond", "step": "s2", "beyond": "above", "threshold": 20.0 }),
            json!({ "shape": "graph", "measure": "cycles", "step": "s3" }),
            json!({ "shape": "graph", "measure": "bridges", "step": "s3" }),
            json!({ "shape": "graph", "measure": "articulationPoints", "step": "s3" }),
        ] {
            let parsed = Reduce::parse(&ok).unwrap_or_else(|e| panic!("{ok}: {}", e.message));
            assert_eq!(serde_json::to_value(&parsed).unwrap(), ok, "round trip");
        }
        // A count stays the JSON of 0.7.0.
        let count = Reduce::Graph(GraphReduce::count(GraphCount::Nodes, Some("Dienst")));
        assert_eq!(
            serde_json::to_value(&count).unwrap(),
            json!({ "shape": "graph", "count": "nodes", "label": "Dienst" })
        );
        for bad in [
            json!({ "shape": "graph" }),
            json!({ "shape": "graph", "count": "nodes", "step": "s1" }),
            json!({ "shape": "graph", "measure": "countPerLabel", "count": "paths" }),
            json!({ "shape": "graph", "measure": "countPerLabel", "count": "nodes", "label": "Konto" }),
            json!({ "shape": "graph", "measure": "communities" }),
            json!({ "shape": "graph", "measure": "communities", "step": "s1", "function": "max" }),
            json!({ "shape": "graph", "measure": "nodeValue", "step": "s2" }),
            json!({ "shape": "graph", "measure": "nodeValue", "step": "s2", "function": "median" }),
            json!({ "shape": "graph", "measure": "nodesBeyond", "step": "s2", "beyond": "above" }),
            json!({ "shape": "graph", "measure": "nodesBeyond", "step": "s2", "threshold": 1 }),
            json!({ "shape": "graph", "measure": "cycles", "step": "" }),
            json!({ "shape": "graph", "measure": "newNodes", "step": "s1" }),
            json!({ "shape": "graph", "measure": "cycles", "step": "s3", "extra": 1 }),
        ] {
            assert!(Reduce::parse(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_measure_names_a_step_of_the_rule_that_it_reads() {
        let steps = rule_steps(&[
            json!({ "id": "c", "type": "communities", "frame": "A", "algorithm": "louvain" }),
            json!({ "id": "t", "type": "triangles", "frame": "A" }),
            json!({ "id": "p", "type": "centrality", "frame": "A", "measure": "pageRank", "name": "rang" }),
            json!({ "id": "off", "type": "degree", "frame": "A", "disabled": true }),
        ])
        .unwrap();
        let check =
            |reduce: Value| Reduce::parse(&reduce).unwrap().check_steps(&steps).map_err(|e| e.reason.map(|r| r.code));
        assert!(check(json!({ "shape": "graph", "measure": "largestCommunityNodes", "step": "c" })).is_ok());
        assert!(check(json!({ "shape": "graph", "measure": "nodeValue", "step": "p", "function": "max" })).is_ok());
        assert!(
            check(
                json!({ "shape": "graph", "measure": "nodeValue", "step": "p", "function": "max", "property": "rang" })
            )
            .is_ok()
        );
        assert!(
            check(json!({ "shape": "graph", "measure": "nodeValue", "step": "t", "function": "max", "property": "clustering" }))
                .is_ok()
        );
        assert!(check(json!({ "shape": "graph", "count": "nodes" })).is_ok());
        let reason = |r: Result<(), Option<String>>| r.unwrap_err();
        for (reduce, want) in [
            (json!({ "shape": "graph", "measure": "communities", "step": "nope" }), "alerts.measure_step_missing"),
            (
                json!({ "shape": "graph", "measure": "nodeValue", "step": "off", "function": "max" }),
                "alerts.measure_step_missing",
            ),
            (json!({ "shape": "graph", "measure": "communities", "step": "t" }), "alerts.measure_step_invalid"),
            (json!({ "shape": "graph", "measure": "cycles", "step": "c" }), "alerts.measure_step_invalid"),
            (
                json!({ "shape": "graph", "measure": "nodeValue", "step": "p", "function": "max", "property": "pagerank" }),
                "alerts.measure_step_invalid",
            ),
        ] {
            assert_eq!(reason(check(reduce.clone())).as_deref(), Some(want), "{reduce}");
        }
        // Rules run graph and trace steps with their query, nothing else.
        let table = rule_steps(&[json!({ "id": "x", "type": "limit", "frame": "A", "count": 5 })]);
        assert_eq!(table.unwrap_err().reason.map(|r| r.code).as_deref(), Some("alerts.steps_invalid"));
        let other_query = rule_steps(&[json!({ "id": "x", "type": "degree", "frame": "B" })]);
        assert!(other_query.is_err());
    }

    #[test]
    fn paths_have_one_syntax() {
        use PathStep::{Index, Key};
        let key = |k: &str| Key(k.to_string());
        assert_eq!(parse_path("$.queue.depth"), Some(vec![key("queue"), key("depth")]));
        assert_eq!(parse_path("$.items[0].price"), Some(vec![key("items"), Index(0), key("price")]));
        assert_eq!(parse_path("$.m[1][2]"), Some(vec![key("m"), Index(1), Index(2)]));
        assert_eq!(parse_path("$.items.0"), Some(vec![key("items"), key("0")]));
        assert_eq!(parse_path("$.straße"), Some(vec![key("straße")]));
        for bad in [
            "",
            "$",
            "$.",
            "queue.depth",
            "$.a.",
            "$.a..b",
            "$..a",
            "$.[0]",
            "$.a[]",
            "$.a[x]",
            "$.a[0",
            "$.a]",
            "$.a b",
            "$.a[0]b",
            "$.a\n",
        ] {
            assert_eq!(parse_path(bad), None, "{bad:?}");
            let reduce = json!({ "shape": "documents", "mode": "field", "path": bad, "function": "max" });
            assert!(Reduce::parse(&reduce).is_err(), "{bad:?}");
        }
        assert_eq!(parse_path(&format!("$.{}", "a".repeat(MAX_PATH_CHARS))), None);
    }

    #[test]
    fn conditions_take_one_value_or_two_bounds() {
        let gt = Condition::parse(&json!({ "op": "gt", "value": 1.5 })).unwrap();
        assert!(gt.holds(1.84) && !gt.holds(1.5));
        let outside = Condition::parse(&json!({ "op": "outside", "low": 10, "high": 20 })).unwrap();
        assert!(outside.holds(9.0) && outside.holds(21.0) && !outside.holds(10.0));
        let inside = Condition::parse(&json!({ "op": "inside", "low": 10, "high": 20 })).unwrap();
        assert!(inside.holds(10.0) && inside.holds(20.0) && !inside.holds(20.5));
        for bad in [
            json!({ "op": "gt" }),
            json!({ "op": "gt", "value": 1, "low": 0 }),
            json!({ "op": "inside", "low": 5, "high": 5 }),
            json!({ "op": "inside", "value": 1, "low": 0, "high": 2 }),
            json!({ "op": "between", "value": 1 }),
            json!({ "op": "eq", "value": "1" }),
        ] {
            assert!(Condition::parse(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn labels_are_names_and_short_values() {
        let ok: BTreeMap<String, String> = [("team".into(), "lager".into()), ("_x1".into(), "ä".into())].into();
        assert!(check_labels(&ok).is_ok());
        for (name, value) in [("alertname", "x"), ("1a", "x"), ("a-b", "x"), ("__x", "x"), ("a", ""), ("a", "x\ny")] {
            let bad: BTreeMap<String, String> = [(name.to_string(), value.to_string())].into();
            assert!(check_labels(&bad).is_err(), "{name}={value:?}");
        }
        let many: BTreeMap<String, String> = (0..=MAX_LABELS).map(|i| (format!("l{i}"), "v".to_string())).collect();
        assert!(check_labels(&many).is_err());
    }
}
