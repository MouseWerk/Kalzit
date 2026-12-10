//! Large graph results on public links and in snapshots (board Graph087, frame 16; decisions
//! D18 and D19), through the real router with the graph kind of `graph_tests`.

use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use super::{NOW, T, of_type, result_id};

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
