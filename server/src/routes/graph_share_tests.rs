//! Large graph results on public links and in snapshots (board Graph087, frame 16; decisions
//! D18 and D19), through the real router with the graph kind of `graph_tests`.

use axum::http::{Method, StatusCode};
use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::{NOW, T, of_type, result_id};
use crate::graph_hold::frozen::{BY_LABEL_FORBIDDEN, BY_LABEL_GONE, BY_LABEL_UNSUITABLE, FILTERS_UNSUPPORTED};

const DAY_MS: i64 = 86_400_000;

/// A dashboard with one network panel that reads `query` (and a hidden query with a label of its
/// own that a step reads), without property details: only the caption goes out. Its id.
async fn dashboard(t: &T, source: &str, query: Value) -> String {
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [],
        "panels": [{ "id": "g1", "type": "network", "title": "Wer kauft was",
                     "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                     "options": { "clickDetails": false, "caption": "name" },
                     "targets": [
                        { "refId": "A", "datasourceId": source, "query": query },
                        { "refId": "Geheimziel", "datasourceId": source, "hide": true,
                          "query": { "nodes": 10, "edges": 0, "label": "Geheimlabel" } }
                     ] }]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    created.json()["id"].as_str().unwrap().to_string()
}

async fn public_link(t: &T, dashboard: &str, cookie: &str) -> String {
    let link = t.post(&format!("~/dashboards/{dashboard}/public-links"), json!({}), cookie).await;
    assert!(link.status.is_success(), "{}", link.text());
    link.json()["token"].as_str().unwrap().to_string()
}

fn range() -> Value {
    json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW } })
}

/// The neutral answer of every public route that does not work, whatever the reason.
fn assert_unavailable(r: &super::Reply) {
    assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.text());
    assert_eq!(r.json()["error"]["reason"], "sharing.unavailable", "{}", r.text());
    assert_eq!(r.json()["error"]["message"], "this shared dashboard is not available");
}

#[tokio::test]
async fn visitors_see_every_node_of_a_large_graph_in_groups_and_only_what_the_panel_shows() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    // 6,000 nodes: above the panel's node limit (5,000) and the hold limit; drawn as groups.
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 50 })).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    let id = result_id(&lines);
    let summary = of_type(&lines, "summary")[0];
    assert_eq!(summary["totals"]["nodes"], 6_000, "no node is cut for the node limit");
    assert!(!r.text().contains("Geheimlabel"), "{}", r.text());

    // Opening a group gives its nodes with the caption alone, never other properties.
    let r = t
        .send(Method::POST, &format!("{base}/graph/results/{id}/open"), Some(json!({ "group": "g:Kunde" })), None)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let nodes: Vec<Value> =
        of_type(&r.lines(), "nodes").iter().flat_map(|l| l["items"].as_array().unwrap().clone()).collect();
    assert_eq!(nodes.len(), 3_000);
    for node in &nodes {
        let keys: Vec<&String> = node["properties"].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["name"], "{node}");
    }
    // Search finds what the panel shows, by caption; never by a property it does not show.
    let r = t
        .send(Method::POST, &format!("{base}/graph/results/{id}/search"), Some(json!({ "text": "Kunde 10" })), None)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert!(r.json()["total"].as_u64().unwrap() > 0);
    let r =
        t.send(Method::POST, &format!("{base}/graph/results/{id}/search"), Some(json!({ "text": "CH" })), None).await;
    assert_eq!(r.json()["total"], 0, "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn visitors_get_the_edges_between_two_groups_by_label_only_and_wait_only_so_long() {
    use crate::routes::graph_results::{Lane, lane_tests::ONE_AT_A_TIME};
    // The visitors' lane is the server's own: no other test fills it meanwhile.
    let _one = ONE_AT_A_TIME.lock().await;
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    // Every edge has a property `menge`, which the panel does not show.
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 50, "edgeProps": true })).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    let id = result_id(&r.lines());
    let open = format!("{base}/graph/results/{id}/open");
    let between = |levels: Value| json!({ "levels": levels, "between": ["g:Kunde", "g:Produkt"], "maxEdges": 20 });

    // By label, as the panel shows them: only the edges between the two groups (every edge of this
    // graph joins a Kunde and a Produkt), within the edges asked for, no nodes and no properties
    // the panel does not show (the source's edges carry `menge`).
    let r = t.send(Method::POST, &open, Some(between(json!([{ "by": "label" }]))), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    assert!(of_type(&lines, "nodes").iter().all(|l| l["items"].as_array().unwrap().is_empty()), "{}", r.text());
    let edges: Vec<Value> =
        of_type(&lines, "edges").iter().flat_map(|l| l["items"].as_array().unwrap().clone()).collect();
    assert_eq!(edges.len(), 20);
    for edge in &edges {
        assert_eq!(edge["properties"], json!({}), "{edge}");
    }
    assert_eq!(of_type(&lines, "end")[0]["edgesOf"], 50, "{}", r.text());
    for hidden in ["Geheimlabel", "land", "menge", "Menge"] {
        assert!(!r.text().contains(hidden), "{hidden}: {}", r.text());
    }
    // The source's own answer has it: a member's free read shows it.
    let own = t.stream(&source, json!({ "nodes": 10, "edges": 5, "edgeProps": true }), &t.owner).await;
    assert!(own.text().contains("\"menge\":\"Menge 0\""), "{}", own.text());

    // By a property the panel does not show: refused, as for opening a group.
    let by_land = json!([{ "by": "label" }, { "by": "property", "key": "land" }]);
    let r = t.send(Method::POST, &open, Some(between(by_land)), None).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.text());

    // A full visitor lane: the visitor waits only the public wait, then hears `sharing.busy`.
    // The public wait short (the organization's slots are taken and given back at once).
    drop(t.state.sharing.take_all_public_runs(&t.org, std::time::Duration::from_millis(50)));
    let lane = Lane::Visitors;
    let all = u32::try_from(lane.size()).unwrap();
    let taken = lane.turns().clone().acquire_many_owned(all).await.unwrap();
    let r = t.send(Method::POST, &open, Some(between(json!([{ "by": "label" }]))), None).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
    assert_eq!(r.json()["error"]["reason"], "sharing.busy", "{}", r.text());
    drop(taken);
    let r = t.send(Method::POST, &open, Some(between(json!([{ "by": "label" }]))), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn a_public_result_keeps_to_the_hold_limits_and_its_share_of_memory() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 40_000, "edges": 100 })).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let stream = format!("/api/public/dashboards/{token}/panels/g1/query/stream");

    // The organization's node limit holds for visitors as for members.
    t.setting("org", "graph.hold_max_nodes", json!(30_000)).await;
    let r = t.send(Method::POST, &stream, Some(range()), None).await;
    let end = of_type(&r.lines(), "end")[0].clone();
    assert_eq!(end["nodes"], 30_000, "{}", r.text());
    let id = result_id(&r.lines());
    let status = t.send(Method::GET, &format!("/api/public/dashboards/{token}/graph/results/{id}"), None, None).await;
    let bytes = status.json()["bytes"].as_u64().unwrap();

    // Visitors of public links hold at most a quarter of the memory for held results together.
    let server = 16_000_000u64;
    assert!(bytes > server / 4 && bytes < server, "the result takes {bytes} bytes");
    t.state.graph_results.remove(&id);
    t.setting("server", "graph.hold_max_server_bytes", json!(server)).await;
    let r = t.send(Method::POST, &stream, Some(range()), None).await;
    let lines = r.lines();
    let errors = of_type(&lines, "error");
    assert_eq!(errors.len(), 1, "{}", r.text());
    assert_eq!(errors[0]["error"]["reason"], "graph.hold_busy", "{}", r.text());
    assert_eq!(t.state.graph_results.usage().1, 0);
    t.finish().await;
}

#[tokio::test]
async fn a_suspended_or_expired_link_answers_alike_for_its_held_result() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    let (creator_id, creator) = t.member("Ada", "admin").await;
    let token = public_link(&t, &dashboard, &creator).await;
    let base = format!("/api/public/dashboards/{token}");
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    let id = result_id(&r.lines());
    let status = format!("{base}/graph/results/{id}");
    assert_eq!(t.send(Method::GET, &status, None, None).await.status, StatusCode::OK);

    // The creator loses the right to publish: the link is suspended, every route answers alike.
    sqlx::query("UPDATE org_members SET role = 'viewer' WHERE user_id = $1")
        .bind(&creator_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert_unavailable(&t.send(Method::GET, &status, None, None).await);
    assert_unavailable(
        &t.send(Method::POST, &format!("{status}/open"), Some(json!({ "group": "g:Kunde" })), None).await,
    );
    assert_unavailable(
        &t.send(Method::POST, &format!("{status}/search"), Some(json!({ "text": "Kunde" })), None).await,
    );
    assert_unavailable(&t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await);

    // Back to work with the right again; then the link expires.
    sqlx::query("UPDATE org_members SET role = 'admin' WHERE user_id = $1")
        .bind(&creator_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    assert_eq!(t.send(Method::GET, &status, None, None).await.status, StatusCode::OK);
    t.clock.advance_ms(31 * DAY_MS);
    assert_unavailable(&t.send(Method::GET, &status, None, None).await);
    assert_unavailable(
        &t.send(Method::POST, &format!("{status}/summary"), Some(json!({ "levels": [{ "by": "label" }] })), None).await,
    );
    t.finish().await;
}

/// The stored answer of panel `g1` of snapshot `id`, as members read it.
async fn stored(t: &T, id: &str) -> Value {
    let r = t.get(&format!("~/snapshots/{id}"), &t.owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    r.json()["results"]["g1"].clone()
}

#[tokio::test]
async fn a_snapshot_keeps_what_the_canvas_draws_of_a_large_result() {
    let t = T::new().await;
    let source = t.source().await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 400 })).await;
    let body = json!({
        "timeRange": { "from": NOW - 3_600_000, "to": NOW },
        "graphViews": { "g1": {
            "levels": [{ "by": "label" }],
            "open": [{ "group": "g:Produkt", "max": 3_000 }],
            "pulled": [{ "id": "n0", "path": ["g:Kunde"] }]
        } }
    });
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), body, &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let size = r.json()["snapshot"]["sizeBytes"].as_u64().unwrap();
    let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
    let answer = stored(&t, &id).await;
    let text = answer.to_string();
    let graph = &answer["results"]["A"]["result"]["graph"];
    // The 3,000 Produkt nodes and the one pulled out of Kunde; the other Kunde nodes stay out.
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 3_001, "{text:.400}");
    let frozen = &graph["frozen"];
    assert_eq!(frozen["summary"]["totals"]["nodes"], 6_000);
    assert_eq!(frozen["open"][0]["group"], "g:Produkt");
    assert_eq!(frozen["answers"].as_array().unwrap().len(), 2);
    // Only what the panel shows: its caption, nothing of the hidden query.
    for node in graph["nodes"].as_array().unwrap() {
        let keys: Vec<&String> = node["properties"].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["name"], "{node}");
    }
    assert!(!text.contains("Geheimlabel") && !text.contains("Geheimziel"));
    assert!(size < 2_000_000, "far less than the whole result: {size}");

    // Without a view the snapshot keeps the overview by label, nothing open.
    let r = t
        .post(&format!("~/dashboards/{dashboard}/snapshots"), json!({ "timeRange": range()["timeRange"] }), &t.owner)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
    let answer = stored(&t, &id).await;
    let graph = &answer["results"]["A"]["result"]["graph"];
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 0);
    assert_eq!(graph["frozen"]["summary"]["groups"].as_array().unwrap().len(), 2);
    t.finish().await;
}

#[tokio::test]
async fn a_snapshot_too_large_names_the_group_that_makes_it_fit() {
    let t = T::new().await;
    let source = t.source().await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    t.setting("server", "sharing.snapshot_max_bytes", json!(64 * 1024)).await;
    let view = |open: Value| {
        json!({ "timeRange": { "from": NOW - 3_600_000, "to": NOW },
                "graphViews": { "g1": { "open": open } } })
    };
    let r = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            view(json!([{ "group": "g:Kunde", "max": 3_000 }])),
            &t.owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
    let error = &r.json()["error"];
    assert_eq!(error["reason"], "sharing.snapshot_too_large");
    assert_eq!(error["params"]["group"], "g:Kunde");
    assert_eq!(error["params"]["groupCaption"], "Kunde");
    assert_eq!(error["params"]["panelId"], "g1");
    let size: u64 = error["params"]["size"].as_str().unwrap().parse().unwrap();
    let group: u64 = error["params"]["groupBytes"].as_str().unwrap().parse().unwrap();
    assert!(size > 64 * 1024 && size - group <= 64 * 1024, "{size} {group}");
    // Closed, it fits.
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), view(json!([])), &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn a_public_snapshot_of_a_large_result_holds_nothing_on_the_server() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    let r = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": range()["timeRange"], "public": true,
                    "graphViews": { "g1": { "open": [{ "group": "g:Kunde", "max": 100, "partial": true }] } } }),
            &t.owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    assert_eq!(t.state.graph_results.usage().1, 0, "a snapshot's read is not held");
    let token = r.json()["token"].as_str().unwrap().to_string();
    let page = t.send(Method::GET, &format!("/api/public/snapshots/{token}"), None, None).await;
    assert_eq!(page.status, StatusCode::OK, "{}", page.text());
    let graph = &page.json()["results"]["g1"]["results"]["A"]["result"]["graph"];
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 100);
    assert_eq!(graph["frozen"]["open"][0]["partial"], true);
    // A view larger than the canvas asks for is refused.
    let pulled: Vec<Value> = (0..=1_000).map(|i| json!({ "id": format!("n{i}") })).collect();
    let r = t
        .post(
            &format!("~/dashboards/{dashboard}/snapshots"),
            json!({ "timeRange": range()["timeRange"], "graphViews": { "g1": { "pulled": pulled } } }),
            &t.owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
    t.finish().await;
}

/// A dashboard with the one panel `panel`. Its id.
async fn dashboard_of(t: &T, panel: Value) -> String {
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" }, "variables": [], "panels": [panel]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    created.json()["id"].as_str().unwrap().to_string()
}

/// The nodes of query `ref_id` that a stream sends whole.
fn streamed_nodes(lines: &[Value], ref_id: &str) -> usize {
    of_type(lines, "nodes").iter().filter(|l| l["refId"] == ref_id).map(|l| l["items"].as_array().unwrap().len()).sum()
}

#[tokio::test]
async fn a_small_graph_next_to_a_held_one_is_cut_as_the_canvas_cuts_it() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    // A: 6,000 nodes, held. B: 300 other nodes, more than the panel's 100 places.
    let dashboard = dashboard_of(
        &t,
        json!({ "id": "g1", "type": "network", "title": "Zwei", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "options": { "nodeLimit": 100, "clickDetails": false, "caption": "name" },
                "targets": [
                    { "refId": "A", "datasourceId": source, "query": { "nodes": 6_000, "edges": 10 } },
                    { "refId": "B", "datasourceId": source,
                      "query": { "nodes": 300, "edges": 300, "label": "Klein", "prefix": "s" } }
                ] }),
    )
    .await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let r = t
        .send(Method::POST, &format!("/api/public/dashboards/{token}/panels/g1/query/stream"), Some(range()), None)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    assert_eq!(of_type(&lines, "summary")[0]["totals"]["nodes"], 6_000, "A is held whole");
    // B keeps the places A's overview leaves: 100 less its two label groups.
    assert_eq!(streamed_nodes(&lines, "B"), 98, "{:.600}", r.text());
    let end_b: Vec<&Value> = of_type(&lines, "end").into_iter().filter(|l| l["refId"] == "B").collect();
    assert_eq!(end_b[0]["held"], false);

    // A snapshot keeps the same: A frozen, B cut.
    let r = t
        .post(&format!("~/dashboards/{dashboard}/snapshots"), json!({ "timeRange": range()["timeRange"] }), &t.owner)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
    let answer = stored(&t, &id).await;
    assert!(answer["results"]["A"]["result"]["graph"]["frozen"].is_object());
    assert_eq!(answer["results"]["B"]["result"]["graph"]["nodes"].as_array().unwrap().len(), 98);
    t.finish().await;
}

#[tokio::test]
async fn a_result_of_one_link_is_not_served_through_another_and_a_revoked_link_serves_none() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let first = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    let second = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    let created = t.post(&format!("~/dashboards/{first}/public-links"), json!({}), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    let link_a = created.json()["link"]["id"].as_str().unwrap().to_string();
    let token_a = created.json()["token"].as_str().unwrap().to_string();
    let token_b = public_link(&t, &second, &t.owner).await;
    let r = t
        .send(Method::POST, &format!("/api/public/dashboards/{token_a}/panels/g1/query/stream"), Some(range()), None)
        .await;
    let id = result_id(&r.lines());

    // Link B's token does not reach link A's result: no status, no nodes, no hits.
    let through_b = format!("/api/public/dashboards/{token_b}/graph/results/{id}");
    for r in [
        t.send(Method::GET, &through_b, None, None).await,
        t.send(Method::POST, &format!("{through_b}/open"), Some(json!({ "group": "g:Kunde" })), None).await,
        t.send(Method::POST, &format!("{through_b}/search"), Some(json!({ "text": "Kunde" })), None).await,
        t.send(Method::POST, &format!("{through_b}/summary"), Some(json!({})), None).await,
    ] {
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{}", r.text());
        assert_eq!(r.json()["error"]["reason"], "graph.result_gone", "{}", r.text());
        assert!(!r.text().contains("Kunde"), "{}", r.text());
    }
    // Through link A it works, until link A is revoked.
    let through_a = format!("/api/public/dashboards/{token_a}/graph/results/{id}");
    assert_eq!(t.send(Method::GET, &through_a, None, None).await.status, StatusCode::OK);
    let revoked = t.post(&format!("~/public-links/{link_a}/revoke"), json!({}), &t.owner).await;
    assert!(revoked.status.is_success(), "{}", revoked.text());
    assert_unavailable(&t.send(Method::GET, &through_a, None, None).await);
    assert_unavailable(&t.send(Method::POST, &format!("{through_a}/summary"), Some(json!({})), None).await);
    assert_unavailable(
        &t.send(Method::POST, &format!("{through_a}/open"), Some(json!({ "group": "g:Kunde" })), None).await,
    );
    assert_unavailable(
        &t.send(Method::POST, &format!("{through_a}/search"), Some(json!({ "text": "Kunde" })), None).await,
    );
    t.finish().await;
}

#[tokio::test]
async fn a_member_without_public_rights_freezes_views_only_into_internal_snapshots() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    let (_, editor) = t.member("Grace", "editor").await;
    let body = |public: bool| {
        json!({ "timeRange": range()["timeRange"], "public": public,
                "graphViews": { "g1": { "open": [{ "group": "g:Produkt", "max": 3_000, "edges": 50_000 }] } } })
    };
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), body(false), &editor).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), body(true), &editor).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "{}", r.text());
    assert!(r.json().get("token").is_none());
    t.finish().await;
}

#[tokio::test]
async fn a_public_snapshot_groups_by_label_alone_never_by_a_property_the_panel_does_not_show() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    // `land` is not shown (the caption is `name`, no details): hidden.
    let hidden = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    // Here a saved filter reads `land`, so it goes out for the filter, still not as text.
    let filtered = dashboard_of(
        &t,
        json!({ "id": "g1", "type": "network", "title": "Gefiltert", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "options": { "clickDetails": false, "caption": "name", "filters": { "mode": "hide", "filters": [
                    { "id": "a", "target": { "kind": "node" }, "property": "land",
                      "condition": { "kind": "values", "values": ["DE", "AT", "CH"] } } ] } },
                "targets": [ { "refId": "A", "datasourceId": source, "query": { "nodes": 6_000, "edges": 10 } } ] }),
    )
    .await;
    let by_land = |public: bool| {
        json!({ "timeRange": range()["timeRange"], "public": public,
                "graphViews": { "g1": { "levels": [{ "by": "label" }, { "by": "property", "key": "land" }],
                                        "expand": ["g:Kunde"] } } })
    };
    for dashboard in [&hidden, &filtered] {
        let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), by_land(true), &t.owner).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
        assert_eq!(r.json()["error"]["reason"], "graph.level_invalid", "{}", r.text());
        assert_eq!(r.json()["error"]["field"], "graphViews", "{}", r.text());
        // Members may open the dashboard anyway: an internal snapshot keeps that view.
        let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), by_land(false), &t.owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    }
    let r = t
        .post(
            &format!("~/dashboards/{hidden}/snapshots"),
            json!({ "timeRange": range()["timeRange"], "public": true,
                    "graphViews": { "g1": { "levels": [{ "by": "label" }] } } }),
            &t.owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn a_view_that_draws_more_than_the_panels_places_is_refused() {
    let t = T::new().await;
    let source = t.source().await;
    // The panel draws 5,000 nodes at most (its default).
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    let view = |open: Value, pulled: usize| {
        let pulled: Vec<Value> = (0..pulled).map(|i| json!({ "id": format!("n{i}") })).collect();
        json!({ "timeRange": range()["timeRange"], "graphViews": { "g1": { "open": open, "pulled": pulled } } })
    };
    let two = json!([{ "group": "g:Kunde", "max": 2_500 }, { "group": "g:Produkt", "max": 2_500 }]);
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), view(two.clone(), 1), &t.owner).await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.text());
    assert_eq!(r.json()["error"]["reason"], "graph.draw_budget", "{}", r.text());
    assert_eq!(r.json()["error"]["params"]["max"], "5000", "{}", r.text());
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), view(two, 0), &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn a_snapshot_whose_freeze_cannot_run_in_time_answers_a_timeout() {
    use crate::routes::graph_results::Lane;
    let t = T::new().await;
    let source = t.source().await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 10 })).await;
    t.setting("server", "datasources.query_timeout_secs", json!(1)).await;
    // Every member's turn is taken (as by long work on held results): the freeze waits its
    // whole time for one.
    let all = u32::try_from(Lane::Members.size()).unwrap();
    let taken = Lane::Members.turns().clone().acquire_many_owned(all).await.unwrap();
    let r = t
        .post(&format!("~/dashboards/{dashboard}/snapshots"), json!({ "timeRange": range()["timeRange"] }), &t.owner)
        .await;
    drop(taken);
    assert_eq!(r.status, StatusCode::GATEWAY_TIMEOUT, "{}", r.text());
    assert_eq!(r.json()["error"]["code"], "query_timeout", "{}", r.text());
    assert_eq!(r.json()["error"]["reason"], "query.timeout", "{}", r.text());
    // Nothing was stored.
    let list = t.get(&format!("~/dashboards/{dashboard}/snapshots"), &t.owner).await;
    assert_eq!(list.json()["items"], json!([]), "{}", list.text());
    t.finish().await;
}

/// The panel's stored filters: Kunde nodes from DE alone, hidden otherwise, after `trivial`
/// filters that keep every node.
fn kunde_de(trivial: usize) -> Value {
    let mut filters: Vec<Value> = (0..trivial)
        .map(|i| {
            json!({ "id": format!("t{i}"), "target": { "kind": "node" }, "property": "@label",
                    "condition": { "kind": "values", "values": ["Kunde", "Produkt"] } })
        })
        .collect();
    filters.push(json!({ "id": "de", "target": { "kind": "node", "label": "Kunde" }, "property": "land",
                         "keepMissing": false, "condition": { "kind": "values", "values": ["DE"] } }));
    json!({ "mode": "hide", "filters": filters })
}

/// A network panel over 6,000 nodes with the stored filters `filters`.
async fn filtered_dashboard(t: &T, source: &str, filters: Value) -> String {
    filtered_dashboard_of(t, source, filters, json!({ "nodes": 6_000, "edges": 50 })).await
}

/// A network panel with the stored filters `filters` over the source's answer to `query`.
async fn filtered_dashboard_of(t: &T, source: &str, filters: Value, query: Value) -> String {
    dashboard_of(
        t,
        json!({ "id": "g1", "type": "network", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "options": { "clickDetails": false, "caption": "name", "filters": filters },
                "targets": [{ "refId": "A", "datasourceId": source, "query": query }] }),
    )
    .await
}

/// The ids of `nodes` that are not Kunde nodes from DE (`n{i}`: Kunde for even `i`, DE for
/// `i % 3 == 0`); Produkt nodes count too, for a view of the Kunde group alone.
fn not_kunde_de(nodes: &[Value]) -> Vec<String> {
    nodes
        .iter()
        .map(|n| n["id"].as_str().unwrap().to_string())
        .filter(|id| !id[1..].parse::<usize>().unwrap().is_multiple_of(6))
        .collect()
}

#[tokio::test]
async fn visitors_get_the_panels_stored_filters_whatever_they_send() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    // More filters than a visitor could once send (10): the panel's own, within the settings.
    let dashboard = filtered_dashboard(&t, &source, kunde_de(11)).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let id = result_id(&r.lines());
    let open = format!("{base}/graph/results/{id}/open");
    let summary = format!("{base}/graph/results/{id}/summary");
    // Without filters, with none, or with a dimming one of their own: the panel's hide filter
    // holds, so only the 1,000 Kunde nodes from DE are there.
    let none = json!({ "mode": "dim", "filters": [] });
    for sent in [json!({ "group": "g:Kunde" }), json!({ "group": "g:Kunde", "filters": none })] {
        let r = t.send(Method::POST, &open, Some(sent), None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        let lines = r.lines();
        let nodes: Vec<Value> =
            of_type(&lines, "nodes").iter().flat_map(|l| l["items"].as_array().unwrap().clone()).collect();
        assert_eq!(nodes.len(), 1_000, "{}", r.text().chars().take(400).collect::<String>());
        assert!(not_kunde_de(&nodes).is_empty());
    }
    let s = t.send(Method::POST, &summary, Some(json!({ "filters": none })), None).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    let kunde = s.json()["groups"].as_array().unwrap().iter().find(|g| g["id"] == "g:Kunde").cloned().unwrap();
    assert_eq!(kunde["nodes"], 1_000, "{kunde}");
    // A visitor cannot find a hidden node by searching either.
    let found = t
        .send(Method::POST, &format!("{base}/graph/results/{id}/search"), Some(json!({ "text": "Kunde 2" })), None)
        .await;
    assert_eq!(found.status, StatusCode::OK, "{}", found.text());
    assert!(found.json()["total"].as_u64().unwrap() > 0, "{}", found.text());
    for hit in found.json()["hits"].as_array().unwrap() {
        let id = hit["node"]["id"].as_str().unwrap();
        let i: usize = id[1..].parse().unwrap();
        assert!(i % 2 == 1 || i.is_multiple_of(6), "{hit}");
    }
    t.finish().await;
}

#[tokio::test]
async fn a_snapshot_keeps_to_the_panels_stored_filters() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = filtered_dashboard(&t, &source, kunde_de(0)).await;
    for public in [false, true] {
        let body = json!({
            "timeRange": range()["timeRange"], "public": public,
            "graphViews": { "g1": { "open": [{ "group": "g:Kunde", "max": 3_000 }],
                                    "pulled": [{ "id": "n2" }, { "id": "n6" }] } }
        });
        let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), body, &t.owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
        let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
        let answer = stored(&t, &id).await;
        let graph = &answer["results"]["A"]["result"]["graph"];
        // The 1,000 Kunde nodes from DE; the pulled-out Kunde 2 (AT) is hidden too.
        let nodes = graph["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 1_000, "public {public}");
        assert!(not_kunde_de(nodes).is_empty(), "public {public}");
        let kunde = graph["frozen"]["summary"]["groups"].as_array().unwrap().iter().find(|g| g["id"] == "g:Kunde");
        assert_eq!(kunde.unwrap()["nodes"], 1_000);
        assert_eq!(graph["frozen"]["pulled"], json!([{ "id": "n6", "path": ["g:Kunde"] }]));
    }
    t.finish().await;
}

#[tokio::test]
async fn a_snapshot_of_components_keeps_its_groups_open_groups_and_pulled_nodes() {
    let t = T::new().await;
    let source = t.source().await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 400 })).await;
    // The creator's canvas: the panel's result, divided into its components.
    let body = json!({ "timeRange": range()["timeRange"], "cursors": {} });
    let r = t.post(&format!("~/dashboards/{dashboard}/panels/g1/query/stream"), body, &t.owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let result = result_id(&r.lines());
    let levels = json!([{ "by": "component" }]);
    let s = t.post(&format!("~/graph/results/{result}/summary"), json!({ "levels": levels }), &t.owner).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    let groups = s.json()["groups"].as_array().unwrap().clone();
    let first = groups.iter().find(|g| g["id"] == "g:k=1").cloned().unwrap();
    let size = first["nodes"].as_u64().unwrap();
    assert!(size > 1, "{first}");
    let view = |result: &str| {
        json!({ "timeRange": range()["timeRange"],
                "graphViews": { "g1": { "levels": levels, "result": result,
                                        "open": [{ "group": "g:k=1", "max": 3_000 }],
                                        "pulled": [{ "id": "n5999" }] } } })
    };
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), view(&result), &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    assert!(r.json().get("notices").is_none(), "{}", r.text());
    let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
    let answer = stored(&t, &id).await;
    let graph = &answer["results"]["A"]["result"]["graph"];
    let frozen = &graph["frozen"];
    assert_eq!(frozen["levels"], levels);
    assert_eq!(frozen["summary"]["groups"].as_array().unwrap().len(), groups.len());
    assert_eq!(frozen["open"][0]["group"], "g:k=1");
    assert_eq!(frozen["pulled"][0]["id"], "n5999");
    assert_eq!(graph["nodes"].as_array().unwrap().len() as u64, size + 1);
    assert!(graph["notices"].as_array().is_none_or(|n| n.is_empty()), "{}", graph["notices"]);

    // Not the snapshot's: someone else's result of this panel, the creator's free query, or the
    // creator's result read for another range. By label, and it says why.
    let (_, editor) = t.member("Emil", "editor").await;
    let body = json!({ "timeRange": range()["timeRange"], "cursors": {} });
    let r = t.post(&format!("~/dashboards/{dashboard}/panels/g1/query/stream"), body, &editor).await;
    let foreign = result_id(&r.lines());
    let s = t.post(&format!("~/graph/results/{foreign}/summary"), json!({ "levels": levels }), &editor).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    let free = json!({ "queries": [{ "refId": "A", "datasourceId": source, "query": { "nodes": 6_000, "edges": 400 } }],
                       "timeRange": range()["timeRange"] });
    let own_free = result_id(&t.post("~/query/stream", free, &t.owner).await.lines());
    let s = t.post(&format!("~/graph/results/{own_free}/summary"), json!({ "levels": levels }), &t.owner).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    let mut later = view(&result);
    later["timeRange"]["from"] = json!(NOW - 7_200_000);
    for body in [view(&foreign), view(&own_free), later] {
        let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), body, &t.owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
        assert_eq!(r.json()["notices"][0]["notice"]["code"], BY_LABEL_GONE, "{}", r.text());
    }
    // Levels the result read for the snapshot does not divide by: by label, and it says why.
    let by_name = json!({ "timeRange": range()["timeRange"],
                          "graphViews": { "g1": { "levels": [{ "by": "property", "key": "name" }] } } });
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), by_name, &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    assert_eq!(r.json()["notices"][0]["notice"]["code"], BY_LABEL_UNSUITABLE, "{}", r.text());

    // Without the creator's result the levels are not at hand: by label, and it says so, in the
    // answer and on the snapshot; no error.
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), view("r_unknown"), &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let notice = &r.json()["notices"][0];
    assert_eq!((notice["panelId"].as_str(), notice["notice"]["code"].as_str()), (Some("g1"), Some(BY_LABEL_GONE)));
    let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
    let answer = stored(&t, &id).await;
    let graph = &answer["results"]["A"]["result"]["graph"];
    assert_eq!(graph["frozen"]["levels"], json!([]));
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 1, "the pulled-out node");
    assert!(graph["notices"].as_array().unwrap().iter().any(|n| n["code"] == BY_LABEL_GONE));
    t.finish().await;
}

#[tokio::test]
async fn a_creator_who_lost_query_rights_keeps_components_out_of_a_snapshot() {
    let t = T::new().await;
    let source = t.source().await;
    let dashboard = dashboard(&t, &source, json!({ "nodes": 6_000, "edges": 400 })).await;
    let (emil_id, emil) = t.member("Emil", "editor").await;
    let body = json!({ "timeRange": range()["timeRange"], "cursors": {} });
    let r = t.post(&format!("~/dashboards/{dashboard}/panels/g1/query/stream"), body, &emil).await;
    let result = result_id(&r.lines());
    let levels = json!([{ "by": "component" }]);
    let s = t.post(&format!("~/graph/results/{result}/summary"), json!({ "levels": levels }), &emil).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    // A viewer now, who may still share this one dashboard, but not query its source.
    sqlx::query("UPDATE org_members SET role = 'viewer' WHERE user_id = $1")
        .bind(&emil_id)
        .execute(&t.state.db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO resource_grants (id, org_id, subject_type, subject_id, resource_type, resource_id, level, \
         created_at) VALUES ('g-emil', $1, 'user', $2, 'dashboard', $3, 'admin', 0)",
    )
    .bind(&t.org)
    .bind(&emil_id)
    .bind(&dashboard)
    .execute(&t.state.db)
    .await
    .unwrap();
    let body = json!({ "timeRange": range()["timeRange"],
                       "graphViews": { "g1": { "levels": levels, "result": result,
                                               "open": [{ "group": "g:k=1", "max": 100 }] } } });
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), body, &emil).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    assert_eq!(r.json()["notices"][0]["notice"]["code"], BY_LABEL_FORBIDDEN, "{}", r.text());
    let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
    let answer = stored(&t, &id).await;
    let graph = &answer["results"]["A"]["result"]["graph"];
    assert_eq!(graph["frozen"]["levels"], json!([]));
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 0);
    t.finish().await;
}

/// A panel's stored filter on a lifetime (`since` to `until`) of the Kunde nodes, in `mode`.
fn lifetime(mode: &str) -> Value {
    json!({ "mode": mode, "filters": [
        { "id": "life", "target": { "kind": "node", "label": "Kunde" }, "property": "since",
          "condition": { "kind": "time", "from": 0, "to": 1_000, "until": "until" } },
        { "id": "de", "target": { "kind": "node", "label": "Kunde" }, "property": "land",
          "keepMissing": false, "condition": { "kind": "values", "values": ["DE"] } }
    ] })
}

#[tokio::test]
async fn a_panel_hiding_by_a_lifetime_refuses_visitors_and_keeps_nothing_in_a_snapshot() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let hiding = filtered_dashboard(&t, &source, lifetime("hide")).await;
    let token = public_link(&t, &hiding, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let id = result_id(&r.lines());
    // A large result does not take the lifetime; leaving it out would show what the panel hides.
    for (path, body) in
        [("summary", json!({})), ("open", json!({ "group": "g:Kunde" })), ("search", json!({ "text": "Kunde" }))]
    {
        let r = t.send(Method::POST, &format!("{base}/graph/results/{id}/{path}"), Some(body), None).await;
        assert_eq!((r.status, r.reason().0.as_str()), (StatusCode::UNPROCESSABLE_ENTITY, "graph.filter_unsupported"));
        assert_eq!(r.json()["error"]["params"]["filter"], "0", "{}", r.text());
    }
    // A snapshot keeps nothing of that graph and says why; the snapshot itself is made.
    for public in [false, true] {
        let body = json!({ "timeRange": range()["timeRange"], "public": public,
                           "graphViews": { "g1": { "open": [{ "group": "g:Kunde", "max": 3_000 }] } } });
        let r = t.post(&format!("~/dashboards/{hiding}/snapshots"), body, &t.owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
        assert_eq!(r.json()["notices"][0]["notice"]["code"], FILTERS_UNSUPPORTED, "{}", r.text());
        let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
        let answer = stored(&t, &id).await;
        let graph = &answer["results"]["A"]["result"]["graph"];
        assert_eq!(graph["nodes"].as_array().unwrap().len(), 0);
        assert_eq!(graph["frozen"]["summary"]["groups"], json!([]));
        assert!(graph["notices"].as_array().unwrap().iter().any(|n| n["code"] == FILTERS_UNSUPPORTED));
    }

    // Dimming, the lifetime only fades, as on the canvas: it is left aside, the rest applies.
    let dimming = filtered_dashboard(&t, &source, lifetime("dim")).await;
    let token = public_link(&t, &dimming, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    let id = result_id(&r.lines());
    let r = t
        .send(Method::POST, &format!("{base}/graph/results/{id}/open"), Some(json!({ "group": "g:Kunde" })), None)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let end = of_type(&r.lines(), "end")[0].clone();
    assert_eq!(end["fadedNodes"].as_array().unwrap().len(), 2_000, "{end:.200}");
    let body = json!({ "timeRange": range()["timeRange"],
                       "graphViews": { "g1": { "open": [{ "group": "g:Kunde", "max": 3_000 }] } } });
    let r = t.post(&format!("~/dashboards/{dimming}/snapshots"), body, &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    assert!(r.json().get("notices").is_none(), "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn visitors_get_the_edges_between_two_groups_within_the_panels_hide_filter() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = filtered_dashboard(&t, &source, kunde_de(0)).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    let id = result_id(&r.lines());
    let between = json!({ "levels": [{ "by": "label" }], "between": ["g:Kunde", "g:Produkt"], "maxEdges": 1_000,
                          "filters": { "mode": "dim", "filters": [] } });
    let r = t.send(Method::POST, &format!("{base}/graph/results/{id}/open"), Some(between), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    let edges: Vec<Value> =
        of_type(&lines, "edges").iter().flat_map(|l| l["items"].as_array().unwrap().clone()).collect();
    assert!(!edges.is_empty(), "{}", r.text());
    // Every edge's Kunde end is one from DE: the others are hidden, with their edges.
    let index = |id: &Value| id.as_str().unwrap()[1..].parse::<usize>().unwrap();
    for edge in &edges {
        let kunde = [index(&edge["from"]), index(&edge["to"])].into_iter().find(|i| i % 2 == 0).unwrap();
        assert!(kunde.is_multiple_of(6), "{edge}");
    }
    assert!(of_type(&lines, "end")[0]["edgesOf"].as_u64().unwrap() < 50, "{}", r.text());
    t.finish().await;
}

/// The groups of a stream's summary line by id, with their node counts.
fn summary_groups(lines: &[Value]) -> BTreeMap<String, u64> {
    of_type(lines, "summary")[0]["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| (g["id"].as_str().unwrap().to_string(), g["nodes"].as_u64().unwrap()))
        .collect()
}

#[tokio::test]
async fn a_public_stream_sends_the_overview_within_the_panels_stored_filters() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = filtered_dashboard(&t, &source, kunde_de(0)).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    // Read, then served from the held result: both keep to the hide filter.
    for _ in 0..2 {
        let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        let lines = r.lines();
        let groups = summary_groups(&lines);
        assert_eq!((groups["g:Kunde"], groups["g:Produkt"]), (1_000, 3_000), "{groups:?}");
        let end = of_type(&lines, "end")[0];
        assert_eq!((end["nodes"].as_u64(), end["held"].as_bool()), (Some(4_000), Some(true)), "{end}");
        let id = result_id(&lines);
        let status = t.send(Method::GET, &format!("{base}/graph/results/{id}"), None, None).await;
        assert_eq!(status.json()["nodes"], 4_000, "{}", status.text());
    }

    // A label hidden whole is not named, nor are the edge types only its nodes have.
    let produkt = json!({ "mode": "hide", "filters": [{ "id": "p", "target": { "kind": "node" }, "property": "@label",
                          "condition": { "kind": "values", "values": ["Produkt"] } }] });
    let dashboard = filtered_dashboard(&t, &source, produkt).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    let lines = r.lines();
    assert_eq!(summary_groups(&lines).keys().collect::<Vec<_>>(), ["g:Produkt"]);
    let end = of_type(&lines, "end")[0];
    assert_eq!(end["schema"]["labels"], json!(["Produkt"]), "{end}");
    assert_eq!(end["schema"]["edgeTypes"], json!([]), "{end}");
    assert!(!r.text().contains("\"Kunde"), "{}", r.text().chars().take(600).collect::<String>());
    let id = result_id(&lines);
    let status = t.send(Method::GET, &format!("{base}/graph/results/{id}"), None, None).await;
    assert_eq!(status.json()["schema"]["labels"], json!(["Produkt"]), "{}", status.text());

    // A hiding lifetime: no overview, an error line, nothing counted; the status refuses too.
    let dashboard = filtered_dashboard(&t, &source, lifetime("hide")).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    for _ in 0..2 {
        let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        let lines = r.lines();
        assert!(of_type(&lines, "summary").is_empty(), "{}", r.text());
        let error = &of_type(&lines, "error")[0]["error"];
        assert_eq!(
            (error["reason"].as_str(), error["params"]["filter"].as_str()),
            (Some("graph.filter_unsupported"), Some("0"))
        );
        let end = of_type(&lines, "end")[0];
        assert_eq!((end["nodes"].as_u64(), end["edges"].as_u64()), (Some(0), Some(0)), "{end}");
        assert_eq!(end["schema"]["labels"], json!([]), "{end}");
        let id = result_id(&lines);
        let status = t.send(Method::GET, &format!("{base}/graph/results/{id}"), None, None).await;
        assert_eq!(status.reason().0, "graph.filter_unsupported", "{}", status.text());
    }
    t.finish().await;
}

#[tokio::test]
async fn a_snapshot_keeps_components_read_with_the_same_variable_values() {
    let t = T::new().await;
    let source = t.source().await;
    let model = json!({
        "schemaVersion": crate::dashboards::model::SCHEMA_VERSION, "title": "Handel",
        "timeRange": { "from": "now-6h", "to": "now" },
        "variables": [{ "name": "schritt", "type": "custom", "options": ["1m", "5m"] }],
        "panels": [{ "id": "g1", "type": "network", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                     "options": { "clickDetails": false, "caption": "name" },
                     "targets": [{ "refId": "A", "datasourceId": source, "query": { "nodes": 6_000, "edges": 400 } }] }]
    });
    let created = t.post("~/dashboards", json!({ "model": model }), &t.owner).await;
    assert!(created.status.is_success(), "{}", created.text());
    let dashboard = created.json()["id"].as_str().unwrap().to_string();
    // As the canvas reads the panel and the share dialog sends the snapshot: the same values.
    let body = json!({ "timeRange": range()["timeRange"], "cursors": {}, "variables": { "schritt": "5m" } });
    let r = t.post(&format!("~/dashboards/{dashboard}/panels/g1/query/stream"), body, &t.owner).await;
    let result = result_id(&r.lines());
    let levels = json!([{ "by": "component" }]);
    let s = t.post(&format!("~/graph/results/{result}/summary"), json!({ "levels": levels }), &t.owner).await;
    assert_eq!(s.status, StatusCode::OK, "{}", s.text());
    let snapshot = |value: &str| {
        json!({ "timeRange": range()["timeRange"], "variables": { "schritt": value },
                "graphViews": { "g1": { "levels": levels, "result": result } } })
    };
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), snapshot("5m"), &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    assert!(r.json().get("notices").is_none(), "{}", r.text());
    // Another value: read for something else, by label.
    let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), snapshot("1m"), &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    assert_eq!(r.json()["notices"][0]["notice"]["code"], BY_LABEL_GONE, "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn a_public_stream_sends_no_paths_or_suggested_edges_and_full_counts_only_when_nothing_is_hidden() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let query = json!({ "nodes": 6_000, "edges": 50, "extras": true });
    // As members see it: the source's path and suggested edge.
    let own = t.stream(&source, query.clone(), &t.owner).await;
    let lines = own.lines();
    assert_eq!((of_type(&lines, "paths").len(), of_type(&lines, "suggested").len()), (1, 1), "{}", own.text());
    assert_eq!(of_type(&lines, "notice")[0]["code"], "graph.columns_omitted", "{}", own.text());

    // Hidden by the panel: neither goes to visitors (they may run through what is hidden), and
    // the status holds no memory and no notices that grow with or name the hidden part.
    let dashboard = filtered_dashboard_of(&t, &source, kunde_de(0), query.clone()).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    for _ in 0..2 {
        let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        let lines = r.lines();
        assert!(of_type(&lines, "paths").is_empty() && of_type(&lines, "suggested").is_empty(), "{}", r.text());
        assert!(!r.text().contains("AEHNLICH"), "{}", r.text().chars().take(600).collect::<String>());
        // Of the notices only `graph.incomplete` may go; the source's naming one does not.
        assert!(of_type(&lines, "notice").is_empty(), "{}", r.text());
        assert_eq!(of_type(&lines, "end")[0]["nodes"], 4_000);
        let id = result_id(&lines);
        let status = t.send(Method::GET, &format!("{base}/graph/results/{id}"), None, None).await;
        let status = status.json();
        assert_eq!(status["nodes"], 4_000, "{status}");
        assert!(status.get("bytes").is_none(), "{status}");
        assert!(status["notices"].as_array().is_none_or(|n| n.is_empty()), "{status}");
        assert!(!status.to_string().contains("AEHNLICH"), "{status}");
    }

    // Dimmed by the panel: nothing leaves the drawing, so the full counts and the memory go as
    // they are. Paths and suggested edges do not: a network panel draws neither, and visitors
    // get only what the panel shows (D2), whether its filters hide or dim.
    let mut dim = kunde_de(0);
    dim["mode"] = json!("dim");
    let dashboard = filtered_dashboard_of(&t, &source, dim, query).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    for _ in 0..2 {
        let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
        let lines = r.lines();
        assert_eq!(summary_groups(&lines)["g:Kunde"], 3_000, "{}", r.text());
        assert!(of_type(&lines, "paths").is_empty() && of_type(&lines, "suggested").is_empty(), "{}", r.text());
        assert!(!r.text().contains("AEHNLICH"), "{}", r.text().chars().take(600).collect::<String>());
        assert_eq!(of_type(&lines, "end")[0]["nodes"], 6_000);
        let id = result_id(&lines);
        let status = t.send(Method::GET, &format!("{base}/graph/results/{id}"), None, None).await;
        let status = status.json();
        assert_eq!(status["nodes"], 6_000, "{status}");
        // Source notices never reach visitors (`public_response`), dimmed or not.
        assert!(of_type(&lines, "notice").is_empty(), "{}", r.text());
        assert!(status.get("notices").is_none(), "{status}");
        assert!(status["bytes"].as_u64().is_some_and(|b| b > 0), "{status}");
    }
    t.finish().await;
}

#[tokio::test]
async fn a_public_stream_whose_hiding_work_fails_sends_nothing_of_the_result() {
    use crate::routes::graph_results::{Lane, lane_tests::ONE_AT_A_TIME};
    // The visitors' lane is the server's own: no other test fills it meanwhile.
    let _one = ONE_AT_A_TIME.lock().await;
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let hiding = filtered_dashboard(&t, &source, kunde_de(0)).await;
    let mut dim = kunde_de(0);
    dim["mode"] = json!("dim");
    let dimmed = filtered_dashboard(&t, &source, dim).await;
    let mut bases = Vec::new();
    for dashboard in [&hiding, &dimmed] {
        let token = public_link(&t, dashboard, &t.owner).await;
        let base = format!("/api/public/dashboards/{token}");
        // Read once, so the next request is served from the held result.
        let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
        assert!(of_type(&r.lines(), "end")[0]["nodes"].as_u64().is_some(), "{}", r.text());
        bases.push(base);
    }

    // A full visitor lane: the work on the hiding set waits only the public wait and fails.
    drop(t.state.sharing.take_all_public_runs(&t.org, std::time::Duration::from_millis(50)));
    let lane = Lane::Visitors;
    let taken = lane.turns().clone().acquire_many_owned(u32::try_from(lane.size()).unwrap()).await.unwrap();
    let r = t.send(Method::POST, &format!("{}/panels/g1/query/stream", bases[0]), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    assert!(of_type(&lines, "summary").is_empty(), "{}", r.text());
    assert_eq!(of_type(&lines, "error")[0]["error"]["reason"], "sharing.busy", "{}", r.text());
    let end = of_type(&lines, "end")[0];
    assert_eq!((end["nodes"].as_u64(), end["edges"].as_u64()), (Some(0), Some(0)), "{end}");
    assert_eq!((end["schema"]["labels"].clone(), end["schema"]["edgeTypes"].clone()), (json!([]), json!([])), "{end}");
    // A dimming panel hides nothing: its counts may go without an overview.
    let r = t.send(Method::POST, &format!("{}/panels/g1/query/stream", bases[1]), Some(range()), None).await;
    let lines = r.lines();
    assert!(of_type(&lines, "summary").is_empty() && of_type(&lines, "error").is_empty(), "{}", r.text());
    assert_eq!(of_type(&lines, "end")[0]["nodes"], 6_000, "{}", r.text());

    // A first, reading request while the lane is full: the read goes on, the overview fails closed.
    let token = public_link(&t, &hiding, &t.owner).await;
    let fresh = format!("/api/public/dashboards/{token}/panels/g1/query/stream");
    let other = json!({ "timeRange": { "from": NOW - 7_200_000, "to": NOW - 60_000 } });
    let r = t.send(Method::POST, &fresh, Some(other), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    assert!(of_type(&lines, "start")[0].get("limits").is_some(), "a read, not a replay: {}", r.text());
    assert!(of_type(&lines, "summary").is_empty() && of_type(&lines, "notice").is_empty(), "{}", r.text());
    assert_eq!(of_type(&lines, "error")[0]["error"]["reason"], "sharing.busy", "{}", r.text());
    let end = of_type(&lines, "end")[0];
    assert_eq!((end["nodes"].as_u64(), end["edges"].as_u64()), (Some(0), Some(0)), "{end}");
    assert_eq!(end["schema"]["labels"], json!([]), "{end}");
    drop(taken);

    // The lane free again: the overview within the hiding set.
    let r = t.send(Method::POST, &format!("{}/panels/g1/query/stream", bases[0]), Some(range()), None).await;
    let lines = r.lines();
    assert_eq!(summary_groups(&lines)["g:Kunde"], 1_000, "{}", r.text());
    assert_eq!(of_type(&lines, "end")[0]["nodes"], 4_000);
    t.finish().await;
}

/// A network panel over a small graph (sent whole, not held) with the stored filters `filters`:
/// A reads 60 Kunde and Produkt nodes with edges between them, B 10 nodes of the label `Geheim`.
async fn small_filtered_dashboard(t: &T, source: &str, filters: Value) -> String {
    dashboard_of(
        t,
        json!({ "id": "g1", "type": "network", "title": "Wer kauft was", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "options": { "clickDetails": false, "caption": "name", "filters": filters },
                "targets": [
                    { "refId": "A", "datasourceId": source, "query": { "nodes": 60, "edges": 120 } },
                    { "refId": "B", "datasourceId": source,
                      "query": { "nodes": 10, "edges": 0, "label": "Geheim", "prefix": "g" } }
                ] }),
    )
    .await
}

/// Hides the label `Geheim` as a whole and every node from CH.
fn without_geheim_and_ch(mode: &str) -> Value {
    json!({ "mode": mode, "filters": [
        { "id": "l", "target": { "kind": "node" }, "property": "@label",
          "condition": { "kind": "values", "values": ["Kunde", "Produkt"] } },
        { "id": "land", "target": { "kind": "node" }, "property": "land",
          "keepMissing": false, "condition": { "kind": "values", "values": ["DE", "AT"] } }
    ] })
}

/// The edges of A between nodes that are not from CH (`n{i}` is from CH for `i % 3 == 2`; edge
/// `j` runs from `n{j % 60}` to `n{(7j + 1) % 60}`, as the test source reads them).
fn edges_outside_ch() -> usize {
    (0..120usize).filter(|j| (j % 60) % 3 != 2 && ((7 * j + 1) % 60) % 3 != 2).count()
}

/// The ids of the nodes of `graph`, and the id and ends of its edges.
fn ids_of(graph: &Value) -> (Vec<String>, Vec<(String, String, String)>) {
    let nodes = graph["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap().to_string()).collect();
    let edges = graph["edges"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            let text = |k: &str| e[k].as_str().unwrap().to_string();
            (text("id"), text("from"), text("to"))
        })
        .collect();
    (nodes, edges)
}

/// What a whole graph keeps of the panel's hiding filters: no node from CH and none of
/// `Geheim`, no edge with an end left out, and nothing that names what is hidden.
fn assert_within_hiding(nodes: &[String], edges: &[(String, String, String)], text: &str) {
    let from_ch = |id: &str| id.starts_with('n') && id[1..].parse::<usize>().unwrap() % 3 == 2;
    assert_eq!(nodes.len(), 40, "{text:.800}");
    assert!(nodes.iter().all(|id| !from_ch(id) && !id.starts_with('g')), "{nodes:?}");
    assert_eq!(edges.len(), edges_outside_ch(), "{text:.800}");
    assert!(edges.iter().all(|(_, from, to)| nodes.contains(from) && nodes.contains(to)), "{edges:?}");
    assert!(!text.contains("Geheim"), "the hidden label is not named: {text:.800}");
    assert!(!text.contains("\"CH\""), "no value of a hidden node: {text:.800}");
}

#[tokio::test]
async fn visitors_of_a_small_graph_get_only_what_the_panels_hiding_filters_leave() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = small_filtered_dashboard(&t, &source, without_geheim_and_ch("hide")).await;
    let token = public_link(&t, &dashboard, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");

    // The stream sends the small graph whole: only what the filters leave, counted as sent.
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    let items = |kind: &str, ref_id: &str| -> Vec<Value> {
        of_type(&lines, kind)
            .iter()
            .filter(|l| l["refId"] == ref_id)
            .flat_map(|l| l["items"].as_array().unwrap().clone())
            .collect()
    };
    let graph = json!({ "nodes": items("nodes", "A"), "edges": items("edges", "A") });
    let (nodes, edges) = ids_of(&graph);
    assert_within_hiding(&nodes, &edges, &r.text());
    assert!(items("nodes", "B").is_empty(), "{:.800}", r.text());
    let end = |ref_id: &str| of_type(&lines, "end").into_iter().find(|l| l["refId"] == ref_id).unwrap().clone();
    let (a, b) = (end("A"), end("B"));
    assert_eq!(a["held"], false, "{a}");
    assert_eq!((a["nodes"].as_u64(), a["edges"].as_u64()), (Some(40), Some(edges.len() as u64)), "{a}");
    assert_eq!(a["schema"]["labels"], json!(["Kunde", "Produkt"]), "{a}");
    assert_eq!((b["nodes"].as_u64(), b["schema"]["labels"].clone()), (Some(0), json!([])), "{b}");

    // The panel's answer without a stream holds the same.
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query"), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let (nodes, edges) = ids_of(&r.json()["results"]["A"]["result"]["graph"]);
    assert_within_hiding(&nodes, &edges, &r.text());
    assert_eq!(r.json()["results"]["B"]["result"]["graph"]["nodes"], json!([]), "{}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn a_snapshot_of_a_small_graph_freezes_only_what_the_panels_hiding_filters_leave() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let dashboard = small_filtered_dashboard(&t, &source, without_geheim_and_ch("hide")).await;
    for public in [false, true] {
        let body = json!({ "timeRange": range()["timeRange"], "public": public });
        let r = t.post(&format!("~/dashboards/{dashboard}/snapshots"), body, &t.owner).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
        let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
        let answer = stored(&t, &id).await;
        let (nodes, edges) = ids_of(&answer["results"]["A"]["result"]["graph"]);
        assert_within_hiding(&nodes, &edges, &answer.to_string());
        if public {
            let token = r.json()["token"].as_str().unwrap().to_string();
            let page = t.send(Method::GET, &format!("/api/public/snapshots/{token}"), None, None).await;
            assert_eq!(page.status, StatusCode::OK, "{}", page.text());
            let (nodes, edges) = ids_of(&page.json()["results"]["g1"]["results"]["A"]["result"]["graph"]);
            assert_within_hiding(&nodes, &edges, &page.text());
        }
    }
    t.finish().await;
}

#[tokio::test]
async fn dimming_filters_leave_a_small_graph_whole_and_members_get_it_whole() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    // Dimming hides nothing: visitors get every node, as before.
    let dimmed = small_filtered_dashboard(&t, &source, without_geheim_and_ch("dim")).await;
    let token = public_link(&t, &dimmed, &t.owner).await;
    let r = t.send(Method::POST, &format!("/api/public/dashboards/{token}/panels/g1/query"), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let results = &r.json()["results"];
    assert_eq!(results["A"]["result"]["graph"]["nodes"].as_array().unwrap().len(), 60, "{}", r.text());
    assert_eq!(results["A"]["result"]["graph"]["edges"].as_array().unwrap().len(), 120, "{}", r.text());
    assert_eq!(results["B"]["result"]["graph"]["nodes"].as_array().unwrap().len(), 10, "{}", r.text());

    // Members get the panel's graph whole with a hiding set too: their canvas filters it.
    let hiding = small_filtered_dashboard(&t, &source, without_geheim_and_ch("hide")).await;
    let body = json!({ "timeRange": range()["timeRange"], "cursors": {} });
    let r = t.post(&format!("~/dashboards/{hiding}/panels/g1/query/stream"), body, &t.owner).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    assert_eq!(streamed_nodes(&lines, "A"), 60, "{:.600}", r.text());
    assert_eq!(streamed_nodes(&lines, "B"), 10, "{:.600}", r.text());
    t.finish().await;
}

#[tokio::test]
async fn a_small_graph_whose_panel_hides_by_a_lifetime_goes_to_no_visitor() {
    let t = T::new().await;
    let source = t.source().await;
    t.setting("server", "sharing.public_enabled", json!(true)).await;
    let small = json!({ "nodes": 60, "edges": 120 });
    let hiding = filtered_dashboard_of(&t, &source, lifetime("hide"), small.clone()).await;
    let token = public_link(&t, &hiding, &t.owner).await;
    let base = format!("/api/public/dashboards/{token}");
    // The server does not take the lifetime, and leaving it out would show what the panel hides.
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query/stream"), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let lines = r.lines();
    assert!(of_type(&lines, "nodes").is_empty() && of_type(&lines, "edges").is_empty(), "{}", r.text());
    let error = &of_type(&lines, "error")[0]["error"];
    assert_eq!(error["code"], "validation", "{error}");
    assert_eq!(
        (error["reason"].as_str(), error["params"]["filter"].as_str()),
        (Some("graph.filter_unsupported"), Some("0"))
    );
    let r = t.send(Method::POST, &format!("{base}/panels/g1/query"), Some(range()), None).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let error = &r.json()["results"]["A"]["error"];
    assert_eq!(
        (error["reason"].as_str(), error["params"]["filter"].as_str()),
        (Some("graph.filter_unsupported"), Some("0"))
    );
    // A snapshot keeps nothing of that graph either.
    let body = json!({ "timeRange": range()["timeRange"], "public": true });
    let r = t.post(&format!("~/dashboards/{hiding}/snapshots"), body, &t.owner).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    let id = r.json()["snapshot"]["id"].as_str().unwrap().to_string();
    let answer = stored(&t, &id).await;
    assert!(answer["results"]["A"].get("result").is_none(), "{answer}");
    assert_eq!(answer["results"]["A"]["error"]["reason"], "graph.filter_unsupported", "{answer}");

    // Dimming, the lifetime only fades: visitors get the graph whole.
    let dimming = filtered_dashboard_of(&t, &source, lifetime("dim"), small).await;
    let token = public_link(&t, &dimming, &t.owner).await;
    let r = t.send(Method::POST, &format!("/api/public/dashboards/{token}/panels/g1/query"), Some(range()), None).await;
    assert_eq!(r.json()["results"]["A"]["result"]["graph"]["nodes"].as_array().unwrap().len(), 60, "{}", r.text());
    t.finish().await;
}
