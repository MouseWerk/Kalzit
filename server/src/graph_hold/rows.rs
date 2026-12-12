//! The table view of a held result (board Graph087, frame 14; decision D17): four tables worked
//! out on the server, a page at a time. Like grouping, nothing here asks a data source.
//!
//! - `groups`: the groups as a tree. The top level always; below a group in `expand` its groups
//!   at the next level. Each row counts its nodes, its share of the row above (of all nodes at
//!   the top), the edges inside it and the edges leaving it. An edge between two groups counts
//!   at both of them, so the rows of one level add up to the row above in nodes, not in edges
//!   leaving.
//! - `nodes`: every node of the result (after the filters), with the group path it lies in and
//!   its degree; sorted and filtered here, also to one group or to nodes found by a key value
//!   (an exploration's pulled-out nodes, which never travel by internal id).
//! - `edges`: every edge between kept nodes, with both ends' group paths and the end nodes of the
//!   page; also only those between two groups (a bundle).
//! - `bundles`: the bundles of the overview as drawn with `expand`.
//!
//! A page holds at most `MAX_PAGE` rows; `next` is the offset of the following page.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Held;
use super::groups::{
    self, Bundle, GroupOut, Grouped, Level, Partitions, Read, SummaryRequest, View, Work, invalid, read_scalar, text_of,
};
use crate::dashboards::graph_filters::GraphFilters;
use crate::error::ApiResult;
use crate::shapes::{Edge, Node};

/// Rows in one page, and the default.
pub const MAX_PAGE: usize = 200;
const DEFAULT_PAGE: usize = 50;
/// Key values one request may look for.
pub const MAX_KEYS: usize = 1_000;
const MAX_TEXT_CHARS: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Table {
    Groups,
    Nodes,
    Edges,
    Bundles,
}

/// How a table is sorted: by a column (`label`, `degree`, `group`, `id`; for edges `type`,
/// `from`, `to`; for groups and bundles `nodes`, `edges`) or by a property (`p:<key>`).
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sort {
    pub by: String,
    #[serde(default)]
    pub desc: bool,
}

/// A node found again by the value of its label's key property.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeyMatch {
    pub label: String,
    pub key: String,
    pub value: Value,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RowsRequest {
    pub table: Table,
    #[serde(default)]
    pub levels: Vec<Level>,
    #[serde(default)]
    pub filters: Option<GraphFilters>,
    /// Groups open in the tree (and divided on the canvas).
    #[serde(default)]
    pub expand: Vec<String>,
    /// Nodes of this group only; edges with an end in it.
    #[serde(default)]
    pub group: Option<String>,
    /// Edges from the first group to the second (a bundle).
    #[serde(default)]
    pub between: Option<(String, String)>,
    /// Nodes or edges whose label, type or a value holds this text (case does not matter).
    #[serde(default)]
    pub text: Option<String>,
    /// Nodes found by a key value.
    #[serde(default)]
    pub keys: Vec<KeyMatch>,
    /// Nodes by id (a person's own pulled-out nodes, kept in their view state).
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub sort: Option<Sort>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub limit: Option<usize>,
}

impl RowsRequest {
    pub fn view<'a>(&'a self, partitions: &'a Partitions) -> View<'a> {
        View { levels: &self.levels, filters: self.filters.as_ref(), partitions: Some(partitions) }
    }
}

/// A row of the group tree.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupRow {
    #[serde(flatten)]
    pub group: GroupOut,
    /// Its nodes' share of the row above, or of all nodes at the top.
    pub share: f64,
    /// Edges with one end in the group and the other outside it.
    pub outer_edges: usize,
    /// Whether its next level is shown below it.
    pub expanded: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeRow {
    pub node: Node,
    /// The node's group at each level, top first.
    pub path: Vec<String>,
    pub degree: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeRow {
    pub edge: Edge,
    pub from_path: Vec<String>,
    pub to_path: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "table", rename_all = "lowercase")]
pub enum Rows {
    Groups {
        rows: Vec<GroupRow>,
        total: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        next: Option<usize>,
        /// Nodes in all (after the filters).
        nodes: usize,
    },
    Nodes {
        rows: Vec<NodeRow>,
        total: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        next: Option<usize>,
    },
    Edges {
        rows: Vec<EdgeRow>,
        total: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        next: Option<usize>,
        /// The end nodes of the page's edges, each once, for their names.
        ends: Vec<Node>,
    },
    Bundles {
        rows: Vec<Bundle>,
        total: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        next: Option<usize>,
    },
}

/// One page of a table of a held result, without community or component levels.
pub fn rows(held: &Held, req: &RowsRequest) -> ApiResult<Rows> {
    rows_with(held, req, groups::no_partitions(), &Work::unbounded())
}

/// `rows` with the partitions of the request's community and component levels, within `work`:
/// its filters within `work`'s limits, and a hiding set leaves its nodes and their edges out.
pub fn rows_with(held: &Held, req: &RowsRequest, partitions: &Partitions, work: &Work) -> ApiResult<Rows> {
    let limit = req.limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE);
    if req.expand.len() > groups::MAX_EXPAND {
        return Err(invalid("expand", "graph.level_invalid", format!("at most {} groups", groups::MAX_EXPAND))
            .param("max", groups::MAX_EXPAND));
    }
    if req.ids.len() > MAX_KEYS {
        return Err(invalid("ids", "graph.rows_invalid", format!("at most {MAX_KEYS} ids")).param("max", MAX_KEYS));
    }
    if req.keys.len() > MAX_KEYS {
        return Err(invalid("keys", "graph.rows_invalid", format!("at most {MAX_KEYS} keys")).param("max", MAX_KEYS));
    }
    let text = match req.text.as_deref().map(str::trim) {
        Some("") | None => None,
        Some(t) if t.chars().count() > MAX_TEXT_CHARS => {
            return Err(invalid(
                "text",
                "graph.rows_invalid",
                format!("filter by at most {MAX_TEXT_CHARS} characters"),
            ));
        }
        Some(t) => Some(t.to_lowercase()),
    };
    let g = Grouped::of(held, req.view(partitions), work)?;
    for id in req.group.iter().chain(req.between.iter().flat_map(|(a, b)| [a, b])) {
        if g.depth_of(id).is_none() {
            return Err(invalid("group", "graph.group_unknown", "the result has no such group"));
        }
    }
    let page = |total: usize| (req.offset.min(total), (req.offset + limit).min(total));
    let next = |end: usize, total: usize| (end < total).then_some(end);
    Ok(match req.table {
        Table::Groups => {
            let all = group_rows(held, &g, &req.expand);
            let (start, end) = page(all.len());
            let nodes = g.keep.iter().filter(|k| **k).count();
            Rows::Groups { total: all.len(), next: next(end, all.len()), rows: all[start..end].to_vec(), nodes }
        }
        Table::Nodes => {
            let mut chosen = node_indexes(held, &g, req, text.as_deref());
            sort_nodes(held, &g, &mut chosen, req.sort.as_ref());
            let (start, end) = page(chosen.len());
            let rows = chosen[start..end]
                .iter()
                .map(|&i| NodeRow {
                    node: held.graph.nodes[i].clone(),
                    path: g.paths[i].clone(),
                    degree: held.index.degree[i],
                })
                .collect();
            Rows::Nodes { total: chosen.len(), next: next(end, chosen.len()), rows }
        }
        Table::Edges => {
            let mut chosen = edge_indexes(held, &g, req, text.as_deref());
            sort_edges(held, &mut chosen, req.sort.as_ref());
            let (start, end) = page(chosen.len());
            let mut seen = HashSet::new();
            let mut ends = Vec::new();
            let mut rows = Vec::with_capacity(end - start);
            for &e in &chosen[start..end] {
                let (a, b) = held.index.ends[e];
                for at in [a, b] {
                    if seen.insert(at) {
                        ends.push(held.graph.nodes[at as usize].clone());
                    }
                }
                rows.push(EdgeRow {
                    edge: held.graph.edges[e].clone(),
                    from_path: g.paths[a as usize].clone(),
                    to_path: g.paths[b as usize].clone(),
                });
            }
            Rows::Edges { total: chosen.len(), next: next(end, chosen.len()), rows, ends }
        }
        Table::Bundles => {
            // Within the request's work (its deadline and its stop) and its levels' partitions.
            let summary = groups::summary_with(
                held,
                &SummaryRequest {
                    levels: req.levels.clone(),
                    filters: req.filters.clone(),
                    expand: req.expand.clone(),
                },
                partitions,
                work,
            )?;
            let mut all = summary.bundles;
            if let Some(sort) = &req.sort {
                match sort.by.as_str() {
                    "from" => all.sort_by(|a, b| a.from.cmp(&b.from).then_with(|| a.to.cmp(&b.to))),
                    "to" => all.sort_by(|a, b| a.to.cmp(&b.to).then_with(|| a.from.cmp(&b.from))),
                    _ => {}
                }
                if sort.desc != (sort.by == "edges") {
                    all.reverse();
                }
            }
            let (start, end) = page(all.len());
            Rows::Bundles { total: all.len(), next: next(end, all.len()), rows: all[start..end].to_vec() }
        }
    })
}

/// The tree of groups: the top level, and below each group in `expand` its next level, each
/// level by size.
fn group_rows(held: &Held, g: &Grouped, expand: &[String]) -> Vec<GroupRow> {
    let open: HashSet<&str> = expand.iter().map(String::as_str).collect();
    // Nodes and whether a group divides further, for every group of the result.
    let mut nodes: HashMap<&str, (usize, bool)> = HashMap::new();
    for path in &g.paths {
        for (depth, id) in path.iter().enumerate() {
            let c = nodes.entry(id.as_str()).or_default();
            c.0 += 1;
            c.1 |= path.len() > depth + 1;
        }
    }
    // The rows shown: top groups, and the children of each open group that is shown itself.
    let mut children: BTreeMap<Option<&str>, Vec<&str>> = BTreeMap::new();
    for id in nodes.keys() {
        let parent = id.rfind('/').map(|at| &id[..at]);
        children.entry(parent).or_default().push(id);
    }
    for list in children.values_mut() {
        list.sort_by(|a, b| nodes[b].0.cmp(&nodes[a].0).then_with(|| a.cmp(b)));
    }
    let mut order: Vec<&str> = Vec::new();
    let mut stack: Vec<&str> = children.get(&None).map(|l| l.iter().rev().copied().collect()).unwrap_or_default();
    while let Some(id) = stack.pop() {
        order.push(id);
        if open.contains(id)
            && let Some(list) = children.get(&Some(id))
        {
            stack.extend(list.iter().rev().copied());
        }
    }
    let shown: HashSet<&str> = order.iter().copied().collect();
    // Edges inside and leaving each shown group, at every depth both ends reach.
    let mut inner: HashMap<&str, usize> = HashMap::new();
    let mut outer: HashMap<&str, usize> = HashMap::new();
    for &(a, b) in &held.index.ends {
        let (Some(pa), Some(pb)) = (g.paths.get(a as usize), g.paths.get(b as usize)) else { continue };
        if pa.is_empty() || pb.is_empty() {
            continue;
        }
        for depth in 0..pa.len().max(pb.len()) {
            match (pa.get(depth), pb.get(depth)) {
                (Some(x), Some(y)) if x == y => {
                    if shown.contains(x.as_str()) {
                        *inner.entry(x.as_str()).or_default() += 1;
                    }
                }
                (x, y) => {
                    for id in [x, y].into_iter().flatten() {
                        if shown.contains(id.as_str()) {
                            *outer.entry(id.as_str()).or_default() += 1;
                        }
                    }
                }
            }
        }
    }
    let all: usize = g.keep.iter().filter(|k| **k).count();
    order
        .into_iter()
        .filter_map(|id| {
            let (count, has_next) = nodes[id];
            let group = g.group_out(id, count, inner.get(id).copied().unwrap_or(0), has_next)?;
            let base = group.parent.as_deref().and_then(|p| nodes.get(p)).map_or(all, |c| c.0);
            Some(GroupRow {
                share: if base == 0 { 0.0 } else { count as f64 / base as f64 },
                outer_edges: outer.get(id).copied().unwrap_or(0),
                expanded: open.contains(id) && has_next,
                group,
            })
        })
        .collect()
}

/// Whether a node's labels or values hold `needle` (lower case).
fn node_holds(node: &Node, needle: &str) -> bool {
    node.labels.iter().any(|l| l.to_lowercase().contains(needle))
        || node.properties.values().any(|v| value_holds(v, needle))
}

fn value_holds(value: &Value, needle: &str) -> bool {
    match value {
        Value::Array(items) => items.iter().filter_map(text_of).any(|t| t.to_lowercase().contains(needle)),
        v => text_of(v).is_some_and(|t| t.to_lowercase().contains(needle)),
    }
}

/// Whether two values are the same key value: equal, or equal as text (an int64 the source sent
/// as text, a number kept as text).
fn same_key(stored: &Value, wanted: &Value) -> bool {
    stored == wanted || matches!((text_of(stored), text_of(wanted)), (Some(a), Some(b)) if a == b)
}

fn in_group(g: &Grouped, i: usize, group: &str, depth: usize) -> bool {
    g.paths[i].get(depth).is_some_and(|id| id == group)
}

fn node_indexes(held: &Held, g: &Grouped, req: &RowsRequest, text: Option<&str>) -> Vec<usize> {
    let group = req.group.as_deref().and_then(|id| Some((id, g.depth_of(id)?)));
    let keyed: Vec<&KeyMatch> = req.keys.iter().collect();
    if !req.ids.is_empty() {
        // By id: straight through the index, in the order asked, each once.
        let mut seen = HashSet::new();
        return req
            .ids
            .iter()
            .filter_map(|id| held.index.by_id.get(id).map(|&i| i as usize))
            .filter(|&i| seen.insert(i) && g.keep[i])
            .filter(|&i| group.is_none_or(|(id, depth)| in_group(g, i, id, depth)))
            .filter(|&i| text.is_none_or(|t| node_holds(&held.graph.nodes[i], t)))
            .collect();
    }
    (0..held.graph.nodes.len())
        .filter(|&i| g.keep[i])
        .filter(|&i| group.is_none_or(|(id, depth)| in_group(g, i, id, depth)))
        .filter(|&i| {
            let node = &held.graph.nodes[i];
            keyed.is_empty()
                || keyed.iter().any(|k| {
                    node.labels.contains(&k.label) && node.properties.get(&k.key).is_some_and(|v| same_key(v, &k.value))
                })
        })
        .filter(|&i| text.is_none_or(|t| node_holds(&held.graph.nodes[i], t)))
        .collect()
}

fn edge_indexes(held: &Held, g: &Grouped, req: &RowsRequest, text: Option<&str>) -> Vec<usize> {
    let group = req.group.as_deref().and_then(|id| Some((id, g.depth_of(id)?)));
    let between =
        req.between.as_ref().and_then(|(a, b)| Some(((a.as_str(), g.depth_of(a)?), (b.as_str(), g.depth_of(b)?))));
    let edges = &held.graph.edges;
    (0..edges.len())
        .filter(|&e| {
            let (a, b) = held.index.ends[e];
            let (a, b) = (a as usize, b as usize);
            if a >= g.keep.len() || b >= g.keep.len() || !g.keep[a] || !g.keep[b] {
                return false;
            }
            if let Some((id, depth)) = group
                && !in_group(g, a, id, depth)
                && !in_group(g, b, id, depth)
            {
                return false;
            }
            if let Some(((from, fd), (to, td))) = between
                && !(in_group(g, a, from, fd) && in_group(g, b, to, td))
            {
                return false;
            }
            text.is_none_or(|t| {
                let edge = &edges[e];
                edge.edge_type.to_lowercase().contains(t) || edge.properties.values().any(|v| value_holds(v, t))
            })
        })
        .collect()
}

/// A sortable value: numbers and times before texts; nothing last.
fn sort_value(value: Option<&Value>) -> Option<Read> {
    match value {
        Some(Value::Array(items)) => items.iter().find_map(read_scalar),
        Some(v) => read_scalar(v).or_else(|| text_of(v).map(Read::Text)),
        None => None,
    }
}

fn compare_reads(a: &Option<Read>, b: &Option<Read>) -> Ordering {
    let rank = |r: &Read| match r {
        Read::Number(_) | Read::Time(_) => 0,
        Read::Text(_) => 1,
    };
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => match (x, y) {
            (Read::Number(p) | Read::Time(p), Read::Number(q) | Read::Time(q)) => p.total_cmp(q),
            (Read::Text(p), Read::Text(q)) => p.to_lowercase().cmp(&q.to_lowercase()).then_with(|| p.cmp(q)),
            _ => rank(x).cmp(&rank(y)),
        },
    }
}

fn sort_nodes(held: &Held, g: &Grouped, chosen: &mut [usize], sort: Option<&Sort>) {
    let Some(sort) = sort else { return };
    let nodes = &held.graph.nodes;
    let label = |i: usize| nodes[i].labels.first().cloned().unwrap_or_default();
    let mut keyed: Vec<(usize, Option<Read>)> = chosen
        .iter()
        .map(|&i| {
            let key = match sort.by.as_str() {
                "degree" => Some(Read::Number(f64::from(held.index.degree[i]))),
                "label" => Some(Read::Text(label(i))),
                "group" => Some(Read::Text(g.paths[i].last().cloned().unwrap_or_default())),
                "id" => Some(Read::Text(nodes[i].id.clone())),
                by => by.strip_prefix("p:").and_then(|key| sort_value(nodes[i].properties.get(key))),
            };
            (i, key)
        })
        .collect();
    keyed.sort_by(|(i, a), (j, b)| {
        let order = compare_reads(a, b);
        // Missing values stay last either way.
        let order = if sort.desc && a.is_some() && b.is_some() { order.reverse() } else { order };
        order.then(i.cmp(j))
    });
    for (slot, (i, _)) in chosen.iter_mut().zip(keyed) {
        *slot = i;
    }
}

fn sort_edges(held: &Held, chosen: &mut [usize], sort: Option<&Sort>) {
    let Some(sort) = sort else { return };
    let edges = &held.graph.edges;
    let mut keyed: Vec<(usize, Option<Read>)> = chosen
        .iter()
        .map(|&e| {
            let edge = &edges[e];
            let key = match sort.by.as_str() {
                "type" => Some(Read::Text(edge.edge_type.clone())),
                "from" => Some(Read::Text(edge.from.clone())),
                "to" => Some(Read::Text(edge.to.clone())),
                by => by.strip_prefix("p:").and_then(|key| sort_value(edge.properties.get(key))),
            };
            (e, key)
        })
        .collect();
    keyed.sort_by(|(i, a), (j, b)| {
        let order = compare_reads(a, b);
        let order = if sort.desc && a.is_some() && b.is_some() { order.reverse() } else { order };
        order.then(i.cmp(j))
    });
    for (slot, (e, _)) in chosen.iter_mut().zip(keyed) {
        *slot = e;
    }
}
