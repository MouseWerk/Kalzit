use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::*;
use crate::alerting::eval::{Outcome, SeriesOutcome, outcome_with, reduce_with};
use crate::alerting::rule::{Condition, Reduce, rule_steps};
use crate::shapes::{Edge, GraphSchema, Node, QueryResult, StepSummary, Truncated};

fn node(id: &str, labels: &[&str], properties: Value) -> Node {
    let properties: BTreeMap<String, Value> = serde_json::from_value(properties).unwrap();
    Node { id: id.into(), labels: labels.iter().map(|l| l.to_string()).collect(), properties }
}

fn edge(id: &str, edge_type: &str, from: &str, to: &str, properties: Value) -> Edge {
    let properties: BTreeMap<String, Value> = serde_json::from_value(properties).unwrap();
    Edge { id: id.into(), edge_type: edge_type.into(), from: from.into(), to: to.into(), properties }
}

/// The sample "Zahlungsnetz" in small: five accounts, one device, as the steps leave it (the
/// same properties whether they ran in the database or on the server).
fn payments() -> GraphSet {
    GraphSet {
        nodes: vec![
            node("k1", &["Konto"], json!({ "community": 0, "pagerank": 0.20, "degree": 3, "articulation": true })),
            node("k2", &["Konto"], json!({ "community": 0, "pagerank": 0.10, "degree": 2, "articulation": false })),
            node("k3", &["Konto"], json!({ "community": 0, "pagerank": 0.05, "degree": 1, "articulation": false })),
            node("k4", &["Konto"], json!({ "community": 1, "pagerank": 0.15, "degree": 2, "articulation": false })),
            node("k5", &["Konto", "Person"], json!({ "community": 1, "pagerank": 0.25, "degree": 2 })),
            node("g1", &["Gerät"], json!({ "community": 2, "pagerank": 0.25, "degree": 1 })),
        ],
        edges: vec![
            edge("e1", "NUTZT", "k1", "g1", json!({ "bridge": true })),
            edge("e2", "ZAHLT_AN", "k1", "k2", json!({ "bridge": false })),
            edge("e3", "ZAHLT_AN", "k2", "k3", json!({ "bridge": true })),
        ],
        schema: GraphSchema {
            labels: vec!["Gerät".into(), "Händler".into(), "Konto".into(), "Person".into()],
            edge_types: vec!["NUTZT".into(), "ZAHLT_AN".into()],
            property_keys: BTreeMap::new(),
        },
        ..GraphSet::default()
    }
}

fn steps() -> Vec<crate::analysis::Step> {
    rule_steps(&[
        json!({ "id": "s1", "type": "communities", "frame": "A", "algorithm": "louvain" }),
        json!({ "id": "s2", "type": "centrality", "frame": "A", "measure": "pageRank" }),
        json!({ "id": "s3", "type": "degree", "frame": "A" }),
        json!({ "id": "s4", "type": "bridges", "frame": "A" }),
        json!({ "id": "s5", "type": "articulationPoints", "frame": "A" }),
        json!({ "id": "s6", "type": "cycles", "frame": "A" }),
        json!({ "id": "s7", "type": "triangles", "frame": "A" }),
        json!({ "id": "off", "type": "kCore", "frame": "A", "disabled": true }),
    ])
    .unwrap()
}

fn places(ran_in: RanIn) -> Vec<StepPlace> {
    let mut out: Vec<StepPlace> =
        ["s1", "s2", "s3", "s4", "s5", "s7"].iter().map(|id| StepPlace::new(*id, ran_in)).collect();
    if ran_in == RanIn::Server {
        for place in &mut out {
            place.reason = Some("algorithm.no_library".into());
        }
    }
    out.push(cycles_place(2, false));
    out
}

fn cycles_place(count: u64, cut: bool) -> StepPlace {
    let mut place = StepPlace::new("s6", RanIn::Server);
    place.summary = Some(StepSummary {
        key: "analysis.summary.cycles".into(),
        values: [
            ("count".to_string(), json!(count)),
            ("cut".to_string(), json!(cut)),
            ("maxCount".to_string(), json!(200)),
            ("maxLength".to_string(), json!(6)),
        ]
        .into(),
    });
    place
}

fn spec(value: Value) -> Reduce {
    let mut value = value;
    value["shape"] = json!("graph");
    Reduce::parse(&value).unwrap_or_else(|e| panic!("{value}: {}", e.message))
}

fn measure(spec: &Reduce, graph: GraphSet, places: &[StepPlace]) -> Result<Reduction, EvalError> {
    let steps = steps();
    reduce_with(spec, &QueryResult::Graph { graph }, StepsRan { steps: &steps, places }, 100)
}

fn value(spec: &Reduce, graph: GraphSet) -> Reduced {
    let reduction = measure(spec, graph, &places(RanIn::Database)).unwrap();
    assert_eq!(reduction.series.len(), 1, "{spec:?}");
    reduction.series[0].value
}

fn per_label(count: &str) -> Reduce {
    spec(json!({ "measure": "countPerLabel", "count": count }))
}

#[test]
fn counts_per_label_and_type_give_one_instance_each() {
    let reduction = measure(&per_label("nodes"), payments(), &[]).unwrap();
    let got: Vec<(String, Reduced)> =
        reduction.series.iter().map(|s| (s.labels[NODE_LABEL].clone(), s.value)).collect();
    // A label of the schema without nodes is a value too; a node with two labels counts twice.
    assert_eq!(
        got,
        [
            ("Gerät".to_string(), Reduced::Value(1.0)),
            ("Händler".to_string(), Reduced::Value(0.0)),
            ("Konto".to_string(), Reduced::Value(5.0)),
            ("Person".to_string(), Reduced::Value(1.0)),
        ]
    );
    assert!(reduction.series.iter().all(|s| s.labels.len() == 1), "never a node as a label");

    let reduction = measure(&per_label("edges"), payments(), &[]).unwrap();
    let got: Vec<(String, Reduced)> =
        reduction.series.iter().map(|s| (s.labels[EDGE_TYPE_LABEL].clone(), s.value)).collect();
    assert_eq!(got, [("NUTZT".to_string(), Reduced::Value(1.0)), ("ZAHLT_AN".to_string(), Reduced::Value(2.0))]);

    let steps = steps();
    let result = QueryResult::Graph { graph: payments() };
    let too_many = reduce_with(&per_label("nodes"), &result, StepsRan { steps: &steps, places: &[] }, 3);
    assert_eq!(too_many.unwrap_err(), EvalError::TooManySeries { limit: 3 });

    // Each label is decided on its own: "more than 4" fires for one of four.
    let condition = Condition::parse(&json!({ "op": "gt", "value": 4 })).unwrap();
    let Outcome::Series { series, complete } =
        outcome_with(&per_label("nodes"), &condition, Ok(&result), StepsRan::default(), 100)
    else {
        panic!("series expected");
    };
    assert!(complete);
    let met: Vec<&str> = series
        .iter()
        .filter(|(_, o)| matches!(o, SeriesOutcome::Met(_)))
        .map(|(l, _)| l[NODE_LABEL].as_str())
        .collect();
    assert_eq!(met, ["Konto"]);
}

#[test]
fn community_measures_read_the_steps_partition() {
    let communities = spec(json!({ "measure": "communities", "step": "s1" }));
    let largest = spec(json!({ "measure": "largestCommunityNodes", "step": "s1" }));
    assert_eq!(value(&communities, payments()), Reduced::Value(3.0));
    assert_eq!(value(&largest, payments()), Reduced::Value(3.0));
    // 0 nodes are 0 communities, a value; nodes without the step's property are no data.
    assert_eq!(value(&communities, GraphSet::default()), Reduced::Value(0.0));
    let mut renamed = payments();
    for n in &mut renamed.nodes {
        n.properties.remove("community");
    }
    assert_eq!(value(&communities, renamed), Reduced::NoValue);
}

#[test]
fn components_and_own_names_are_read_under_their_property() {
    let steps = rule_steps(&[
        json!({ "id": "c", "type": "communities", "frame": "A", "algorithm": "weaklyConnected" }),
        json!({ "id": "n", "type": "communities", "frame": "A", "algorithm": "leiden", "name": "gruppe" }),
    ])
    .unwrap();
    let mut graph = payments();
    for (i, n) in graph.nodes.iter_mut().enumerate() {
        n.properties.insert("component".into(), json!(0));
        n.properties.insert("gruppe".into(), json!(i));
    }
    let result = QueryResult::Graph { graph };
    let ran = StepsRan { steps: &steps, places: &[] };
    let of = |step: &str| {
        let reduction =
            reduce_with(&spec(json!({ "measure": "communities", "step": step })), &result, ran, 100).unwrap();
        reduction.series[0].value
    };
    assert_eq!((of("c"), of("n")), (Reduced::Value(1.0), Reduced::Value(6.0)));
}

#[test]
fn the_same_value_wherever_the_step_ran_and_the_place_is_reported() {
    let largest = spec(json!({ "measure": "largestCommunityNodes", "step": "s1" }));
    let in_db = measure(&largest, payments(), &places(RanIn::Database)).unwrap();
    let on_server = measure(&largest, payments(), &places(RanIn::Server)).unwrap();
    assert_eq!(in_db.series, on_server.series);
    assert_eq!(
        in_db.step,
        Some(MeasureStep { id: "s1".into(), position: 1, ran_in: Some(RanIn::Database), reason: None })
    );
    assert_eq!(
        on_server.step,
        Some(MeasureStep {
            id: "s1".into(),
            position: 1,
            ran_in: Some(RanIn::Server),
            reason: Some("algorithm.no_library".into())
        })
    );
    // A library answers numbers as typed values at times (Int64); they are the same numbers.
    let typed = |graph: GraphSet| {
        let mut graph = graph;
        for n in &mut graph.nodes {
            if let Some(Value::Number(d)) = n.properties.get("degree").cloned() {
                n.properties.insert("degree".into(), json!({ "$type": "int64", "value": d.to_string() }));
            }
        }
        graph
    };
    let highest = spec(json!({ "measure": "nodeValue", "step": "s3", "function": "max" }));
    assert_eq!(value(&highest, typed(payments())), value(&highest, payments()));
    assert_eq!(value(&highest, payments()), Reduced::Value(3.0));
}

#[test]
fn node_values_take_the_highest_lowest_mean_or_sum() {
    let of = |function: &str| spec(json!({ "measure": "nodeValue", "step": "s2", "function": function }));
    assert_eq!(value(&of("max"), payments()), Reduced::Value(0.25));
    assert_eq!(value(&of("min"), payments()), Reduced::Value(0.05));
    let Reduced::Value(sum) = value(&of("sum"), payments()) else { panic!("sum") };
    assert!((sum - 1.0).abs() < 1e-12, "{sum}");
    let Reduced::Value(mean) = value(&of("mean"), payments()) else { panic!("mean") };
    assert!((mean - 1.0 / 6.0).abs() < 1e-12, "{mean}");
    // A second property of the step, by its name.
    let clustering = spec(json!({ "measure": "nodeValue", "step": "s7", "function": "max", "property": "clustering" }));
    let mut graph = payments();
    graph.nodes[0].properties.insert("clustering".into(), json!(0.5));
    assert_eq!(value(&clustering, graph), Reduced::Value(0.5));
    // No node with a value: no data, also for the sum and for an empty graph.
    assert_eq!(value(&of("sum"), GraphSet::default()), Reduced::NoValue);
    let mut bare = payments();
    for n in &mut bare.nodes {
        n.properties.remove("pagerank");
    }
    assert_eq!(value(&of("max"), bare), Reduced::NoValue);
    // Text is never read as a number.
    let mut text = payments();
    text.nodes[0].properties.insert("pagerank".into(), json!("0.3"));
    let error = measure(&of("max"), text, &[]).unwrap_err();
    assert_eq!(error, EvalError::NotANumber { field: "pagerank".into(), found: "text".into() });
}

#[test]
fn nodes_beyond_a_threshold_are_counted() {
    let above = spec(json!({ "measure": "nodesBeyond", "step": "s3", "beyond": "above", "threshold": 1 }));
    let below = spec(json!({ "measure": "nodesBeyond", "step": "s3", "beyond": "below", "threshold": 2 }));
    assert_eq!(value(&above, payments()), Reduced::Value(4.0));
    assert_eq!(value(&below, payments()), Reduced::Value(2.0));
    assert_eq!(value(&above, GraphSet::default()), Reduced::Value(0.0));
}

#[test]
fn structures_count_bridges_articulation_points_and_cycles() {
    assert_eq!(value(&spec(json!({ "measure": "bridges", "step": "s4" })), payments()), Reduced::Value(2.0));
    assert_eq!(value(&spec(json!({ "measure": "articulationPoints", "step": "s5" })), payments()), Reduced::Value(1.0));
    let cycles = spec(json!({ "measure": "cycles", "step": "s6" }));
    let reduction = measure(&cycles, payments(), &places(RanIn::Server)).unwrap();
    assert_eq!((reduction.series[0].value, reduction.truncated), (Reduced::Value(2.0), None));
    // Without the step's report there is nothing to count.
    assert_eq!(measure(&cycles, payments(), &[]).unwrap().series[0].value, Reduced::NoValue);

    // A list the step cut is a lower bound: "> 0" is decided.
    let cut = [cycles_place(200, true)];
    let steps = steps();
    let ran = StepsRan { steps: &steps, places: &cut };
    let result = QueryResult::Graph { graph: payments() };
    let reduction = reduce_with(&cycles, &result, ran, 100).unwrap();
    assert_eq!(
        reduction.truncated,
        Some(EvalError::Truncated { limit: Some(200), reason: Some("cycles.limit".into()) })
    );
    let some = Condition::parse(&json!({ "op": "gt", "value": 0 })).unwrap();
    let Outcome::Series { series, complete } = outcome_with(&cycles, &some, Ok(&result), ran, 100) else {
        panic!("decided at the lower bound");
    };
    assert_eq!((series[0].1.clone(), complete), (SeriesOutcome::Met(200.0), false));
    // "< 5" is decided as well (not met): there are at least 200.
    let few = Condition::parse(&json!({ "op": "lt", "value": 5 })).unwrap();
    let Outcome::Series { series, .. } = outcome_with(&cycles, &few, Ok(&result), ran, 100) else {
        panic!("decided at the lower bound");
    };
    assert_eq!(series[0].1, SeriesOutcome::NotMet(200.0));
    // "> 500" is not: the cut list may hold more.
    let many = Condition::parse(&json!({ "op": "gt", "value": 500 })).unwrap();
    assert!(matches!(outcome_with(&cycles, &many, Ok(&result), ran, 100), Outcome::Error(EvalError::Truncated { .. })));
}

#[test]
fn a_cut_graph_is_never_measured() {
    let mut graph = payments();
    graph.truncated = Some(Truncated { limit: 5000, reason: Some("graph.node_limit".into()) });
    let result = QueryResult::Graph { graph };
    let steps = steps();
    let ran = StepsRan { steps: &steps, places: &[] };
    let some = Condition::parse(&json!({ "op": "gt", "value": 0 })).unwrap();
    for measured in [
        per_label("nodes"),
        spec(json!({ "measure": "communities", "step": "s1" })),
        spec(json!({ "measure": "nodeValue", "step": "s2", "function": "max" })),
        spec(json!({ "measure": "nodesBeyond", "step": "s3", "beyond": "above", "threshold": 0 })),
        spec(json!({ "measure": "bridges", "step": "s4" })),
        spec(json!({ "measure": "cycles", "step": "s6" })),
    ] {
        let cut = EvalError::Truncated { limit: Some(5000), reason: Some("graph.node_limit".into()) };
        assert_eq!(reduce_with(&measured, &result, ran, 100).unwrap_err(), cut, "{measured:?}");
        assert_eq!(outcome_with(&measured, &some, Ok(&result), ran, 100), Outcome::Error(cut), "{measured:?}");
    }
}

#[test]
fn a_step_gone_or_turned_off_leaves_no_data() {
    let condition = Condition::parse(&json!({ "op": "gt", "value": 0 })).unwrap();
    let result = QueryResult::Graph { graph: payments() };
    let steps = steps();
    for gone in [
        spec(json!({ "measure": "communities", "step": "nope" })),
        spec(json!({ "measure": "nodeValue", "step": "off", "function": "max" })),
    ] {
        let outcome = outcome_with(&gone, &condition, Ok(&result), StepsRan { steps: &steps, places: &[] }, 100);
        assert_eq!(outcome, Outcome::Series { series: vec![(Labels::new(), SeriesOutcome::NoData)], complete: true });
    }
}
