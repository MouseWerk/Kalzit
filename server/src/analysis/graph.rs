//! Graph steps on the server: counts per label and per edge type, the degree distribution, the
//! top nodes by degree, shared neighbours, the degree as a property, a filtered subgraph and the
//! projection of nodes or edges into a frame
//! (docs/api/settings-dashboards.md, "Graph steps"). The same steps run in the database where the
//! source can (`pushdown.rs`), and in the browser for a preview (`ui/src/analysis/graphSteps.ts`);
//! the server and the browser pass the graph cases of `conformance.json`.
//!
//! Orders are fixed so every engine answers the same rows: counts largest first, then by name;
//! names and node ids compare by UTF-16 code units, as Neo4j compares text.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde_json::Value;

use super::steps::Control;
use super::{Direction, PropertyFilter, PropertyOp, StepKind};
use crate::datasources::detail::Detail;
use crate::shapes::{Edge, Field, FieldType, Frame, FrameMeta, GraphSchema, GraphSet, Node};

/// What a graph step makes: a frame, or a smaller graph.
#[derive(Clone, Debug, PartialEq)]
pub enum GraphOut {
    Frame(Frame),
    Graph(GraphSet),
}

/// Text in the order Neo4j sorts it: by UTF-16 code units.
pub fn text_order(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Optional text, the missing last (as `ORDER BY ... ASC` in Cypher).
fn optional_order(a: &Option<String>, b: &Option<String>) -> Ordering {
    match (a, b) {
        (Some(a), Some(b)) => text_order(a, b),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn field(name: &str, field_type: FieldType, values: Vec<Value>) -> Field {
    Field { name: name.to_string(), field_type, unit: None, values, labels: None }
}

/// A frame made from a graph keeps the graph's notices; a cut graph marks the frame cut.
fn frame(graph: &GraphSet, fields: Vec<Field>) -> Frame {
    let meta = FrameMeta {
        executed_query: None,
        rows_truncated: graph.truncated.is_some(),
        notices: graph.notices.clone().unwrap_or_default(),
    };
    Frame::new(fields).expect("graph steps build fields of equal length").with_meta(meta)
}

fn count(n: usize) -> Value {
    Value::from(n as u64)
}

/// Runs one graph step on `graph`. Steps that are no graph steps are not passed here.
pub fn apply(kind: &StepKind, graph: &GraphSet, control: &Control) -> Result<GraphOut, Detail> {
    apply_summarized(kind, graph, control).map(|(out, _)| out)
}

/// `apply`, with the plain-language summary of an algorithm step (`algo`).
pub fn apply_summarized(
    kind: &StepKind,
    graph: &GraphSet,
    control: &Control,
) -> Result<(GraphOut, Option<crate::shapes::StepSummary>), Detail> {
    if kind.is_algorithm() {
        let (out, summary) = super::algo::apply(kind, graph, control)?;
        return Ok((out, Some(summary)));
    }
    Ok((apply_plain(kind, graph, control)?, None))
}

/// `apply_summarized` on a graph the caller gives away: an algorithm step writes what it found
/// into it instead of copying the whole graph (`algo::apply_owned`). When the step fails, the
/// graph comes back as it was.
pub fn apply_summarized_owned(
    kind: &StepKind,
    graph: GraphSet,
    control: &Control,
) -> Result<(GraphOut, Option<crate::shapes::StepSummary>), super::algo::Refused> {
    if kind.is_algorithm() {
        let (out, summary) = super::algo::apply_owned(kind, graph, control)?;
        return Ok((out, Some(summary)));
    }
    match apply_plain(kind, &graph, control) {
        Ok(out) => Ok((out, None)),
        Err(detail) => Err((Box::new(graph), detail)),
    }
}

fn apply_plain(kind: &StepKind, graph: &GraphSet, control: &Control) -> Result<GraphOut, Detail> {
    Ok(match kind {
        StepKind::CountLabels { .. } => GraphOut::Frame(count_labels(graph)),
        StepKind::CountEdgeTypes { .. } => GraphOut::Frame(count_edge_types(graph)),
        StepKind::DegreeDistribution { direction, .. } => GraphOut::Frame(degree_distribution(graph, *direction)),
        StepKind::TopDegree { n, label, direction, .. } => {
            GraphOut::Graph(top_degree(graph, *n as usize, label.as_deref(), *direction))
        }
        StepKind::SharedNeighbours { label, via, edge_type, min, limit, name, .. } => {
            GraphOut::Frame(shared_neighbours(
                graph,
                &SharedSpec {
                    label,
                    via,
                    edge_type: edge_type.as_deref(),
                    min: *min as usize,
                    limit: *limit as usize,
                    name: name.as_deref(),
                },
                control,
            )?)
        }
        StepKind::ToFrame { columns, rows: Some(rows), label, edge_type, .. } => GraphOut::Frame(
            super::projection::project_graph(graph, *rows, label.as_deref(), edge_type.as_deref(), columns),
        ),
        StepKind::Degree { direction, name, edge_types, weight, .. } => GraphOut::Graph(with_degree(
            graph,
            *direction,
            name.as_deref().unwrap_or("degree"),
            edge_types,
            weight.as_deref(),
        )?),
        StepKind::FilterGraph { labels, edge_types, property, .. } => {
            GraphOut::Graph(filter_graph(graph, labels, edge_types, property.as_ref()))
        }
        _ => unreachable!("only graph steps run on graphs"),
    })
}

fn count_labels(graph: &GraphSet) -> Frame {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for n in &graph.nodes {
        let mut seen = HashSet::new();
        for l in &n.labels {
            if seen.insert(l.as_str()) {
                *counts.entry(l).or_default() += 1;
            }
        }
    }
    let mut rows: Vec<(&str, usize)> = counts.into_iter().collect();
    rows.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| text_order(a.0, b.0)));
    let total = graph.nodes.len() as f64;
    frame(
        graph,
        vec![
            field("label", FieldType::String, rows.iter().map(|(l, _)| Value::from(*l)).collect()),
            field("nodes", FieldType::Number, rows.iter().map(|(_, c)| count(*c)).collect()),
            field(
                "share",
                FieldType::Number,
                rows.iter().map(|(_, c)| super::expr::to_json(super::expr::V::Num(*c as f64 / total))).collect(),
            ),
        ],
    )
}

/// A node's labels joined with `:` (`Kunde:VIP`); none for a node without labels.
fn label_text(n: Option<&&Node>) -> Option<String> {
    n.filter(|n| !n.labels.is_empty()).map(|n| n.labels.join(":"))
}

fn count_edge_types(graph: &GraphSet) -> Frame {
    let nodes: HashMap<&str, &Node> = graph.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut counts: HashMap<(String, Option<String>, Option<String>), usize> = HashMap::new();
    for e in &graph.edges {
        let key = (e.edge_type.clone(), label_text(nodes.get(e.from.as_str())), label_text(nodes.get(e.to.as_str())));
        *counts.entry(key).or_default() += 1;
    }
    let mut rows: Vec<_> = counts.into_iter().collect();
    rows.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| text_order(&a.0.0, &b.0.0))
            .then_with(|| optional_order(&a.0.1, &b.0.1))
            .then_with(|| optional_order(&a.0.2, &b.0.2))
    });
    let text = |v: &Option<String>| v.as_ref().map_or(Value::Null, |s| Value::from(s.as_str()));
    frame(
        graph,
        vec![
            field("type", FieldType::String, rows.iter().map(|r| Value::from(r.0.0.as_str())).collect()),
            field("from", FieldType::String, rows.iter().map(|r| text(&r.0.1)).collect()),
            field("to", FieldType::String, rows.iter().map(|r| text(&r.0.2)).collect()),
            field("edges", FieldType::Number, rows.iter().map(|r| count(r.1)).collect()),
        ],
    )
}

/// The degree of every node, in node order: edges that start (out), end (in) or either (both)
/// there; a loop counts twice for both.
fn degrees(graph: &GraphSet, direction: Direction) -> Vec<usize> {
    let index: HashMap<&str, usize> = graph.nodes.iter().enumerate().map(|(i, n)| (n.id.as_str(), i)).collect();
    let mut out = vec![0; graph.nodes.len()];
    for e in &graph.edges {
        if direction != Direction::In
            && let Some(i) = index.get(e.from.as_str())
        {
            out[*i] += 1;
        }
        if direction != Direction::Out
            && let Some(i) = index.get(e.to.as_str())
        {
            out[*i] += 1;
        }
    }
    out
}

fn degree_distribution(graph: &GraphSet, direction: Direction) -> Frame {
    let mut counts: BTreeMap<usize, usize> = BTreeMap::new();
    for d in degrees(graph, direction) {
        *counts.entry(d).or_default() += 1;
    }
    frame(
        graph,
        vec![
            field("degree", FieldType::Number, counts.keys().map(|d| count(*d)).collect()),
            field("nodes", FieldType::Number, counts.values().map(|c| count(*c)).collect()),
        ],
    )
}

/// The labels, edge types and property keys of a graph, as the graph builder lists them.
pub fn schema_of(nodes: &[Node], edges: &[Edge]) -> GraphSchema {
    // Borrowed names while it reads, so a large graph costs no copy per node or edge; the few
    // distinct ones are copied at the end. `&str` sorts as `String` does.
    let mut edge_types: BTreeSet<&str> = BTreeSet::new();
    let mut keys: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for n in nodes {
        for l in &n.labels {
            let of_label = keys.entry(l.as_str()).or_default();
            for k in n.properties.keys() {
                of_label.insert(k.as_str());
            }
        }
    }
    let mut last: Option<&str> = None;
    for e in edges {
        // Edges of one type often come together.
        if last != Some(e.edge_type.as_str()) {
            edge_types.insert(e.edge_type.as_str());
            last = Some(e.edge_type.as_str());
        }
    }
    GraphSchema {
        labels: keys.keys().map(|l| l.to_string()).collect(),
        edge_types: edge_types.into_iter().map(str::to_string).collect(),
        property_keys: keys
            .into_iter()
            .map(|(l, set)| (l.to_string(), set.into_iter().map(str::to_string).collect()))
            .collect(),
    }
}

/// The suggested edges (`GraphSet::suggested`) whose two ends a step kept.
fn kept_suggestions(graph: &GraphSet, kept: &HashSet<&str>) -> Option<Vec<Edge>> {
    graph.suggested.as_ref().map(|list| {
        list.iter().filter(|e| kept.contains(e.from.as_str()) && kept.contains(e.to.as_str())).cloned().collect()
    })
}

fn top_degree(graph: &GraphSet, n: usize, label: Option<&str>, direction: Direction) -> GraphSet {
    let deg = degrees(graph, direction);
    let mut ranked: Vec<usize> = (0..graph.nodes.len())
        .filter(|i| label.is_none_or(|l| graph.nodes[*i].labels.iter().any(|x| x == l)))
        .collect();
    ranked.sort_by(|a, b| deg[*b].cmp(&deg[*a]).then_with(|| text_order(&graph.nodes[*a].id, &graph.nodes[*b].id)));
    ranked.truncate(n);
    let nodes: Vec<Node> = ranked.iter().map(|i| graph.nodes[*i].clone()).collect();
    let kept: HashSet<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
    let edges: Vec<Edge> = graph
        .edges
        .iter()
        .filter(|e| kept.contains(e.from.as_str()) && kept.contains(e.to.as_str()))
        .cloned()
        .collect();
    let suggested = kept_suggestions(graph, &kept);
    GraphSet {
        schema: schema_of(&nodes, &edges),
        nodes,
        edges,
        paths: None,
        truncated: graph.truncated.clone(),
        notices: graph.notices.clone(),
        suggested,
    }
}

struct SharedSpec<'a> {
    label: &'a str,
    via: &'a str,
    edge_type: Option<&'a str>,
    min: usize,
    limit: usize,
    name: Option<&'a str>,
}

fn shared_neighbours(graph: &GraphSet, spec: &SharedSpec, control: &Control) -> Result<Frame, Detail> {
    let nodes: HashMap<&str, &Node> = graph.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let has = |n: &Node, l: &str| n.labels.iter().any(|x| x == l);
    // Each neighbour (`via`) with the `label` nodes next to it, each pair of them once.
    let mut around: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut seen: HashSet<(&str, &str)> = HashSet::new();
    for (i, e) in graph.edges.iter().enumerate() {
        control.every(i)?;
        if spec.edge_type.is_some_and(|t| e.edge_type != t) {
            continue;
        }
        let (Some(s), Some(t)) = (nodes.get(e.from.as_str()), nodes.get(e.to.as_str())) else { continue };
        let (a, v) = if has(s, spec.label) && has(t, spec.via) {
            (s, t)
        } else if has(s, spec.via) && has(t, spec.label) {
            (t, s)
        } else {
            continue;
        };
        if seen.insert((a.id.as_str(), v.id.as_str())) {
            around.entry(v.id.as_str()).or_default().push(a.id.as_str());
        }
    }
    // Pairs grow with the square of a neighbour's nodes: bounded before they are made.
    let pairs: usize = around.values().map(|a| a.len() * a.len().saturating_sub(1) / 2).sum();
    control.cells(pairs, 1)?;
    let mut shared: HashMap<(&str, &str), Vec<&str>> = HashMap::new();
    for (v, list) in &around {
        for (i, x) in list.iter().enumerate() {
            control.every(i)?;
            for y in list {
                if text_order(x, y) == Ordering::Less {
                    shared.entry((*x, *y)).or_default().push(v);
                }
            }
        }
    }
    let mut rows: Vec<((&str, &str), Vec<&str>)> = shared.into_iter().filter(|(_, vs)| vs.len() >= spec.min).collect();
    rows.sort_by(|a, b| {
        b.1.len().cmp(&a.1.len()).then_with(|| text_order(a.0.0, b.0.0)).then_with(|| text_order(a.0.1, b.0.1))
    });
    rows.truncate(spec.limit);
    let display = |id: &str| -> Value {
        let named = spec.name.and_then(|k| nodes.get(id).and_then(|n| n.properties.get(k))).and_then(Value::as_str);
        Value::from(named.unwrap_or(id))
    };
    let mut neighbours = Vec::with_capacity(rows.len());
    for (_, vs) in &mut rows {
        vs.sort_by(|a, b| text_order(a, b));
        neighbours.push(Value::Array(vs.iter().map(|v| display(v)).collect()));
    }
    Ok(frame(
        graph,
        vec![
            field("a", FieldType::String, rows.iter().map(|r| display(r.0.0)).collect()),
            field("b", FieldType::String, rows.iter().map(|r| display(r.0.1)).collect()),
            field("shared", FieldType::Number, rows.iter().map(|r| count(r.1.len())).collect()),
            field("neighbours", FieldType::Json, neighbours),
        ],
    ))
}

/// The graph with every node's degree as the property `name` (replacing one of that name): the
/// edges of `edgeTypes` (all when empty) at the node in `direction`, or with `weight` the sum of
/// their weights (an edge without it counts 1; a weight must be a number of 0 or more).
fn with_degree(
    graph: &GraphSet,
    direction: Direction,
    name: &str,
    edge_types: &[String],
    weight: Option<&str>,
) -> Result<GraphSet, Detail> {
    let deg: Vec<Value> = if edge_types.is_empty() && weight.is_none() {
        degrees(graph, direction).into_iter().map(count).collect()
    } else {
        let topo = super::algo::Topo::build(graph, weight, edge_types)?;
        (0..topo.n)
            .map(|v| {
                let sum: f64 = topo.around(v, direction).map(|(_, k)| topo.weight[k]).sum();
                if weight.is_some() { super::algo::number(sum) } else { count(sum as usize) }
            })
            .collect()
    };
    let nodes: Vec<Node> = graph
        .nodes
        .iter()
        .zip(deg)
        .map(|(n, d)| {
            let mut n = n.clone();
            n.properties.insert(name.to_string(), d);
            n
        })
        .collect();
    Ok(GraphSet { schema: schema_of(&nodes, &graph.edges), nodes, ..graph.clone() })
}

/// A property value as a number: a JSON number, or the text of a typed 64-bit integer, float or
/// decimal (`{"$type": "int64", "value": "..."}`).
pub(crate) fn number_of(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::Object(m) if m.len() == 2 => {
            let kind = m.get("$type")?.as_str()?;
            let text = m.get("value")?.as_str()?;
            let text = text.trim();
            (matches!(kind, "int64" | "float" | "decimal") && plain_number(text))
                .then(|| text.parse::<f64>().ok())
                .flatten()
        }
        _ => None,
    }
    .filter(|x| x.is_finite())
}

/// A plain decimal number as text (`-12`, `1.5`, `.5`, `2e3`), as the browser reads it too.
fn plain_number(t: &str) -> bool {
    let t = t.strip_prefix(['+', '-']).unwrap_or(t);
    let (mantissa, exponent) = match t.find(['e', 'E']) {
        Some(i) => (&t[..i], Some(&t[i + 1..])),
        None => (t, None),
    };
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let mantissa_ok = digits(whole) && digits(fraction) && !(whole.is_empty() && fraction.is_empty());
    let exponent_ok = exponent.is_none_or(|e| {
        let e = e.strip_prefix(['+', '-']).unwrap_or(e);
        !e.is_empty() && digits(e)
    });
    mantissa_ok && exponent_ok
}

/// Whether a node passes the condition; a missing or empty property passes none.
pub fn passes(properties: &BTreeMap<String, Value>, filter: &PropertyFilter) -> bool {
    let Some(v) = properties.get(&filter.key).filter(|v| !v.is_null()) else { return false };
    let want = filter.value.as_ref();
    let compare = |ok: fn(Ordering) -> bool| match (number_of(v), want.and_then(Value::as_f64)) {
        (Some(a), Some(b)) => a.partial_cmp(&b).is_some_and(ok),
        _ => false,
    };
    let equal = || match want {
        Some(Value::Number(n)) => number_of(v).is_some_and(|a| Some(a) == n.as_f64()),
        Some(Value::String(s)) => v.as_str() == Some(s.as_str()),
        Some(Value::Bool(b)) => v.as_bool() == Some(*b),
        _ => false,
    };
    match filter.op {
        PropertyOp::Exists => true,
        PropertyOp::Eq => equal(),
        PropertyOp::Ne => !equal(),
        PropertyOp::Gt => compare(|o| o == Ordering::Greater),
        PropertyOp::Gte => compare(|o| o != Ordering::Less),
        PropertyOp::Lt => compare(|o| o == Ordering::Less),
        PropertyOp::Lte => compare(|o| o != Ordering::Greater),
        PropertyOp::Contains => match (v.as_str(), want.and_then(Value::as_str)) {
            (Some(text), Some(part)) => text.contains(part),
            _ => false,
        },
    }
}

/// The nodes with one of `labels` (any, when empty) that pass `property`, and the edges of
/// `edge_types` (any, when empty) between them; paths are left out.
fn filter_graph(
    graph: &GraphSet,
    labels: &[String],
    edge_types: &[String],
    property: Option<&PropertyFilter>,
) -> GraphSet {
    let nodes: Vec<Node> = graph
        .nodes
        .iter()
        .filter(|n| labels.is_empty() || n.labels.iter().any(|l| labels.contains(l)))
        .filter(|n| property.is_none_or(|f| passes(&n.properties, f)))
        .cloned()
        .collect();
    let kept: HashSet<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
    let edges: Vec<Edge> = graph
        .edges
        .iter()
        .filter(|e| edge_types.is_empty() || edge_types.contains(&e.edge_type))
        .filter(|e| kept.contains(e.from.as_str()) && kept.contains(e.to.as_str()))
        .cloned()
        .collect();
    let suggested = kept_suggestions(graph, &kept);
    GraphSet {
        schema: schema_of(&nodes, &edges),
        nodes,
        edges,
        paths: None,
        truncated: graph.truncated.clone(),
        notices: graph.notices.clone(),
        suggested,
    }
}
