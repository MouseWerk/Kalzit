//! The graph dataset of docs/PLAN.md, section 11: 100,000 nodes and 500,000 edges from a fixed
//! seed, the same graph on every run and every machine. It is the generator of the UI's tests and
//! benchmarks (`ui/src/panels/graph/test/generate.ts`, `generateGraph`) step for step, so the
//! server and the UI measure the same graph; `fingerprint` checks that, against the value the
//! UI's test pins as well.
//!
//! Nodes get one of four labels (by their place), a `name` and a `score`; edges connect mostly
//! within groups of 50 nodes (85 %, type `KNOWS`, so communities exist), the rest anywhere
//! (`BOUGHT`), each with a `since` timestamp and a `weight` from 1 to 9.

use std::collections::BTreeMap;

use kalzit::shapes::{Edge, GraphSchema, GraphSet, Node};
use serde_json::{Value, json};

/// Nodes and edges of the section 11 dataset, and its seed.
pub const NODES: usize = 100_000;
pub const EDGES: usize = 500_000;
pub const SEED: u32 = 1;

/// `fingerprint(&generate(NODES, EDGES, SEED))`.
pub const FINGERPRINT: u32 = 0x0156_26ef;
/// `fingerprint(&generate(10_000, 50_000, SEED))`; the UI's `generate.test.ts` pins the same value.
pub const FINGERPRINT_10K: u32 = 0x1ea8_7ae8;

const LABELS: [&str; 4] = ["Customer", "Product", "Order", "Supplier"];
const GROUP: usize = 50;
const DAY_MS: i64 = 86_400_000;
/// 2026-01-01T00:00:00Z in Unix milliseconds (`Date.UTC(2026, 0, 1)`).
const START_MS: i64 = 1_767_225_600_000;

/// The linear congruential generator of `generateGraph`: numbers in [0, 1).
struct Random(u32);

impl Random {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(self.0) / 4_294_967_296.0
    }

    /// `Math.floor(random() * n)`.
    fn below(&mut self, n: usize) -> usize {
        (self.next() * n as f64) as usize
    }
}

/// The graph of `nodes` nodes and `edges` edges for `seed`.
pub fn generate(nodes: usize, edges: usize, seed: u32) -> GraphSet {
    let mut random = Random(seed);
    let node_list: Vec<Node> = (0..nodes)
        .map(|i| Node {
            id: format!("n{i}"),
            labels: vec![LABELS[i % LABELS.len()].to_string()],
            properties: BTreeMap::from([
                ("name".to_string(), json!(format!("Node {i}"))),
                ("score".to_string(), json!(random.below(100))),
            ]),
        })
        .collect();
    let mut edge_list = Vec::with_capacity(edges);
    for e in 0..edges {
        let from = random.below(nodes);
        let local = random.next() < 0.85;
        let base = from / GROUP * GROUP;
        let to = if local { (nodes - 1).min(base + random.below(GROUP)) } else { random.below(nodes) };
        let since = START_MS + random.below(300) as i64 * DAY_MS;
        let weight = 1 + random.below(9);
        edge_list.push(Edge {
            id: format!("e{e}"),
            edge_type: if local { "KNOWS" } else { "BOUGHT" }.to_string(),
            from: format!("n{from}"),
            to: format!("n{to}"),
            properties: BTreeMap::from([("since".to_string(), json!(since)), ("weight".to_string(), json!(weight))]),
        });
    }
    GraphSet {
        nodes: node_list,
        edges: edge_list,
        paths: None,
        schema: GraphSchema {
            labels: LABELS.iter().map(|l| l.to_string()).collect(),
            edge_types: vec!["KNOWS".into(), "BOUGHT".into()],
            property_keys: LABELS.iter().map(|l| (l.to_string(), vec!["name".into(), "score".into()])).collect(),
        },
        truncated: None,
        notices: None,
        suggested: None,
    }
}

/// The first `nodes` nodes of `graph` and the edges between them: a smaller graph of the same
/// kind, for the steps that cannot read all of it.
pub fn subset(graph: &GraphSet, nodes: usize) -> GraphSet {
    let keep = |id: &str| id[1..].parse::<usize>().is_ok_and(|i| i < nodes);
    GraphSet {
        nodes: graph.nodes[..nodes.min(graph.nodes.len())].to_vec(),
        edges: graph.edges.iter().filter(|e| keep(&e.from) && keep(&e.to)).cloned().collect(),
        ..graph.clone()
    }
}

/// FNV-1a (32 bit) over one line per node (`id|label|score`) and per edge
/// (`id|type|from|to|since|weight`): equal fingerprints, equal graphs.
pub fn fingerprint(graph: &GraphSet) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    let mut feed = |line: String| {
        for byte in line.bytes().chain(std::iter::once(b'\n')) {
            hash ^= u32::from(byte);
            hash = hash.wrapping_mul(0x0100_0193);
        }
    };
    let text = |v: Option<&Value>| v.map(Value::to_string).unwrap_or_default();
    for n in &graph.nodes {
        feed(format!("{}|{}|{}", n.id, n.labels.join(":"), text(n.properties.get("score"))));
    }
    for e in &graph.edges {
        feed(format!(
            "{}|{}|{}|{}|{}|{}",
            e.id,
            e.edge_type,
            e.from,
            e.to,
            text(e.properties.get("since")),
            text(e.properties.get("weight"))
        ));
    }
    hash
}
