//! What "Erklären" on the graph canvas sends (board Graph088, frames 14, 15, 20 and 22; decisions
//! D11, D12 and D17): a selection, a path or a community of a graph result, the key figures Kalzit
//! computed for it, and a report of what went out and what did not.
//!
//! The builder is pure: it reads the graph as the server ran it with the person's rights and the
//! rules of the source (`redact::DataPolicy`), never a graph a client sent. What it gives the
//! model:
//!
//! - the target's nodes and edges with their allowed properties, up to `max_nodes` nodes (the
//!   ones with the highest degree first) and counts per label for the rest;
//! - neighbours outside the target only as counts per label, edges leaving it only as counts per
//!   type;
//! - the key figures (`Figure`): degree with its rank, the values the query's steps put on the
//!   nodes (PageRank, community, ...) with their rank, articulation, path length and the number of
//!   shortest paths, and for a group its labels, inner and outer edges and density;
//! - a schema made from the result: labels, edge types and property names.
//!
//! Excluded fields never reach a model, in any form: an excluded property is left out with its
//! name (not replaced by a marker, so its name does not go either), and every text that goes out
//! (ids, other values, the query text) has the values of excluded properties anywhere in the
//! result and the names of excluded fields replaced by `[excluded]`. An id that held such a value
//! goes as a stand-in (`node-3`), consistently across nodes, edges and figures.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::redact::{DataPolicy, EXCLUDED, GENERIC};
use crate::analysis::{CentralityMeasure, CommunityAlgorithm, Step, StepKind};
use crate::shapes::GraphSet;

/// What the first-use notice of the graph functions covers (board Graph088, frame 21; F6 of its
/// review). Each raise names what it adds; a person who acknowledged a lower scope sees the
/// notice again with what is new. 1: explaining a selection, a path or a community.
pub const NOTICE_SCOPE: u32 = 1;

/// The most nodes one explanation sends with their properties (board Graph088, frame 25): the
/// server's `ai.max_rows_to_model` can only lower it.
pub const MAX_NODES: usize = 50;
/// The most ids one request may name (a community of a large result included).
pub const MAX_TARGET_IDS: usize = 5_000;
/// The most edges sent with their properties: the target's own edges between sent nodes.
const MAX_EDGES: usize = 4 * MAX_NODES;
/// Shortest paths counted at most between the ends of a path.
const MAX_SHORTEST_COUNT: u64 = 1_000;
/// Excluded values shorter than this are not searched for inside other texts: a value of one or
/// two characters would blank ordinary words.
const MIN_SCRUB_CHARS: usize = 3;
/// Excluded field names shorter than this are not replaced as words (`ip` is, `x` is not).
const MIN_NAME_CHARS: usize = 2;

/// What is explained.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Target {
    /// Selected nodes and edges of the canvas (frame 14).
    Selection {
        #[serde(default)]
        nodes: Vec<String>,
        #[serde(default)]
        edges: Vec<String>,
    },
    /// A path, its nodes and edges in order (frame 15, left).
    Path { nodes: Vec<String>, edges: Vec<String> },
    /// A community: its members (frame 15, right). Communities may come from a step or from the
    /// canvas, so the members are named, not the property.
    Community { nodes: Vec<String> },
}

impl Target {
    /// The audit purpose of explaining it (`ai.called`).
    pub fn purpose(&self) -> &'static str {
        match self {
            Self::Selection { .. } => "explain_selection",
            Self::Path { .. } => "explain_path",
            Self::Community { .. } => "explain_community",
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Self::Selection { .. } => "selection",
            Self::Path { .. } => "path",
            Self::Community { .. } => "community",
        }
    }

    fn nodes(&self) -> &[String] {
        match self {
            Self::Selection { nodes, .. } | Self::Path { nodes, .. } | Self::Community { nodes } => nodes,
        }
    }

    fn edges(&self) -> &[String] {
        match self {
            Self::Selection { edges, .. } | Self::Path { edges, .. } => edges,
            Self::Community { .. } => &[],
        }
    }

    /// Checks the sizes and that something is named.
    pub fn check(&self) -> Result<(), String> {
        let (nodes, edges) = (self.nodes(), self.edges());
        if nodes.is_empty() && edges.is_empty() {
            return Err("target names no node or edge".into());
        }
        if nodes.len() + edges.len() > MAX_TARGET_IDS {
            return Err(format!("target names at most {MAX_TARGET_IDS} nodes and edges"));
        }
        if nodes.iter().chain(edges).any(|id| id.is_empty() || id.chars().count() > 1024) {
            return Err("target ids need 1 to 1024 characters".into());
        }
        if let Self::Path { nodes, edges } = self
            && (nodes.len() < 2 || edges.len() + 1 != nodes.len())
        {
            return Err("a path needs its nodes in order and one edge fewer".into());
        }
        Ok(())
    }
}

/// A number a step of the query put on every node, as `step_values` finds it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StepValue {
    /// The step's place among the query's steps, from 1 ("Schritt 2").
    pub step: usize,
    /// The node property it wrote.
    pub property: String,
    /// `pagerank`, `degree`, `community`, `articulation`, ...
    pub measure: &'static str,
    pub kind: ValueKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValueKind {
    /// Higher is more: ranked.
    Score,
    /// A group number: its size counts.
    Group,
    /// Yes or no.
    Flag,
}

/// The graph steps whose result keeps the graph and its node ids, so a selection can be found in
/// it; the others are left out of an explanation's run (a step that makes a table or merges
/// nodes would lose the selection).
pub fn keeps_graph(kind: &StepKind) -> bool {
    match kind {
        StepKind::Degree { .. }
        | StepKind::FilterGraph { .. }
        | StepKind::Centrality { .. }
        | StepKind::Communities { .. }
        | StepKind::KCore { .. }
        | StepKind::Triangles { .. }
        | StepKind::LinkPrediction { .. }
        | StepKind::Paths { .. }
        | StepKind::Reachable { .. }
        | StepKind::Bridges { .. }
        | StepKind::ArticulationPoints { .. }
        | StepKind::Cycles { .. } => true,
        StepKind::Similarity { .. } => {
            matches!(crate::analysis::algo::similarity_output(kind), crate::analysis::SimilarityOutput::Edges)
        }
        _ => false,
    }
}

/// The node values the steps write, with the step's place (`index` is the place in the query's
/// own list, from 0). Disabled steps write nothing.
pub fn step_values(steps: &[(usize, &Step)]) -> Vec<StepValue> {
    let mut out = Vec::new();
    let mut push = |step: usize, given: &Option<String>, default: &str, measure: &'static str, kind| {
        out.push(StepValue { step: step + 1, property: given.clone().unwrap_or_else(|| default.into()), measure, kind });
    };
    for (index, step) in steps {
        if step.disabled {
            continue;
        }
        match &step.kind {
            StepKind::Degree { name, .. } => push(*index, name, "degree", "degree", ValueKind::Score),
            StepKind::Centrality { measure, name, .. } => {
                let m = match measure {
                    CentralityMeasure::PageRank => "pagerank",
                    CentralityMeasure::Betweenness => "betweenness",
                    CentralityMeasure::Closeness => "closeness",
                    CentralityMeasure::Eigenvector => "eigenvector",
                    CentralityMeasure::Harmonic => "harmonic",
                };
                push(*index, name, m, m, ValueKind::Score);
            }
            StepKind::Communities { algorithm, name, .. } => {
                let components =
                    matches!(algorithm, CommunityAlgorithm::WeaklyConnected | CommunityAlgorithm::StronglyConnected);
                let m = if components { "component" } else { "community" };
                push(*index, name, m, m, ValueKind::Group);
            }
            StepKind::KCore { name, .. } => push(*index, name, "core", "core", ValueKind::Score),
            StepKind::Triangles { name, clustering, .. } => {
                push(*index, name, "triangles", "triangles", ValueKind::Score);
                push(*index, clustering, "clustering", "clustering", ValueKind::Score);
            }
            StepKind::ArticulationPoints { name, .. } => {
                push(*index, name, "articulation", "articulation", ValueKind::Flag);
            }
            StepKind::Cycles { name, .. } => push(*index, name, "in_cycle", "inCycle", ValueKind::Flag),
            _ => {}
        }
    }
    out
}

/// One key figure Kalzit computed: shown first under "Von Kalzit gerechnet", and sent to the model
/// as given facts. Names of labels and edge types are schema, never data.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "key", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Figure {
    /// Edges at the node; `rank` 1 is the highest in the result.
    Degree { value: u64, rank: usize, of: usize },
    /// A number a step put on the node, with its rank among the result's nodes that have one.
    Score { step: usize, measure: String, value: f64, rank: usize, of: usize },
    /// The node's group from a step (community, component): its size, and whether it is the
    /// largest.
    Group { step: usize, measure: String, size: usize, largest: bool },
    /// A yes or no a step put on the node (articulation point, on a cycle).
    Flag { step: usize, measure: String, value: bool },
    /// Whether the result falls apart without the node, computed here.
    Articulation { value: bool },
    /// Neighbours outside the target, per label.
    Neighbours { total: usize, by_label: BTreeMap<String, usize> },
    /// The target's nodes per label.
    Nodes { total: usize, by_label: BTreeMap<String, usize> },
    /// Edges between the target's nodes, and from them to the rest of the result.
    Edges { inside: usize, outside: usize },
    /// Edges inside over the most there could be (undirected, no loops).
    Density { value: f64 },
    /// A path's length in edges.
    PathLength { edges: usize },
    /// The shortest paths between the path's ends in the result (undirected): their length and
    /// how many there are (`capped` above `MAX_SHORTEST_COUNT`).
    Shortest { length: usize, count: u64, capped: bool },
}

/// What went out, for the line under the answer and "Was wurde gesendet?" (frame 20). Counts and
/// names of the schema, and the ids of the elements sent, never their values.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    pub query_text: bool,
    pub schema: SchemaCounts,
    /// The target's nodes found in the result, and of them sent with properties.
    pub nodes: Count,
    pub edges: Count,
    /// Ids the request named that the result does not hold (loaded by the explorer, gone since).
    pub missing: usize,
    /// The sent nodes and edges: their id as the canvas knows it and the names of the properties
    /// that went along.
    pub items: Vec<SentItem>,
    /// Neighbours outside the target, only counted.
    pub neighbours: usize,
    pub figures: usize,
    /// Excluded fields that the sent part held, as `Label.property`; their values were not sent.
    pub excluded: Vec<String>,
    /// The rest of the result, not sent.
    pub rest_nodes: usize,
    pub rest_edges: usize,
    /// Every property of the target was excluded: only labels, ids and figures went.
    pub figures_only: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Count {
    pub sent: usize,
    pub total: usize,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaCounts {
    pub labels: usize,
    pub edge_types: usize,
    pub properties: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SentItem {
    /// `node` or `edge`.
    pub kind: &'static str,
    pub id: String,
    pub properties: Vec<String>,
}

/// The prepared explanation: what the model gets and what the person is shown.
#[derive(Clone, Debug, PartialEq)]
pub struct Payload {
    pub figures: Vec<Figure>,
    /// The data block of the prompt.
    pub data: Value,
    /// The schema block of the prompt, made from the result.
    pub schema: Value,
    /// The query text, with excluded names and values replaced.
    pub query_text: String,
    pub sent: Sent,
}

/// Why nothing can be sent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The source is closed to AI.
    Closed,
    /// None of the named ids is in the result.
    NotInResult,
    /// More nodes than may go; `sent` of `total` would.
    TooLarge { sent: usize, total: usize },
    /// Every property of the target is excluded; only figures would go.
    AllExcluded,
}

/// The person's answers to the two questions asked before sending (frame 21).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Consent {
    /// "Trotzdem erklären": send the first `max_nodes` and counts for the rest.
    pub accept_cut: bool,
    /// "Nur mit Kennzahlen erklären".
    pub figures_only: bool,
}

/// The node values of a graph and its neighbourhoods, read once.
struct Index<'a> {
    graph: &'a GraphSet,
    node_at: HashMap<&'a str, usize>,
    edge_at: HashMap<&'a str, usize>,
    /// Per node, its edges (by place); a loop appears once.
    incident: Vec<Vec<usize>>,
}

impl<'a> Index<'a> {
    fn new(graph: &'a GraphSet) -> Self {
        let node_at: HashMap<&str, usize> = graph.nodes.iter().enumerate().map(|(i, n)| (n.id.as_str(), i)).collect();
        let edge_at = graph.edges.iter().enumerate().map(|(i, e)| (e.id.as_str(), i)).collect();
        let mut incident = vec![Vec::new(); graph.nodes.len()];
        for (i, e) in graph.edges.iter().enumerate() {
            let (Some(&a), Some(&b)) = (node_at.get(e.from.as_str()), node_at.get(e.to.as_str())) else { continue };
            incident[a].push(i);
            if a != b {
                incident[b].push(i);
            }
        }
        Self { graph, node_at, edge_at, incident }
    }

    fn other(&self, edge: usize, node: usize) -> Option<usize> {
        let e = &self.graph.edges[edge];
        let a = *self.node_at.get(e.from.as_str())?;
        let b = *self.node_at.get(e.to.as_str())?;
        Some(if a == node { b } else { a })
    }

    fn degree(&self, node: usize) -> usize {
        self.incident[node].len()
    }

    /// Whether removing `node` leaves its neighbours in more than one piece.
    fn articulation(&self, node: usize) -> bool {
        let neighbours: BTreeSet<usize> =
            self.incident[node].iter().filter_map(|&e| self.other(e, node)).filter(|&n| n != node).collect();
        let Some(&start) = neighbours.iter().next() else { return false };
        let mut seen = vec![false; self.graph.nodes.len()];
        seen[node] = true;
        seen[start] = true;
        let mut queue = VecDeque::from([start]);
        while let Some(at) = queue.pop_front() {
            for &e in &self.incident[at] {
                if let Some(next) = self.other(e, at)
                    && !seen[next]
                {
                    seen[next] = true;
                    queue.push_back(next);
                }
            }
        }
        neighbours.iter().any(|&n| !seen[n])
    }

    /// The length of the shortest paths from `from` to `to` (undirected) and how many there are.
    fn shortest(&self, from: usize, to: usize) -> Option<(usize, u64)> {
        let n = self.graph.nodes.len();
        let mut dist = vec![usize::MAX; n];
        let mut count = vec![0u64; n];
        dist[from] = 0;
        count[from] = 1;
        let mut queue = VecDeque::from([from]);
        while let Some(at) = queue.pop_front() {
            if dist[at] >= dist[to] {
                continue;
            }
            for &e in &self.incident[at] {
                let Some(next) = self.other(e, at) else { continue };
                if dist[next] == usize::MAX {
                    dist[next] = dist[at] + 1;
                    queue.push_back(next);
                }
                if dist[next] == dist[at] + 1 {
                    count[next] = count[next].saturating_add(count[at]).min(MAX_SHORTEST_COUNT + 1);
                }
            }
        }
        (dist[to] != usize::MAX).then(|| (dist[to], count[to]))
    }

    /// Ranks of a node value among the nodes that carry it as a number: 1 + how many are higher.
    fn rank_of(&self, property: &str, value: f64) -> (usize, usize) {
        let values: Vec<f64> =
            self.graph.nodes.iter().filter_map(|n| n.properties.get(property).and_then(Value::as_f64)).collect();
        (1 + values.iter().filter(|v| **v > value).count(), values.len())
    }
}

fn first_label(labels: &[String]) -> &str {
    labels.first().map(String::as_str).unwrap_or("")
}

/// Whether a property of an element with these labels (or this edge type) is excluded.
fn excluded(policy: &DataPolicy, labels: &[String], key: &str) -> bool {
    policy.excludes(key) || labels.iter().any(|l| policy.excludes(&format!("{l}.{key}")))
}

/// Texts that must not go out: every value of an excluded property anywhere in the result (long
/// enough to search for), as text.
fn excluded_values(policy: &DataPolicy, graph: &GraphSet) -> Vec<String> {
    let mut out = BTreeSet::new();
    let mut take = |labels: &[String], props: &BTreeMap<String, Value>| {
        for (k, v) in props {
            if excluded(policy, labels, k) {
                collect_texts(v, &mut out);
            }
        }
    };
    for n in &graph.nodes {
        take(&n.labels, &n.properties);
    }
    for e in &graph.edges {
        take(std::slice::from_ref(&e.edge_type), &e.properties);
    }
    // Longest first, so a value that holds a shorter one is replaced whole.
    let mut values: Vec<String> = out.into_iter().collect();
    values.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()).then_with(|| a.cmp(b)));
    values
}

fn collect_texts(v: &Value, out: &mut BTreeSet<String>) {
    match v {
        Value::String(s) => {
            let s = s.trim();
            if s.chars().count() >= MIN_SCRUB_CHARS {
                out.insert(s.to_string());
            }
        }
        Value::Number(n) => {
            let s = n.to_string();
            if s.chars().count() >= MIN_SCRUB_CHARS.max(4) {
                out.insert(s);
            }
        }
        Value::Array(items) => items.iter().for_each(|i| collect_texts(i, out)),
        Value::Object(map) => map.values().for_each(|i| collect_texts(i, out)),
        _ => {}
    }
}

/// The excluded entries' field names that are specific enough to replace as words in free text.
fn excluded_names(policy: &DataPolicy) -> Vec<String> {
    let mut names: Vec<String> = policy
        .excluded_entries()
        .iter()
        .map(|e| e.rsplit('.').next().unwrap_or(e).to_string())
        .filter(|f| f.chars().count() >= MIN_NAME_CHARS && !GENERIC.contains(&f.as_str()))
        .collect();
    names.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    names.dedup();
    names
}

/// `text` with every excluded value replaced, and with `names`, the excluded field names, as
/// whole words (case and Unicode form ignored).
fn scrub(text: &str, values: &[String], names: &[String]) -> String {
    let mut out = text.to_string();
    for v in values {
        if out.contains(v.as_str()) {
            out = out.replace(v.as_str(), EXCLUDED);
        }
    }
    for name in names {
        out = replace_word(&out, name);
    }
    out
}

/// Replaces `word` (already lower case) where it stands as a whole word, ignoring case.
fn replace_word(text: &str, word: &str) -> String {
    let lower = text.to_lowercase();
    // Lower-casing may change lengths (rare letters); then the text is compared as it is.
    if lower.len() != text.len() {
        return text.replace(word, EXCLUDED);
    }
    let is_word = |c: char| c.is_alphanumeric() || c == '_';
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for (at, _) in lower.match_indices(word) {
        if at < last {
            continue;
        }
        let before = text[..at].chars().next_back();
        let after = text[at + word.len()..].chars().next();
        if before.is_some_and(is_word) || after.is_some_and(is_word) {
            continue;
        }
        out.push_str(&text[last..at]);
        out.push_str(EXCLUDED);
        last = at + word.len();
    }
    out.push_str(&text[last..]);
    out
}

/// Every string of a JSON value scrubbed.
fn scrub_value(v: &mut Value, values: &[String], names: &[String]) {
    match v {
        Value::String(s) => *s = scrub(s, values, names),
        Value::Array(items) => items.iter_mut().for_each(|i| scrub_value(i, values, names)),
        Value::Object(map) => {
            let old = std::mem::take(map);
            for (k, mut item) in old {
                scrub_value(&mut item, values, names);
                map.insert(scrub(&k, values, names), item);
            }
        }
        _ => {}
    }
}

/// Ids as they go out: the id itself, or a stand-in where it held something excluded.
struct Ids<'a> {
    values: &'a [String],
    names: &'a [String],
    given: HashMap<String, String>,
}

impl Ids<'_> {
    fn of(&mut self, kind: &str, id: &str) -> String {
        if let Some(out) = self.given.get(id) {
            return out.clone();
        }
        let clean = scrub(id, self.values, self.names);
        let out = if clean == id { clean } else { format!("{kind}-{}", self.given.len() + 1) };
        self.given.insert(id.to_string(), out.clone());
        out
    }
}

/// Builds what an explanation sends from `graph`, the result as the server ran it.
///
/// `steps` are the values the query's steps wrote (`step_values`); `query_text` the query as the
/// person wrote it; `max_nodes` the most nodes that go with their properties.
pub fn build(
    graph: &GraphSet,
    target: &Target,
    policy: &DataPolicy,
    steps: &[StepValue],
    query_text: &str,
    max_nodes: usize,
    consent: Consent,
) -> Result<Payload, Refusal> {
    if !policy.readable {
        return Err(Refusal::Closed);
    }
    let index = Index::new(graph);
    let values = excluded_values(policy, graph);
    let names = excluded_names(policy);

    // The target in the result: nodes by place, its edges, and the ids not found.
    let mut missing = 0;
    let mut nodes: Vec<usize> = Vec::new();
    let mut seen_nodes = BTreeSet::new();
    for id in target.nodes() {
        match index.node_at.get(id.as_str()) {
            Some(&n) if seen_nodes.insert(n) => nodes.push(n),
            Some(_) => {}
            None => missing += 1,
        }
    }
    let mut edges: Vec<usize> = Vec::new();
    let mut seen_edges = BTreeSet::new();
    for id in target.edges() {
        match index.edge_at.get(id.as_str()) {
            Some(&e) if seen_edges.insert(e) => edges.push(e),
            Some(_) => {}
            None => missing += 1,
        }
    }
    // A selected edge brings its ends: an edge without them says nothing.
    for &e in &edges {
        let edge = &graph.edges[e];
        for end in [&edge.from, &edge.to] {
            if let Some(&n) = index.node_at.get(end.as_str())
                && seen_nodes.insert(n)
            {
                nodes.push(n);
            }
        }
    }
    if nodes.is_empty() {
        return Err(Refusal::NotInResult);
    }
    // A selection or community: the edges between its nodes belong to it too.
    if !matches!(target, Target::Path { .. }) {
        for &n in &nodes {
            for &e in &index.incident[n] {
                if let Some(o) = index.other(e, n)
                    && seen_nodes.contains(&o)
                    && seen_edges.insert(e)
                {
                    edges.push(e);
                }
            }
        }
    }

    // Which nodes go with their properties: all up to the limit, else the highest degree first.
    let total_nodes = nodes.len();
    let max_nodes = max_nodes.max(1);
    let sent_nodes: Vec<usize> = if total_nodes <= max_nodes {
        nodes.clone()
    } else if consent.accept_cut {
        let mut by_degree = nodes.clone();
        // A path keeps its order and its ends; a group sends its best connected nodes.
        if !matches!(target, Target::Path { .. }) {
            by_degree.sort_by(|a, b| {
                index.degree(*b).cmp(&index.degree(*a)).then_with(|| graph.nodes[*a].id.cmp(&graph.nodes[*b].id))
            });
        }
        by_degree.truncate(max_nodes);
        by_degree
    } else {
        return Err(Refusal::TooLarge { sent: max_nodes, total: total_nodes });
    };
    let sent_set: BTreeSet<usize> = sent_nodes.iter().copied().collect();
    let target_set: BTreeSet<usize> = nodes.iter().copied().collect();

    // Every property of the target excluded: asked first.
    let has_props = sent_nodes.iter().any(|&n| !graph.nodes[n].properties.is_empty());
    let all_excluded = has_props
        && sent_nodes.iter().all(|&n| {
            let node = &graph.nodes[n];
            node.properties.keys().all(|k| excluded(policy, &node.labels, k) || is_step_value(steps, k))
        });
    if all_excluded && !consent.figures_only {
        return Err(Refusal::AllExcluded);
    }

    let mut ids = Ids { values: &values, names: &names, given: HashMap::new() };
    let mut excluded_seen = BTreeSet::new();
    let mut items = Vec::new();
    let props_of = |labels: &[String], props: &BTreeMap<String, Value>, excluded_seen: &mut BTreeSet<String>| {
        let mut out = Map::new();
        for (k, v) in props {
            if excluded(policy, labels, k) {
                excluded_seen.insert(format!("{}.{k}", first_label(labels)));
                continue;
            }
            // Step values go as figures, the rest as data.
            if is_step_value(steps, k) {
                continue;
            }
            let mut v = v.clone();
            scrub_value(&mut v, &values, &names);
            out.insert(scrub(k, &values, &names), v);
        }
        out
    };
    let mut node_values = Vec::new();
    for &n in &sent_nodes {
        let node = &graph.nodes[n];
        let props = if all_excluded { Map::new() } else { props_of(&node.labels, &node.properties, &mut excluded_seen) };
        let id = ids.of("node", &node.id);
        items.push(SentItem { kind: "node", id: node.id.clone(), properties: props.keys().cloned().collect() });
        node_values.push(json!({ "id": id, "labels": node.labels, "properties": props }));
    }
    let mut edge_values = Vec::new();
    let mut sent_edge_count = 0;
    let total_edges = edges.len();
    for &e in &edges {
        let edge = &graph.edges[e];
        let (Some(&a), Some(&b)) = (index.node_at.get(edge.from.as_str()), index.node_at.get(edge.to.as_str())) else {
            continue;
        };
        if !sent_set.contains(&a) || !sent_set.contains(&b) || sent_edge_count >= MAX_EDGES {
            continue;
        }
        sent_edge_count += 1;
        let types = std::slice::from_ref(&edge.edge_type);
        let props = if all_excluded { Map::new() } else { props_of(types, &edge.properties, &mut excluded_seen) };
        items.push(SentItem { kind: "edge", id: edge.id.clone(), properties: props.keys().cloned().collect() });
        edge_values.push(json!({
            "id": ids.of("edge", &edge.id),
            "type": edge.edge_type,
            "from": ids.of("node", &edge.from),
            "to": ids.of("node", &edge.to),
            "properties": props,
        }));
    }

    // Counts of what is around: neighbours per label, edges leaving per type, nodes not sent.
    let mut neighbours: BTreeMap<String, usize> = BTreeMap::new();
    let mut neighbour_set = BTreeSet::new();
    let mut leaving: BTreeMap<String, usize> = BTreeMap::new();
    let mut inside = 0usize;
    let mut outside = 0usize;
    let mut counted_edges = BTreeSet::new();
    for &n in &nodes {
        for &e in &index.incident[n] {
            let Some(o) = index.other(e, n) else { continue };
            if !counted_edges.insert(e) {
                continue;
            }
            if target_set.contains(&o) {
                inside += 1;
            } else {
                outside += 1;
                *leaving.entry(graph.edges[e].edge_type.clone()).or_default() += 1;
                if neighbour_set.insert(o) {
                    *neighbours.entry(first_label(&graph.nodes[o].labels).to_string()).or_default() += 1;
                }
            }
        }
    }
    let mut not_sent: BTreeMap<String, usize> = BTreeMap::new();
    for &n in &nodes {
        if !sent_set.contains(&n) {
            *not_sent.entry(first_label(&graph.nodes[n].labels).to_string()).or_default() += 1;
        }
    }

    // The figures.
    let mut figures = Vec::new();
    match target {
        Target::Selection { .. } if nodes.len() == 1 => {
            let n = nodes[0];
            let degree = index.degree(n);
            let higher = (0..graph.nodes.len()).filter(|&o| index.degree(o) > degree).count();
            figures.push(Figure::Degree { value: degree as u64, rank: higher + 1, of: graph.nodes.len() });
            for sv in steps {
                if excluded(policy, &graph.nodes[n].labels, &sv.property) {
                    continue;
                }
                let Some(value) = graph.nodes[n].properties.get(&sv.property) else { continue };
                match sv.kind {
                    ValueKind::Score => {
                        if let Some(x) = value.as_f64() {
                            let (rank, of) = index.rank_of(&sv.property, x);
                            figures.push(Figure::Score {
                                step: sv.step,
                                measure: sv.measure.into(),
                                value: x,
                                rank,
                                of,
                            });
                        }
                    }
                    ValueKind::Group => {
                        let mut sizes: HashMap<String, usize> = HashMap::new();
                        for node in &graph.nodes {
                            if let Some(g) = node.properties.get(&sv.property) {
                                *sizes.entry(g.to_string()).or_default() += 1;
                            }
                        }
                        let size = sizes.get(&value.to_string()).copied().unwrap_or(0);
                        let largest = sizes.values().all(|s| *s <= size);
                        figures.push(Figure::Group { step: sv.step, measure: sv.measure.into(), size, largest });
                    }
                    ValueKind::Flag => {
                        if let Some(b) = value.as_bool() {
                            figures.push(Figure::Flag { step: sv.step, measure: sv.measure.into(), value: b });
                        }
                    }
                }
            }
            figures.push(Figure::Articulation { value: index.articulation(n) });
        }
        Target::Path { .. } => {
            let length = edges.len();
            figures.push(Figure::PathLength { edges: length });
            let (first, last) = (nodes[0], *nodes.last().unwrap_or(&nodes[0]));
            if let Some((shortest, count)) = index.shortest(first, last) {
                figures.push(Figure::Shortest {
                    length: shortest,
                    count: count.min(MAX_SHORTEST_COUNT),
                    capped: count > MAX_SHORTEST_COUNT,
                });
            }
        }
        _ => {
            let mut by_label: BTreeMap<String, usize> = BTreeMap::new();
            for &n in &nodes {
                *by_label.entry(first_label(&graph.nodes[n].labels).to_string()).or_default() += 1;
            }
            figures.push(Figure::Nodes { total: nodes.len(), by_label });
            figures.push(Figure::Edges { inside, outside });
            if nodes.len() >= 2 {
                let possible = nodes.len() * (nodes.len() - 1) / 2;
                let value = (inside as f64 / possible as f64 * 100.0).round() / 100.0;
                figures.push(Figure::Density { value });
            }
        }
    }
    if !neighbours.is_empty() {
        figures.push(Figure::Neighbours { total: neighbour_set.len(), by_label: neighbours.clone() });
    }

    // The schema of the result, without excluded names.
    let mut labels = BTreeSet::new();
    let mut edge_types = BTreeSet::new();
    let mut properties: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for n in &graph.nodes {
        for l in &n.labels {
            labels.insert(l.clone());
        }
        let label = first_label(&n.labels).to_string();
        for k in n.properties.keys() {
            if !excluded(policy, &n.labels, k) && !is_step_value(steps, k) {
                properties.entry(label.clone()).or_default().insert(k.clone());
            }
        }
    }
    for e in &graph.edges {
        edge_types.insert(e.edge_type.clone());
        for k in e.properties.keys() {
            if !excluded(policy, std::slice::from_ref(&e.edge_type), k) {
                properties.entry(e.edge_type.clone()).or_default().insert(k.clone());
            }
        }
    }
    let property_count: usize = properties.values().map(BTreeSet::len).sum();
    let mut schema = json!({ "labels": labels, "edgeTypes": edge_types, "properties": properties });
    scrub_value(&mut schema, &values, &names);

    let mut figure_value = serde_json::to_value(&figures).unwrap_or(Value::Null);
    scrub_value(&mut figure_value, &values, &names);
    let mut data = json!({
        "target": target.kind(),
        "nodes": node_values,
        "edges": edge_values,
        "figures": figure_value,
        "neighboursOutsideByLabel": neighbours,
        "edgesLeavingByType": leaving,
    });
    if !not_sent.is_empty() {
        data["targetNodesNotSentByLabel"] = json!(not_sent);
    }
    if let Target::Path { .. } = target {
        data["pathOrder"] = json!(sent_nodes.iter().map(|&n| ids.of("node", &graph.nodes[n].id)).collect::<Vec<_>>());
    }
    // Labels and types go as they are: they are the schema. Everything else was built from
    // scrubbed parts; this pass catches what a figure or a key may still hold.
    scrub_value(&mut data, &values, &names);

    let sent = Sent {
        query_text: !query_text.trim().is_empty(),
        schema: SchemaCounts { labels: labels.len(), edge_types: edge_types.len(), properties: property_count },
        nodes: Count { sent: sent_nodes.len(), total: total_nodes },
        edges: Count { sent: sent_edge_count, total: total_edges },
        missing,
        items,
        neighbours: neighbour_set.len(),
        figures: figures.len(),
        excluded: excluded_seen.into_iter().collect(),
        rest_nodes: graph.nodes.len().saturating_sub(total_nodes),
        rest_edges: graph.edges.len().saturating_sub(total_edges),
        figures_only: all_excluded,
    };
    Ok(Payload { figures, data, schema, query_text: scrub(query_text, &values, &names), sent })
}

fn is_step_value(steps: &[StepValue], key: &str) -> bool {
    steps.iter().any(|s| s.property == key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::store::DatasourceAccess;
    use crate::shapes::{Edge, GraphSchema, Node};

    fn node(id: &str, label: &str, props: Value) -> Node {
        Node {
            id: id.into(),
            labels: vec![label.into()],
            properties: serde_json::from_value(props).unwrap(),
        }
    }

    fn edge(id: &str, ty: &str, from: &str, to: &str) -> Edge {
        Edge { id: id.into(), edge_type: ty.into(), from: from.into(), to: to.into(), properties: BTreeMap::new() }
    }

    /// A device used by seven accounts, two of which pay each other, and one person.
    fn payments() -> GraphSet {
        let mut nodes = vec![node(
            "g1",
            "Gerät",
            json!({ "fingerabdruck": "7f3a", "ip": "10.1.2.3", "typ": "Telefon", "pagerank": 0.118, "community": 0 }),
        )];
        let mut edges = Vec::new();
        for i in 1..=7 {
            nodes.push(node(
                &format!("k{i}"),
                "Konto",
                json!({ "nummer": format!("K-{i}"), "iban": format!("DE89-SECRET-{i}"), "pagerank": 0.01 * f64::from(i), "community": 0 }),
            ));
            edges.push(edge(&format!("n{i}"), "NUTZT", &format!("k{i}"), "g1"));
        }
        nodes.push(node("p1", "Person", json!({ "name": "Lea Hoffmann", "pagerank": 0.02, "community": 1 })));
        edges.push(edge("z1", "ZAHLT_AN", "k1", "k2"));
        edges.push(edge("h1", "HAT", "p1", "k1"));
        GraphSet { nodes, edges, paths: None, schema: GraphSchema::default(), truncated: None, notices: None, suggested: None }
    }

    fn policy(readable: bool, excluded: &[&str], max_rows: usize) -> DataPolicy {
        DataPolicy::new(
            &DatasourceAccess { readable, excluded_fields: excluded.iter().map(|s| s.to_string()).collect() },
            max_rows,
        )
    }

    fn steps() -> Vec<StepValue> {
        vec![
            StepValue { step: 1, property: "pagerank".into(), measure: "pagerank", kind: ValueKind::Score },
            StepValue { step: 2, property: "community".into(), measure: "community", kind: ValueKind::Group },
        ]
    }

    fn select(nodes: &[&str]) -> Target {
        Target::Selection { nodes: nodes.iter().map(|s| s.to_string()).collect(), edges: Vec::new() }
    }

    /// Every text of what goes to the model: data, schema and query.
    fn outgoing(p: &Payload) -> String {
        format!("{} {} {}", p.data, p.schema, p.query_text)
    }

    #[test]
    fn nothing_goes_without_the_opt_in() {
        let r = build(&payments(), &select(&["g1"]), &policy(false, &[], 200), &steps(), "MATCH", 50, Consent::default());
        assert_eq!(r, Err(Refusal::Closed));
    }

    #[test]
    fn excluded_fields_never_appear_as_names_values_or_in_sentences() {
        let graph = payments();
        let query = "MATCH (k:Konto)-[:NUTZT]->(g) WHERE k.iban <> 'DE89-SECRET-3' AND g.ip = '10.1.2.3' RETURN k, g";
        let p = build(
            &graph,
            &select(&["g1", "k1", "k3"]),
            &policy(true, &["Gerät.ip", "Konto.iban"], 200),
            &steps(),
            query,
            50,
            Consent::default(),
        )
        .unwrap();
        let out = outgoing(&p);
        for secret in ["10.1.2.3", "DE89-SECRET", "iban", "\"ip\""] {
            assert!(!out.contains(secret), "{secret} went out: {out}");
        }
        // The query keeps its shape; names and values are replaced as words.
        assert!(p.query_text.contains("k.[excluded] <> '[excluded]'"), "{}", p.query_text);
        assert!(p.query_text.contains("g.[excluded] = '[excluded]'"), "{}", p.query_text);
        // Allowed properties go, and the report names what was left out.
        assert!(out.contains("7f3a") && out.contains("K-1"), "{out}");
        assert_eq!(p.sent.excluded, vec!["Gerät.ip".to_string(), "Konto.iban".to_string()]);
        let device = p.sent.items.iter().find(|i| i.id == "g1").unwrap();
        assert_eq!(device.properties, vec!["fingerabdruck".to_string(), "typ".to_string()]);
    }

    #[test]
    fn an_id_holding_an_excluded_value_goes_as_a_stand_in() {
        let mut graph = payments();
        graph.nodes[1].id = "DE89-SECRET-1".into();
        for e in &mut graph.edges {
            for end in [&mut e.from, &mut e.to] {
                if end == "k1" {
                    *end = "DE89-SECRET-1".into();
                }
            }
        }
        let p = build(
            &graph,
            &select(&["DE89-SECRET-1", "k2"]),
            &policy(true, &["iban"], 200),
            &steps(),
            "",
            50,
            Consent::default(),
        )
        .unwrap();
        let out = outgoing(&p);
        assert!(!out.contains("SECRET"), "{out}");
        assert!(out.contains("node-1"), "{out}");
        // The edge between them still connects the stand-in.
        assert_eq!(p.data["edges"][0]["from"], "node-1", "{}", p.data);
    }

    #[test]
    fn neighbours_outside_go_only_as_counts() {
        let p = build(&payments(), &select(&["g1"]), &policy(true, &[], 200), &steps(), "", 50, Consent::default())
            .unwrap();
        assert_eq!(p.data["nodes"].as_array().unwrap().len(), 1, "only the selection: {}", p.data);
        assert_eq!(p.data["neighboursOutsideByLabel"], json!({ "Konto": 7 }));
        assert_eq!(p.data["edgesLeavingByType"], json!({ "NUTZT": 7 }));
        let out = outgoing(&p);
        assert!(!out.contains("K-1") && !out.contains("Lea Hoffmann"), "no neighbour data: {out}");
        assert_eq!(p.sent.neighbours, 7);
        assert_eq!(p.sent.rest_nodes, 9);
        // The figures: highest degree, step values with rank, the largest community, no cut point.
        assert!(p.figures.contains(&Figure::Degree { value: 7, rank: 1, of: 9 }), "{:?}", p.figures);
        assert!(p.figures.contains(&Figure::Score { step: 1, measure: "pagerank".into(), value: 0.118, rank: 1, of: 9 }));
        assert!(p.figures.contains(&Figure::Group { step: 2, measure: "community".into(), size: 8, largest: true }));
        assert!(p.figures.contains(&Figure::Articulation { value: true }), "k2..k7 hang on g1: {:?}", p.figures);
        // Step values go as figures, not as properties.
        assert!(p.data["nodes"][0]["properties"].get("pagerank").is_none());
    }

    #[test]
    fn a_selection_over_the_limit_asks_then_sends_the_best_connected() {
        let graph = payments();
        let all: Vec<&str> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
        let r = build(&graph, &select(&all), &policy(true, &[], 3), &steps(), "", 3, Consent::default());
        assert_eq!(r, Err(Refusal::TooLarge { sent: 3, total: 9 }));
        let p = build(
            &graph,
            &select(&all),
            &policy(true, &[], 3),
            &steps(),
            "",
            3,
            Consent { accept_cut: true, figures_only: false },
        )
        .unwrap();
        assert_eq!(p.sent.nodes, Count { sent: 3, total: 9 });
        assert_eq!(p.data["nodes"][0]["id"], "g1", "highest degree first: {}", p.data);
        assert_eq!(p.data["nodes"][1]["id"], "k1");
        let not_sent: usize = p.data["targetNodesNotSentByLabel"].as_object().unwrap().values().map(|v| v.as_u64().unwrap() as usize).sum();
        assert_eq!(not_sent, 6);
        assert!(p.data["edges"].as_array().unwrap().iter().all(|e| {
            let sent = ["g1", "k1", "k2"];
            sent.contains(&e["from"].as_str().unwrap()) && sent.contains(&e["to"].as_str().unwrap())
        }));
    }

    #[test]
    fn a_target_with_everything_excluded_asks_first() {
        let graph = payments();
        let p = policy(true, &["Person.name"], 200);
        assert_eq!(build(&graph, &select(&["p1"]), &p, &steps(), "", 50, Consent::default()), Err(Refusal::AllExcluded));
        let ok = build(&graph, &select(&["p1"]), &p, &steps(), "", 50, Consent { accept_cut: false, figures_only: true })
            .unwrap();
        assert!(ok.sent.figures_only);
        assert!(!outgoing(&ok).contains("Lea Hoffmann"));
    }

    #[test]
    fn paths_get_length_and_shortest_paths_communities_their_density() {
        let graph = payments();
        let path = Target::Path {
            nodes: vec!["p1".into(), "k1".into(), "g1".into(), "k4".into()],
            edges: vec!["h1".into(), "n1".into(), "n4".into()],
        };
        let p = build(&graph, &path, &policy(true, &[], 200), &steps(), "", 50, Consent::default()).unwrap();
        assert!(p.figures.contains(&Figure::PathLength { edges: 3 }));
        assert!(p.figures.contains(&Figure::Shortest { length: 3, count: 1, capped: false }), "{:?}", p.figures);
        assert_eq!(p.data["pathOrder"], json!(["p1", "k1", "g1", "k4"]));

        let members: Vec<String> = ["g1", "k1", "k2", "k3"].iter().map(|s| s.to_string()).collect();
        let p = build(&graph, &Target::Community { nodes: members }, &policy(true, &[], 200), &steps(), "", 50, Consent::default())
            .unwrap();
        assert!(p.figures.contains(&Figure::Nodes { total: 4, by_label: BTreeMap::from([("Gerät".into(), 1), ("Konto".into(), 3)]) }));
        // g1-k1, g1-k2, g1-k3, k1-k2 inside; g1 to k4..k7 and p1 to k1 outside.
        assert!(p.figures.contains(&Figure::Edges { inside: 4, outside: 5 }), "{:?}", p.figures);
        assert!(p.figures.contains(&Figure::Density { value: 0.67 }), "{:?}", p.figures);
    }

    #[test]
    fn ids_not_in_the_result_are_counted_not_guessed() {
        let p = build(&payments(), &select(&["g1", "gone"]), &policy(true, &[], 200), &steps(), "", 50, Consent::default())
            .unwrap();
        assert_eq!(p.sent.missing, 1);
        assert_eq!(
            build(&payments(), &select(&["gone"]), &policy(true, &[], 200), &steps(), "", 50, Consent::default()),
            Err(Refusal::NotInResult)
        );
    }

    #[test]
    fn targets_are_checked() {
        assert!(select(&[]).check().is_err());
        let bad_path = Target::Path { nodes: vec!["a".into(), "b".into()], edges: Vec::new() };
        assert!(bad_path.check().is_err());
        assert_eq!(select(&["a"]).purpose(), "explain_selection");
        let t: Target = serde_json::from_value(json!({ "kind": "community", "nodes": ["a"] })).unwrap();
        assert_eq!(t.purpose(), "explain_community");
    }

    #[test]
    fn steps_name_the_values_they_write() {
        let raw = vec![
            json!({ "id": "s1", "type": "centrality", "frame": "A", "measure": "pageRank" }),
            json!({ "id": "s2", "type": "communities", "frame": "A", "algorithm": "louvain", "name": "gruppe" }),
            json!({ "id": "s3", "type": "articulationPoints", "frame": "A" }),
        ];
        let parsed = crate::analysis::check_steps(&raw, &BTreeSet::from(["A"]), "steps").unwrap();
        let with: Vec<(usize, &Step)> = parsed.iter().enumerate().collect();
        let values = step_values(&with);
        assert_eq!(values[0], StepValue { step: 1, property: "pagerank".into(), measure: "pagerank", kind: ValueKind::Score });
        assert_eq!(values[1].property, "gruppe");
        assert_eq!(values[2].kind, ValueKind::Flag);
        assert!(parsed.iter().all(|s| keeps_graph(&s.kind)));
    }
}
