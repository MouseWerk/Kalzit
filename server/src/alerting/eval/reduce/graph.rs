//! The measures of a `graph` result (board Graph088, frame 4; `rule::GraphMeasure`): counts,
//! counts per label or edge type, and the measures that read what a step of the rule's query
//! wrote into the graph (communities, a number per node, cycles, bridges, articulation points).
//!
//! A step writes the same properties wherever it ran, in the database's library or on the Kalzit
//! server (`analysis::algo`, "Where a step runs"), so a measure reads the result alone; where the
//! step ran is only reported ([`MeasureStep`]). Nothing here names a node: instances are one per
//! rule, or one per label or edge type for `countPerLabel`, never one per node.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use serde_json::Value;

use super::{Acc, Reduced, Reduction, SeriesValue, check_data_labels, checked, number};
use crate::alerting::eval::{EvalError, Labels};
use crate::alerting::rule::{self, Beyond, GraphCount, GraphMeasure, GraphReduce, NodeFunction, StepOutput};
use crate::shapes::{GraphSet, RanIn, StepPlace};

/// The label of a `countPerLabel` instance counting nodes: the node label it counts.
pub const NODE_LABEL: &str = "label";
/// The label of a `countPerLabel` instance counting edges: the edge type it counts.
pub const EDGE_TYPE_LABEL: &str = "type";

/// What the graph measures read besides the result: the rule's steps (for the property a step
/// writes) and where each of them ran, with its summary.
#[derive(Clone, Copy, Debug, Default)]
pub struct StepsRan<'a> {
    pub steps: &'a [crate::analysis::Step],
    pub places: &'a [StepPlace],
}

/// The step a measure read: its id, its place in the list (from 1) and where it ran.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasureStep {
    pub id: String,
    pub position: usize,
    /// `null` when the step did not report where it ran.
    pub ran_in: Option<RanIn>,
    /// Why it ran on the Kalzit server (`algorithm.no_library`, ...).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

pub(super) fn reduce_graph(
    spec: &GraphReduce,
    graph: &GraphSet,
    ran: StepsRan<'_>,
    max_instances: usize,
) -> Result<Reduction, EvalError> {
    let truncated = graph.truncated.as_ref().map(|t| EvalError::truncated(Some(t.limit), t.reason.as_deref()));
    let one = |value: Reduced| vec![SeriesValue { labels: Labels::new(), field: String::new(), value }];
    // Every measure but the plain count is wrong on a graph the source cut: never a lower bound.
    if spec.measure != GraphMeasure::Count
        && let Some(cut) = truncated.clone()
    {
        return Err(cut);
    }
    match spec.measure {
        GraphMeasure::Count => {
            let count = spec.count.ok_or(EvalError::InvalidRule)?;
            Ok(Reduction {
                series: one(Reduced::Value(count_graph(count, spec.label.as_deref(), graph)?)),
                truncated,
                ..Reduction::default()
            })
        }
        GraphMeasure::CountPerLabel => {
            let count = spec.count.ok_or(EvalError::InvalidRule)?;
            Ok(Reduction { series: per_label(count, graph, max_instances)?, ..Reduction::default() })
        }
        measure => {
            // Saving refuses a measure without its step; a stored rule changed outside the API,
            // or a step turned off since, leaves nothing to measure: no data.
            let Ok(Some((index, step, output))) = rule::measure_step(spec, ran.steps) else {
                return Ok(Reduction { series: one(Reduced::NoValue), ..Reduction::default() });
            };
            let place = ran.places.iter().find(|p| p.id == step.id);
            let used = MeasureStep {
                id: step.id.clone(),
                position: index + 1,
                ran_in: place.map(|p| p.ran_in),
                reason: place.and_then(|p| p.reason.clone()),
            };
            let (value, cut) = measure_of(measure, spec, &output, graph, place)?;
            Ok(Reduction { series: one(value), truncated: cut, step: Some(used), ..Reduction::default() })
        }
    }
}

pub(super) fn count_graph(count: GraphCount, label: Option<&str>, graph: &GraphSet) -> Result<f64, EvalError> {
    let n = match (count, label) {
        (GraphCount::Nodes, None) => graph.nodes.len(),
        (GraphCount::Nodes, Some(label)) => graph.nodes.iter().filter(|n| n.labels.iter().any(|l| l == label)).count(),
        (GraphCount::Edges, None) => graph.edges.len(),
        (GraphCount::Edges, Some(t)) => graph.edges.iter().filter(|e| e.edge_type == t).count(),
        // A result without paths is not "zero paths": the query returned none to count.
        (GraphCount::Paths, _) => graph.paths.as_ref().ok_or(EvalError::NoPaths)?.len(),
    };
    Ok(n as f64)
}

/// One series per node label (or edge type): those the schema names count 0 when no node has
/// them, a node with two labels counts for both.
fn per_label(count: GraphCount, graph: &GraphSet, max_instances: usize) -> Result<Vec<SeriesValue>, EvalError> {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    let key = match count {
        GraphCount::Nodes => {
            for label in &graph.schema.labels {
                counts.entry(label).or_default();
            }
            for node in &graph.nodes {
                let mut seen: Vec<&str> = Vec::with_capacity(node.labels.len());
                for label in &node.labels {
                    if !seen.contains(&label.as_str()) {
                        seen.push(label);
                        *counts.entry(label).or_default() += 1;
                    }
                }
            }
            NODE_LABEL
        }
        GraphCount::Edges => {
            for edge_type in &graph.schema.edge_types {
                counts.entry(edge_type).or_default();
            }
            for edge in &graph.edges {
                *counts.entry(&edge.edge_type).or_default() += 1;
            }
            EDGE_TYPE_LABEL
        }
        GraphCount::Paths => return Err(EvalError::InvalidRule),
    };
    if counts.len() > max_instances {
        return Err(EvalError::TooManySeries { limit: max_instances });
    }
    let mut series = Vec::with_capacity(counts.len());
    for (name, n) in counts {
        let labels: Labels = [(key.to_string(), name.to_string())].into();
        check_data_labels(&labels)?;
        series.push(SeriesValue { labels, field: String::new(), value: Reduced::Value(n as f64) });
    }
    Ok(series)
}

/// The value of a measure that reads a step, and the mark of a list the step cut.
fn measure_of(
    measure: GraphMeasure,
    spec: &GraphReduce,
    output: &StepOutput,
    graph: &GraphSet,
    place: Option<&StepPlace>,
) -> Result<(Reduced, Option<EvalError>), EvalError> {
    // 0 nodes are a value; nodes of which none carries the step's property are no data (the
    // step was turned off, or its property was renamed).
    let none_or_zero = |items: usize| if items == 0 { Reduced::Value(0.0) } else { Reduced::NoValue };
    Ok(match (measure, output) {
        (GraphMeasure::Communities | GraphMeasure::LargestCommunityNodes, StepOutput::Partition(property)) => {
            let mut sizes: HashMap<String, usize> = HashMap::new();
            for node in &graph.nodes {
                match node.properties.get(property) {
                    None | Some(Value::Null) => {}
                    Some(value) => *sizes.entry(value.to_string()).or_default() += 1,
                }
            }
            let value = if sizes.is_empty() {
                none_or_zero(graph.nodes.len())
            } else if measure == GraphMeasure::Communities {
                Reduced::Value(sizes.len() as f64)
            } else {
                Reduced::Value(sizes.values().copied().max().unwrap_or(0) as f64)
            };
            (value, None)
        }
        (GraphMeasure::NodeValue | GraphMeasure::NodesBeyond, StepOutput::Numbers(names)) => {
            let property = spec.property.as_deref().or(names.first().map(String::as_str)).unwrap_or_default();
            let mut acc = Acc::default();
            let mut beyond = 0usize;
            let threshold = spec.threshold.unwrap_or(f64::NAN);
            for node in &graph.nodes {
                let Some(value) = node.properties.get(property) else { continue };
                let Some(v) = number(value, false, property)? else { continue };
                acc.push(v, None);
                let counts = match spec.beyond {
                    Some(Beyond::Above) => v > threshold,
                    Some(Beyond::Below) => v < threshold,
                    None => false,
                };
                if counts {
                    beyond += 1;
                }
            }
            let value = if measure == GraphMeasure::NodesBeyond {
                if acc.count == 0 { none_or_zero(graph.nodes.len()) } else { Reduced::Value(beyond as f64) }
            } else if acc.count == 0 {
                // The highest value of no node is no number to compare, also for a sum.
                Reduced::NoValue
            } else {
                let function = spec.function.ok_or(EvalError::InvalidRule)?;
                checked(Reduced::Value(node_value(&acc, function)), property)?
            };
            (value, None)
        }
        (GraphMeasure::ArticulationPoints, StepOutput::NodeFlag(property)) => {
            let flags: Vec<bool> =
                graph.nodes.iter().filter_map(|n| n.properties.get(property).and_then(Value::as_bool)).collect();
            let value = if flags.is_empty() {
                none_or_zero(graph.nodes.len())
            } else {
                Reduced::Value(flags.iter().filter(|f| **f).count() as f64)
            };
            (value, None)
        }
        (GraphMeasure::Bridges, StepOutput::EdgeFlag(property)) => {
            let flags: Vec<bool> =
                graph.edges.iter().filter_map(|e| e.properties.get(property).and_then(Value::as_bool)).collect();
            let value = if flags.is_empty() {
                none_or_zero(graph.edges.len())
            } else {
                Reduced::Value(flags.iter().filter(|f| **f).count() as f64)
            };
            (value, None)
        }
        (GraphMeasure::Cycles, StepOutput::Cycles(_)) => cycles(place),
        _ => (Reduced::NoValue, None),
    })
}

fn node_value(acc: &Acc, function: NodeFunction) -> f64 {
    match function {
        NodeFunction::Max => acc.max,
        NodeFunction::Min => acc.min,
        NodeFunction::Mean => acc.mean(),
        NodeFunction::Sum => acc.sum,
    }
}

/// The cycles the step found, from its summary: the step lists at most its `maxCount`, so a
/// list it cut gives a lower bound, marked as cut (`cycles.limit`) like a cut count.
fn cycles(place: Option<&StepPlace>) -> (Reduced, Option<EvalError>) {
    let Some(summary) = place.and_then(|p| p.summary.as_ref()).filter(|s| s.key == "analysis.summary.cycles") else {
        return (Reduced::NoValue, None);
    };
    let Some(count) = summary.values.get("count").and_then(Value::as_f64) else {
        return (Reduced::NoValue, None);
    };
    let cut = summary.values.get("cut").and_then(Value::as_bool) == Some(true);
    let limit = summary.values.get("maxCount").and_then(Value::as_u64).and_then(|l| u32::try_from(l).ok());
    (Reduced::Value(count), cut.then(|| EvalError::truncated(limit, Some("cycles.limit"))))
}

#[cfg(test)]
mod tests;
