//! The table view of a held result, the options of large results saved with a panel, the view
//! state that keeps what a person opened, and one held result for several panels (board Graph087,
//! frames 14 to 16), through the real router. Uses the graph kind and helpers of `graph_tests`.

use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use super::*;

fn ids_of(rows: &Value) -> Vec<String> {
    rows["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().or(r["node"]["id"].as_str()).unwrap_or_default().to_string())
        .collect()
}

/// A dashboard of the owner with graph panels `panels` (id, options) over one stored query.
async fn dashboard(t: &T, source: &str, query: Value, panels: &[(&str, Value)]) -> String {
    let panels: Vec<Value> = panels
        .iter()
        .enumerate()
        .map(|(i, (id, options))| {
            json!({ "id": id, "type": "network", "title": format!("Panel {i}"),
                    "grid": { "x": 0, "y": i * 8, "w": 12, "h": 8 }, "options": options,
                    "targets": [{ "refId": "A", "datasourceId": source, "query": query }] })
        })
        .collect();
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [], "panels": panels,
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    created.json()["id"].as_str().unwrap().to_string()
}

fn range() -> Value {
    json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW }, "cursors": {} })
}

#[tokio::test]
async fn the_tables_of_a_held_result_come_a_page_at_a_time() {
    let t = T::new().await;
    let source = t.source().await;
    let r = t.stream(&source, json!({ "nodes": 6_000, "edges": 9_000 }), &t.owner).await;
    let id = result_id(&r.lines());
    let rows = |body: Value| {
        let t = &t;
        let id = id.clone();
        async move { t.post(&format!("~/graph/results/{id}/rows"), body, &t.owner).await }
    };

    // Groups as a tree: Kunde open by land, its rows add up to it, shares of the row above.
    let levels = json!([{ "by": "label" }, { "by": "property", "key": "land" }]);
    let g = rows(json!({ "table": "groups", "levels": levels, "expand": ["g:Kunde"] })).await;
    assert_eq!(g.status, StatusCode::OK, "{}", g.text());
    let body = g.json();
    assert_eq!(body["table"], "groups");
    assert_eq!(
        ids_of(&body),
        ["g:Kunde", "g:Kunde/land=AT", "g:Kunde/land=CH", "g:Kunde/land=DE", "g:Produkt"],
        "the top level, and below the open group its next level"
    );
    let rows_list = body["rows"].as_array().unwrap();
    assert_eq!(rows_list[0]["nodes"], 3_000);
    assert_eq!(rows_list[0]["share"], 0.5);
    assert_eq!(rows_list[0]["expanded"], true);
    let children: u64 = rows_list[1..4].iter().map(|r| r["nodes"].as_u64().unwrap()).sum();
    assert_eq!(children, 3_000, "the rows of a level add up to the row above");
    assert_eq!(rows_list[1]["share"], 1.0 / 3.0);
    // Edges inside and leaving a group: each edge counts once inside, or at both groups it joins.
    let (inner, outer): (u64, u64) = (
        rows_list[0]["innerEdges"].as_u64().unwrap() + rows_list[4]["innerEdges"].as_u64().unwrap(),
        rows_list[0]["outerEdges"].as_u64().unwrap(),
    );
    assert_eq!(rows_list[4]["outerEdges"].as_u64().unwrap(), outer, "both groups count an edge between them");
    assert_eq!(inner + outer, 9_000);
    assert_eq!(body["nodes"], 6_000);

    // Nodes: the whole result, sorted and paged on the server, with the group of each.
    let page = rows(json!({ "table": "nodes", "sort": { "by": "p:name", "desc": true }, "limit": 50 })).await;
    let body = page.json();
    assert_eq!((body["total"].clone(), body["next"].clone()), (json!(6_000), json!(50)), "{}", page.text());
    assert_eq!(body["rows"].as_array().unwrap().len(), 50);
    assert_eq!(body["rows"][0]["node"]["properties"]["name"], "Produkt 999");
    assert_eq!(body["rows"][0]["path"], json!(["g:Produkt"]));
    let last = rows(json!({ "table": "nodes", "offset": 5_990, "limit": 50 })).await.json();
    assert_eq!((last["rows"].as_array().unwrap().len(), last.get("next").is_none()), (10, true));
    let group = rows(json!({ "table": "nodes", "levels": levels, "group": "g:Kunde/land=DE", "limit": 1 })).await;
    assert_eq!(group.json()["total"], 1_000, "{}", group.text());
    let text = rows(json!({ "table": "nodes", "text": "kunde 42" })).await.json();
    // Kunde nodes have even numbers: Kunde 42, the five from 420 to 428, the fifty from 4200 to 4298.
    assert_eq!(text["total"], 56, "every Kunde whose name holds the text");
    let keys = rows(json!({ "table": "nodes", "keys": [
        { "label": "Kunde", "key": "name", "value": "Kunde 42" },
        { "label": "Produkt", "key": "name", "value": "Kunde 42" },
    ] }))
    .await
    .json();
    assert_eq!(ids_of(&keys), ["n42"], "found by label and key value, never across labels");
    let by_id = rows(json!({ "table": "nodes", "ids": ["n5", "n3", "n5", "fehlt"] })).await.json();
    assert_eq!(by_id["total"], 2, "known ids, each once");

    // Edges: between two groups (a bundle), with the end nodes of the page for their names.
    let edges = rows(json!({ "table": "edges", "between": ["g:Kunde", "g:Produkt"], "limit": 10 })).await.json();
    let total = edges["total"].as_u64().unwrap();
    assert!(total > 0 && total < 9_000, "{total}");
    let ends: Vec<&str> = edges["ends"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    for row in edges["rows"].as_array().unwrap() {
        assert_eq!((row["fromPath"].clone(), row["toPath"].clone()), (json!(["g:Kunde"]), json!(["g:Produkt"])));
        assert!(ends.contains(&row["edge"]["from"].as_str().unwrap()));
    }
    // Bundles as the overview draws them; their edges match the edges table.
    let bundles = rows(json!({ "table": "bundles" })).await.json();
    let bundle =
        bundles["rows"].as_array().unwrap().iter().find(|b| b["from"] == "g:Kunde" && b["to"] == "g:Produkt").unwrap();
    assert_eq!(bundle["edges"].as_u64().unwrap(), total);

    // Refusals: an unknown group, a table that does not exist; a page never holds more than 200.
    let r = rows(json!({ "table": "nodes", "group": "g:Lager" })).await;
    assert_eq!(
        (r.status, r.json()["error"]["reason"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("graph.group_unknown"))
    );
    assert_eq!(rows(json!({ "table": "spalten" })).await.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(rows(json!({ "table": "nodes", "limit": 5_000 })).await.json()["rows"].as_array().unwrap().len(), 200);
    t.finish().await;
}

#[tokio::test]
async fn only_the_owner_with_the_right_behind_it_reads_the_tables() {
    let t = T::new().await;
    let source = t.source().await;
    let (_, viewer) = t.member("vera", "viewer").await;
    let (_, editor) = t.member("emil", "editor").await;
    let r = t.stream(&source, json!({ "nodes": 6_000, "edges": 10 }), &editor).await;
    let id = result_id(&r.lines());
    let body = json!({ "table": "nodes" });
    // Someone else's id answers like an unknown one, for the owner of the organization too.
    for cookie in [&viewer, &t.owner] {
        let r = t.post(&format!("~/graph/results/{id}/rows"), body.clone(), cookie).await;
        assert_eq!((r.status, r.reason().0.as_str()), (StatusCode::NOT_FOUND, "graph.result_gone"), "{}", r.text());
    }
    assert_eq!(t.post(&format!("~/graph/results/{id}/rows"), body.clone(), &editor).await.status, StatusCode::OK);
    let r = t.send(Method::POST, &format!("~/graph/results/{id}/rows"), Some(body), None).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    t.finish().await;
}

#[tokio::test]
async fn panels_save_their_levels_and_open_groups_and_visitors_may_use_them() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let levels = json!([{ "by": "label" }, { "by": "property", "key": "land", "label": "Kunde" }]);
    // A node limit above the result's size: a public answer holds only the nodes the panel draws
    // (D2), and only a result over `HOLD_FROM_NODES` is held.
    let options = json!({ "cluster": "auto", "groupLevels": levels, "openOnLoad": ["g:Produkt"],
                          "bundleEdges": false, "nodeLimit": 20_000 });
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 }), &[("g1", options)]).await;

    // Refused: a fourth level, a first level for one label, ids that are not group ids.
    let bad = [
        json!({ "groupLevels": [{ "by": "label" }, { "by": "property", "key": "a" }, { "by": "property", "key": "b" }, { "by": "property", "key": "c" }] }),
        json!({ "groupLevels": [{ "by": "property", "key": "land", "label": "Kunde" }] }),
        json!({ "openOnLoad": ["Produkt"] }),
        json!({ "openOnLoad": ["g:A", "g:A"] }),
        json!({ "bundleEdges": "ja" }),
    ];
    for options in bad {
        let r = t.get(&format!("~/dashboards/{dashboard}"), &t.owner).await;
        let mut model = r.json()["model"].clone();
        model["panels"][0]["options"] = options.clone();
        let version = r.json()["version"].clone();
        let r = t
            .send(
                Method::PUT,
                &format!("~/dashboards/{dashboard}"),
                Some(json!({ "model": model, "version": version })),
                Some(&t.owner),
            )
            .await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{options}: {}", r.text());
    }

    // Visitors of a public link may group by the saved levels, not by others.
    let link = t.post(&format!("~/dashboards/{dashboard}/public-links"), json!({}), &t.owner).await;
    let token = link.json()["token"].as_str().unwrap().to_string();
    let visit = |path: String, body: Value| {
        let t = &t;
        let token = token.clone();
        async move { t.send(Method::POST, &format!("/api/public/dashboards/{token}{path}"), Some(body), None).await }
    };
    let r =
        visit("/panels/g1/query/stream".into(), json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW } })).await;
    let id = result_id(&r.lines());
    let r = visit(format!("/graph/results/{id}/summary"), json!({ "levels": levels, "expand": ["g:Kunde"] })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let r = visit(format!("/graph/results/{id}/rows"), json!({ "table": "groups", "levels": levels })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let r = visit(format!("/graph/results/{id}/rows"), json!({ "table": "nodes", "group": "g:Produkt" })).await;
    assert_eq!(r.json()["total"], 3_000, "{}", r.text());
    let other = json!([{ "by": "property", "key": "land" }]);
    let r = visit(format!("/graph/results/{id}/rows"), json!({ "table": "groups", "levels": other })).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = visit(format!("/graph/results/{id}/summary"), json!({ "levels": other })).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    t.finish().await;
}

#[tokio::test]
async fn a_viewer_keeps_what_they_opened_in_their_own_view_state() {
    let t = T::new().await;
    let source = t.source().await;
    let (_, viewer) = t.member("vera", "viewer").await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 }), &[("g1", json!({}))]).await;
    let path = format!("~/dashboards/{dashboard}/panels/g1/view-state");
    let held = json!({ "levels": [{ "by": "label" }, { "by": "property", "key": "land" }],
                       "open": ["g:Produkt"], "expand": ["g:Kunde"], "pulled": ["n42"] });
    let r =
        t.send(Method::PUT, &path, Some(json!({ "pinned": [], "selected": [], "held": held })), Some(&viewer)).await;
    assert!(r.status.is_success(), "{}", r.text());
    assert_eq!(t.get(&path, &viewer).await.json()["held"], held);
    assert!(t.get(&path, &t.owner).await.json().get("held").is_none(), "it is the viewer's alone");
    // An id Kalzit would not keep (a crafted link's, say) goes alone; the rest is kept.
    let crafted = json!({ "pinned": ["n1"], "selected": [], "held": {
        "open": ["Produkt", "g:Produkt", "g:A\u{85}"], "pulled": ["n42", "n\u{7f}"] } });
    let r = t.send(Method::PUT, &path, Some(crafted), Some(&viewer)).await;
    assert!(r.status.is_success(), "{}", r.text());
    let kept = t.get(&path, &viewer).await.json();
    assert_eq!(kept["held"], json!({ "open": ["g:Produkt"], "pulled": ["n42"] }));
    assert_eq!(kept["pinned"], json!(["n1"]));
    // A state that is wrong as a whole is still refused.
    let bad =
        json!({ "pinned": [], "selected": [], "held": { "levels": [{ "by": "property", "key": "x", "label": "A" }] } });
    let r = t.send(Method::PUT, &path, Some(bad), Some(&viewer)).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
    t.finish().await;
}

/// The panel runs recorded for usage so far, by panel id: (runs, rows).
fn panel_runs(t: &T) -> std::collections::HashMap<String, (i64, i64)> {
    let mut runs = std::collections::HashMap::new();
    for (key, counts) in t.state.usage.take() {
        if let crate::usage::Key::Panel { panel_id, .. } = key {
            let entry = runs.entry(panel_id).or_insert((0, 0));
            entry.0 += counts.count;
            entry.1 += counts.rows;
        }
    }
    runs
}

#[tokio::test]
async fn panels_with_the_same_query_share_one_held_result() {
    let t = T::new().await;
    let source = t.source().await;
    let (_, viewer) = t.member("vera", "viewer").await;
    let query = json!({ "nodes": 6_000, "edges": 10 });
    let dashboard = dashboard(&t, &source, query, &[("g1", json!({})), ("g2", json!({ "caption": "name" }))]).await;
    let stream = |panel: &'static str, share: &'static str, cookie: &str| {
        let t = &t;
        let path = format!("~/dashboards/{dashboard}/panels/{panel}/query/stream?share={share}");
        let cookie = cookie.to_string();
        async move { t.post(&path, range(), &cookie).await }
    };
    let first = stream("g1", "page-1:0", &viewer).await;
    let id = result_id(&first.lines());
    let second = stream("g2", "page-1:0", &viewer).await;
    assert_eq!(second.status, StatusCode::OK, "{}", second.text());
    assert_eq!(result_id(&second.lines()), id, "the second panel shows the same result");
    assert_eq!(of_type(&second.lines(), "end")[0]["nodes"], 6_000);
    assert_eq!(t.state.graph_results.usage().1, 1, "one hold for both panels");
    // Each panel counts a run in the usage, the one answered from the shared read too.
    let runs = panel_runs(&t);
    assert_eq!(runs.get("g1").map(|r| r.0), Some(1));
    assert_eq!(runs.get("g2"), Some(&(1, 6_010)));

    // Another run of the dashboard (a refresh) reads again; another person reads their own.
    let third = stream("g2", "page-1:1", &viewer).await;
    assert_ne!(result_id(&third.lines()), id);
    let owners = stream("g2", "page-1:0", &t.owner).await;
    assert_ne!(result_id(&owners.lines()), id);

    // The shared result stays readable through either panel: without the first one it is the
    // second's.
    let r = t.get(&format!("~/dashboards/{dashboard}"), &t.owner).await;
    let mut model = r.json()["model"].clone();
    let version = r.json()["version"].clone();
    model["panels"] = json!([model["panels"][1].clone()]);
    let r = t
        .send(
            Method::PUT,
            &format!("~/dashboards/{dashboard}"),
            Some(json!({ "model": model, "version": version })),
            Some(&t.owner),
        )
        .await;
    assert!(r.status.is_success(), "{}", r.text());
    assert_eq!(t.get(&format!("~/graph/results/{id}"), &viewer).await.status, StatusCode::OK);

    // A released result is not shared: the next panel reads again.
    t.send(Method::DELETE, &format!("~/graph/results/{id}"), None, Some(&viewer)).await;
    let again = stream("g2", "page-1:0", &viewer).await;
    assert_ne!(result_id(&again.lines()), id);
    t.finish().await;
}

#[tokio::test]
async fn a_panel_asking_while_the_same_read_runs_follows_it() {
    let t = T::new().await;
    let source = t.source().await;
    let query = json!({ "nodes": 8_000, "edges": 0, "pauseMs": 30, "every": 500 });
    let dashboard = dashboard(&t, &source, query, &[("g1", json!({})), ("g2", json!({}))]).await;
    let path = |panel: &str| format!("~/dashboards/{dashboard}/panels/{panel}/query/stream?share=p:0");
    let first = t.app.clone().oneshot(t.request(Method::POST, &path("g1"), Some(range()), Some(&t.owner)));
    let second = async {
        // Asks once the first read is under way.
        tokio::time::sleep(Duration::from_millis(150)).await;
        t.app.clone().oneshot(t.request(Method::POST, &path("g2"), Some(range()), Some(&t.owner))).await
    };
    let (a, b) = tokio::join!(first, second);
    let a = lines_of(&read_all(a.unwrap(), Duration::from_secs(30)).await);
    let b = lines_of(&read_all(b.unwrap(), Duration::from_secs(30)).await);
    assert_eq!(result_id(&a), result_id(&b), "the follower gets the leader's result");
    assert!(!of_type(&b, "progress").is_empty(), "the follower shows the read's counts");
    assert_eq!(b.last().unwrap()["type"], "done");
    assert_eq!(t.state.graph_results.usage().1, 1);
    let runs = panel_runs(&t);
    assert_eq!(runs.get("g1").map(|r| r.0), Some(1));
    assert_eq!(runs.get("g2"), Some(&(1, 8_000)), "the follower counts its run");
    t.finish().await;
}

#[tokio::test]
async fn a_report_draws_a_large_graph_as_its_saved_groups() {
    use crate::reports::gather::{Content, PanelOut, Results, trim};
    let mut nodes = Vec::new();
    for i in 0..400 {
        let label = if i % 4 == 0 { "Produkt" } else { "Kunde" };
        let properties = std::collections::BTreeMap::from([("land".to_string(), json!(["DE", "AT"][i % 2]))]);
        nodes.push(crate::shapes::Node { id: format!("n{i}"), labels: vec![label.into()], properties });
    }
    let graph = crate::shapes::GraphSet { nodes, ..crate::shapes::GraphSet::default() };
    let out = |options: Value| PanelOut {
        id: "g1".into(),
        title: "Wer kauft was".into(),
        kind: "network".into(),
        options,
        unit: None,
        content: Content::Results(Results { graphs: vec![("A".into(), graph.clone())], ..Results::default() }),
    };
    let mut saved = out(
        json!({ "groupLevels": [{ "by": "label" }, { "by": "property", "key": "land" }], "openOnLoad": ["g:Kunde"] }),
    );
    trim(&mut saved);
    let Content::Results(r) = &saved.content else { panic!() };
    let groups: Vec<&str> = r.groups["A"].groups.iter().map(|g| g.id.as_str()).collect();
    assert_eq!(groups, ["g:Kunde/land=AT", "g:Kunde/land=DE", "g:Produkt"], "the saved levels, Kunde open");
    assert_eq!(r.totals["A#nodes"], 400);
    let mut off = out(json!({ "cluster": "off" }));
    trim(&mut off);
    let Content::Results(r) = &off.content else { panic!() };
    assert!(r.groups.is_empty(), "grouping off draws the best connected nodes as before");
}
