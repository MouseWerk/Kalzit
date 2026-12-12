//! The store and the groups of held results; the routes are tested in `routes/graph_tests.rs`.

use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::groups::{self, GroupKind, Level, OpenRequest, SearchRequest, SummaryRequest, TimeUnit};
use super::*;
use crate::shapes::{Edge, GraphSchema, GraphSet, Node};

fn node(id: &str, label: &str, props: Value) -> Node {
    let properties: BTreeMap<String, Value> = serde_json::from_value(props).unwrap();
    Node { id: id.into(), labels: vec![label.into()], properties }
}

fn edge(id: &str, kind: &str, from: &str, to: &str) -> Edge {
    Edge { id: id.into(), edge_type: kind.into(), from: from.into(), to: to.into(), properties: BTreeMap::new() }
}

fn graph(nodes: Vec<Node>, edges: Vec<Edge>) -> GraphSet {
    GraphSet { nodes, edges, schema: GraphSchema::default(), ..GraphSet::default() }
}

fn person(user: &str) -> Owner {
    Owner::Person { org_id: "o".into(), user_id: user.into() }
}

fn held(id: &str, owner: Owner, g: GraphSet) -> Held {
    Held::new(id.into(), "A".into(), owner, Origin::Free { sources: vec!["s".into()] }, g, true, 5)
}

/// A shop: 6 customers (country DE or AT, one without), 3 products, purchases and one supplier.
fn shop() -> Held {
    let mut nodes = Vec::new();
    for (i, land) in ["DE", "DE", "DE", "AT", "AT"].iter().enumerate() {
        nodes.push(node(&format!("k{i}"), "Kunde", json!({ "name": format!("Kunde {i}"), "land": land, "alter": 20 + i * 10, "seit": format!("202{i}-03-01") })));
    }
    nodes.push(node("k5", "Kunde", json!({ "name": "Ohne Land" })));
    for i in 0..3 {
        nodes.push(node(&format!("p{i}"), "Produkt", json!({ "name": format!("Fahrrad {i}") })));
    }
    nodes.push(node("l0", "Lieferant", json!({ "name": "Rad AG" })));
    let mut edges = Vec::new();
    for i in 0..6 {
        edges.push(edge(&format!("b{i}"), "KAUFT", &format!("k{i}"), &format!("p{}", i % 3)));
    }
    edges.push(edge("e0", "EMPFAHL", "k0", "k1"));
    for i in 0..3 {
        edges.push(edge(&format!("s{i}"), "LIEFERT", "l0", &format!("p{i}")));
    }
    held("r_x_1", person("u"), graph(nodes, edges))
}

fn limits() -> HoldLimits {
    HoldLimits { max_per_person: 2, max_server_bytes: 1 << 30, idle_ms: 1_000, ..HoldLimits::default() }
}

#[test]
fn a_person_keeps_their_newest_results_and_the_oldest_makes_room() {
    let store = HeldResults::new("instance-1");
    let id = |n: u8| format!("{}{n}", store.new_id());
    let (a, b, c) = (id(1), id(2), id(3));
    store.insert(held(&a, person("u"), shop().graph.clone()), &limits(), 0, 0).unwrap();
    store.insert(held(&b, person("u"), shop().graph.clone()), &limits(), 1, 0).unwrap();
    store.insert(held("other", person("v"), shop().graph.clone()), &limits(), 1, 0).unwrap();
    store.insert(held(&c, person("u"), shop().graph.clone()), &limits(), 2, 0).unwrap();
    assert_eq!(store.get(&a, 3, |_| true).err(), Some(Gone::Gone), "the oldest made room");
    assert!(
        store.get(&b, 3, |_| true).is_ok()
            && store.get(&c, 3, |_| true).is_ok()
            && store.get("other", 3, |_| true).is_ok()
    );
    assert_eq!(store.usage().1, 3);
}

#[test]
fn results_expire_after_the_idle_time_and_access_keeps_them() {
    let store = HeldResults::new("instance-1");
    let id = store.new_id();
    let h = store.insert(held(&id, person("u"), shop().graph.clone()), &limits(), 0, 42).unwrap();
    assert_eq!(h.read_at_ms, 42);
    assert_eq!(h.expires_in_ms(400), 600);
    assert!(store.get(&id, 900, |_| true).is_ok(), "an access moves the expiry");
    assert!(store.get(&id, 1_800, |_| true).is_ok());
    store.sweep(2_799);
    assert_eq!(store.usage().1, 1);
    store.sweep(2_800);
    assert_eq!(store.usage(), (0, 0), "its memory comes back");
    assert_eq!(store.get(&id, 2_801, |_| true).err(), Some(Gone::Gone));
}

#[test]
fn the_server_memory_limit_refuses_and_says_so() {
    let store = HeldResults::new("instance-1");
    let one = held("a", person("u"), shop().graph.clone());
    let size = one.bytes;
    let small = HoldLimits { max_server_bytes: size + size / 2, ..limits() };
    store.insert(one, &small, 0, 0).unwrap();
    assert!(!store.has_room(&HoldLimits { max_server_bytes: size, ..small }, 0));
    assert!(store.has_room(&small, 0));
    let e = store.insert(held("b", person("v"), shop().graph.clone()), &small, 0, 0).err().unwrap();
    assert_eq!((e.status.as_u16(), e.reason.unwrap().code.as_str()), (503, "graph.hold_busy"));
    assert!(store.remove("a"));
    assert_eq!(store.usage(), (0, 0));
}

#[test]
fn a_public_link_holds_one_result_per_panel_for_all_visitors() {
    let store = HeldResults::new("instance-1");
    let link = |panel: &str| Owner::Link { org_id: "o".into(), link_id: "l".into(), panel_id: panel.into() };
    let with_key = |id: &str, panel: &str, key: &str| {
        Held::new(id.into(), "A".into(), link(panel), Origin::Link { key: key.into() }, shop().graph.clone(), true, 1)
    };
    store.insert(with_key("a", "p1", "k1"), &limits(), 0, 0).unwrap();
    store.insert(with_key("b", "p2", "k1"), &limits(), 0, 0).unwrap();
    store.insert(with_key("c", "p1", "k2"), &limits(), 0, 0).unwrap();
    assert!(store.get("a", 0, |_| true).is_err(), "the panel's newer result replaced it");
    assert!(store.for_link("l", "p1", "k1", 0).is_none());
    assert_eq!(store.for_link("l", "p1", "k2", 0).unwrap().id, "c");
    assert_eq!(store.for_link("l", "p2", "k1", 0).unwrap().id, "b");
}

#[test]
fn ids_of_another_server_say_so() {
    let here = HeldResults::new("instance-1");
    let there = HeldResults::new("instance-2");
    let id = there.new_id();
    assert!(id.starts_with("r_") && id.len() > 30);
    assert_ne!(here.new_id()[..11], id[..11], "each server tags its ids");
    assert_eq!(here.get(&id, 0, |_| true).err(), Some(Gone::Elsewhere));
    assert_eq!(here.get(&here.new_id(), 0, |_| true).err(), Some(Gone::Gone));
    assert_eq!(here.get("whatever", 0, |_| true).err(), Some(Gone::Gone));
    let e = Gone::Elsewhere.error();
    assert_eq!(e.status.as_u16(), 404);
    let reason = e.reason.unwrap();
    assert_eq!((reason.code.as_str(), reason.params["cause"].as_str()), ("graph.result_gone", "elsewhere"));
}

#[test]
fn memory_is_counted_for_nodes_edges_and_the_index() {
    let h = shop();
    assert!(h.bytes > graph_size(&h.graph), "the index counts too");
    assert_eq!(h.index.degree[h.index.by_id["p0"] as usize], 3, "two purchases and a delivery");
}

#[test]
fn groups_by_label_with_bundles_per_direction() {
    let h = shop();
    let s = groups::summary(&h, &SummaryRequest::default()).unwrap();
    let ids: Vec<(&str, usize, usize)> = s.groups.iter().map(|g| (g.id.as_str(), g.nodes, g.inner_edges)).collect();
    assert_eq!(ids, [("g:Kunde", 6, 1), ("g:Produkt", 3, 0), ("g:Lieferant", 1, 0)]);
    assert!(s.groups.iter().all(|g| g.kind == GroupKind::Label && g.depth == 0 && !g.has_next));
    let b: Vec<(&str, &str, usize)> = s.bundles.iter().map(|b| (b.from.as_str(), b.to.as_str(), b.edges)).collect();
    assert_eq!(b, [("g:Kunde", "g:Produkt", 6), ("g:Lieferant", "g:Produkt", 3)]);
    assert_eq!(s.bundles[0].types["KAUFT"], 6);
    assert_eq!((s.totals.nodes, s.totals.edges, s.totals.inner_edges, s.totals.groups), (10, 10, 1, 3));
    assert!(s.complete);
}

#[test]
fn a_property_divides_into_values_and_opens_in_place() {
    let h = shop();
    let levels = vec![Level::Label, Level::Property { key: "land".into(), label: Some("Kunde".into()), unit: None }];
    let s = groups::summary(&h, &SummaryRequest { levels: levels.clone(), ..Default::default() }).unwrap();
    let kunde = s.groups.iter().find(|g| g.id == "g:Kunde").unwrap();
    assert!(kunde.has_next);
    assert!(!s.groups.iter().find(|g| g.id == "g:Produkt").unwrap().has_next);
    let s =
        groups::summary(&h, &SummaryRequest { levels, expand: vec!["g:Kunde".into()], ..Default::default() }).unwrap();
    let mut shown: Vec<(&str, usize, GroupKind)> = s.groups.iter().map(|g| (g.id.as_str(), g.nodes, g.kind)).collect();
    shown.sort_by(|a, b| a.0.cmp(b.0));
    assert_eq!(
        shown,
        [
            ("g:Kunde/land=AT", 2, GroupKind::Value),
            ("g:Kunde/land=DE", 3, GroupKind::Value),
            ("g:Kunde/land=~none", 1, GroupKind::None),
            ("g:Lieferant", 1, GroupKind::Label),
            ("g:Produkt", 3, GroupKind::Label),
        ]
    );
    let de = s.groups.iter().find(|g| g.id == "g:Kunde/land=DE").unwrap();
    assert_eq!(
        (de.parent.as_deref(), de.caption.as_str(), de.key.as_deref(), de.inner_edges),
        (Some("g:Kunde"), "DE", Some("land"), 1)
    );
}

#[test]
fn numbers_divide_into_classes_and_times_into_periods() {
    let h = shop();
    let number = vec![Level::Label, Level::Property { key: "alter".into(), label: Some("Kunde".into()), unit: None }];
    let s =
        groups::summary(&h, &SummaryRequest { levels: number, expand: vec!["g:Kunde".into()], ..Default::default() })
            .unwrap();
    let ranges: Vec<&groups::GroupOut> = s.groups.iter().filter(|g| g.kind == GroupKind::Range).collect();
    assert_eq!(ranges.iter().map(|g| g.nodes).sum::<usize>(), 5);
    assert!(ranges.len() >= 4 && ranges.iter().all(|g| g.min.is_some() && g.max.is_some()));
    let time = vec![
        Level::Label,
        Level::Property { key: "seit".into(), label: Some("Kunde".into()), unit: Some(TimeUnit::Year) },
    ];
    let s = groups::summary(&h, &SummaryRequest { levels: time, expand: vec!["g:Kunde".into()], ..Default::default() })
        .unwrap();
    let years: Vec<&str> =
        s.groups.iter().filter(|g| g.kind == GroupKind::Period).map(|g| g.caption.as_str()).collect();
    assert_eq!(years.len(), 5);
    assert!(years.contains(&"2020") && years.contains(&"2024"));
    let quarter = vec![Level::Property { key: "seit".into(), label: None, unit: Some(TimeUnit::Quarter) }];
    let s = groups::summary(&h, &SummaryRequest { levels: quarter, ..Default::default() }).unwrap();
    assert!(s.groups.iter().any(|g| g.caption == "2021-Q1"));
    assert_eq!(s.groups.iter().find(|g| g.kind == GroupKind::None).unwrap().nodes, 5, "nodes without the property");
}

#[test]
fn text_keeps_the_most_frequent_values_and_refuses_unique_ones() {
    let mut nodes = Vec::new();
    for i in 0..60 {
        nodes.push(node(
            &format!("n{i}"),
            "Ort",
            json!({ "stadt": format!("Stadt {}", i % 20), "code": format!("c{i}") }),
        ));
    }
    let h = held("r", person("u"), graph(nodes, vec![]));
    let level = |key: &str| vec![Level::Property { key: key.into(), label: None, unit: None }];
    let s = groups::summary(&h, &SummaryRequest { levels: level("stadt"), ..Default::default() }).unwrap();
    assert_eq!(s.groups.len(), groups::MAX_VALUES + 1);
    let other = s.groups.iter().find(|g| g.kind == GroupKind::Other).unwrap();
    assert_eq!((other.id.as_str(), other.values, other.nodes), ("g:stadt=~other", Some(8), 24));
    let e = groups::summary(&h, &SummaryRequest { levels: level("code"), ..Default::default() }).unwrap_err();
    assert_eq!(e.reason.unwrap().code, "graph.property_unsuitable");
    let one_label_first = vec![Level::Property { key: "stadt".into(), label: Some("Ort".into()), unit: None }];
    let e = groups::summary(&h, &SummaryRequest { levels: one_label_first, ..Default::default() }).unwrap_err();
    assert_eq!(e.reason.unwrap().code, "graph.level_invalid");
    let four = vec![Level::Label; 4];
    assert!(groups::summary(&h, &SummaryRequest { levels: four, ..Default::default() }).is_err());
}

#[test]
fn the_rest_and_the_nodes_without_a_value_come_after_the_named_groups() {
    // 20 towns of 3 nodes each and 30 nodes without a town: the 12 named towns hold 3 each, "8
    // weitere" 24 and "ohne stadt" 30, both larger, and still after them (board Graph087).
    let mut nodes = Vec::new();
    for i in 0..60 {
        nodes.push(node(&format!("n{i}"), "Ort", json!({ "stadt": format!("Stadt {:02}", i % 20) })));
    }
    for i in 60..90 {
        nodes.push(node(&format!("n{i}"), "Ort", json!({})));
    }
    let h = held("r", person("u"), graph(nodes, vec![]));
    let levels = vec![Level::Property { key: "stadt".into(), label: None, unit: None }];
    let s = groups::summary(&h, &SummaryRequest { levels, ..Default::default() }).unwrap();
    let shown: Vec<(GroupKind, usize)> = s.groups.iter().map(|g| (g.kind, g.nodes)).collect();
    let mut want = vec![(GroupKind::Value, 3); groups::MAX_VALUES];
    want.push((GroupKind::Other, 24));
    want.push((GroupKind::None, 30));
    assert_eq!(shown, want);
    assert_eq!(s.groups[groups::MAX_VALUES].values, Some(8));
    // Equal named groups keep a stable order: by id.
    assert_eq!(s.groups[0].id, "g:stadt=Stadt 00");
}

#[test]
fn ids_escape_what_would_break_the_path() {
    let h = held("r", person("u"), graph(vec![node("a", "A/B", json!({ "x": "1=2%" }))], vec![]));
    let levels = vec![Level::Label, Level::Property { key: "x".into(), label: None, unit: None }];
    let s =
        groups::summary(&h, &SummaryRequest { levels, expand: vec!["g:A%2FB".into()], ..Default::default() }).unwrap();
    assert_eq!(s.groups[0].id, "g:A%2FB/x=1%3D2%25");
    assert_eq!(s.groups[0].caption, "1=2%");
}

#[test]
fn filters_keep_to_the_limits_given_and_stop_in_time() {
    use crate::analysis::steps::Control;
    use crate::dashboards::graph_filters::Limits;
    use std::sync::Arc;
    use std::sync::atomic::AtomicBool;
    let h = shop();
    let with = |values: Vec<String>| -> SummaryRequest {
        let filters = serde_json::from_value(json!({ "mode": "hide", "filters": [
            { "id": "f", "target": { "kind": "node", "label": "Kunde" }, "property": "land",
              "keepMissing": false, "condition": { "kind": "values", "values": values } }
        ] }))
        .unwrap();
        SummaryRequest { filters: Some(filters), ..Default::default() }
    };
    // A long list is one set: "DE" among 10,000 values finds the 3 customers from Germany.
    let mut many: Vec<String> = (0..9_999).map(|i| format!("X{i}")).collect();
    many.push("DE".into());
    let s = groups::summary(&h, &with(many.clone())).unwrap();
    assert_eq!(s.groups.iter().find(|g| g.id == "g:Kunde").unwrap().nodes, 3);
    // The limits given, not only the ceilings.
    let tight =
        groups::Work { limits: Limits { max_filters: 5, max_filter_values: 100 }, control: Control::unbounded() };
    let e = groups::summary_with(&h, &with(many), groups::no_partitions(), &tight).unwrap_err();
    assert_eq!(e.reason.unwrap().code, "graph.filter_invalid");
    // A request that went away, or ran out of time, stops.
    let gone = groups::Work { limits: Limits::CEILING, control: Control::new(Arc::new(AtomicBool::new(true)), 30) };
    let e = groups::summary_with(&h, &with(vec!["DE".into()]), groups::no_partitions(), &gone).unwrap_err();
    assert_eq!(e.reason.unwrap().code, "steps.cancelled");
    let late = groups::Work { limits: Limits::CEILING, control: Control::new(Arc::new(AtomicBool::new(false)), 0) };
    let e = groups::summary_with(&h, &with(vec!["DE".into()]), groups::no_partitions(), &late).unwrap_err();
    assert_eq!((e.status, e.reason.unwrap().code.as_str()), (axum::http::StatusCode::GATEWAY_TIMEOUT, "steps.timeout"));
    // Without filters nothing is checked against the time.
    assert!(groups::summary_with(&h, &SummaryRequest::default(), groups::no_partitions(), &late).is_ok());
}

#[test]
fn filters_leave_nodes_out_of_groups_bundles_and_search() {
    let h = shop();
    let filters = serde_json::from_value(json!({ "mode": "hide", "filters": [
        { "id": "f", "target": { "kind": "node", "label": "Kunde" }, "property": "land",
          "keepMissing": false, "condition": { "kind": "values", "values": ["DE"] } }
    ] }))
    .unwrap();
    let s = groups::summary(&h, &SummaryRequest { filters: Some(filters), ..Default::default() }).unwrap();
    let kunde = s.groups.iter().find(|g| g.id == "g:Kunde").unwrap();
    assert_eq!(kunde.nodes, 3);
    assert_eq!(s.bundles.iter().find(|b| b.from == "g:Kunde").unwrap().edges, 3);
    let degree = serde_json::from_value(json!({ "filters": [
        { "id": "f", "target": { "kind": "node" }, "property": "@degree", "condition": { "kind": "range", "max": 1 } }
    ] }))
    .unwrap();
    let found =
        groups::search(&h, &SearchRequest { text: "kunde".into(), filters: Some(degree), ..Default::default() })
            .unwrap();
    assert_eq!(found.total, 4, "k0 and k1 have two edges each");
    // Edge filters work on the server too: only purchases, the rest hidden.
    let edges = serde_json::from_value(json!({ "mode": "hide", "filters": [
        { "id": "f", "target": { "kind": "edge" }, "property": "@type", "condition": { "kind": "values", "values": ["KAUFT"] } }
    ] }))
    .unwrap();
    let s = groups::summary(&h, &SummaryRequest { filters: Some(edges), ..Default::default() }).unwrap();
    assert_eq!(s.totals.edges, 6);
    assert!(s.bundles.iter().all(|b| b.types.keys().all(|t| t == "KAUFT")));
    // A lifetime is the browser's alone; the server says so instead of reading it differently.
    let lifetime = serde_json::from_value(json!({ "filters": [
        { "id": "life", "target": { "kind": "node" }, "property": "seit",
          "condition": { "kind": "time", "from": 0, "until": "bis" } }
    ] }))
    .unwrap();
    let e = groups::summary(&h, &SummaryRequest { filters: Some(lifetime), ..Default::default() }).unwrap_err();
    let reason = e.reason.unwrap();
    assert_eq!((reason.code.as_str(), reason.params["filter"].as_str()), ("graph.filter_unsupported", "life"));
}

#[test]
fn dimming_filters_count_what_matches_and_fade_the_rest() {
    let h = shop();
    let filters: crate::dashboards::graph_filters::GraphFilters =
        serde_json::from_value(json!({ "mode": "dim", "filters": [
        { "id": "f", "target": { "kind": "node", "label": "Kunde" }, "property": "land",
          "keepMissing": false, "condition": { "kind": "values", "values": ["DE"] } }
    ] }))
        .unwrap();
    let s = groups::summary(&h, &SummaryRequest { filters: Some(filters.clone()), ..Default::default() }).unwrap();
    let kunde = s.groups.iter().find(|g| g.id == "g:Kunde").unwrap();
    assert_eq!((kunde.nodes, kunde.matched), (6, Some(3)), "all stay, three match");
    assert_eq!(s.groups.iter().find(|g| g.id == "g:Produkt").unwrap().matched, Some(3), "other labels pass");
    assert_eq!((s.totals.matched_nodes, s.totals.all_nodes), (Some(7), Some(10)));
    let opened = groups::open(&h, &OpenRequest { filters: Some(filters.clone()), ..Default::default() }).unwrap();
    let mut faded = opened.faded_nodes.clone();
    faded.sort_unstable();
    assert_eq!(faded, ["k3", "k4", "k5"]);
    assert!(opened.faded_edges.contains(&"b3"), "an edge with an end that does not match fades");
    assert!(!opened.faded_edges.contains(&"b0"));
    let found =
        groups::search(&h, &SearchRequest { text: "kunde".into(), filters: Some(filters), ..Default::default() })
            .unwrap();
    assert_eq!(found.total, 3, "search finds only what matches, also when dimming");
}

/// Two triangles joined by one edge, a pair and a lone node.
fn islands() -> Held {
    let nodes = ["a", "b", "c", "d", "e", "f", "x", "y", "z"].map(|id| node(id, "N", json!({}))).to_vec();
    let edges = [("a", "b"), ("b", "c"), ("c", "a"), ("d", "e"), ("e", "f"), ("f", "d"), ("c", "d"), ("x", "y")]
        .iter()
        .enumerate()
        .map(|(i, (a, b))| edge(&format!("e{i}"), "R", a, b))
        .collect();
    held("r_x_2", person("u"), graph(nodes, edges))
}

fn control() -> crate::analysis::steps::Control {
    crate::analysis::steps::Control::new(std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)), 30)
        .with_algorithm_limits(crate::analysis::algo::AlgoLimits::default())
        .with_algorithm_slot(true)
}

fn partition_of(h: &Held, level: &Level) -> groups::Partitions {
    let (rank, count) = groups::partition_on_server(h, level, &control()).unwrap();
    let part = groups::Partition { rank, count, ran_in: crate::shapes::RanIn::Server, reason: None };
    groups::Partitions::from([(0, std::sync::Arc::new(part))])
}

#[test]
fn component_levels_group_what_hangs_together_largest_first() {
    let h = islands();
    let level = Level::Component { label: None };
    let parts = partition_of(&h, &level);
    assert_eq!(parts[&0].count, 3);
    let s = groups::summary_with(
        &h,
        &SummaryRequest { levels: vec![level], ..Default::default() },
        &parts,
        &groups::Work::unbounded(),
    )
    .unwrap();
    let sizes: Vec<(&str, usize, GroupKind)> = s.groups.iter().map(|g| (g.id.as_str(), g.nodes, g.kind)).collect();
    assert_eq!(
        sizes,
        [("g:k=1", 6, GroupKind::Component), ("g:k=2", 2, GroupKind::Component), ("g:k=3", 1, GroupKind::Component)]
    );
    assert!(s.bundles.is_empty(), "nothing connects two components");
    assert_eq!(s.places.len(), 1);
    assert_eq!(s.places[0].communities, 3);
}

#[test]
fn community_levels_find_the_two_triangles_with_the_steps_code() {
    let h = islands();
    let level = Level::Community { algorithm: groups::Detection::Louvain, label: None };
    let parts = partition_of(&h, &level);
    let rank = &parts[&0].rank;
    assert_eq!(rank[0], rank[1]);
    assert_eq!(rank[1], rank[2]);
    assert_eq!(rank[3], rank[4]);
    assert_ne!(rank[0], rank[3], "the two triangles are two communities");
    let s = groups::summary_with(
        &h,
        &SummaryRequest { levels: vec![level.clone()], ..Default::default() },
        &parts,
        &groups::Work::unbounded(),
    )
    .unwrap();
    assert!(s.groups.iter().all(|g| g.kind == GroupKind::Community));
    assert_eq!(s.groups.iter().map(|g| g.nodes).sum::<usize>(), 9);
    // The same level asked again names the same groups (the ranking is stable).
    let again = partition_of(&h, &level);
    assert_eq!(again[&0].rank, parts[&0].rank);
}

#[test]
fn a_partition_level_without_its_partition_or_scoped_first_is_refused() {
    let h = islands();
    let e =
        groups::summary(&h, &SummaryRequest { levels: vec![Level::Component { label: None }], ..Default::default() })
            .unwrap_err();
    assert_eq!(e.status.as_u16(), 500, "the route works the partition out first");
    let e =
        groups::checked_levels(&[Level::Community { algorithm: groups::Detection::Leiden, label: Some("N".into()) }])
            .unwrap_err();
    assert_eq!(e.reason.unwrap().code, "graph.level_invalid");
    let tiny = crate::analysis::algo::AlgoLimits { max_nodes: 3, ..crate::analysis::algo::AlgoLimits::default() };
    let control = control().with_algorithm_limits(tiny);
    let e = groups::partition_on_server(&h, &Level::Component { label: None }, &control).unwrap_err();
    assert_eq!(e.reason, "steps.algorithm_too_large");
}

#[test]
fn distribution_counts_the_whole_result() {
    let h = shop();
    let groups::DistributionAnswer::Catalog { catalog } = groups::distribution(&h, &Default::default()).unwrap() else {
        panic!("a catalog without a property");
    };
    let land = catalog.iter().find(|e| e.property == "land").unwrap();
    assert_eq!((land.kind, land.in_scope, land.with_value, land.distinct), (groups::ValueKind::Text, 5, 5, 2));
    assert!(catalog.iter().any(|e| e.property == "@degree"));
    assert!(catalog.iter().any(|e| e.property == "@type"));
    let one = |target: Value, property: &str| {
        let req = serde_json::from_value(json!({ "target": target, "property": property })).unwrap();
        match groups::distribution(&h, &req).unwrap() {
            groups::DistributionAnswer::One(d) => d,
            _ => panic!("one property"),
        }
    };
    let alter = one(json!({ "kind": "node", "label": "Kunde" }), "alter");
    assert_eq!((alter.kind, alter.with_value), (groups::ValueKind::Number, 5));
    assert_eq!(alter.bins.iter().map(|b| b.count).sum::<usize>(), 5);
    assert_eq!((alter.bins.first().unwrap().from, alter.bins.last().unwrap().to), (20.0, 60.0));
    let labels = one(json!({ "kind": "node" }), "@label");
    assert_eq!(labels.values[0].value, "Kunde");
    assert_eq!(labels.values[0].count, 6);
    let types = one(json!({ "kind": "edge" }), "@type");
    assert_eq!(types.distinct, 3);
    let req = serde_json::from_value(json!({ "property": "" })).unwrap();
    assert_eq!(groups::distribution(&h, &req).unwrap_err().reason.unwrap().code, "graph.filter_invalid");
}

#[test]
fn distribution_stops_when_the_request_goes_away_or_runs_out_of_time() {
    use crate::analysis::steps::Control;
    use std::sync::Arc;
    use std::sync::atomic::AtomicBool;
    let h = shop();
    let gone = Control::new(Arc::new(AtomicBool::new(true)), 30);
    let late = Control::new(Arc::new(AtomicBool::new(false)), 0);
    let catalog = groups::DistributionRequest::default();
    let one: groups::DistributionRequest =
        serde_json::from_value(json!({ "target": { "kind": "node" }, "property": "land" })).unwrap();
    let edges: groups::DistributionRequest =
        serde_json::from_value(json!({ "target": { "kind": "edge" }, "property": "@type" })).unwrap();
    for req in [&catalog, &one, &edges] {
        let e = groups::distribution_with(&h, req, &gone).unwrap_err();
        assert_eq!((e.field, e.reason.unwrap().code.as_str()), (Some("property"), "steps.cancelled"));
        let e = groups::distribution_with(&h, req, &late).unwrap_err();
        assert_eq!(
            (e.status, e.reason.unwrap().code.as_str()),
            (axum::http::StatusCode::GATEWAY_TIMEOUT, "steps.timeout")
        );
    }
    let fine = Control::new(Arc::new(AtomicBool::new(false)), 30);
    assert_eq!(groups::distribution_with(&h, &one, &fine).unwrap(), groups::distribution(&h, &one).unwrap());
}

#[test]
fn partitions_are_kept_with_the_result_up_to_a_few() {
    let h = islands();
    let part = |count| {
        std::sync::Arc::new(groups::Partition {
            rank: vec![0; 9],
            count,
            ran_in: crate::shapes::RanIn::Server,
            reason: None,
        })
    };
    for i in 0..=MAX_PARTITIONS {
        h.keep_partition(format!("k{i}"), part(i));
    }
    assert!(h.partition("k0").is_none(), "the oldest went");
    assert_eq!(h.partition(&format!("k{MAX_PARTITIONS}")).unwrap().count, MAX_PARTITIONS);
}

#[test]
fn opening_fits_the_free_places_or_says_what_it_would_take() {
    let h = shop();
    let open = |req: OpenRequest| groups::open(&h, &req);
    let all = open(OpenRequest { group: Some("g:Kunde".into()), ..Default::default() }).unwrap();
    assert_eq!((all.nodes.len(), all.nodes_of, all.edges.len()), (6, 6, 1));
    let e = open(OpenRequest { group: Some("g:Kunde".into()), max_nodes: Some(4), ..Default::default() }).unwrap_err();
    assert_eq!(e.status.as_u16(), 409);
    let reason = e.reason.unwrap();
    assert_eq!(
        (reason.code.as_str(), reason.params["nodes"].as_str(), reason.params["max"].as_str()),
        ("graph.draw_budget", "6", "4")
    );
    let best = open(OpenRequest { max_nodes: Some(2), partial: true, ..Default::default() }).unwrap();
    assert_eq!(best.nodes_of, 10);
    let ids: Vec<&str> = best.nodes.iter().map(|n| n.id.as_str()).collect();
    assert_eq!(ids, ["p0", "p1"], "the best connected first (three edges each), then in result order");
    let pulled = open(OpenRequest { ids: vec!["p2".into(), "nope".into()], ..Default::default() }).unwrap();
    assert_eq!((pulled.nodes.len(), pulled.missing), (1, 1));
    let e = open(OpenRequest { group: Some("g:Nichts".into()), ..Default::default() }).unwrap_err();
    assert_eq!(e.reason.unwrap().code, "graph.group_unknown");
}

#[test]
fn between_two_groups_answers_only_the_edges_that_join_them() {
    let h = shop();
    let open = |req: OpenRequest| groups::open(&h, &req);
    let pair = |a: &str, b: &str| vec![a.to_string(), b.to_string()];
    let all = open(OpenRequest { between: pair("g:Kunde", "g:Produkt"), ..Default::default() }).unwrap();
    assert!(all.nodes.is_empty(), "no nodes: both groups are already drawn");
    assert_eq!((all.edges.len(), all.edges_of), (6, 6), "the six KAUFT edges, not EMPFAHL inside Kunde");
    let back = open(OpenRequest { between: pair("g:Produkt", "g:Kunde"), ..Default::default() }).unwrap();
    assert_eq!(back.edges_of, 6, "both directions count, whichever group comes first");
    let cut =
        open(OpenRequest { between: pair("g:Kunde", "g:Produkt"), max_edges: Some(2), ..Default::default() }).unwrap();
    assert_eq!((cut.edges.len(), cut.edges_of), (2, 6));
    let supply = open(OpenRequest { between: pair("g:Lieferant", "g:Produkt"), ..Default::default() }).unwrap();
    let ids: Vec<&str> = supply.edges.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids, ["s0", "s1", "s2"]);
    for wrong in [
        OpenRequest { between: vec!["g:Kunde".into()], ..Default::default() },
        OpenRequest { between: pair("g:Kunde", "g:Kunde"), ..Default::default() },
        OpenRequest { between: pair("g:Kunde", "g:Produkt"), ids: vec!["p0".into()], ..Default::default() },
    ] {
        assert_eq!(open(wrong).unwrap_err().reason.unwrap().code, "graph.level_invalid");
    }
    let e = open(OpenRequest { between: pair("g:Kunde", "g:Nichts"), ..Default::default() }).unwrap_err();
    assert_eq!(e.reason.unwrap().code, "graph.group_unknown");
}

#[test]
fn between_two_groups_keeps_to_the_filters() {
    let h = shop();
    let pair = vec!["g:Kunde".to_string(), "g:Produkt".to_string()];
    let filters = |mode: &str| {
        serde_json::from_value(json!({ "mode": mode, "filters": [
            { "id": "f", "target": { "kind": "node", "label": "Kunde" }, "property": "land",
              "keepMissing": false, "condition": { "kind": "values", "values": ["DE"] } }
        ] }))
        .unwrap()
    };
    let hidden =
        groups::open(&h, &OpenRequest { between: pair.clone(), filters: Some(filters("hide")), ..Default::default() })
            .unwrap();
    let ids: Vec<&str> = hidden.edges.iter().map(|e| e.id.as_str()).collect();
    assert_eq!((ids, hidden.edges_of), (vec!["b0", "b1", "b2"], 3), "only the customers from Germany buy");
    let dimmed =
        groups::open(&h, &OpenRequest { between: pair, filters: Some(filters("dim")), ..Default::default() }).unwrap();
    assert_eq!(dimmed.edges_of, 6);
    assert_eq!(dimmed.faded_edges, ["b3", "b4", "b5"], "the others come faded");
    assert!(dimmed.faded_nodes.is_empty(), "no nodes: both groups are already drawn");
}

#[test]
fn search_finds_labels_and_values_with_their_group_path() {
    let h = shop();
    let levels = vec![Level::Label, Level::Property { key: "land".into(), label: Some("Kunde".into()), unit: None }];
    let found = groups::search(&h, &SearchRequest { text: "KUNDE 3".into(), levels, ..Default::default() }).unwrap();
    assert_eq!(found.total, 1);
    assert_eq!(found.hits[0].node.id, "k3");
    assert_eq!(found.hits[0].path, ["g:Kunde", "g:Kunde/land=AT"]);
    let by_label =
        groups::search(&h, &SearchRequest { text: "liefer".into(), limit: Some(1), ..Default::default() }).unwrap();
    assert_eq!((by_label.total, by_label.hits.len()), (1, 1));
    assert!(groups::search(&h, &SearchRequest { text: " ".into(), ..Default::default() }).is_err());
}

#[test]
fn the_groups_of_a_result_being_read_grow_by_label() {
    let labels = BTreeMap::from([("Kunde".to_string(), 30), (groups::NO_LABEL.to_string(), 2)]);
    let s = groups::reading_summary(&labels);
    assert_eq!(s.groups[0].id, "g:Kunde");
    assert_eq!(s.groups[1].kind, GroupKind::None);
    assert_eq!(s.totals.nodes, 32);
    assert!(!s.complete);
}

#[test]
fn a_busy_server_keeps_the_older_results_and_people_of_other_organizations_keep_theirs() {
    let store = HeldResults::new("instance-1");
    let size = shop().bytes;
    let limits = HoldLimits { max_per_person: 1, max_server_bytes: size * 2 + size / 2, ..limits() };
    let other_org = Owner::Person { org_id: "o2".into(), user_id: "u".into() };
    store.insert(held("a", person("u"), shop().graph.clone()), &limits, 0, 0).unwrap();
    store.insert(held("b", other_org, shop().graph.clone()), &limits, 1, 0).unwrap();
    assert!(store.get("a", 2, |_| true).is_ok(), "the same user in another organization is another person");
    // A result larger than what is free and what it would replace is refused, and the person's
    // older one stays.
    let mut big = shop().graph.clone();
    big.nodes.extend((0..200).map(|i| node(&format!("x{i}"), "Kunde", json!({ "name": "x".repeat(50) }))));
    let e = store.insert(held("c", person("u"), big), &limits, 3, 0).err().unwrap();
    assert_eq!(e.reason.unwrap().code, "graph.hold_busy");
    assert!(store.get("a", 4, |_| true).is_ok());
    assert_eq!(store.usage().1, 2);
}

#[test]
fn someone_elses_id_neither_answers_nor_keeps_the_result_alive() {
    let store = HeldResults::new("instance-1");
    store.insert(held("a", person("u"), shop().graph.clone()), &limits(), 0, 0).unwrap();
    let mine = |o: &Owner| *o == person("u");
    let theirs = |o: &Owner| *o == person("v");
    assert_eq!(store.get("a", 900, theirs).err(), Some(Gone::Gone));
    // The other person's request did not move the expiry: it ends 1,000 ms after the insert.
    assert_eq!(store.get("a", 1_000, mine).err(), Some(Gone::Gone));
}

#[test]
fn reads_draw_from_the_memory_for_held_results() {
    let store = HeldResults::new("instance-1");
    let caps = tap::Caps { max_nodes: 10, max_edges: 10, max_bytes: 600, server_bytes: 1_000 };
    let limits = HoldLimits { max_server_bytes: 1_000, ..limits() };
    let reading = store.reading_budget(&caps, None);
    assert!(reading.take(600));
    assert!(!reading.take(1), "one read stays within its result limit");
    let other = store.reading_budget(&caps, None);
    assert!(!other.take(500), "reads together stay within the server's memory for held results");
    assert!(other.take(400));
    assert!(!store.has_room(&limits, 0));
    drop(reading);
    assert!(store.has_room(&limits, 0), "a finished read gives its memory back");
}

#[test]
fn a_reread_on_a_nearly_full_server_reads_into_what_it_replaces() {
    let store = HeldResults::new("instance-1");
    let size = shop().bytes;
    let limits = HoldLimits { max_server_bytes: size + 100, ..limits() };
    let caps = tap::Caps { max_nodes: 10, max_edges: 10, max_bytes: size * 4, server_bytes: size + 100 };
    store.insert(held("old", person("u"), shop().graph.clone()), &limits, 0, 0).unwrap();
    // 100 bytes are free; the result the read stands in for counts as free, so it is admitted.
    assert!(store.has_room_replacing(&limits, 1, Some("old")));
    let loan = store.lend("old");
    assert!(Arc::ptr_eq(loan.as_ref().unwrap(), &store.lend("old").unwrap()), "one loan per result");
    let reading = store.reading_budget(&caps, loan.clone());
    assert!(reading.take(100 + size), "the free memory and then the old result's");
    assert!(!reading.take(1), "never more than the old result's size");
    // Another read without the loan finds nothing free.
    assert!(!store.reading_budget(&caps, None).take(1));
    // Given back, it may be drawn again; the old result is still held.
    reading.give_back(size);
    assert!(store.get("old", 2, |_| true).is_ok());
    // The new answer is held: the old one goes, and what is still lent comes back when the read
    // ends, so the memory counts right afterwards.
    assert!(reading.take(size / 2));
    drop(loan);
    assert!(store.remove("old"));
    drop(reading);
    let whole = store.reading_budget(&caps, None);
    assert!(whole.take(size + 100), "all memory is free again");
    assert!(!whole.take(1));
}

#[test]
fn a_reread_that_borrowed_holds_its_answer_in_place_of_the_old_one_with_exact_counts() {
    let store = HeldResults::new("instance-1");
    let size = shop().bytes;
    let limits = HoldLimits { max_server_bytes: size + 100, ..limits() };
    let caps = tap::Caps { max_nodes: 10, max_edges: 10, max_bytes: size * 4, server_bytes: size + 100 };
    store.insert(held("old", person("u"), shop().graph.clone()), &limits, 0, 0).unwrap();
    let reading = store.reading_budget(&caps, store.lend("old"));
    assert!(reading.take(size), "100 free bytes, the rest borrowed");
    // The query ended: its budget gives back what it drew before the answer is held.
    drop(reading);
    store.insert_replacing(held("new", person("u"), shop().graph.clone()), &limits, 1, 0, Some("old")).unwrap();
    assert_eq!(store.get("old", 2, |_| true).err(), Some(Gone::Gone));
    assert_eq!(store.usage(), (size, 1));
    let rest = store.reading_budget(&caps, None);
    assert!(rest.take(100) && !rest.take(1), "exactly the 100 bytes beside the new result are free");
}

#[test]
fn a_failed_reread_gives_the_loan_back_and_keeps_the_old_result() {
    let store = HeldResults::new("instance-1");
    let size = shop().bytes;
    let limits = HoldLimits { max_server_bytes: size, ..limits() };
    let caps = tap::Caps { max_nodes: 10, max_edges: 10, max_bytes: size, server_bytes: size };
    store.insert(held("old", person("u"), shop().graph.clone()), &limits, 0, 0).unwrap();
    let reading = store.reading_budget(&caps, store.lend("old"));
    assert!(reading.take(size));
    drop(reading);
    assert!(store.get("old", 1, |_| true).is_ok());
    // Nothing leaked: releasing the old result frees exactly its size.
    assert!(store.remove("old"));
    let whole = store.reading_budget(&caps, None);
    assert!(whole.take(size) && !whole.take(1));
}

#[test]
fn a_spared_result_stays_beyond_the_persons_limit_and_the_oldest_goes() {
    let store = HeldResults::new("instance-1");
    let limits = HoldLimits { max_per_person: 2, ..limits() };
    store.insert(held("a", person("u"), shop().graph.clone()), &limits, 0, 0).unwrap();
    store.insert(held("b", person("u"), shop().graph.clone()), &limits, 1, 0).unwrap();
    // `a` is the oldest, but the view shows it: the kept partial takes `b`'s place instead.
    store.insert_sparing(held("c", person("u"), shop().graph.clone()), &limits, 2, 0, Some("a")).unwrap();
    assert!(store.get("a", 3, |_| true).is_ok());
    assert_eq!(store.get("b", 3, |_| true).err(), Some(Gone::Gone));
    assert!(store.get("c", 3, |_| true).is_ok());
}

#[test]
fn ids_of_real_values_never_collide_with_the_marks() {
    let nodes =
        vec![node("a", "A", json!({ "x": "~none" })), node("b", "A", json!({})), node("c", "~other", json!({}))];
    let h = held("r", person("u"), graph(nodes, vec![]));
    let levels = vec![Level::Label, Level::Property { key: "x".into(), label: None, unit: None }];
    let s = groups::summary(&h, &SummaryRequest { levels, expand: vec!["g:A".into()], ..Default::default() }).unwrap();
    let ids: Vec<&str> = s.groups.iter().map(|g| g.id.as_str()).collect();
    assert!(ids.contains(&"g:A/x=%7Enone") && ids.contains(&"g:A/x=~none") && ids.contains(&"g:%7Eother"), "{ids:?}");
}

#[test]
fn pulled_out_nodes_count_and_stay_within_the_free_places() {
    let h = shop();
    let with_ids =
        OpenRequest { group: Some("g:Produkt".into()), ids: vec!["k0".into(), "p0".into()], ..Default::default() };
    let opened = groups::open(&h, &with_ids).unwrap();
    assert_eq!((opened.nodes.len(), opened.nodes_of), (4, 4), "k0 and the three products");
    let ids: Vec<String> = vec!["k0".into(), "k1".into(), "k2".into()];
    let e = groups::open(&h, &OpenRequest { ids: ids.clone(), max_nodes: Some(2), ..Default::default() }).unwrap_err();
    assert_eq!(e.reason.unwrap().code, "graph.draw_budget");
    let cut = groups::open(&h, &OpenRequest { ids, max_nodes: Some(2), partial: true, ..Default::default() }).unwrap();
    assert_eq!((cut.nodes.len(), cut.nodes_of), (2, 3));
}

#[test]
fn public_links_hold_at_most_a_quarter_of_the_memory() {
    let store = HeldResults::new("instance-1");
    let size = shop().bytes;
    let limits = HoldLimits { max_server_bytes: size * 8 + size / 2, ..limits() };
    let link = |l: &str| Owner::Link { org_id: "o".into(), link_id: l.into(), panel_id: "g1".into() };
    store.insert(held("l1", link("a"), shop().graph.clone()), &limits, 0, 0).unwrap();
    store.insert(held("l2", link("b"), shop().graph.clone()), &limits, 1, 0).unwrap();
    let e = store.insert(held("l3", link("c"), shop().graph.clone()), &limits, 2, 0).err().unwrap();
    assert_eq!(e.reason.unwrap().code, "graph.hold_busy", "a third would pass a quarter");
    // A link's panel replacing its own result stays within the share.
    store.insert(held("l1b", link("a"), shop().graph.clone()), &limits, 3, 0).unwrap();
    assert_eq!(store.get("l1", 4, |_| true).err(), Some(Gone::Gone));
    // People who sign in still find the rest.
    for (i, user) in ["u", "v", "w"].iter().enumerate() {
        store.insert(held(&format!("p{i}"), person(user), shop().graph.clone()), &limits, 5, 0).unwrap();
    }
    assert_eq!(store.usage().1, 5);
}

#[test]
fn a_changed_memory_limit_keeps_counting_what_running_reads_took() {
    let store = HeldResults::new("instance-1");
    let caps = |server: usize| tap::Caps { max_nodes: 10, max_edges: 10, max_bytes: 5_000, server_bytes: server };
    let first = store.reading_budget(&caps(1_000), None);
    assert!(first.take(500));
    // Raised: the running read's 500 bytes still count.
    let raised = store.reading_budget(&caps(2_000), None);
    assert!(!raised.take(1_501));
    assert!(raised.take(1_500));
    raised.give_back(1_500);
    // Lowered below what is in use: nothing is free until the read gives its bytes back.
    let lowered = store.reading_budget(&caps(400), None);
    assert!(!lowered.take(1));
    drop(first);
    let after = store.reading_budget(&caps(400), None);
    assert!(!after.take(401), "never more than the lowered limit");
    assert!(after.take(400));
}

#[test]
fn a_request_key_changes_with_what_the_panel_reads() {
    let panel: crate::dashboards::model::Panel = serde_json::from_value(json!({
        "id": "g1", "type": "network", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
        "targets": [{ "refId": "A", "datasourceId": "q", "query": { "nodes": 10 } }]
    }))
    .unwrap();
    let range = crate::shapes::TimeRange { from: 1_000, to: 2_000 };
    let variables = BTreeMap::from([("schritt".to_string(), json!("5m"))]);
    let key = request_key(&panel, &range, &variables);
    assert_eq!(key, request_key(&panel.clone(), &range, &variables));
    let mut other = panel.clone();
    other.title = "Anders".into();
    assert_eq!(request_key(&other, &range, &variables), key, "the title reads nothing");

    type Change = Box<dyn Fn(&mut crate::dashboards::model::Panel)>;
    let changes: Vec<(&str, Change)> = vec![
        ("kind", Box::new(|p| p.kind = "table".into())),
        ("targets", Box::new(|p| p.targets[0].query = json!({ "nodes": 11 }))),
        ("steps", Box::new(|p| p.transformations = vec![json!({ "id": "limit", "options": { "limit": 5 } })])),
        ("timeFrom", Box::new(|p| p.time_from = Some("1h".into()))),
        ("timeShift", Box::new(|p| p.time_shift = Some("1d".into()))),
    ];
    for (what, change) in changes {
        let mut other = panel.clone();
        change(&mut other);
        assert_ne!(request_key(&other, &range, &variables), key, "{what}");
    }
    assert_ne!(request_key(&panel, &crate::shapes::TimeRange { from: 1_000, to: 3_000 }, &variables), key);
    let five = BTreeMap::from([("schritt".to_string(), json!("1m"))]);
    assert_ne!(request_key(&panel, &range, &five), key);
}
