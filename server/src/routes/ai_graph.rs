//! "Erklären" on the graph canvas (docs/api/ai.md, "Explain part of a graph"; board Graph088,
//! frames 14, 15, 20 to 22 and 25): a selection, a path or a community of a graph result of
//! Explore. The query runs again here, as the caller and with its graph steps, so the explanation
//! rests on what the caller may see and never on graph data a client sends; the request only
//! names the ids. Needs `datasources:query` on the source, the source's opt-in, the first-use
//! notice of the graph functions, and passes the limits and the audit of `ai::service`. What goes
//! to the model is built by `ai::graph` from the result and the source's rules.
//!
//! The answer streams as the other plain calls do (`ai_calls::respond`): `meta` first, with the
//! figures Kalzit computed and what was sent, then `text`, then `done` with the tokens.

use std::collections::{BTreeMap, BTreeSet};

use axum::Extension;
use axum::extract::State;
use axum::http::{Method, StatusCode};
use axum::response::Response;
use serde::Deserialize;
use serde_json::{Value, json};

use super::ai_calls::{Finish, caller, check_query, closed, provider_meta, queryable, respond};
use super::table::{RouteDef, route};
use crate::ai::graph::{self, Consent, Refusal, Target};
use crate::ai::prompts::{self, Language, Prompt};
use crate::ai::{redact, service, store};
use crate::analysis::Step;
use crate::app::AppState;
use crate::authz::{Access, OrgCtx};
use crate::datasources::{check_interval, check_items, check_range, run_queries_with};
use crate::error::{ApiError, ApiResult};
use crate::extract::JsonBody;
use crate::net::RequestInfo;
use crate::shapes::{QueryItem, QueryOutcome, QueryResult, TimeRange};

pub fn routes() -> Vec<RouteDef> {
    // `datasources:query` on the source (role or grant), checked in the handler.
    vec![route(Method::POST, "/orgs/{orgId}/ai/explain-graph", Access::OrgMember, explain_graph).long_running()]
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExplainGraphBody {
    /// The query of Explore with its graph steps, as the canvas drew its result.
    query: QueryItem,
    time_range: TimeRange,
    #[serde(default)]
    interval_ms: Option<u64>,
    #[serde(default)]
    max_data_points: Option<u32>,
    #[serde(default)]
    variables: BTreeMap<String, Value>,
    target: Target,
    #[serde(default)]
    language: Language,
    /// "Trotzdem erklären": more nodes than may go, the first ones with counts for the rest.
    #[serde(default)]
    accept_cut: bool,
    /// "Nur mit Kennzahlen erklären": every property of the target is excluded.
    #[serde(default)]
    figures_only: bool,
}

fn prompt_of(target: &Target) -> &'static Prompt {
    match target {
        Target::Selection { .. } => &prompts::EXPLAIN_SELECTION,
        Target::Path { .. } => &prompts::EXPLAIN_PATH,
        Target::Community { .. } => &prompts::EXPLAIN_COMMUNITY,
    }
}

/// The query's steps that keep the graph, with their place in the query's own list; the others
/// are left out of the run (a selection cannot be found in a table).
fn graph_steps(item: &QueryItem) -> ApiResult<(Vec<Value>, Vec<(usize, Step)>)> {
    let parsed = crate::datasources::query_steps(item).map_err(|e| {
        ApiError::validation(format!("query.{e}")).with_field("query").because("query.steps").param("detail", e)
    })?;
    let mut raw = Vec::new();
    let mut kept = Vec::new();
    for (index, (value, step)) in item.steps.iter().zip(parsed).enumerate() {
        if graph::keeps_graph(&step.kind) {
            raw.push(value.clone());
            kept.push((index, step));
        }
    }
    Ok((raw, kept))
}

fn refusal(r: Refusal) -> ApiError {
    match r {
        // Answered before by `closed`; kept for a source closed while the query ran.
        Refusal::Closed => ApiError::new(StatusCode::CONFLICT, "ai_unavailable", "this data source is not open to AI")
            .because("ai.datasource_not_readable"),
        Refusal::NotInResult => ApiError::validation("none of the nodes and edges named is in the result as it runs now")
            .with_field("target")
        .because("ai.graph_not_in_result"),
        Refusal::TooLarge { sent, total } => ApiError::new(
            StatusCode::CONFLICT,
            "ai_unavailable",
            format!("{total} nodes are more than the {sent} an explanation sends; send the first {sent} with acceptCut"),
        )
        .because("ai.graph_selection_too_large")
        .param("sent", sent)
        .param("total", total),
        Refusal::AllExcluded => ApiError::new(
            StatusCode::CONFLICT,
            "ai_unavailable",
            "every property of these nodes is excluded from AI; explain with the figures only with figuresOnly",
        )
        .because("ai.graph_all_excluded"),
    }
}

async fn explain_graph(
    State(state): State<AppState>,
    Extension(ctx): Extension<OrgCtx>,
    Extension(info): Extension<RequestInfo>,
    JsonBody(body): JsonBody<ExplainGraphBody>,
) -> ApiResult<Response> {
    check_range(body.time_range)?;
    check_interval(body.interval_ms)?;
    super::query::check_variables(&body.variables)?;
    check_query(&body.query.query)?;
    body.target.check().map_err(|e| {
        ApiError::validation(format!("target: {e}")).with_field("target").because("ai.graph_target_invalid")
    })?;
    let (raw_steps, steps) = graph_steps(&body.query)?;
    let mut item = body.query;
    item.steps = raw_steps;
    // Only the query and its steps: no cursor or page of an earlier answer.
    item.cursor = None;
    let items = vec![item];
    check_items(&items)?;
    let ds = queryable(&state, &ctx, &items[0].datasource_id).await?;
    let policy = redact::policy(&state, &ds.id).await?;
    if !policy.readable {
        return Err(closed(&state, &ctx, &ds).await);
    }
    if let Some(field) = crate::ai::tools::filters_name_excluded(&policy, &items[0].filters) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "ai_unavailable",
            format!("a filter of this query names {field}, a field excluded from AI"),
        )
        .because("ai.query_names_excluded_field")
        .param("field", field));
    }
    let prompt = prompt_of(&body.target);
    let mut caller = caller(&ctx, &info, prompt);
    let row = service::precheck(&state, &caller).await?;
    // The graph functions' own notice, over the provider's first-use notice (frame 21).
    if store::graph_notice_scope(&state.db, &ctx.user.id, &row.id).await? < graph::NOTICE_SCOPE {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "ai_unavailable",
            "the notice of the AI functions on the graph was not acknowledged for this scope yet",
        )
        .because("ai.notice_required")
        .param("graphScope", graph::NOTICE_SCOPE));
    }

    let query_text = prompts::query_text(&items[0].query);
    let ref_id = items[0].ref_id.clone();
    let mut response = run_queries_with(
        &state,
        &ctx,
        items,
        body.time_range,
        body.interval_ms,
        body.max_data_points,
        &body.variables,
        None,
    )
    .await;
    let graph = match response.results.remove(&ref_id) {
        Some(QueryOutcome::Ok { result: QueryResult::Graph { graph }, .. }) => graph,
        Some(QueryOutcome::Ok { .. }) => {
            return Err(ApiError::validation("the query does not answer with a graph")
                .with_field("query")
                .because("ai.graph_not_a_graph"));
        }
        Some(QueryOutcome::Err { error }) => return Err(super::query::api_error(error)),
        None => return Err(ApiError::internal("ai", format!("no outcome for {ref_id}"))),
    };

    let with_places: Vec<(usize, &Step)> = steps.iter().map(|(i, s)| (*i, s)).collect();
    let values = graph::step_values(&with_places);
    let max_nodes = policy.max_rows.min(graph::MAX_NODES);
    let consent = Consent { accept_cut: body.accept_cut, figures_only: body.figures_only };
    let payload =
        graph::build(&graph, &body.target, &policy, &values, &query_text, max_nodes, consent).map_err(refusal)?;

    let message = prompts::explain_graph_message(&ds.kind, &payload.query_text, &payload.schema, &payload.data);
    let request = prompt.request(body.language, message);
    caller.scope = Some(json!({
        "target": body.target.kind(),
        "nodes": payload.sent.nodes.sent,
        "edges": payload.sent.edges.sent,
    }));
    let labels: BTreeSet<&str> = graph.nodes.iter().flat_map(|n| n.labels.iter().map(String::as_str)).collect();
    let meta = json!({
        "provider": provider_meta(&row),
        "schema": true,
        "target": body.target.kind(),
        "figures": payload.figures,
        "sent": payload.sent,
        "result": { "nodes": graph.nodes.len(), "edges": graph.edges.len(), "labels": labels.len() },
    });
    respond(&state, &caller, &request, meta, Finish::Text).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_that_lose_the_graph_are_left_out_of_the_run() {
        let item: QueryItem = serde_json::from_value(json!({
            "refId": "A",
            "datasourceId": "ds",
            "query": { "cypher": "MATCH (n) RETURN n" },
            "steps": [
                { "id": "s1", "type": "centrality", "frame": "A", "measure": "pageRank" },
                { "id": "s2", "type": "countLabels", "frame": "A" },
                { "id": "s3", "type": "communities", "frame": "A", "algorithm": "louvain" }
            ]
        }))
        .unwrap();
        let (raw, kept) = graph_steps(&item).unwrap();
        assert_eq!(raw.len(), 2);
        assert_eq!(kept.iter().map(|(i, _)| *i).collect::<Vec<_>>(), vec![0, 2], "places stay as in the query");
        let values = graph::step_values(&kept.iter().map(|(i, s)| (*i, s)).collect::<Vec<_>>());
        assert_eq!(values[1].step, 3);
    }

    #[test]
    fn refusals_carry_their_reason() {
        let e = refusal(Refusal::TooLarge { sent: 50, total: 214 });
        assert_eq!(e.reason.as_ref().unwrap().code, "ai.graph_selection_too_large");
        assert_eq!(refusal(Refusal::AllExcluded).reason.unwrap().code, "ai.graph_all_excluded");
        assert_eq!(refusal(Refusal::NotInResult).reason.unwrap().code, "ai.graph_not_in_result");
    }
}
