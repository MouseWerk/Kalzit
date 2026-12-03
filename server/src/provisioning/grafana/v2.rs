//! Reads Grafana's v2 dashboard resource (`dashboard.grafana.app/v2alpha1`, `v2beta1`, `v2`: the
//! default "Export as code" of Grafana 12 and 13) as the classic dashboard JSON the converter
//! reads, so both forms share one converter, one report and one set of tests (owner decision D1
//! of docs/quality/import/grafana-import-2026-12-03.md). Written from the published schema only.
//!
//! What maps: `elements` (panels and library panel references) with their `QueryGroup` (queries,
//! transformations, query options) and `VizConfig` (type, options, field config); the layouts
//! `GridLayout` (with v2alpha1's `GridLayoutRow`), `RowsLayout`, `AutoGridLayout` and
//! `TabsLayout` to grid places and rows; `variables`, `annotations`, `links`, `timeSettings` and
//! `cursorSync`. Layouts the classic grid has no counterpart of (automatic grids, tabs, rows
//! inside rows) are laid out on the grid with a dashboard note.

use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use super::{ImportNote, MAX_EXPANDED_BYTES, MAX_IMPORT_PANELS, note, panels_capped, text};

/// The largest grid number (place or size) read from a file; Kalzit's grid ends well before.
const MAX_GRID: i64 = 10_000;

/// Height of a panel in an automatic grid, in grid rows, as Grafana's "standard" row height.
const AUTO_GRID_HEIGHT: i64 = 9;
/// Columns of an automatic grid when the file does not say.
const AUTO_GRID_COLUMNS: i64 = 3;

/// The classic dashboard JSON for a v2 `spec`, and the notes for what the grid had to approximate.
pub(super) fn to_classic(spec: &Value) -> (Value, Vec<ImportNote>) {
    let mut out = Layout {
        elements: spec.get("elements"),
        sizes: BTreeMap::new(),
        placed: 0,
        bytes: 0,
        left_out: 0,
        panels: Vec::new(),
        y: 0,
        next_id: 1,
        notes: Vec::new(),
    };
    out.next_id = out.highest_id().saturating_add(1);
    if let Some(layout) = spec.get("layout") {
        out.top(layout);
    }
    if out.left_out > 0 {
        out.notes.push(panels_capped(out.left_out));
    }
    let mut dash = Map::new();
    for key in ["title", "description", "tags", "links", "editable", "liveNow", "uid"] {
        if let Some(v) = spec.get(key) {
            dash.insert(key.into(), v.clone());
        }
    }
    dash.insert("panels".into(), Value::Array(out.panels));
    let variables: Vec<Value> =
        spec.get("variables").and_then(Value::as_array).into_iter().flatten().map(variable).collect();
    dash.insert("templating".into(), json!({ "list": variables }));
    let annotations: Vec<Value> =
        spec.get("annotations").and_then(Value::as_array).into_iter().flatten().map(annotation).collect();
    dash.insert("annotations".into(), json!({ "list": annotations }));
    let time = spec.get("timeSettings").cloned().unwrap_or(Value::Null);
    if let (Some(from), Some(to)) = (text(&time, "from"), text(&time, "to")) {
        dash.insert("time".into(), json!({ "from": from, "to": to }));
    }
    if let Some(zone) = text(&time, "timezone") {
        dash.insert("timezone".into(), json!(zone));
    }
    if let Some(refresh) = text(&time, "autoRefresh") {
        dash.insert("refresh".into(), json!(refresh));
    }
    if let Some(day) = text(&time, "weekStart") {
        dash.insert("weekStart".into(), json!(day));
    }
    if let Some(month) = time.get("fiscalYearStartMonth") {
        dash.insert("fiscalYearStartMonth".into(), month.clone());
    }
    let mut picker = Map::new();
    if let Some(intervals) = time.get("autoRefreshIntervals") {
        picker.insert("refresh_intervals".into(), intervals.clone());
    }
    if let Some(delay) = text(&time, "nowDelay") {
        picker.insert("nowDelay".into(), json!(delay));
    }
    dash.insert("timepicker".into(), Value::Object(picker));
    let tooltip = match text(spec, "cursorSync").as_deref() {
        Some("Crosshair") => 1,
        Some("Tooltip") => 2,
        _ => 0,
    };
    dash.insert("graphTooltip".into(), json!(tooltip));
    (Value::Object(dash), out.notes)
}

struct Layout<'a> {
    elements: Option<&'a Value>,
    /// The size in bytes of each element placed so far, by name.
    sizes: BTreeMap<String, usize>,
    /// Panels placed and the bytes their elements were copied with: layout items may name one
    /// element many times, so both are capped (`MAX_IMPORT_PANELS`, `MAX_EXPANDED_BYTES`).
    placed: usize,
    bytes: usize,
    /// Items left out past those caps.
    left_out: usize,
    panels: Vec<Value>,
    /// The first grid row below everything placed so far.
    y: i64,
    next_id: i64,
    notes: Vec<ImportNote>,
}

impl Layout<'_> {
    fn highest_id(&self) -> i64 {
        self.elements
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter_map(|(_, e)| e.pointer("/spec/id").and_then(Value::as_i64))
            .max()
            .unwrap_or(0)
    }

    fn add_note(&mut self, n: ImportNote) {
        if !self.notes.iter().any(|known| known.code == n.code) {
            self.notes.push(n);
        }
    }

    /// The dashboard's own layout: its panels go on the top level.
    fn top(&mut self, layout: &Value) {
        match text(layout, "kind").as_deref() {
            Some("RowsLayout") => {
                for row in layout.pointer("/spec/rows").and_then(Value::as_array).into_iter().flatten() {
                    self.row(row.get("spec").unwrap_or(&Value::Null), false);
                }
            }
            Some("TabsLayout") => {
                self.add_note(note("v2_tabs", "the tabs became rows"));
                for tab in layout.pointer("/spec/tabs").and_then(Value::as_array).into_iter().flatten() {
                    self.row(tab.get("spec").unwrap_or(&Value::Null), false);
                }
            }
            _ => {
                let mut placed = Vec::new();
                self.grid(layout, &mut placed);
                self.panels.extend(placed);
            }
        }
    }

    /// One row (or tab) as a classic row panel followed by its panels; a folded row holds them.
    fn row(&mut self, spec: &Value, nested: bool) {
        if nested {
            self.add_note(note("v2_nested_rows", "rows inside rows became rows one after the other"));
        }
        let top = self.y;
        let collapsed = spec.get("collapse").and_then(Value::as_bool).unwrap_or(false);
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        let mut row = json!({
            "id": id,
            "type": "row",
            "title": text(spec, "title").unwrap_or_default(),
            "collapsed": collapsed,
            "gridPos": { "x": 0, "y": top, "w": 24, "h": 1 },
            "panels": [],
        });
        if let Some(variable) = spec.pointer("/repeat/value").and_then(Value::as_str) {
            row["repeat"] = json!(variable);
        }
        self.y = top.saturating_add(1);
        let layout = spec.get("layout").unwrap_or(&Value::Null);
        let mut placed = Vec::new();
        let mut inner_rows = Vec::new();
        match text(layout, "kind").as_deref() {
            Some("RowsLayout") => {
                inner_rows.extend(layout.pointer("/spec/rows").and_then(Value::as_array).into_iter().flatten().cloned())
            }
            Some("TabsLayout") => {
                self.add_note(note("v2_tabs", "the tabs became rows"));
                inner_rows
                    .extend(layout.pointer("/spec/tabs").and_then(Value::as_array).into_iter().flatten().cloned());
            }
            _ => self.grid(layout, &mut placed),
        }
        if collapsed {
            row["panels"] = Value::Array(placed);
            self.panels.push(row);
        } else {
            self.panels.push(row);
            self.panels.extend(placed);
        }
        for inner in inner_rows {
            self.row(inner.get("spec").unwrap_or(&Value::Null), true);
        }
    }

    /// The panels of a grid or an automatic grid, placed from `self.y` down.
    fn grid(&mut self, layout: &Value, out: &mut Vec<Value>) {
        let top = self.y;
        let mut bottom = top;
        match text(layout, "kind").as_deref() {
            Some("AutoGridLayout") => {
                self.add_note(note("v2_auto_grid", "the automatic grid was laid out in fixed columns"));
                let columns = layout
                    .pointer("/spec/maxColumnCount")
                    .and_then(Value::as_i64)
                    .filter(|n| (1..=24).contains(n))
                    .unwrap_or(AUTO_GRID_COLUMNS);
                let w = (24 / columns).max(1);
                let items = layout.pointer("/spec/items").and_then(Value::as_array).cloned().unwrap_or_default();
                for (i, item) in items.iter().enumerate() {
                    let i = i as i64;
                    let (x, y) =
                        ((i % columns) * w, top.saturating_add((i / columns).saturating_mul(AUTO_GRID_HEIGHT)));
                    if let Some(p) = self.place(item.get("spec").unwrap_or(&Value::Null), x, y, w, AUTO_GRID_HEIGHT) {
                        bottom = bottom.max(y.saturating_add(AUTO_GRID_HEIGHT));
                        out.push(p);
                    }
                }
            }
            _ => {
                for item in layout.pointer("/spec/items").and_then(Value::as_array).into_iter().flatten() {
                    let spec = item.get("spec").unwrap_or(&Value::Null);
                    if text(item, "kind").as_deref() == Some("GridLayoutRow") {
                        // v2alpha1 kept rows inside the grid (top level only): the panels before
                        // go first, then the row with its own items, placed from its top.
                        self.panels.append(out);
                        self.y = bottom;
                        let mut legacy = spec.clone();
                        legacy["collapse"] = spec.get("collapsed").cloned().unwrap_or(json!(false));
                        let items = spec.get("elements").cloned().unwrap_or(json!([]));
                        legacy["layout"] = json!({ "kind": "GridLayout", "spec": { "items": items } });
                        self.row(&legacy, false);
                        bottom = self.y;
                        continue;
                    }
                    // Far past the grid's own limits, a number is out of reach anyway; clamped,
                    // sums below cannot overflow.
                    let num = |k: &str| spec.get(k).and_then(Value::as_i64).unwrap_or(0).clamp(0, MAX_GRID);
                    let (x, y, w, h) = (num("x"), top.saturating_add(num("y")), num("width"), num("height"));
                    if let Some(mut p) = self.place(spec, x, y, w, h) {
                        if let Some(variable) = spec.pointer("/repeat/value").and_then(Value::as_str) {
                            p["repeat"] = json!(variable);
                            if let Some(d) = spec.pointer("/repeat/direction").and_then(Value::as_str) {
                                p["repeatDirection"] = json!(d);
                            }
                            if let Some(n) = spec.pointer("/repeat/maxPerRow") {
                                p["maxPerRow"] = n.clone();
                            }
                        }
                        bottom = bottom.max(y.saturating_add(h.max(1)));
                        out.push(p);
                    }
                }
            }
        }
        self.y = bottom.max(self.y);
    }

    /// The classic panel an item's element names, at its place.
    fn place(&mut self, item: &Value, x: i64, y: i64, w: i64, h: i64) -> Option<Value> {
        let name = item.pointer("/element/name").and_then(Value::as_str)?;
        let element = self.elements?.get(name)?;
        let size = *self
            .sizes
            .entry(name.to_string())
            .or_insert_with(|| serde_json::to_string(element).map_or(usize::MAX, |s| s.len()));
        if self.placed >= MAX_IMPORT_PANELS || self.bytes.saturating_add(size) > MAX_EXPANDED_BYTES {
            self.left_out += 1;
            return None;
        }
        self.placed += 1;
        self.bytes += size;
        let mut p = panel(element);
        p["gridPos"] = json!({ "x": x, "y": y, "w": w, "h": h });
        Some(p)
    }
}

/// One element as a classic panel: a panel with its queries and look, or a library panel
/// reference.
fn panel(element: &Value) -> Value {
    let spec = element.get("spec").cloned().unwrap_or(Value::Null);
    let mut p = Map::new();
    for key in ["id", "title", "description", "links", "transparent"] {
        if let Some(v) = spec.get(key) {
            p.insert(key.into(), v.clone());
        }
    }
    if text(element, "kind").as_deref() == Some("LibraryPanel") {
        p.insert("libraryPanel".into(), spec.get("libraryPanel").cloned().unwrap_or(json!({})));
        return Value::Object(p);
    }
    let viz = spec.get("vizConfig").cloned().unwrap_or(Value::Null);
    // v2beta1 names the type in `group`, v2alpha1 in `kind`.
    let kind = text(&viz, "group").or_else(|| text(&viz, "kind").filter(|k| k != "VizConfig")).unwrap_or_default();
    p.insert("type".into(), json!(kind));
    if let Some(o) = viz.pointer("/spec/options") {
        p.insert("options".into(), o.clone());
    }
    if let Some(f) = viz.pointer("/spec/fieldConfig") {
        p.insert("fieldConfig".into(), f.clone());
    }
    let data = spec.pointer("/data/spec").cloned().unwrap_or(Value::Null);
    let targets: Vec<Value> = data.get("queries").and_then(Value::as_array).into_iter().flatten().map(target).collect();
    p.insert("targets".into(), Value::Array(targets));
    let transformations: Vec<Value> = data
        .get("transformations")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|t| {
            let mut s = t.get("spec").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
            // v2beta1 names the transformation in `group` (`kind` is "Transformation"); v2alpha1
            // in `kind`.
            let id = text(t, "group").or_else(|| text(t, "kind").filter(|k| k != "Transformation"));
            if s.get("id").is_none()
                && let Some(id) = id
            {
                s["id"] = json!(id);
            }
            s
        })
        .collect();
    if !transformations.is_empty() {
        p.insert("transformations".into(), Value::Array(transformations));
    }
    let options = data.get("queryOptions").cloned().unwrap_or(Value::Null);
    for key in ["interval", "maxDataPoints", "timeFrom", "timeShift", "cacheTimeout", "hideTimeOverride"] {
        if let Some(v) = options.get(key) {
            p.insert(key.into(), v.clone());
        }
    }
    Value::Object(p)
}

/// A data source reference of a v2 query: v2beta1 names it in the query (`datasource.name`, the
/// plugin in `group`), v2alpha1 next to it (`datasource: {type, uid}`, the plugin in `kind`).
fn source_of(query: &Value, outer: &Value) -> (Value, String) {
    let beta = text(query, "kind").as_deref() == Some("DataQuery");
    let plugin = if beta { text(query, "group") } else { text(query, "kind") }.unwrap_or_default();
    let reference = match (beta, query.pointer("/datasource/name").and_then(Value::as_str), outer.get("datasource")) {
        (true, Some(name), _) => json!({ "type": plugin, "uid": name }),
        (false, _, Some(ds)) if ds.is_object() => ds.clone(),
        _ if plugin.is_empty() => Value::Null,
        _ => json!({ "type": plugin }),
    };
    (reference, plugin)
}

/// One `PanelQuery` as a classic target.
fn target(q: &Value) -> Value {
    let spec = q.get("spec").cloned().unwrap_or(Value::Null);
    let query = spec.get("query").cloned().unwrap_or(Value::Null);
    let mut t = query.get("spec").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
    let (reference, _) = source_of(&query, &spec);
    if !reference.is_null() {
        t["datasource"] = reference;
    }
    if let Some(r) = text(&spec, "refId") {
        t["refId"] = json!(r);
    }
    if spec.get("hidden").and_then(Value::as_bool) == Some(true) {
        t["hide"] = json!(true);
    }
    t
}

/// One v2 variable (`QueryVariable`, `CustomVariable`, ...) as a classic one.
fn variable(v: &Value) -> Value {
    let kind = text(v, "kind").unwrap_or_default();
    let spec = v.get("spec").cloned().unwrap_or(Value::Null);
    let mut out = spec.as_object().cloned().unwrap_or_default();
    let classic = match kind.as_str() {
        "QueryVariable" => "query",
        "CustomVariable" => "custom",
        "ConstantVariable" => "constant",
        "TextVariable" => "textbox",
        "IntervalVariable" => "interval",
        "DatasourceVariable" => "datasource",
        "AdhocVariable" => "adhoc",
        "GroupByVariable" => "groupby",
        "SwitchVariable" => "switch",
        other => other.trim_end_matches("Variable"),
    };
    out.insert("type".into(), json!(classic.to_ascii_lowercase()));
    let hide = match text(&spec, "hide").as_deref() {
        Some("hideLabel") => 1,
        Some("hideVariable") => 2,
        _ => 0,
    };
    out.insert("hide".into(), json!(hide));
    if let Some(r) = text(&spec, "refresh") {
        let n = match r.as_str() {
            "onDashboardLoad" => 1,
            "onTimeRangeChanged" => 2,
            _ => 0,
        };
        out.insert("refresh".into(), json!(n));
    }
    if let Some(s) = text(&spec, "sort") {
        let n = match s.as_str() {
            "alphabeticalAsc" => 1,
            "alphabeticalDesc" => 2,
            "numericalAsc" => 3,
            "numericalDesc" => 4,
            "alphabeticalCaseInsensitiveAsc" => 5,
            "alphabeticalCaseInsensitiveDesc" => 6,
            "naturalAsc" => 7,
            "naturalDesc" => 8,
            _ => 0,
        };
        out.insert("sort".into(), json!(n));
    }
    match classic {
        "query" | "adhoc" | "groupby" => {
            let query = spec.get("query").cloned().unwrap_or(Value::Null);
            let (reference, _) = source_of(&query, &spec);
            if !reference.is_null() {
                out.insert("datasource".into(), reference);
            } else if let Some(ds) = spec.get("datasource") {
                out.insert("datasource".into(), ds.clone());
            }
            if classic == "query" {
                let inner = query.get("spec").cloned().unwrap_or(Value::Null);
                let q = match inner.get("__legacyStringValue").and_then(Value::as_str) {
                    Some(s) => json!(s),
                    None if inner.get("query").is_some_and(Value::is_string) => inner,
                    None if inner.as_object().is_some_and(|o| !o.is_empty()) => inner,
                    None => spec.get("definition").cloned().unwrap_or(Value::Null),
                };
                out.insert("query".into(), q);
            }
        }
        "datasource" => {
            if let Some(plugin) = text(&spec, "pluginId") {
                out.insert("query".into(), json!(plugin));
            }
        }
        _ => {}
    }
    Value::Object(out)
}

/// One `AnnotationQuery` as a classic annotation.
fn annotation(a: &Value) -> Value {
    let spec = a.get("spec").cloned().unwrap_or(Value::Null);
    let mut out = spec.get("legacyOptions").and_then(Value::as_object).cloned().unwrap_or_default();
    for key in ["name", "enable", "hide", "iconColor", "filter"] {
        if let Some(v) = spec.get(key) {
            out.insert(key.into(), v.clone());
        }
    }
    if spec.get("builtIn").and_then(Value::as_bool) == Some(true) {
        out.insert("builtIn".into(), json!(1));
    }
    let query = spec.get("query").cloned().unwrap_or(Value::Null);
    let (reference, _) = source_of(&query, &spec);
    if !reference.is_null() {
        out.insert("datasource".into(), reference);
    }
    if let Some(Value::Object(fields)) = query.get("spec") {
        let mut target = Value::Object(fields.clone());
        if target.get("refId").is_none() {
            target["refId"] = json!("Anno");
        }
        // The classic form keeps SQL and PromQL next to the name as well as in `target`.
        for key in ["rawSql", "expr", "query"] {
            if let Some(v) = fields.get(key) {
                out.entry(key.to_string()).or_insert_with(|| v.clone());
            }
        }
        out.insert("target".into(), target);
    }
    Value::Object(out)
}
