//! Dashboards: the model and the checks a save goes through. The routes live in
//! `routes/dashboards.rs`.

pub mod graph_filters;
pub mod graph_timebar;
pub mod library;
pub mod model;
pub mod panel_options;
pub mod panel_style;
pub mod pattern_syntax;
pub mod variables;

use std::collections::BTreeSet;

use sqlx::AnyPool;

use crate::authz::{self, OrgCtx, Permission};
use crate::error::{ApiError, ApiResult};
use model::DashboardModel;

/// Stored queries run with the rights of whoever views the dashboard, so whoever saves one must be
/// allowed to query every data source its new or changed queries use; otherwise an editor could
/// reach a data source through a panel they could not query directly. The right is checked when
/// a query is saved, not when it runs.
///
/// Queries already in `previous` (the stored version) with the same data source and text are not
/// checked again, as long as no variable changed in what affects queries (`variables_for_queries`), so someone may rename or rearrange a dashboard whose queries they could not
/// write themselves. The queries of linked library panels count as the dashboard's own: they run
/// with the dashboard's variables, so linking one, or changing a variable it reads, is a change
/// to those queries. Each newly used id must name a data source of this organization (one in the
/// trash counts, it can come back): `422 validation` otherwise. A source the caller may not query
/// (or not see) is `403 forbidden`, naming it.
/// What of a variable affects the stored queries: name, type, fixed value or options, query,
/// source, the custom value for "All", whether typed values are allowed, and a data source
/// variable's kind or a switch's two values.
type QueryRelevant<'a> = (
    &'a str,
    model::VariableType,
    Option<&'a serde_json::Value>,
    Option<&'a serde_json::Value>,
    Option<&'a str>,
    Option<&'a str>,
    bool,
    [Option<&'a str>; 3],
);

/// What of the variables affects the stored queries: names, types, a constant's value, a custom
/// variable's options, a query variable's source and query, the custom value for "All" (a value
/// the server lets through as checked) and `allowCustom` (which lets free values through).
/// Labels and the current selection of other variables do not.
fn variables_for_queries(model: &DashboardModel) -> Vec<QueryRelevant<'_>> {
    use model::VariableType::{Constant, Custom, Datasource};
    model
        .variables
        .iter()
        .map(|v| {
            let fixed = match v.kind {
                // A data source variable's default is the source its targets run on unpicked.
                Constant | Datasource => v.current.as_ref(),
                Custom => v.options.as_ref(),
                _ => None,
            };
            let all = v.all_value.as_deref().filter(|_| v.include_all);
            let own = [v.datasource_kind.as_deref(), v.on_value.as_deref(), v.off_value.as_deref()];
            (v.name.as_str(), v.kind, fixed, v.query.as_ref(), v.datasource_id.as_deref(), all, v.allow_custom, own)
        })
        .collect()
}

/// Every stored query of the dashboard as (data source, query text), with those of the library
/// panels and saved analyses it links. A library panel that does not exist (any more) has none here; the reference
/// check reports it.
async fn queries_with_library(
    db: &AnyPool,
    org_id: &str,
    model: &DashboardModel,
) -> ApiResult<BTreeSet<(String, String)>> {
    let mut queries: BTreeSet<(String, String)> =
        model.stored_queries().into_iter().map(|(id, query)| (id.to_string(), query)).collect();
    for id in model.library_panel_ids() {
        let Some(row) = library::fetch(db, org_id, id).await? else { continue };
        // A stored library panel this server cannot read runs no query (its panel answers an
        // error), so it adds none here and does not block saving the dashboards that show it.
        let panel = library::stored_content(&row.model).and_then(|content| {
            model::library_panel_as_panel(&content).map_err(|e| ApiError::internal("library panels", e))
        });
        match panel {
            Ok(library) => {
                // Keyed by every dashboard panel that shows it, like the dashboard's own targets.
                for shown_in in model.panels.iter().filter(|p| p.library_panel_id.as_deref() == Some(id)) {
                    queries.extend(
                        library.targets.iter().map(|t| (t.datasource_id.clone(), library.target_key(&shown_in.id, t))),
                    );
                }
            }
            Err(e) => tracing::warn!("library panel {id} cannot be read, its queries are left out: {}", e.message),
        }
    }
    // Linked saved analyses run with the dashboard's variables too.
    queries.extend(crate::saved_analyses::linked_queries(db, org_id, &model.analysis_ids()).await?);
    Ok(queries)
}

pub async fn check_dashboard_sources(
    db: &AnyPool,
    ctx: &OrgCtx,
    model: &DashboardModel,
    previous: Option<&DashboardModel>,
) -> ApiResult<()> {
    // Variables shape what every stored query reads (a constant's value, a custom variable's
    // options, a variable's type), so any change to them makes every query count as changed.
    let unchanged = match previous {
        Some(p) if variables_for_queries(p) == variables_for_queries(model) => {
            queries_with_library(db, &ctx.org_id, p).await?
        }
        _ => BTreeSet::new(),
    };
    let changed: BTreeSet<String> = queries_with_library(db, &ctx.org_id, model)
        .await?
        .into_iter()
        .filter(|q| !unchanged.contains(q))
        .map(|(id, _)| id)
        .collect();
    if changed.is_empty() {
        return Ok(());
    }
    // Which ids exist and what the caller may do on them, read once for all of them.
    let existing = existing_datasources(db, &ctx.org_id, &changed).await?;
    let access = authz::DatasourceAccess::load(db, ctx).await?;
    for id in changed.iter().map(String::as_str) {
        if !existing.contains(id) {
            return Err(ApiError::validation(format!("data source {id} does not exist")).with_field("model"));
        }
        if !access.allows(Permission::DatasourcesQuery, id) {
            return Err(ApiError::forbidden(format!("you may not query data source {id}")));
        }
    }
    Ok(())
}

/// The ids among `ids` that name a data source of the organization (trashed ones count, as in
/// `authz::resource_exists`).
async fn existing_datasources(db: &AnyPool, org_id: &str, ids: &BTreeSet<String>) -> ApiResult<BTreeSet<String>> {
    let mut found = BTreeSet::new();
    // In chunks, so a dashboard with very many sources stays within every database's limit on
    // parameters.
    let ids: Vec<&String> = ids.iter().collect();
    for chunk in ids.chunks(500) {
        let marks: Vec<String> = (0..chunk.len()).map(|i| format!("${}", i + 2)).collect();
        let sql = format!("SELECT id FROM datasources WHERE org_id = $1 AND id IN ({})", marks.join(", "));
        let mut query = sqlx::query_as::<_, (String,)>(sqlx::AssertSqlSafe(sql)).bind(org_id);
        for id in chunk {
            query = query.bind(id.as_str());
        }
        found.extend(query.fetch_all(db).await?.into_iter().map(|(id,)| id));
    }
    Ok(found)
}

/// What a panel slot shows when it links content: a library panel's or a saved analysis's
/// queries, steps and options (`None`: the slot's own). Reading the dashboard authorizes them, as
/// for its own stored queries; the caller checked that. A link to something gone is `not_found`.
pub async fn linked_content(db: &AnyPool, org_id: &str, panel: &model::Panel) -> ApiResult<Option<model::Panel>> {
    if let Some(id) = &panel.library_panel_id {
        let row = library::fetch(db, org_id, id).await?.ok_or_else(ApiError::not_found)?;
        let content = library::stored_content(&row.model)?;
        let linked = model::library_panel_as_panel(&content).map_err(|e| ApiError::internal("library panels", e))?;
        return Ok(Some(linked));
    }
    if panel.analysis_id.is_some() {
        return Ok(Some(crate::saved_analyses::linked_panel(db, org_id, panel).await?));
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::SessionUser;
    use serde_json::json;

    fn ctx(permissions: &[Permission]) -> OrgCtx {
        OrgCtx {
            user: SessionUser { id: "u".into(), email: "u@example.de".into(), name: "U".into(), is_server_admin: 0 },
            org_id: "o".into(),
            role: "custom".into(),
            permissions: permissions.iter().copied().collect(),
            at_ms: 0,
            via: crate::authz::AccessVia::Member,
            member: true,
        }
    }

    #[tokio::test]
    async fn saving_needs_query_rights_on_every_source() {
        // One connection, so every query sees the same in-memory database with the migrations.
        let db = crate::db::connect("sqlite::memory:", 1).await.unwrap();
        let model = model::parse(json!({
            "schemaVersion": 1, "title": "T", "timeRange": { "from": "now-1h", "to": "now" },
            "variables": [ { "name": "v", "type": "query", "datasourceId": "ds-var" } ]
        }))
        .unwrap();
        // Annotation queries are stored queries like any other: changing one needs the right.
        let mut annotated = model.clone();
        annotated.annotations.push(model::AnnotationQuery {
            id: "a".into(),
            name: "A".into(),
            datasource_id: "ds-ann".into(),
            query: json!({ "sql": "SELECT 1" }),
            enabled: true,
            color: None,
        });
        let e = check_dashboard_sources(&db, &ctx(&[Permission::DatasourcesQuery]), &annotated, Some(&annotated))
            .await
            .map(|_| ());
        assert!(e.is_ok(), "an unchanged annotation query is not checked again");
        // An id that names no data source of the organization is refused, whatever the rights.
        let e = check_dashboard_sources(&db, &ctx(&[Permission::DatasourcesQuery]), &model, None).await.unwrap_err();
        assert_eq!((e.code, e.field), ("validation", Some("model")));
        sqlx::query("INSERT INTO orgs (id, name, created_at) VALUES ('o', 'O', 0)").execute(&db).await.unwrap();
        sqlx::query(
            "INSERT INTO datasources (id, org_id, name, kind, settings, created_at, updated_at)              VALUES ('ds-var', 'o', 'V', 'sqlite', '{}', 0, 0)",
        )
        .execute(&db)
        .await
        .unwrap();
        assert!(check_dashboard_sources(&db, &ctx(&[Permission::DatasourcesQuery]), &model, None).await.is_ok());
        // Sees data sources but may not query them: refused, naming the variable's source.
        let e = check_dashboard_sources(&db, &ctx(&[Permission::DatasourcesRead]), &model, None).await.unwrap_err();
        assert_eq!(e.code, "forbidden");
        assert!(e.message.contains("ds-var"), "{}", e.message);
        // Does not see the data source at all: refused as not allowed, naming it.
        let e = check_dashboard_sources(&db, &ctx(&[Permission::DashboardsWrite]), &model, None).await.unwrap_err();
        assert_eq!(e.code, "forbidden");
        assert!(e.message.contains("ds-var"), "{}", e.message);
        // An unchanged stored query needs no right on its source.
        assert!(check_dashboard_sources(&db, &ctx(&[Permission::DashboardsWrite]), &model, Some(&model)).await.is_ok());
        // A new annotation query is checked like a panel's.
        let e = check_dashboard_sources(&db, &ctx(&[Permission::DatasourcesQuery]), &annotated, Some(&model))
            .await
            .unwrap_err();
        assert!(e.message.contains("ds-ann"), "{}", e.message);
    }

    /// Graph steps run with their stored query in its data source: adding or changing one needs
    /// the right to query that source, as changing the query does; table steps do not.
    #[tokio::test]
    async fn graph_steps_count_as_part_of_their_query() {
        let db = crate::db::connect("sqlite::memory:", 1).await.unwrap();
        sqlx::query("INSERT INTO orgs (id, name, created_at) VALUES ('o', 'O', 0)").execute(&db).await.unwrap();
        sqlx::query(
            "INSERT INTO datasources (id, org_id, name, kind, settings, created_at, updated_at) \
             VALUES ('ds-graph', 'o', 'G', 'neo4j', '{}', 0, 0)",
        )
        .execute(&db)
        .await
        .unwrap();
        let with = |steps: serde_json::Value| {
            model::parse(json!({
                "schemaVersion": 2, "title": "T", "timeRange": { "from": "now-1h", "to": "now" },
                "panels": [{ "id": "p", "type": "table", "title": "", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                             "targets": [{ "refId": "A", "datasourceId": "ds-graph",
                                           "query": { "cypher": "MATCH (k)-[r]->(p) RETURN k, r, p" } }],
                             "transformations": steps }]
            }))
            .unwrap()
        };
        let stored = with(json!([]));
        let editor = ctx(&[Permission::DashboardsWrite]);
        for step in [
            json!({ "id": "t", "type": "topDegree", "frame": "A", "n": 5 }),
            json!({ "id": "s", "type": "sharedNeighbours", "frame": "A", "label": "Kunde", "via": "Produkt",
                    "min": 1, "limit": 10 }),
        ] {
            let e = check_dashboard_sources(&db, &editor, &with(json!([step])), Some(&stored)).await.unwrap_err();
            assert_eq!(e.code, "forbidden", "{step}");
            assert!(e.message.contains("ds-graph"), "{}", e.message);
            // Changing a stored graph step is a change too; leaving it as it is is not.
            let mut changed = step.clone();
            changed["id"] = json!("other");
            assert!(
                check_dashboard_sources(&db, &editor, &with(json!([changed])), Some(&with(json!([step]))))
                    .await
                    .is_err()
            );
            assert!(
                check_dashboard_sources(&db, &editor, &with(json!([step])), Some(&with(json!([step])))).await.is_ok()
            );
            assert!(
                check_dashboard_sources(
                    &db,
                    &ctx(&[Permission::DatasourcesQuery]),
                    &with(json!([step])),
                    Some(&stored)
                )
                .await
                .is_ok()
            );
        }
        // A step that reads the table the query answers runs in the browser and on the server only.
        let table = json!([{ "id": "c", "type": "calculate", "frame": "A", "name": "x", "expression": "1" }]);
        assert!(check_dashboard_sources(&db, &editor, &with(table), Some(&stored)).await.is_ok());
    }
}
