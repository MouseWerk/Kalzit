//! The filters of a graph panel's view (board Graph084, frames 8 to 10): a number range, a list
//! of text values or a time range on one property of the nodes of a label or the edges of a type,
//! and whether what does not match is dimmed or hidden. They run in the browser on the loaded
//! result and never reach a data source; the server keeps them, bounded, in three places: the
//! panel's options (`options.filters`, saved with the dashboard for everyone), a viewer's own view
//! state of the panel (`panel_state`), and the visualization of a saved analysis.
//!
//! The UI keeps the same shape (`ui/src/panels/graph/filters/model.ts`). How many filters a view
//! takes and how many values one list holds are admin settings (`graph.max_filters`,
//! `graph.max_filter_values`); an organization may only lower them (`Limits::load`).

use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::error::ApiResult;

/// The admin's limit of filters per view, and the organization's own lower one.
pub const SETTING_MAX_FILTERS: &str = "graph.max_filters";
/// The admin's limit of values in one value list, and the organization's own lower one.
pub const SETTING_MAX_VALUES: &str = "graph.max_filter_values";
/// The defaults of both settings (decision 18 of the board).
pub const DEFAULT_MAX_FILTERS: usize = 20;
pub const DEFAULT_MAX_VALUES: usize = 200;
/// The largest values the settings take; also what every stored set is checked against, so a
/// limit lowered later never makes a stored panel unreadable.
pub const MAX_FILTERS_CEILING: usize = 100;
pub const MAX_VALUES_CEILING: usize = 10_000;
/// A filter's own id (the UI makes short random ones).
const MAX_ID_CHARS: usize = 64;
/// A property key, a label, an edge type and one value of a list.
pub const MAX_TEXT_CHARS: usize = 200;

/// Dim (the default) keeps everything in place and pale; hide takes it out of the drawing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FilterMode {
    #[default]
    Dim,
    Hide,
}

/// The filters of one view, combined with "and"; empty filters with a mode are a choice too (a
/// viewer who removed the panel's filters).
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GraphFilters {
    #[serde(default)]
    pub mode: FilterMode,
    #[serde(default)]
    pub filters: Vec<GraphFilter>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GraphFilter {
    pub id: String,
    pub target: FilterTarget,
    /// A property key, or `@label`, `@type` and `@degree` for the label, the edge type and the
    /// degree of a node.
    pub property: String,
    /// Whether elements of the target without the property stay (decision 2: they do).
    #[serde(default = "yes")]
    pub keep_missing: bool,
    pub condition: FilterCondition,
}

fn yes() -> bool {
    true
}

/// The nodes of one label or the edges of one type a filter is about; none names all of them.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum FilterTarget {
    Node {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    Edge {
        #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
        edge_type: Option<String>,
    },
}

/// A number range (histogram), text values ("or" between them) or a time range in Unix ms. An
/// open end is absent. A time range with `until` reads a lifetime (0.8.4, the time bar): the
/// filter's property is when an element begins, `until` the property where it ends, and the
/// element matches when its lifetime overlaps the range. With `format` the values are numbers or
/// text read as times ("Als Zeit lesen", `graph_timebar::valid_time_format`).
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum FilterCondition {
    Range {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<f64>,
    },
    Values {
        values: Vec<String>,
    },
    Time {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<f64>,
        /// The property where a lifetime ends; absent for a point in time.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        until: Option<String>,
        /// How numbers or text are read as times (`unixSeconds`, `DD.MM.YYYY`); absent for
        /// values that are times already.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        format: Option<String>,
    },
}

/// How many filters a view takes and how many values one list holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    /// `graph.max_filters`, the organization's lower value where it has one.
    pub max_filters: usize,
    /// `graph.max_filter_values`, the same way.
    pub max_filter_values: usize,
}

impl Limits {
    /// The bounds every stored set keeps whatever the settings say.
    pub const CEILING: Limits = Limits { max_filters: MAX_FILTERS_CEILING, max_filter_values: MAX_VALUES_CEILING };

    /// The limits in effect for an organization: the server's, or the organization's where it
    /// set a lower one (a higher one counts as the server's).
    pub async fn load(state: &AppState, org_id: &str) -> ApiResult<Self> {
        let get = |key: &'static str, ceiling: usize| async move {
            let server = crate::settings::get(state, key).await?.as_u64().unwrap_or(1).max(1);
            let own = crate::settings::get_org(state, org_id, key).await?.as_u64();
            let value = own.map_or(server, |own| own.clamp(1, server));
            Ok::<usize, crate::error::ApiError>(usize::try_from(value).unwrap_or(ceiling).min(ceiling))
        };
        Ok(Self {
            max_filters: get(SETTING_MAX_FILTERS, MAX_FILTERS_CEILING).await?,
            max_filter_values: get(SETTING_MAX_VALUES, MAX_VALUES_CEILING).await?,
        })
    }
}

fn check_text(at: &str, text: &str, allow_empty: bool) -> Result<(), String> {
    let chars = text.chars().count();
    if (!allow_empty && text.trim().is_empty()) || chars > MAX_TEXT_CHARS || text.chars().any(char::is_control) {
        return Err(format!("{at} takes 1 to {MAX_TEXT_CHARS} characters without control characters"));
    }
    Ok(())
}

impl GraphFilters {
    /// Every filter within `limits` and the fixed bounds; `at` names the place in the error
    /// (`options.filters`, `filters`).
    pub fn check(&self, at: &str, limits: Limits) -> Result<(), String> {
        if self.filters.len() > limits.max_filters {
            return Err(format!("{at}.filters takes at most {} filters", limits.max_filters));
        }
        let mut ids = std::collections::HashSet::new();
        for (i, filter) in self.filters.iter().enumerate() {
            let place = format!("{at}.filters[{i}]");
            let id_chars = filter.id.chars().count();
            if id_chars == 0
                || id_chars > MAX_ID_CHARS
                || !filter.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Err(format!("{place}.id takes 1 to {MAX_ID_CHARS} letters, digits, - or _"));
            }
            if !ids.insert(filter.id.as_str()) {
                return Err(format!("{at}.filters names each id once"));
            }
            check_text(&format!("{place}.property"), &filter.property, false)?;
            match &filter.target {
                FilterTarget::Node { label: Some(name) } => check_text(&format!("{place}.target.label"), name, false)?,
                FilterTarget::Edge { edge_type: Some(name) } => {
                    check_text(&format!("{place}.target.type"), name, false)?
                }
                _ => {}
            }
            match &filter.condition {
                FilterCondition::Range { min, max } | FilterCondition::Time { from: min, to: max, .. } => {
                    if let FilterCondition::Time { until: Some(end), .. } = &filter.condition {
                        check_text(&format!("{place}.condition.until"), end, false)?;
                    }
                    if let FilterCondition::Time { format: Some(format), .. } = &filter.condition {
                        super::graph_timebar::check_time_format(&format!("{place}.condition.format"), format)?;
                    }
                    if !min.is_none_or(f64::is_finite) || !max.is_none_or(f64::is_finite) {
                        return Err(format!("{place}.condition takes finite numbers"));
                    }
                    if let (Some(low), Some(high)) = (min, max)
                        && low > high
                    {
                        return Err(format!("{place}.condition starts at or before its end"));
                    }
                }
                FilterCondition::Values { values } => {
                    if values.len() > limits.max_filter_values {
                        return Err(format!(
                            "{place}.condition.values takes at most {} values",
                            limits.max_filter_values
                        ));
                    }
                    let mut seen = std::collections::HashSet::new();
                    for value in values {
                        check_text(&format!("{place}.condition.values"), value, false)?;
                        if !seen.insert(value.as_str()) {
                            return Err(format!("{place}.condition.values names each value once"));
                        }
                    }
                }
            }
        }
        Ok(())
    }

    /// Whether these filters ask for more than `limits` allow: a set kept from before a lower
    /// limit stays readable; only a change to it is held to the new one.
    pub fn exceeds(&self, limits: Limits) -> bool {
        self.filters.len() > limits.max_filters
            || self.filters.iter().any(|f| match &f.condition {
                FilterCondition::Values { values } => values.len() > limits.max_filter_values,
                _ => false,
            })
    }
}

/// The filters in a graph panel's options, if it holds any that can be read.
pub fn of_options(options: &serde_json::Value) -> Option<GraphFilters> {
    options.get("filters").and_then(|raw| serde_json::from_value(raw.clone()).ok())
}

/// The graph panels of a dashboard whose filters are new or changed against `previous` (the
/// stored version) within the organization's `limits`: `422 validation` naming the panel
/// otherwise. Unchanged filters stay, also above a limit lowered since they were saved.
pub fn check_dashboard(
    model: &super::model::DashboardModel,
    previous: Option<&super::model::DashboardModel>,
    limits: Limits,
) -> crate::error::ApiResult<()> {
    match refusal(model, previous, limits) {
        None => Ok(()),
        Some((name, detail)) => Err(crate::error::ApiError::validation(detail.clone())
            .with_field("model")
            .because("dashboards.panel_options")
            .param("panel", name)
            .param("detail", detail)),
    }
}

/// The first graph panel whose new or changed filters break `limits`, as (panel title or id,
/// detail); `check_dashboard` and provisioning word it each in their own way.
pub fn refusal(
    model: &super::model::DashboardModel,
    previous: Option<&super::model::DashboardModel>,
    limits: Limits,
) -> Option<(String, String)> {
    for (i, panel) in model.panels.iter().enumerate() {
        if panel.kind != "network" && panel.kind != "hierarchy" {
            continue;
        }
        let Some(filters) = of_options(&panel.options) else { continue };
        let before = previous
            .and_then(|m| m.panels.iter().find(|old| old.id == panel.id))
            .and_then(|old| of_options(&old.options));
        if before.as_ref() == Some(&filters) {
            continue;
        }
        if let Err(detail) = filters.check(&format!("model.panels[{i}].options.filters"), limits) {
            let name = if panel.title.trim().is_empty() { panel.id.clone() } else { panel.title.clone() };
            return Some((name, detail));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn parse(value: serde_json::Value) -> GraphFilters {
        serde_json::from_value(value).unwrap()
    }

    fn price(min: f64, max: f64) -> serde_json::Value {
        json!({
            "id": "f1",
            "target": { "kind": "node", "label": "Produkt" },
            "property": "preis",
            "condition": { "kind": "range", "min": min, "max": max }
        })
    }

    #[test]
    fn a_set_reads_and_writes_as_the_ui_keeps_it() {
        let text = json!({
            "mode": "hide",
            "filters": [
                price(25.0, 200.0),
                {
                    "id": "f2",
                    "target": { "kind": "node", "label": "Kunde" },
                    "property": "region",
                    "keepMissing": false,
                    "condition": { "kind": "values", "values": ["Nord", "West"] }
                },
                {
                    "id": "f3",
                    "target": { "kind": "edge", "type": "KAUFT" },
                    "property": "am",
                    "condition": { "kind": "time", "from": 1_772_323_200_000_i64 }
                },
                { "id": "f4", "target": { "kind": "node" }, "property": "@degree", "condition": { "kind": "range", "min": 2 } }
            ]
        });
        let set = parse(text.clone());
        assert_eq!(set.mode, FilterMode::Hide);
        assert!(set.filters[0].keep_missing, "elements without the property stay by default");
        assert!(!set.filters[1].keep_missing);
        assert!(set.check("filters", Limits::CEILING).is_ok());
        let back = serde_json::to_value(&set).unwrap();
        assert_eq!(back["filters"][2]["target"], json!({ "kind": "edge", "type": "KAUFT" }));
        assert_eq!(back["filters"][3]["target"], json!({ "kind": "node" }));
        assert_eq!(parse(back), set);
        // Without a mode the set dims.
        assert_eq!(parse(json!({ "filters": [] })).mode, FilterMode::Dim);
    }

    #[test]
    fn unknown_or_malformed_parts_are_refused() {
        for bad in [
            json!({ "filters": [], "extra": 1 }),
            json!({ "mode": "fade" }),
            json!({ "filters": [{ "id": "a", "target": { "kind": "graph" }, "property": "p", "condition": { "kind": "range" } }] }),
            json!({ "filters": [{ "id": "a", "target": { "kind": "node" }, "property": "p", "condition": { "kind": "regex" } }] }),
            json!({ "filters": [{ "id": "a", "target": { "kind": "node" }, "property": "p", "condition": { "kind": "values" } }] }),
            json!({ "filters": [{ "id": "a", "target": { "kind": "node", "type": "X" }, "property": "p", "condition": { "kind": "range" } }] }),
        ] {
            assert!(serde_json::from_value::<GraphFilters>(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn filters_and_values_are_bounded() {
        let limits = Limits { max_filters: 2, max_filter_values: 3 };
        let many = |n: usize| GraphFilters {
            mode: FilterMode::Dim,
            filters: (0..n)
                .map(|i| {
                    let mut f: GraphFilter = serde_json::from_value(price(1.0, 2.0)).unwrap();
                    f.id = format!("f{i}");
                    f
                })
                .collect(),
        };
        assert!(many(2).check("filters", limits).is_ok());
        assert!(many(3).check("filters", limits).unwrap_err().contains("at most 2 filters"));
        assert!(many(3).exceeds(limits));
        let values = |list: serde_json::Value| {
            parse(json!({ "filters": [{
                "id": "v", "target": { "kind": "node" }, "property": "region",
                "condition": { "kind": "values", "values": list }
            }] }))
        };
        assert!(values(json!(["a", "b", "c"])).check("filters", limits).is_ok());
        assert!(values(json!(["a", "b", "c", "d"])).check("filters", limits).unwrap_err().contains("at most 3 values"));
        assert!(values(json!(["a", "a"])).check("filters", limits).is_err(), "each value once");
        assert!(values(json!([""])).check("filters", limits).is_err(), "no empty value");
        assert!(values(json!(["a\nb"])).check("filters", limits).is_err());
        assert!(values(json!(["x".repeat(MAX_TEXT_CHARS + 1)])).check("filters", limits).is_err());
    }

    #[test]
    fn ids_texts_and_ranges_are_checked() {
        let one =
            |filter: serde_json::Value| parse(json!({ "filters": [filter] })).check("options.filters", Limits::CEILING);
        let mut twice = parse(json!({ "filters": [price(1.0, 2.0), price(1.0, 2.0)] }));
        assert!(twice.check("filters", Limits::CEILING).unwrap_err().contains("each id once"));
        twice.filters[1].id = "f2".into();
        assert!(twice.check("filters", Limits::CEILING).is_ok());
        assert!(one(price(5.0, 1.0)).unwrap_err().contains("starts at or before"));
        let mut bad_id = price(1.0, 2.0);
        bad_id["id"] = json!("a b");
        assert!(one(bad_id).is_err());
        let mut no_property = price(1.0, 2.0);
        no_property["property"] = json!(" ");
        assert!(one(no_property).unwrap_err().starts_with("options.filters.filters[0].property"));
        let mut empty_label = price(1.0, 2.0);
        empty_label["target"] = json!({ "kind": "node", "label": "" });
        assert!(one(empty_label).is_err());
        let open = json!({ "id": "t", "target": { "kind": "edge" }, "property": "am", "condition": { "kind": "time", "to": 5 } });
        assert!(one(open).is_ok());
        // A lifetime names the property where it ends, a text like the others.
        let life = |until: serde_json::Value| {
            json!({ "id": "l", "target": { "kind": "node", "label": "Produkt" }, "property": "gültig_ab",
                    "condition": { "kind": "time", "from": 5, "to": 5, "until": until } })
        };
        assert!(one(life(json!("gültig_bis"))).is_ok());
        assert!(one(life(json!(""))).unwrap_err().contains("condition.until"));
        // A time read with a format: the format follows the grammar of "Als Zeit lesen".
        let read = |format: &str| {
            json!({ "id": "t", "target": { "kind": "edge" }, "property": "tag",
                    "condition": { "kind": "time", "from": 5, "format": format } })
        };
        assert!(one(read("DD.MM.YYYY")).is_ok());
        assert!(one(read("unixSeconds")).is_ok());
        assert!(one(read("%d.%m.%Y")).unwrap_err().contains("condition.format"));
        assert!(one(life(json!("a\u{7}"))).is_err());
        let kept = parse(json!({ "filters": [life(json!("gültig_bis"))] }));
        assert_eq!(serde_json::to_value(&kept).unwrap()["filters"][0]["condition"]["until"], "gültig_bis");
    }

    #[test]
    fn filters_are_read_from_panel_options() {
        let options = json!({ "caption": "name", "filters": { "mode": "dim", "filters": [price(1.0, 2.0)] } });
        assert_eq!(of_options(&options).map(|f| f.filters.len()), Some(1));
        assert!(of_options(&json!({})).is_none());
    }
}
