//! Speed of the graph work on the server (docs/PLAN.md, 0.8.7 "Größe und Tempo für Graphen"), on
//! the dataset of section 11 (`dataset`: 100,000 nodes, 500,000 edges) or a part of it:
//!
//! - `result/*`: building a graph answer from a source's nodes and edges (`GraphBuilder`, what
//!   Neo4j, Memgraph and TigerGraph share) and writing it as the JSON the client receives, the
//!   answer streaming will replace;
//! - `algorithms/*`: the graph algorithm steps as they run on the Kalzit server
//!   (`algo::apply_owned`, on the graph the query route hands over; until #590 they measured
//!   `algo::apply` on a borrowed graph, copy included), the costly ones (betweenness, closeness,
//!   similarity) on the part their limits allow; `algorithms/pagerank-borrowed/100k` measures
//!   `algo::apply` on a borrowed graph, as the canvas's quick actions and a library's answer run;
//! - `summary/*`: the summarizing step that exists today (`mergeNodes` by label).
//!
//! `cargo bench -p kalzit --bench graph` runs them (criterion, ten samples each, the median
//! counts); `tools/bench/compare.mjs` holds the medians to `tools/bench/baseline.json`.
//! `-- <filter>` runs some, `-- --test` each once (a quick check that they work).

mod dataset;

use std::hint::black_box;
use std::time::Duration;

use criterion::{BatchSize, Criterion, SamplingMode, criterion_group, criterion_main};
use kalzit::analysis::StepKind;
use kalzit::analysis::algo::{self, AlgoLimits};
use kalzit::analysis::steps::Control;
use kalzit::datasources::frame::ResponseBudget;
use kalzit::datasources::graph::{GraphBuilder, GraphLimits};
use kalzit::shapes::{Edge, GraphSet, Node, QueryResult};
use serde_json::{Value, json};

/// Steps read the whole dataset: no node, memory or time limit gets in the way of a measurement.
fn control() -> Control {
    Control::unbounded()
        .with_algorithm_limits(AlgoLimits {
            timeout_secs: 3_600,
            max_nodes: 10_000_000,
            max_memory_bytes: usize::MAX,
            ..AlgoLimits::default()
        })
        .with_algorithm_slot(true)
}

fn step(value: Value) -> StepKind {
    let mut value = value;
    value["frame"] = json!("A");
    serde_json::from_value(value).expect("a valid step")
}

/// Builds a graph answer the way a source reads one: every node, then every edge with its ends.
/// The nodes and edges arrive as a source hands them over, owned; the answer is returned, so its
/// drop is not measured.
fn build((nodes, edges): (Vec<Node>, Vec<Edge>)) -> GraphSet {
    let limits =
        GraphLimits { max_nodes: nodes.len(), max_edges: edges.len(), budget: ResponseBudget::new(usize::MAX / 2) };
    let mut builder = GraphBuilder::new(limits);
    for node in nodes {
        builder.add_node(node);
    }
    for edge in edges {
        builder.add_edge(edge, &[], &[]);
    }
    builder.finish()
}

fn benches(c: &mut Criterion) {
    let full = dataset::generate(dataset::NODES, dataset::EDGES, dataset::SEED);
    let changed = "the dataset is no longer the one of the UI's generator (ui/src/panels/graph/test/generate.ts)";
    assert_eq!(dataset::fingerprint(&full), dataset::FINGERPRINT, "{changed}");
    assert_eq!(
        dataset::fingerprint(&dataset::generate(10_000, 50_000, dataset::SEED)),
        dataset::FINGERPRINT_10K,
        "{changed}"
    );
    let parts = [10_000, 20_000, 5_000].map(|n| (n, dataset::subset(&full, n)));
    let part = |n: usize| &parts.iter().find(|(size, _)| *size == n).expect("a prepared part").1;

    let mut group = c.benchmark_group("result");
    group.sample_size(10).sampling_mode(SamplingMode::Flat).measurement_time(Duration::from_secs(5));
    for (name, graph) in [("10k", part(10_000)), ("100k", &full)] {
        group.bench_function(format!("build/{name}"), |b| {
            b.iter_batched(|| (graph.nodes.clone(), graph.edges.clone()), build, BatchSize::PerIteration)
        });
    }
    let answer = QueryResult::Graph { graph: full.clone() };
    group.bench_function("json/100k", |b| {
        b.iter_with_large_drop(|| serde_json::to_vec(black_box(&answer)).expect("JSON"))
    });
    group.finish();

    let algorithms: Vec<(&str, usize, Value)> = vec![
        ("pagerank", 100_000, json!({ "type": "centrality", "measure": "pageRank" })),
        ("eigenvector", 100_000, json!({ "type": "centrality", "measure": "eigenvector" })),
        ("betweenness", 5_000, json!({ "type": "centrality", "measure": "betweenness" })),
        ("closeness", 5_000, json!({ "type": "centrality", "measure": "closeness" })),
        ("louvain", 100_000, json!({ "type": "communities", "algorithm": "louvain" })),
        ("leiden", 100_000, json!({ "type": "communities", "algorithm": "leiden" })),
        ("label-propagation", 100_000, json!({ "type": "communities", "algorithm": "labelPropagation" })),
        ("weakly-connected", 100_000, json!({ "type": "communities", "algorithm": "weaklyConnected" })),
        ("strongly-connected", 100_000, json!({ "type": "communities", "algorithm": "stronglyConnected" })),
        ("k-core", 100_000, json!({ "type": "kCore" })),
        ("triangles", 100_000, json!({ "type": "triangles" })),
        ("bridges", 100_000, json!({ "type": "bridges" })),
        ("articulation-points", 100_000, json!({ "type": "articulationPoints" })),
        ("cycles", 100_000, json!({ "type": "cycles", "maxLength": 4 })),
        ("reachable", 100_000, json!({ "type": "reachable", "from": ["n0"], "maxHops": 3 })),
        ("shortest-path", 100_000, json!({ "type": "paths", "mode": "shortest", "from": "n0", "to": "n99999" })),
        (
            "weighted-path",
            100_000,
            json!({ "type": "paths", "mode": "weighted", "from": "n0", "to": "n99999", "weight": "weight" }),
        ),
        ("similarity", 20_000, json!({ "type": "similarity", "measure": "jaccard", "topK": 10 })),
        ("link-prediction", 20_000, json!({ "type": "linkPrediction", "measure": "adamicAdar", "topK": 50 })),
    ];
    let mut group = c.benchmark_group("algorithms");
    group.sample_size(10).sampling_mode(SamplingMode::Flat).measurement_time(Duration::from_secs(5));
    for (name, size, value) in algorithms {
        let kind = step(value);
        let graph = if size >= full.nodes.len() { &full } else { part(size) };
        // A step that fails here would measure its refusal, not its work.
        algo::apply(&kind, graph, &control()).unwrap_or_else(|e| panic!("{name}: {}", e.message));
        let label = format!("{name}/{}k", size / 1_000);
        group.bench_function(label, |b| {
            // As the query route runs a step: it hands the step the graph it answers
            // (`algo::apply_owned`), so the step writes into it. The graph for each sample is
            // copied, and the answer dropped, outside the measured time.
            b.iter_batched(
                || (control(), graph.clone()),
                |(ctl, graph)| algo::apply_owned(&kind, graph, &ctl),
                BatchSize::PerIteration,
            )
        });
    }
    // The way the canvas's quick actions and a source library's answer run a step: on a borrowed
    // graph (`algo::apply`), so the answer copies the graph once. PageRank answers all of it.
    let pagerank = step(json!({ "type": "centrality", "measure": "pageRank" }));
    group.bench_function("pagerank-borrowed/100k", |b| {
        b.iter_batched(control, |ctl| algo::apply(&pagerank, &full, &ctl), BatchSize::PerIteration)
    });
    group.finish();

    let mut group = c.benchmark_group("summary");
    group.sample_size(10).sampling_mode(SamplingMode::Flat).measurement_time(Duration::from_secs(5));
    let merge = step(json!({
        "type": "mergeNodes", "by": "label",
        "aggregates": [{ "op": "count", "name": "members" }, { "op": "mean", "property": "score", "name": "score" }],
        "edgeAggregates": [{ "op": "count", "name": "edges" }],
    }));
    group.bench_function("merge-by-label/100k", |b| {
        b.iter_batched(control, |ctl| algo::apply(&merge, &full, &ctl), BatchSize::PerIteration)
    });
    group.finish();
}

criterion_group!(graph, benches);
criterion_main!(graph);
