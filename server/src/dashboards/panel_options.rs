//! Checks of the options and field options of the built-in frame, document and graph panels
//! (`ui/src/panels/`). Each panel type's `options` and the shared `fieldConfig` are parsed into
//! closed shapes with bounds, so a saved dashboard cannot carry unknown keys, oversized lists or
//! unsafe links. The UI keeps the same limits (`ui/src/panels/fieldConfig/fieldConfig.ts`,
//! `ui/src/panels/graph/options.ts`, `ui/src/documents/projection.ts` for field paths). Panel
//! types this module does not know (plugins) are left to their own checks.

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// A unit id or `suffix:` plus up to 40 characters of a custom suffix.
pub const MAX_UNIT_CHARS: usize = 40 + "suffix:".len();
pub const MAX_DECIMALS: u32 = 10;
pub const MAX_THRESHOLD_STEPS: usize = 20;
pub const MAX_MAPPINGS: usize = 100;
pub const MAX_OVERRIDES: usize = 50;
/// Names, mapped texts, patterns and matchers.
pub const MAX_TEXT_CHARS: usize = 200;
pub const MAX_NO_VALUE_CHARS: usize = 100;
pub const MAX_LINK_CHARS: usize = 2000;
pub const MIN_COLUMN_WIDTH: u32 = 40;
pub const MAX_COLUMN_WIDTH: u32 = 1000;
/// The text panel's content.
pub const MAX_CONTENT_CHARS: usize = 20_000;
/// Graph style bounds of the time series (`GRAPH_LIMITS` in the UI).
pub const MAX_LINE_WIDTH: u32 = 10;
pub const MIN_POINT_SIZE: u32 = 1;
pub const MAX_POINT_SIZE: u32 = 40;
/// Bar width in percent of the room between two points.
pub const MIN_BAR_WIDTH: u32 = 10;
pub const MAX_BAR_WIDTH: u32 = 100;
/// Gap durations in ms: a millisecond to a year.
pub const MAX_GAP_DURATION_MS: u64 = 365 * 24 * 60 * 60 * 1000;
pub const MAX_STACK_GROUP_CHARS: usize = 50;
/// A value axis' label, and its fixed width in px (`ui/src/panels/fieldConfig/axisOptions.ts`).
pub const MAX_AXIS_LABEL_CHARS: usize = 200;
pub const MIN_AXIS_WIDTH: u32 = 20;
pub const MAX_AXIS_WIDTH: u32 = 400;
/// Values a legend shows per series, its width beside the drawing and the series it names
/// (`ui/src/panels/fieldConfig/legendOptions.ts`).
pub const MAX_LEGEND_VALUES: usize = 6;
pub const MIN_LEGEND_WIDTH: u32 = 80;
pub const MAX_LEGEND_WIDTH: u32 = 1000;
pub const MAX_LEGEND_LIMIT: u32 = 1000;
/// A tooltip's largest width and height in px.
pub const MIN_TOOLTIP_SIZE: u32 = 100;
pub const MAX_TOOLTIP_SIZE: u32 = 2000;
/// The calculations a legend can show (`ui/src/panels/calcs.ts`); percentiles are `p1` to `p99`.
pub const CALCS: &[&str] = &[
    "last",
    "min",
    "max",
    "mean",
    "sum",
    "first",
    "delta",
    "deltaPercent",
    "range",
    "median",
    "stddev",
    "variance",
    "count",
    "distinct",
    "gaps",
    "lastRow",
    "firstRow",
    "maxTime",
];

/// Whether a stored calculation name is one of `CALCS` or a percentile `p1` to `p99`.
pub fn is_calc(name: &str) -> bool {
    // `stdDev` is the older spelling of `stddev`; the UI reads it as that.
    CALCS.contains(&name)
        || name == "stdDev"
        || name.strip_prefix('p').is_some_and(|n| {
            (1..=2).contains(&n.len())
                && !n.starts_with('0')
                && n.bytes().all(|b| b.is_ascii_digit())
                && n.parse::<u32>().is_ok_and(|n| (1..=99).contains(&n))
        })
}
/// A dotted field path of the document panels, as for projection columns.
pub const MAX_FIELD_PATH_CHARS: usize = 500;
/// Property keys, captions and variable names of the graph panels.
pub const MAX_GRAPH_TEXT_CHARS: usize = 100;
/// Data links of one document or graph panel (`MAX_DATA_LINKS` in the UI).
pub const MAX_DATA_LINKS: usize = 20;
/// The longest data link address, as for panel links.
pub const MAX_DATA_LINK_URL_CHARS: usize = 2048;
/// The hard cap on drawn nodes per graph panel (`MAX_NODE_LIMIT` in the UI).
pub const MAX_NODE_LIMIT: u32 = 20_000;
/// Groups a graph panel opens when a held result loads ("Offen beim Laden", Graph087 frame 15),
/// and their longest id.
pub const MAX_OPEN_ON_LOAD: usize = 20;
pub const MAX_GROUP_ID_CHARS: usize = 512;
/// Neighbours one expand step of the explorer adds at most (`MAX_EXPAND_LIMIT` in the UI).
pub const MAX_EXPAND_LIMIT: u32 = 200;
/// Node sizes of the graph panels on screen, in px (`MIN_SIZE`, `MAX_SIZE` in the UI).
pub const MIN_NODE_SIZE: u32 = 2;
pub const MAX_NODE_SIZE: u32 = 40;
/// The largest nodes a graph panel always labels (`MAX_LABEL_TOP` in the UI).
pub const MAX_LABEL_TOP: u32 = 200;
/// Labels with a color of their own (`MAX_LABEL_COLORS` in the UI).
pub const MAX_LABEL_COLORS: usize = 50;
/// Labels with a node shape of their own (`MAX_LABEL_SHAPES` in the UI).
pub const MAX_LABEL_SHAPES: usize = 50;
/// Labels with a time property of their own in a graph panel's timeline
/// (`MAX_LAYOUT_TIME_LABELS` in the UI).
pub const MAX_LAYOUT_TIME_LABELS: usize = 50;
/// Nodes pinned with a graph panel (`MAX_PINNED_NODES` in the UI), as a viewer's own state keeps.
pub const MAX_PINNED_NODES: usize = 200;
/// Longest id of a pinned node, in characters (`MAX_ID_CHARS` of the panel view state).
pub const MAX_PINNED_ID_CHARS: usize = 512;
/// Largest coordinate of a pinned node, either way from zero.
pub const MAX_PINNED_COORDINATE: f64 = 1.0e9;
/// Properties per label on a graph panel's info card (`MAX_INFO_CARD_PROPERTIES` in the UI).
pub const MAX_INFO_CARD_PROPERTIES: usize = 4;
/// ELK's gaps in the hierarchy panel, in px (`ELK_NODE_SPACING`, `ELK_LAYER_SPACING` in the UI).
pub const MIN_ELK_NODE_SPACING: u32 = 5;
pub const MAX_ELK_NODE_SPACING: u32 = 200;
pub const MIN_ELK_LAYER_SPACING: u32 = 10;
pub const MAX_ELK_LAYER_SPACING: u32 = 400;
/// The deepest level from which a trace panel's waterfall may start closed.
pub const MAX_TRACE_COLLAPSE_DEPTH: u32 = 50;
/// Layers of one map (`MAX_LAYERS` in `ui/src/panels/map/options.ts`).
pub const MAX_MAP_LAYERS: usize = 4;
/// The result a map layer reads: 0 for all of them, else the n-th (`MAX_RESULT` in the UI).
pub const MAX_MAP_RESULT: u32 = 20;
/// Code pairs of one map layer (`MAX_ALIASES` in the UI).
pub const MAX_MAP_ALIASES: usize = 50;
/// Point sizes of a map layer in px (`POINT_SIZE` in the UI).
pub const MIN_MAP_POINT_SIZE: u32 = 2;
pub const MAX_MAP_POINT_SIZE: u32 = 40;
/// The distance in px below which the map bundles near points (`CLUSTER_DISTANCE` in the UI).
pub const MAX_MAP_CLUSTER_DISTANCE: u32 = 80;
/// Point sizes of the XY chart in px (`XY_SIZE` in the UI).
pub const MIN_XY_POINT_SIZE: u32 = 1;
pub const MAX_XY_POINT_SIZE: u32 = 40;
/// Fill strength of the XY chart's points in percent.
pub const MIN_XY_OPACITY: u32 = 5;
pub const MAX_XY_OPACITY: u32 = 100;

/// The panel types whose options this module checks.
pub const PANEL_TYPES: &[&str] = &[
    "timeseries",
    "stat",
    "bar",
    "table",
    "gauge",
    "bargauge",
    "piechart",
    "heatmap",
    "histogram",
    "xy",
    "trend",
    "state-timeline",
    "status-history",
    "text",
    "documents",
    "schema",
    "distribution",
    "document",
    "network",
    "hierarchy",
    "path",
    "map",
    "trace",
];

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Tone {
    Ok,
    Warn,
    Critical,
    Neutral,
    #[serde(rename = "chart-1")]
    Chart1,
    #[serde(rename = "chart-2")]
    Chart2,
    #[serde(rename = "chart-3")]
    Chart3,
    #[serde(rename = "chart-4")]
    Chart4,
    #[serde(rename = "chart-5")]
    Chart5,
    #[serde(rename = "chart-6")]
    Chart6,
    #[serde(rename = "chart-7")]
    Chart7,
    #[serde(rename = "chart-8")]
    Chart8,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum ThresholdMode {
    Absolute,
    Percentage,
}

/// A colour as the options store it: a theme tone (`chart-3`, `warn`), which follows light, dark
/// and contrast themes, or a free colour `#rrggbb` the user picked. A free colour is checked for
/// its form here; the editor checks its contrast against the panel.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ColorValue {
    #[allow(dead_code)]
    Tone(Tone),
    Free(String),
}

/// Whether a text is a free colour: `#` and six hex digits, either case.
fn is_hex_color(text: &str) -> bool {
    text.len() == 7 && text.starts_with('#') && text[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn check_color(what: &str, color: Option<&ColorValue>) -> Result<(), String> {
    match color {
        Some(ColorValue::Free(text)) if !is_hex_color(text) => {
            Err(format!("{what} must be a palette colour or a colour like #1a2b3c"))
        }
        _ => Ok(()),
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ThresholdStep {
    value: Option<f64>,
    #[allow(dead_code)]
    tone: Tone,
    /// A free colour for the step (`#rrggbb`); the tone stays for panels that only know tones.
    color: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Thresholds {
    #[allow(dead_code)]
    mode: ThresholdMode,
    steps: Vec<ThresholdStep>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
// The tones are checked by parsing; nothing reads them afterwards.
#[allow(dead_code)]
enum Mapping {
    Value { value: String, text: Option<String>, tone: Option<Tone> },
    Range { from: Option<f64>, to: Option<f64>, text: Option<String>, tone: Option<Tone> },
    Regex { pattern: String, text: Option<String>, tone: Option<Tone> },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum CellDisplay {
    Auto,
    ColorText,
    ColorBackground,
    Gauge,
    Link,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FieldOptions {
    unit: Option<String>,
    decimals: Option<u32>,
    min: Option<f64>,
    max: Option<f64>,
    thresholds: Option<Thresholds>,
    mappings: Option<Vec<Mapping>>,
    no_value: Option<String>,
    display_name: Option<String>,
    /// The series colour: a tone or a free `#rrggbb` (stored tones stay valid).
    color: Option<ColorValue>,
    /// How series are coloured when they have no colour of their own (absent: the palette).
    #[allow(dead_code)]
    color_scheme: Option<ColorScheme>,
    /// The series' own opacity in percent: its line, points and bars (the fill has its own).
    opacity: Option<u32>,
    /// Whether the time series draws its thresholds: as lines, as areas, or both (absent: off).
    #[allow(dead_code)]
    threshold_display: Option<ThresholdDisplay>,
    #[allow(dead_code)]
    cell_display: Option<CellDisplay>,
    link: Option<String>,
    width: Option<u32>,
    // The time series' graph style (`ui/src/panels/fieldConfig/graphStyle.ts`): field options,
    // so overrides set them per series. Every panel may store them (they stay when a panel
    // changes type); only the time series draws them. The choices are checked by parsing.
    #[allow(dead_code)]
    draw_style: Option<DrawStyle>,
    #[allow(dead_code)]
    line_interpolation: Option<Interpolation>,
    line_width: Option<u32>,
    #[allow(dead_code)]
    line_style: Option<LineStyle>,
    #[allow(dead_code)]
    fill: Option<Fill>,
    fill_opacity: Option<u32>,
    #[allow(dead_code)]
    gradient_mode: Option<Gradient>,
    #[allow(dead_code)]
    show_points: Option<ShowPoints>,
    point_size: Option<u32>,
    #[allow(dead_code)]
    connect_gaps: Option<ConnectGaps>,
    connect_gaps_below: Option<u64>,
    break_after: Option<u64>,
    #[allow(dead_code)]
    stack: Option<Stacking>,
    stack_group: Option<String>,
    #[allow(dead_code)]
    bar_alignment: Option<BarAlignment>,
    bar_width: Option<u32>,
    #[allow(dead_code)]
    comparison: Option<bool>,
    // The value axis (`ui/src/panels/fieldConfig/axisOptions.ts`): field options too, so an
    // override puts one field on the right axis. The choices are checked by parsing.
    #[allow(dead_code)]
    axis_placement: Option<AxisPlacement>,
    axis_label: Option<String>,
    axis_width: Option<u32>,
    #[allow(dead_code)]
    axis_grid: Option<AxisGrid>,
    #[allow(dead_code)]
    axis_color: Option<AxisColor>,
    #[allow(dead_code)]
    axis_line: Option<bool>,
    #[allow(dead_code)]
    axis_scale: Option<AxisScale>,
    axis_log_base: Option<u32>,
    #[allow(dead_code)]
    axis_centered_zero: Option<bool>,
    #[allow(dead_code)]
    axis_soft_min: Option<f64>,
    #[allow(dead_code)]
    axis_soft_max: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum MatcherType {
    Name,
    Regex,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Matcher {
    #[serde(rename = "type")]
    #[allow(dead_code)]
    kind: MatcherType,
    value: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Override {
    matcher: Matcher,
    #[serde(default)]
    properties: FieldOptions,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct FieldConfig {
    #[serde(default)]
    defaults: FieldOptions,
    #[serde(default)]
    overrides: Vec<Override>,
}

/// One closed set of names, as the options store them.
macro_rules! choice {
    ($name:ident { $($variant:ident = $text:literal),+ $(,)? }) => {
        #[derive(Debug, Deserialize)]
        enum $name {
            $(#[serde(rename = $text)] #[allow(dead_code)] $variant),+
        }
    };
}

choice!(LegendMode { List = "list", Table = "table", Hidden = "hidden" });
choice!(Placement { Bottom = "bottom", Right = "right" });
choice!(TooltipMode { Single = "single", All = "all", Hidden = "hidden" });
choice!(TooltipSort { None = "none", Asc = "asc", Desc = "desc" });
choice!(AxisPlacement { Auto = "auto", Left = "left", Right = "right", Hidden = "hidden" });
choice!(AxisGrid { Auto = "auto", On = "on", Off = "off" });
choice!(AxisColor { Text = "text", Series = "series" });
choice!(AxisScale { Linear = "linear", Log = "log", Symlog = "symlog" });
choice!(Reducer { Last = "last", Mean = "mean", Min = "min", Max = "max", Sum = "sum" });
choice!(ColorMode { None = "none", Value = "value", Background = "background" });
choice!(GraphMode { None = "none", Area = "area" });
choice!(TextMode { Auto = "auto", Value = "value", ValueAndName = "valueAndName", Name = "name" });
choice!(DisplayMode { Basic = "basic", Lcd = "lcd" });
choice!(Orientation { Horizontal = "horizontal", Vertical = "vertical" });
choice!(PieType { Pie = "pie", Donut = "donut" });
choice!(PieLabels { None = "none", Percent = "percent", Name = "name", Value = "value" });
choice!(LabelPlacement { Inside = "inside", Outside = "outside" });
choice!(PieLegendValue { Value = "value", Percent = "percent" });
choice!(CategoryLabels { Auto = "auto", Hidden = "hidden" });
choice!(ValueDisplay { Text = "text", Color = "color", Hidden = "hidden" });
choice!(NamePlacement { Left = "left", Top = "top", Hidden = "hidden" });
choice!(HeatmapMode { Calculate = "calculate", Buckets = "buckets" });
choice!(HeatmapScale { Linear = "linear", Sqrt = "sqrt" });
choice!(TextFormat { Markdown = "markdown", Plain = "plain" });
choice!(ColorBy { Label = "label", Property = "property", Community = "community", Component = "component" });
choice!(NodeColorScheme { Blues = "blues", Gyr = "gyr", Grays = "grays", Values = "values" });
choice!(ColorRange { Auto = "auto", Fixed = "fixed" });
choice!(ShowWhen { Selection = "selection", Always = "always", Never = "never" });
choice!(LabelMode { Zoom = "zoom", Always = "always", Selection = "selection" });
choice!(NodeShape { Circle = "circle", Square = "square", Diamond = "diamond" });
choice!(ClickAction { Details = "details", Variable = "variable", Expand = "expand" });
choice!(ClusterMode { Auto = "auto", Label = "label", Off = "off" });
choice!(HierarchyLayout { Kalzit = "kalzit", Elk = "elk" });
choice!(MapLayerKind { Points = "points", Areas = "areas" });
choice!(MapPlace { Auto = "auto", Coords = "coords", Geohash = "geohash", Lookup = "lookup" });
choice!(MapColor { Single = "single", Scale = "scale", Thresholds = "thresholds" });
choice!(MapOutlines { Regions = "regions", Countries = "countries", None = "none" });
choice!(MapFit { Data = "data", World = "world" });
choice!(MapEdges { Straight = "straight", None = "none" });
choice!(ElkDirection { Down = "down", Right = "right", Up = "up", Left = "left" });
choice!(ElkEdgeRouting { Orthogonal = "orthogonal", Polyline = "polyline" });
choice!(GraphLayout {
    Panel = "",
    Force = "force",
    Hierarchy = "hierarchy",
    Radial = "radial",
    Circular = "circular",
    Grid = "grid",
    Coordinates = "coordinates",
    Timeline = "timeline",
    Map = "map",
});
choice!(LayoutOrder { Label = "label", Name = "name", Degree = "degree" });
choice!(LayoutOrderDirection { Asc = "asc", Desc = "desc" });
choice!(LayoutLanes { Label = "label", One = "one" });
choice!(DrawStyle { Line = "line", Bars = "bars", Points = "points" });
choice!(Interpolation { Linear = "linear", Smooth = "smooth", StepBefore = "stepBefore", StepAfter = "stepAfter" });
choice!(LineStyle { Solid = "solid", Dashed = "dashed", Dotted = "dotted" });
choice!(Fill { None = "none", Solid = "solid", Hatch = "hatch" });
choice!(Gradient { None = "none", Opacity = "opacity", Hue = "hue", Scheme = "scheme" });
choice!(ShowPoints { Auto = "auto", Always = "always", Never = "never" });
choice!(ConnectGaps { Never = "never", Always = "always", Threshold = "threshold" });
choice!(Stacking { None = "none", Normal = "normal", Percent = "percent" });
choice!(BarAlignment { Before = "before", Center = "center", After = "after" });
choice!(ColorScheme {
    Palette = "palette",
    Single = "single",
    Thresholds = "thresholds",
    GreenYellowRed = "greenYellowRed",
    Blues = "blues",
    Grays = "grays",
});
choice!(ThresholdDisplay { Off = "off", Lines = "lines", Areas = "areas", LinesAndAreas = "linesAndAreas" });

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Legend {
    #[allow(dead_code)]
    mode: LegendMode,
    #[allow(dead_code)]
    placement: Placement,
    /// Calculations per series (`CALCS` or `p1` to `p99`), each once, at most six.
    #[serde(default)]
    values: Vec<String>,
    /// Width in px beside the drawing.
    width: Option<u32>,
    /// At most this many series named.
    limit: Option<u32>,
}

/// A time series stored its series name template under `legend` before the legend options.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum LegendOrTemplate {
    Template(String),
    Legend(Legend),
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Tooltip {
    #[allow(dead_code)]
    mode: TooltipMode,
    #[allow(dead_code)]
    sort: Option<TooltipSort>,
    #[allow(dead_code)]
    hide_zeros: Option<bool>,
    max_width: Option<u32>,
    max_height: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct TimeSeriesOptions {
    series_name: Option<String>,
    line_width: Option<u8>,
    legend: Option<LegendOrTemplate>,
    tooltip: Option<Tooltip>,
    show_legend: Option<bool>,
    unit: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct StatOptions {
    reducer: Option<Reducer>,
    color_mode: Option<ColorMode>,
    graph_mode: Option<GraphMode>,
    text_mode: Option<TextMode>,
    sparkline: Option<bool>,
    unit: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct BarOptions {
    show_values: Option<bool>,
    category_labels: Option<CategoryLabels>,
    legend: Option<Legend>,
    tooltip: Option<Tooltip>,
    unit: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct TableOptions {
    column_filters: Option<bool>,
    pagination: Option<bool>,
    page_size: Option<u32>,
    /// Dashboard variable a click on a row sets, and the column it takes (empty: the first).
    variable: Option<String>,
    variable_column: Option<String>,
    /// Style rules, for a table made from a graph (`panel_style`).
    style: Option<super::panel_style::GraphStyle>,
    footer: Option<TableFooter>,
}

/// The table's footer: one calculation per column, over all rows of the answer or only the rows
/// the column filters keep.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct TableFooter {
    show: Option<bool>,
    over: Option<FooterRows>,
    /// The calculation of every number column without one of its own.
    numbers: Option<String>,
    #[serde(default)]
    columns: Vec<FooterColumn>,
}

choice!(FooterRows { All = "all", Filtered = "filtered" });

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FooterColumn {
    /// The column's shown name or field name.
    column: String,
    calc: String,
}

/// Columns a footer names one by one.
const MAX_FOOTER_COLUMNS: usize = 100;

/// The calculations a table footer takes, by the names the legend, the footer and the steps share
/// (ParityEditors board, frame 3): `first` and `last` skip gaps, `firstRow` and `lastRow` take the
/// row, `stddev` and `variance` are the sample measures, `p1` to `p99`. The legend's own list
/// (`CALCS`) adds `maxTime`, which a footer row has no place for.
const FOOTER_CALCS: &[&str] = &[
    "last",
    "min",
    "max",
    "mean",
    "sum",
    "first",
    "delta",
    "deltaPercent",
    "range",
    "median",
    "stddev",
    "variance",
    "count",
    "distinct",
    "gaps",
    "lastRow",
    "firstRow",
];

fn is_footer_calc(text: &str) -> bool {
    FOOTER_CALCS.contains(&text)
        || text.strip_prefix('p').is_some_and(|n| {
            !n.starts_with('0') && n.len() <= 2 && n.parse::<u8>().is_ok_and(|p| (1..=99).contains(&p))
        })
}

fn check_footer(footer: Option<&TableFooter>) -> Result<(), String> {
    let Some(footer) = footer else { return Ok(()) };
    if let Some(calc) = &footer.numbers
        && !is_footer_calc(calc)
    {
        return Err(format!("options.footer.numbers: {calc} is not a calculation"));
    }
    if footer.columns.len() > MAX_FOOTER_COLUMNS {
        return Err(format!("options.footer.columns takes at most {MAX_FOOTER_COLUMNS} entries"));
    }
    let mut seen = std::collections::BTreeSet::new();
    for (i, c) in footer.columns.iter().enumerate() {
        check_text(&format!("options.footer.columns[{i}].column"), &c.column, MAX_TEXT_CHARS, false)?;
        if c.column.is_empty() {
            return Err(format!("options.footer.columns[{i}].column must not be empty"));
        }
        if !seen.insert(c.column.as_str()) {
            return Err(format!("options.footer.columns[{i}]: {} has a calculation already", c.column));
        }
        if !is_footer_calc(&c.calc) {
            return Err(format!("options.footer.columns[{i}].calc: {} is not a calculation", c.calc));
        }
    }
    Ok(())
}

choice!(TraceView { Auto = "auto", List = "list", Waterfall = "waterfall" });
choice!(TraceColumn {
    Root = "root",
    Spans = "spans",
    Services = "services",
    Duration = "duration",
    Start = "start",
    Status = "status",
});

/// The trace panel (docs/guide/traces.md): the list of traces or the waterfall of one.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct TraceOptions {
    view: Option<TraceView>,
    /// The list's columns after the trace id, each at most once.
    columns: Option<Vec<TraceColumn>>,
    chart: Option<bool>,
    /// Dashboard variable a click sets, and the span attribute it takes (empty: the trace id).
    variable: Option<String>,
    variable_source: Option<String>,
    /// Spans at this depth and below start closed; 0 opens everything.
    collapse_depth: Option<u32>,
    events: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct GaugeOptions {
    reducer: Option<Reducer>,
    show_threshold_markers: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct BarGaugeOptions {
    reducer: Option<Reducer>,
    display_mode: Option<DisplayMode>,
    orientation: Option<Orientation>,
    value_display: Option<ValueDisplay>,
    name_placement: Option<NamePlacement>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct PieOptions {
    pie_type: Option<PieType>,
    reducer: Option<Reducer>,
    labels: Option<PieLabels>,
    label_placement: Option<LabelPlacement>,
    legend: Option<Legend>,
    legend_values: Option<Vec<PieLegendValue>>,
    tooltip: Option<Tooltip>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct HeatmapOptions {
    mode: Option<HeatmapMode>,
    x_buckets: Option<u32>,
    y_buckets: Option<u32>,
    scale: Option<HeatmapScale>,
    tooltip: Option<Tooltip>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum XYMapping {
    Auto,
    Manual,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum XYShow {
    Points,
    Lines,
    Both,
}

/// The XY chart: fields by name, point sizes and how points are shown.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct XYOptions {
    mapping: Option<XYMapping>,
    x: Option<String>,
    y: Option<String>,
    series_by: Option<String>,
    size_by: Option<String>,
    color_by: Option<String>,
    size_min: Option<u32>,
    size_max: Option<u32>,
    show: Option<XYShow>,
    point_opacity: Option<u32>,
    legend: Option<Legend>,
    tooltip: Option<Tooltip>,
}

/// The Trend panel: a time series over an ascending number field.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct TrendOptions {
    x_field: Option<String>,
    legend: Option<Legend>,
    tooltip: Option<Tooltip>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct HistogramOptions {
    bucket_count: Option<u32>,
    bucket_size: Option<f64>,
    combine: Option<bool>,
    legend: Option<Legend>,
    tooltip: Option<Tooltip>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct StateOptions {
    legend: Option<Legend>,
    tooltip: Option<Tooltip>,
    /// Colour known state words (ok, down, ...) by their meaning; the UI defaults it to true.
    color_state_words: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
struct TextOptions {
    mode: Option<TextFormat>,
    content: Option<String>,
}

/// The schema panel has no options of its own.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NoOptions {}

/// The document explorer: the dashboard variable a click on a document or value sets, and the
/// field path it takes from the clicked document (empty: the clicked value, or `_id`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExplorerOptions {
    variable: Option<String>,
    variable_path: Option<String>,
    data_links: Option<Vec<DataLink>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DistributionOptions {
    path: Option<String>,
}

/// The network and hierarchy panels (`GraphPanelOptions`). The hierarchy panel never clusters
/// but stores `cluster` like the network, as its editor writes it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct GraphOptions {
    caption: Option<String>,
    color_by: Option<ColorBy>,
    color_property: Option<String>,
    color_scheme: Option<NodeColorScheme>,
    color_range: Option<ColorRange>,
    color_min: Option<f64>,
    color_max: Option<f64>,
    /// A palette tone per node label.
    label_colors: Option<std::collections::BTreeMap<String, Tone>>,
    /// A node shape per node label (`shapes.ts` in the UI).
    label_shapes: Option<std::collections::BTreeMap<String, NodeShape>>,
    size_by: Option<String>,
    size_min: Option<u32>,
    size_max: Option<u32>,
    edge_width_by: Option<String>,
    arrows: Option<ShowWhen>,
    edge_labels: Option<ShowWhen>,
    labels: Option<LabelMode>,
    label_top: Option<u32>,
    node_limit: Option<u32>,
    cluster: Option<ClusterMode>,
    time_property: Option<String>,
    explorer: Option<bool>,
    expand_limit: Option<u32>,
    click_action: Option<ClickAction>,
    click_details: Option<bool>,
    variable: Option<String>,
    variable_property: Option<String>,
    /// Kalzit's own layered layout or ELK, with ELK's settings (`elkLayout.ts` in the UI).
    hierarchy_layout: Option<HierarchyLayout>,
    elk_direction: Option<ElkDirection>,
    elk_node_spacing: Option<u32>,
    elk_layer_spacing: Option<u32>,
    elk_edge_routing: Option<ElkEdgeRouting>,
    /// The layout the panel opens with and its options (`layouts/` in the UI); empty keeps the
    /// panel type's own layout.
    layout: Option<GraphLayout>,
    layout_order: Option<LayoutOrder>,
    layout_order_direction: Option<LayoutOrderDirection>,
    layout_x: Option<String>,
    layout_y: Option<String>,
    layout_point: Option<String>,
    layout_axes: Option<bool>,
    /// The timeline's time property per node label.
    layout_time: Option<std::collections::BTreeMap<String, String>>,
    layout_lanes: Option<LayoutLanes>,
    /// Links stored before actions replaced them (0.8.4): still read, shown as actions.
    data_links: Option<Vec<DataLink>>,
    /// Actions on nodes (Graph084 board, frame 21): a dashboard, a page of Kalzit or an
    /// address, opened with properties of the node as parameters.
    actions: Option<Vec<NodeAction>>,
    /// Style rules on top of the basis above (`panel_style`).
    style: Option<super::panel_style::GraphStyle>,
    /// Nodes pinned for everyone with the panel, each where it was dragged to (0.8.1).
    pinned: Option<Vec<PinnedNode>>,
    /// Up to four properties per node label on the info card of a hovered node (0.8.1).
    info_card: Option<std::collections::BTreeMap<String, Vec<String>>>,
    /// The filter bar's filters and mode, saved with the panel for everyone (0.8.4,
    /// `graph_filters`).
    filters: Option<super::graph_filters::GraphFilters>,
    /// The time bar's sources, step, mode and playback, saved with the panel for everyone
    /// (0.8.4, `graph_timebar`); its range is a time filter in `filters`.
    time_bar: Option<super::graph_timebar::TimeBar>,
    /// "Große Ergebnisse" (Graph087, frame 15): the levels a held result is grouped by, the
    /// groups open when it loads (by their readable ids), and whether edges between open groups
    /// are bundled; saved for everyone.
    group_levels: Option<Vec<crate::graph_hold::groups::Level>>,
    open_on_load: Option<Vec<String>>,
    bundle_edges: Option<bool>,
}

/// The levels a graph panel groups a held result by (`groupLevels`); empty: by label. Options
/// that do not read as levels count as none.
pub fn graph_levels(options: &Value) -> Vec<crate::graph_hold::groups::Level> {
    options
        .get("groupLevels")
        .and_then(|v| serde_json::from_value::<Vec<crate::graph_hold::groups::Level>>(v.clone()).ok())
        .unwrap_or_default()
}

/// The levels of a panel: at most three, the first for all nodes, property keys and labels as
/// the other graph texts.
fn check_group_levels(levels: &[crate::graph_hold::groups::Level]) -> Result<(), String> {
    use crate::graph_hold::groups::{Level, MAX_LEVELS};
    if levels.len() > MAX_LEVELS {
        return Err(format!("options.groupLevels takes at most {MAX_LEVELS} levels"));
    }
    if matches!(levels.first(), Some(Level::Property { label: Some(_), .. })) {
        return Err("options.groupLevels takes a first level for all nodes".into());
    }
    for level in levels {
        if let Level::Property { key, label, .. } = level {
            check_text("options.groupLevels", key, MAX_GRAPH_TEXT_CHARS, false)?;
            if key.trim().is_empty() {
                return Err("options.groupLevels takes property keys that are not empty".into());
            }
            if let Some(label) = label {
                check_text("options.groupLevels", label, MAX_GRAPH_TEXT_CHARS, false)?;
            }
        }
    }
    Ok(())
}

/// A node pinned with the panel: its id and its place in the drawing's own units.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct PinnedNode {
    id: String,
    x: f64,
    y: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CardOptions {
    title_path: Option<String>,
    variable: Option<String>,
    variable_path: Option<String>,
    data_links: Option<Vec<DataLink>>,
}

/// A link from a document field or a node or edge property (`ui/src/panels/dataLinks.ts`): the
/// panel offers it where that field or property has a plain value, with `${__value}` (the value),
/// `${__field}` (the field) and dashboard variables filled in, URL-encoded, by the viewer's
/// browser. The address itself is fixed here: the scheme or the path never comes from a value.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DataLink {
    /// A dotted field path of a document panel, or a property key of a graph panel.
    field: String,
    title: String,
    url: String,
    #[allow(dead_code)]
    new_tab: Option<bool>,
}

/// An action on the nodes of a graph panel (`ui/src/panels/graph/actions.ts`). It only opens:
/// what the target shows is decided there, with the rights of the person. Values are filled in
/// URL-encoded by the viewer's browser; the scheme and the host are written out here and never
/// come from a value.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct NodeAction {
    title: String,
    /// The node label the action is offered for; empty or absent: every node.
    label: Option<String>,
    target: ActionTarget,
    /// The dashboard a `dashboard` action opens.
    dashboard_id: Option<String>,
    /// The address of a `page` (a path of this server) or `url` action, with `${name}`
    /// placeholders for its parameters and the dashboard's variables.
    url: Option<String>,
    #[serde(default)]
    params: Vec<ActionParam>,
    /// Passes the dashboard's time range on (`dashboard` and `page` actions).
    keep_time: Option<bool>,
    new_tab: Option<bool>,
    /// Offered on public links too; never for actions that lead into Kalzit.
    public: Option<bool>,
}

#[derive(Debug, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum ActionTarget {
    Dashboard,
    Page,
    Url,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActionParam {
    name: String,
    from: ActionSource,
    /// The node property a `property` parameter reads.
    property: Option<String>,
    /// The dashboard variable a `variable` parameter passes on.
    variable: Option<String>,
}

#[derive(Debug, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum ActionSource {
    Property,
    Caption,
    Label,
    Id,
    Variable,
}

/// Parameters per action.
pub const MAX_ACTION_PARAMS: usize = 10;

/// An action's address: a page of this server (`/...`, not `//host`) for `page`; `http://` or
/// `https://` with a written-out host, or `mailto:` with a written-out address, for `url`.
fn is_action_url(target: ActionTarget, url: &str) -> bool {
    if url.trim() != url || url.contains('\\') || url.chars().any(char::is_control) {
        return false;
    }
    match target {
        ActionTarget::Page => url.starts_with('/') && !url.starts_with("//") && !has_dot_segment(url),
        ActionTarget::Url => {
            let lower = url.to_ascii_lowercase();
            if let Some(rest) = lower.strip_prefix("mailto:") {
                let address = rest.split('?').next().unwrap_or_default();
                return !address.is_empty() && !address.contains('$');
            }
            (lower.starts_with("https://") || lower.starts_with("http://")) && is_data_link_url(url)
        }
        ActionTarget::Dashboard => false,
    }
}

/// Whether a page's path has a `.` or `..` segment, written out or percent-encoded (`%2e`): the
/// browser resolves them, and `/..//host` would leave this server.
fn has_dot_segment(url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    path.split('/').any(|segment| {
        let plain = segment.to_ascii_lowercase().replace("%2e", ".");
        plain == "." || plain == ".."
    })
}

fn check_actions(actions: Option<&Vec<NodeAction>>) -> Result<(), String> {
    let Some(actions) = actions else { return Ok(()) };
    if actions.len() > MAX_DATA_LINKS {
        return Err(format!("options.actions takes at most {MAX_DATA_LINKS} entries"));
    }
    for (i, action) in actions.iter().enumerate() {
        let at = format!("options.actions[{i}]");
        if action.title.trim().is_empty() {
            return Err(format!("{at}.title must not be empty"));
        }
        check_text(&format!("{at}.title"), &action.title, MAX_TEXT_CHARS, false)?;
        if let Some(label) = &action.label {
            check_text(&format!("{at}.label"), label, MAX_GRAPH_TEXT_CHARS, false)?;
        }
        match action.target {
            ActionTarget::Dashboard => {
                let id = action.dashboard_id.as_deref().unwrap_or_default();
                if id.trim().is_empty() || id.trim() != id {
                    return Err(format!("{at}.dashboardId must name a dashboard"));
                }
                check_text(&format!("{at}.dashboardId"), id, 64, false)?;
                if action.url.is_some() {
                    return Err(format!("{at}.url: a dashboard action opens its dashboard"));
                }
                if action.public == Some(true) {
                    return Err(format!("{at}.public: actions into Kalzit are never offered on public links"));
                }
            }
            target => {
                let url = action.url.as_deref().unwrap_or_default();
                check_text(&format!("{at}.url"), url, MAX_DATA_LINK_URL_CHARS, false)?;
                if !is_action_url(target, url) {
                    return Err(format!(
                        "{at}.url must be a path of this server for a page, or start with https://, http:// or mailto: with the host written out"
                    ));
                }
                if action.dashboard_id.is_some() {
                    return Err(format!("{at}.dashboardId: only a dashboard action names a dashboard"));
                }
                if target == ActionTarget::Page && action.public == Some(true) {
                    return Err(format!("{at}.public: actions into Kalzit are never offered on public links"));
                }
            }
        }
        if action.params.len() > MAX_ACTION_PARAMS {
            return Err(format!("{at}.params takes at most {MAX_ACTION_PARAMS} entries"));
        }
        let mut names = std::collections::HashSet::new();
        for (j, param) in action.params.iter().enumerate() {
            let at = format!("{at}.params[{j}]");
            let name = &param.name;
            let identifier = name.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
            if !identifier || name.chars().count() > MAX_GRAPH_TEXT_CHARS {
                return Err(format!(
                    "{at}.name must be a name of letters, digits and _ (up to {MAX_GRAPH_TEXT_CHARS})"
                ));
            }
            if !names.insert(name.as_str()) {
                return Err(format!("{at}.name {name} is used twice"));
            }
            let (needed, value) = match param.from {
                ActionSource::Property => (Some("property"), &param.property),
                ActionSource::Variable => (Some("variable"), &param.variable),
                _ => (None, &None),
            };
            if let Some(key) = needed {
                let text = value.as_deref().unwrap_or_default();
                if text.trim().is_empty() {
                    return Err(format!("{at}.{key} must not be empty"));
                }
                check_text(&format!("{at}.{key}"), text, MAX_GRAPH_TEXT_CHARS, false)?;
            }
        }
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PathOptions {
    caption: Option<String>,
    variable: Option<String>,
    variable_property: Option<String>,
    data_links: Option<Vec<DataLink>>,
}

/// One layer of the map panel (`MapLayer` in `ui/src/panels/map/options.ts`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct MapLayer {
    kind: Option<MapLayerKind>,
    result: Option<u32>,
    place: Option<MapPlace>,
    lat_field: Option<String>,
    lon_field: Option<String>,
    point_field: Option<String>,
    geohash_field: Option<String>,
    key_field: Option<String>,
    value_field: Option<String>,
    color: Option<MapColor>,
    size_from: Option<u32>,
    size_to: Option<u32>,
    caption: Option<String>,
    /// A key of the data and the ISO 3166-1 code it stands for (`UK` to `GB`).
    aliases: Option<std::collections::BTreeMap<String, String>>,
}

/// The map panel (`ui/src/panels/map/options.ts`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct MapOptions {
    layers: Option<Vec<MapLayer>>,
    outlines: Option<MapOutlines>,
    fit: Option<MapFit>,
    edges: Option<MapEdges>,
    cluster_distance: Option<u32>,
    legend: Option<Legend>,
    tooltip: Option<Tooltip>,
}

fn check_map(o: &MapOptions) -> Result<(), String> {
    check_legend(o.legend.as_ref())?;
    check_range("options.clusterDistance", o.cluster_distance, 0, MAX_MAP_CLUSTER_DISTANCE)?;
    let layers = o.layers.as_deref().unwrap_or_default();
    if layers.len() > MAX_MAP_LAYERS {
        return Err(format!("options.layers takes at most {MAX_MAP_LAYERS} layers"));
    }
    for (i, layer) in layers.iter().enumerate() {
        let at = |name: &str| format!("options.layers[{i}].{name}");
        for (name, text) in [
            ("latField", &layer.lat_field),
            ("lonField", &layer.lon_field),
            ("pointField", &layer.point_field),
            ("geohashField", &layer.geohash_field),
            ("keyField", &layer.key_field),
            ("valueField", &layer.value_field),
            ("caption", &layer.caption),
        ] {
            if let Some(text) = text {
                check_text(&at(name), text, MAX_GRAPH_TEXT_CHARS, false)?;
            }
        }
        check_range(&at("result"), layer.result, 0, MAX_MAP_RESULT)?;
        check_range(&at("sizeFrom"), layer.size_from, MIN_MAP_POINT_SIZE, MAX_MAP_POINT_SIZE)?;
        check_range(&at("sizeTo"), layer.size_to, MIN_MAP_POINT_SIZE, MAX_MAP_POINT_SIZE)?;
        if let (Some(from), Some(to)) = (layer.size_from, layer.size_to)
            && from > to
        {
            return Err(format!("{} must not be above {}", at("sizeFrom"), at("sizeTo")));
        }
        if let Some(aliases) = &layer.aliases {
            if aliases.len() > MAX_MAP_ALIASES {
                return Err(format!("{} takes at most {MAX_MAP_ALIASES} pairs", at("aliases")));
            }
            for (key, code) in aliases {
                if key.trim().is_empty() {
                    return Err(format!("{} takes no empty key", at("aliases")));
                }
                check_text(&at("aliases"), key, MAX_GRAPH_TEXT_CHARS, false)?;
                if !(2..=3).contains(&code.len()) || !code.bytes().all(|b| b.is_ascii_uppercase()) {
                    return Err(format!("{} maps to codes of two or three capital letters", at("aliases")));
                }
            }
        }
    }
    Ok(())
}

fn parse<T: DeserializeOwned>(what: &str, value: &Value) -> Result<T, String> {
    serde_json::from_value(value.clone()).map_err(|e| format!("{what}: {e}"))
}

/// Length in characters and, for one-line texts, no control characters.
fn check_text(what: &str, value: &str, max: usize, multiline: bool) -> Result<(), String> {
    if value.chars().count() > max {
        return Err(format!("{what} takes at most {max} characters"));
    }
    let control = |c: char| c.is_control() && !(multiline && matches!(c, '\n' | '\r' | '\t'));
    if value.chars().any(control) {
        return Err(format!("{what} contains control characters"));
    }
    Ok(())
}

fn check_range(what: &str, value: Option<u32>, min: u32, max: u32) -> Result<(), String> {
    match value {
        Some(v) if !(min..=max).contains(&v) => Err(format!("{what} must be {min} to {max}")),
        _ => Ok(()),
    }
}

/// Links a cell may open: web and mail addresses, paths on this server, or the cell's own value
/// (`${__value}`, checked again by the UI once filled in). `javascript:` and the like never pass.
/// A backslash is refused anywhere: browsers read `/\host` as `//host`, another site.
pub fn is_safe_link(link: &str) -> bool {
    let lower = link.trim_start().to_ascii_lowercase();
    !lower.contains('\\')
        && (["http://", "https://", "mailto:", "./", "?", "#", "${__value}"].iter().any(|p| lower.starts_with(p))
            || (lower.starts_with('/') && !lower.starts_with("//")))
}

/// A data link's address: `http://` or `https://` written out at the start, or a path on this
/// server (`/dashboards/...`, not `//host` or `/\host`). Nothing else, so `javascript:`,
/// `data:`, `mailto:` and an address that is only a placeholder never pass. The host is written
/// out: no `$` between `://` and the first `/`, `?` or `#`, so neither a value
/// (`https://${__value}/x`, `https://shop.example${__value}`) nor a variable chooses the site.
/// Variables may follow in the path, query and fragment; the browser checks the filled-in
/// address again.
fn is_data_link_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    if url.trim() != url || url.contains('\\') {
        return false;
    }
    if let Some(rest) = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")) {
        let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
        // A host must follow: "https://" alone or "https:///path" names none.
        return !authority.is_empty() && !authority.contains('$');
    }
    url.starts_with('/') && !url.starts_with("//")
}

/// The data links of a document or graph panel: at most `MAX_DATA_LINKS`, each with a field, a
/// title and a safe address.
fn check_data_links(links: Option<&Vec<DataLink>>, max_field: usize) -> Result<(), String> {
    let Some(links) = links else { return Ok(()) };
    if links.len() > MAX_DATA_LINKS {
        return Err(format!("options.dataLinks takes at most {MAX_DATA_LINKS} entries"));
    }
    for (i, link) in links.iter().enumerate() {
        let at = format!("options.dataLinks[{i}]");
        for (name, text, max) in [("field", &link.field, max_field), ("title", &link.title, MAX_TEXT_CHARS)] {
            if text.trim().is_empty() {
                return Err(format!("{at}.{name} must not be empty"));
            }
            check_text(&format!("{at}.{name}"), text, max, false)?;
        }
        check_text(&format!("{at}.url"), &link.url, MAX_DATA_LINK_URL_CHARS, false)?;
        if !is_data_link_url(&link.url) {
            return Err(format!("{at}.url must start with http://, https:// or / for a page of this server"));
        }
    }
    Ok(())
}

/// Largest compiled size of a pattern: the crate's own default. The syntax check keeps Unicode-wide
/// atoms to 100 (`pattern_syntax::MAX_WIDE`), which stays below it, so this limit never refuses a
/// pattern first; a hundred `\w` take most of it.
const MAX_PATTERN_BYTES: usize = 10 * (1 << 20);

/// Patterns use RE2 syntax, which the UI runs with a linear-time engine (re2js): no
/// backreferences or lookaround, so no pattern can make a page hang. Only syntax both engines
/// read alike passes (`pattern_syntax`), and one that does not compile here is not stored.
pub fn check_pattern(what: &str, pattern: &str) -> Result<(), String> {
    check_text(what, pattern, MAX_TEXT_CHARS, false)?;
    if super::pattern_syntax::refused_syntax(pattern) {
        return Err(format!("{what} is not a valid regular expression (RE2 syntax, no lookaround or backreferences)"));
    }
    regex::RegexBuilder::new(pattern)
        .size_limit(MAX_PATTERN_BYTES)
        .build()
        .map(|_| ())
        .map_err(|_| format!("{what} is not a valid regular expression (RE2 syntax, no lookaround or backreferences)"))
}

fn check_options(at: &str, o: &FieldOptions) -> Result<(), String> {
    if let Some(unit) = &o.unit {
        check_text(&format!("{at}.unit"), unit, MAX_UNIT_CHARS, false)?;
    }
    if let Some(d) = o.decimals
        && d > MAX_DECIMALS
    {
        return Err(format!("{at}.decimals must be 0 to {MAX_DECIMALS}"));
    }
    if let (Some(min), Some(max)) = (o.min, o.max)
        && min >= max
    {
        return Err(format!("{at}.min must be below max"));
    }
    if let Some(t) = &o.thresholds {
        let what = format!("{at}.thresholds.steps");
        if t.steps.is_empty() || t.steps.len() > MAX_THRESHOLD_STEPS {
            return Err(format!("{what} takes 1 to {MAX_THRESHOLD_STEPS} steps"));
        }
        if t.steps[0].value.is_some() {
            return Err(format!("{what}[0] is the base step and has no value"));
        }
        // Any order: the editor keeps a step in place while its value is typed, readers sort.
        if let Some(i) = t.steps.iter().skip(1).position(|step| step.value.is_none()) {
            return Err(format!("{what}[{}].value is required", i + 1));
        }
        for (i, step) in t.steps.iter().enumerate() {
            if let Some(color) = &step.color
                && !is_hex_color(color)
            {
                return Err(format!("{what}[{i}].color must be a colour like #1a2b3c"));
            }
        }
    }
    if let Some(mappings) = &o.mappings {
        if mappings.len() > MAX_MAPPINGS {
            return Err(format!("{at}.mappings takes at most {MAX_MAPPINGS} entries"));
        }
        for (i, m) in mappings.iter().enumerate() {
            let what = format!("{at}.mappings[{i}]");
            let (matched, text) = match m {
                Mapping::Value { value, text, .. } => (Some(value), text),
                Mapping::Regex { pattern, text, .. } => {
                    check_pattern(&format!("{what}.pattern"), pattern)?;
                    (Some(pattern), text)
                }
                Mapping::Range { from, to, text, .. } => {
                    if let (Some(from), Some(to)) = (from, to)
                        && from > to
                    {
                        return Err(format!("{what}.from must not be above to"));
                    }
                    (None, text)
                }
            };
            if let Some(matched) = matched {
                check_text(&format!("{what}.value"), matched, MAX_TEXT_CHARS, false)?;
            }
            if let Some(text) = text {
                check_text(&format!("{what}.text"), text, MAX_TEXT_CHARS, false)?;
            }
        }
    }
    if let Some(text) = &o.no_value {
        check_text(&format!("{at}.noValue"), text, MAX_NO_VALUE_CHARS, false)?;
    }
    if let Some(text) = &o.display_name {
        check_text(&format!("{at}.displayName"), text, MAX_TEXT_CHARS, false)?;
    }
    check_color(&format!("{at}.color"), o.color.as_ref())?;
    check_range(&format!("{at}.opacity"), o.opacity, 0, 100)?;
    if let Some(link) = &o.link {
        check_text(&format!("{at}.link"), link, MAX_LINK_CHARS, false)?;
        if !is_safe_link(link) {
            return Err(format!("{at}.link must be a web or mail address or a path on this server"));
        }
    }
    check_range(&format!("{at}.width"), o.width, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH)?;
    check_graph_style(at, o)?;
    check_axis(at, o)
}

/// The value axis' label, width and log base: the UI's bounds (`AXIS_LIMITS`).
fn check_axis(at: &str, o: &FieldOptions) -> Result<(), String> {
    if let Some(label) = &o.axis_label {
        check_text(&format!("{at}.axisLabel"), label, MAX_AXIS_LABEL_CHARS, false)?;
    }
    check_range(&format!("{at}.axisWidth"), o.axis_width, MIN_AXIS_WIDTH, MAX_AXIS_WIDTH)?;
    if let Some(base) = o.axis_log_base
        && !matches!(base, 2 | 10)
    {
        return Err(format!("{at}.axisLogBase must be 2 or 10"));
    }
    for (name, value) in [("axisSoftMin", o.axis_soft_min), ("axisSoftMax", o.axis_soft_max)] {
        if value.is_some_and(|v| !v.is_finite()) {
            return Err(format!("{at}.{name} must be a number"));
        }
    }
    Ok(())
}

/// The graph style's numbers and its stack group: the UI's bounds (`GRAPH_LIMITS`).
fn check_graph_style(at: &str, o: &FieldOptions) -> Result<(), String> {
    check_range(&format!("{at}.lineWidth"), o.line_width, 0, MAX_LINE_WIDTH)?;
    check_range(&format!("{at}.fillOpacity"), o.fill_opacity, 0, 100)?;
    check_range(&format!("{at}.pointSize"), o.point_size, MIN_POINT_SIZE, MAX_POINT_SIZE)?;
    check_range(&format!("{at}.barWidth"), o.bar_width, MIN_BAR_WIDTH, MAX_BAR_WIDTH)?;
    for (name, duration) in [("connectGapsBelow", o.connect_gaps_below), ("breakAfter", o.break_after)] {
        if let Some(ms) = duration
            && !(1..=MAX_GAP_DURATION_MS).contains(&ms)
        {
            return Err(format!("{at}.{name} must be 1 to {MAX_GAP_DURATION_MS} ms"));
        }
    }
    if let Some(group) = &o.stack_group {
        if group.is_empty() {
            return Err(format!("{at}.stackGroup must not be empty"));
        }
        check_text(&format!("{at}.stackGroup"), group, MAX_STACK_GROUP_CHARS, false)?;
    }
    Ok(())
}

/// Checks the shared field options of a panel.
fn check_field_config(value: &Value) -> Result<(), String> {
    let config: FieldConfig = parse("fieldConfig", value)?;
    check_options("fieldConfig.defaults", &config.defaults)?;
    if config.overrides.len() > MAX_OVERRIDES {
        return Err(format!("fieldConfig.overrides takes at most {MAX_OVERRIDES} entries"));
    }
    for (i, o) in config.overrides.iter().enumerate() {
        let at = format!("fieldConfig.overrides[{i}]");
        check_text(&format!("{at}.matcher.value"), &o.matcher.value, MAX_TEXT_CHARS, false)?;
        if matches!(o.matcher.kind, MatcherType::Regex) {
            check_pattern(&format!("{at}.matcher.value"), &o.matcher.value)?;
        }
        check_options(&format!("{at}.properties"), &o.properties)?;
    }
    Ok(())
}

/// The one-line texts of a graph panel, by their option name.
fn check_graph_texts(texts: &[(&str, &Option<String>)]) -> Result<(), String> {
    for (name, text) in texts {
        if let Some(text) = text {
            check_text(&format!("options.{name}"), text, MAX_GRAPH_TEXT_CHARS, false)?;
        }
    }
    Ok(())
}

fn check_legend(legend: Option<&Legend>) -> Result<(), String> {
    let Some(legend) = legend else { return Ok(()) };
    if legend.values.len() > MAX_LEGEND_VALUES {
        return Err(format!("options.legend.values takes at most {MAX_LEGEND_VALUES} entries"));
    }
    for (i, value) in legend.values.iter().enumerate() {
        if !is_calc(value) {
            return Err(format!("options.legend.values[{i}] is not a known calculation"));
        }
        if legend.values[..i].contains(value) {
            return Err("options.legend.values takes each value once".into());
        }
    }
    check_range("options.legend.width", legend.width, MIN_LEGEND_WIDTH, MAX_LEGEND_WIDTH)?;
    check_range("options.legend.limit", legend.limit, 1, MAX_LEGEND_LIMIT)
}

fn check_tooltip(tooltip: Option<&Tooltip>) -> Result<(), String> {
    let Some(tooltip) = tooltip else { return Ok(()) };
    check_range("options.tooltip.maxWidth", tooltip.max_width, MIN_TOOLTIP_SIZE, MAX_TOOLTIP_SIZE)?;
    check_range("options.tooltip.maxHeight", tooltip.max_height, MIN_TOOLTIP_SIZE, MAX_TOOLTIP_SIZE)
}

/// Checks a panel's `options` and `fieldConfig` when its type is one of `PANEL_TYPES`. Errors
/// name the place (`options.pageSize must be ...`).
pub fn check(kind: &str, options: &Value, field_config: &Value) -> Result<(), String> {
    if !PANEL_TYPES.contains(&kind) {
        return Ok(());
    }
    // The text, document and graph panels use no field options, but whatever they store (kept
    // when a panel changes type) is checked like the others.
    check_field_config(field_config)?;
    let unit = |unit: &Option<String>| match unit {
        Some(u) => check_text("options.unit", u, MAX_UNIT_CHARS, false),
        None => Ok(()),
    };
    match kind {
        "timeseries" => {
            let o: TimeSeriesOptions = parse("options", options)?;
            if let Some(name) = &o.series_name {
                check_text("options.seriesName", name, MAX_TEXT_CHARS, false)?;
            }
            match &o.legend {
                Some(LegendOrTemplate::Template(t)) => check_text("options.legend", t, MAX_TEXT_CHARS, false)?,
                Some(LegendOrTemplate::Legend(l)) => check_legend(Some(l))?,
                None => {}
            }
            check_tooltip(o.tooltip.as_ref())?;
            if let Some(w) = o.line_width
                && !(1..=3).contains(&w)
            {
                return Err("options.lineWidth must be 1 to 3".into());
            }
            unit(&o.unit)
        }
        "stat" => {
            let o: StatOptions = parse("options", options)?;
            unit(&o.unit)
        }
        "bar" => {
            let o: BarOptions = parse("options", options)?;
            check_legend(o.legend.as_ref())?;
            check_tooltip(o.tooltip.as_ref())?;
            unit(&o.unit)
        }
        "table" => {
            let o: TableOptions = parse("options", options)?;
            check_graph_texts(&[("variable", &o.variable)])?;
            if let Some(column) = &o.variable_column {
                check_text("options.variableColumn", column, MAX_TEXT_CHARS, false)?;
            }
            if let Some(style) = &o.style {
                super::panel_style::check("options.style", style)?;
            }
            check_footer(o.footer.as_ref())?;
            check_range("options.pageSize", o.page_size, 5, 1000)
        }
        "trace" => {
            let o: TraceOptions = parse("options", options)?;
            check_graph_texts(&[("variable", &o.variable)])?;
            if let Some(source) = &o.variable_source {
                check_text("options.variableSource", source, MAX_TEXT_CHARS, false)?;
            }
            if let Some(columns) = &o.columns {
                let kinds: Vec<_> = columns.iter().map(std::mem::discriminant).collect();
                if kinds.iter().enumerate().any(|(i, kind)| kinds[..i].contains(kind)) {
                    return Err("options.columns takes each column once".into());
                }
            }
            check_range("options.collapseDepth", o.collapse_depth, 0, MAX_TRACE_COLLAPSE_DEPTH)
        }
        "gauge" => parse::<GaugeOptions>("options", options).map(|_| ()),
        "bargauge" => parse::<BarGaugeOptions>("options", options).map(|_| ()),
        "piechart" => {
            let o: PieOptions = parse("options", options)?;
            if let Some(values) = &o.legend_values {
                let kinds: Vec<_> = values.iter().map(std::mem::discriminant).collect();
                if kinds.iter().enumerate().any(|(i, kind)| kinds[..i].contains(kind)) {
                    return Err("options.legendValues takes each value once".into());
                }
            }
            check_tooltip(o.tooltip.as_ref())?;
            check_legend(o.legend.as_ref())
        }
        "heatmap" => {
            let o: HeatmapOptions = parse("options", options)?;
            check_tooltip(o.tooltip.as_ref())?;
            check_range("options.xBuckets", o.x_buckets, 2, 200)?;
            check_range("options.yBuckets", o.y_buckets, 2, 100)
        }
        "histogram" => {
            let o: HistogramOptions = parse("options", options)?;
            check_range("options.bucketCount", o.bucket_count, 2, 200)?;
            if let Some(size) = o.bucket_size
                && size <= 0.0
            {
                return Err("options.bucketSize must be above 0".into());
            }
            check_tooltip(o.tooltip.as_ref())?;
            check_legend(o.legend.as_ref())
        }
        "xy" => {
            let o: XYOptions = parse("options", options)?;
            for (name, field) in
                [("x", &o.x), ("y", &o.y), ("seriesBy", &o.series_by), ("sizeBy", &o.size_by), ("colorBy", &o.color_by)]
            {
                if let Some(field) = field {
                    check_text(&format!("options.{name}"), field, MAX_TEXT_CHARS, false)?;
                }
            }
            check_range("options.sizeMin", o.size_min, MIN_XY_POINT_SIZE, MAX_XY_POINT_SIZE)?;
            check_range("options.sizeMax", o.size_max, MIN_XY_POINT_SIZE, MAX_XY_POINT_SIZE)?;
            if let (Some(min), Some(max)) = (o.size_min, o.size_max)
                && min > max
            {
                return Err("options.sizeMin must not be above options.sizeMax".into());
            }
            check_range("options.pointOpacity", o.point_opacity, MIN_XY_OPACITY, MAX_XY_OPACITY)?;
            check_legend(o.legend.as_ref())
        }
        "trend" => {
            let o: TrendOptions = parse("options", options)?;
            if let Some(field) = &o.x_field {
                check_text("options.xField", field, MAX_TEXT_CHARS, false)?;
            }
            check_legend(o.legend.as_ref())
        }
        "state-timeline" | "status-history" => {
            let o: StateOptions = parse("options", options)?;
            check_tooltip(o.tooltip.as_ref())?;
            check_legend(o.legend.as_ref())
        }
        "text" => {
            let o: TextOptions = parse("options", options)?;
            if let Some(content) = &o.content {
                check_text("options.content", content, MAX_CONTENT_CHARS, true)?;
            }
            Ok(())
        }
        "schema" => parse::<NoOptions>("options", options).map(|_| ()),
        "documents" => {
            let o: ExplorerOptions = parse("options", options)?;
            check_graph_texts(&[("variable", &o.variable)])?;
            check_data_links(o.data_links.as_ref(), MAX_FIELD_PATH_CHARS)?;
            match &o.variable_path {
                Some(path) => check_text("options.variablePath", path, MAX_FIELD_PATH_CHARS, false),
                None => Ok(()),
            }
        }
        "distribution" => {
            let o: DistributionOptions = parse("options", options)?;
            match &o.path {
                Some(path) => check_text("options.path", path, MAX_FIELD_PATH_CHARS, false),
                None => Ok(()),
            }
        }
        "document" => {
            let o: CardOptions = parse("options", options)?;
            check_graph_texts(&[("variable", &o.variable)])?;
            check_data_links(o.data_links.as_ref(), MAX_FIELD_PATH_CHARS)?;
            for (name, path) in [("titlePath", &o.title_path), ("variablePath", &o.variable_path)] {
                if let Some(path) = path {
                    check_text(&format!("options.{name}"), path, MAX_FIELD_PATH_CHARS, false)?;
                }
            }
            Ok(())
        }
        "network" | "hierarchy" => {
            let o: GraphOptions = parse("options", options)?;
            check_data_links(o.data_links.as_ref(), MAX_GRAPH_TEXT_CHARS)?;
            check_actions(o.actions.as_ref())?;
            check_graph_texts(&[
                ("caption", &o.caption),
                ("colorProperty", &o.color_property),
                ("sizeBy", &o.size_by),
                ("edgeWidthBy", &o.edge_width_by),
                ("timeProperty", &o.time_property),
                ("variable", &o.variable),
                ("variableProperty", &o.variable_property),
                ("layoutX", &o.layout_x),
                ("layoutY", &o.layout_y),
                ("layoutPoint", &o.layout_point),
            ])?;
            if let Some(times) = &o.layout_time {
                if times.len() > MAX_LAYOUT_TIME_LABELS {
                    return Err(format!("options.layoutTime takes at most {MAX_LAYOUT_TIME_LABELS} labels"));
                }
                for (label, property) in times {
                    check_text("options.layoutTime", label, MAX_GRAPH_TEXT_CHARS, false)?;
                    check_text("options.layoutTime", property, MAX_GRAPH_TEXT_CHARS, false)?;
                }
            }
            check_range("options.nodeLimit", o.node_limit, 1, MAX_NODE_LIMIT)?;
            check_range("options.expandLimit", o.expand_limit, 1, MAX_EXPAND_LIMIT)?;
            check_range("options.sizeMin", o.size_min, MIN_NODE_SIZE, MAX_NODE_SIZE)?;
            check_range("options.sizeMax", o.size_max, MIN_NODE_SIZE, MAX_NODE_SIZE)?;
            if let (Some(min), Some(max)) = (o.size_min, o.size_max)
                && min > max
            {
                return Err("options.sizeMin must not be above options.sizeMax".into());
            }
            check_range("options.labelTop", o.label_top, 0, MAX_LABEL_TOP)?;
            check_range("options.elkNodeSpacing", o.elk_node_spacing, MIN_ELK_NODE_SPACING, MAX_ELK_NODE_SPACING)?;
            check_range("options.elkLayerSpacing", o.elk_layer_spacing, MIN_ELK_LAYER_SPACING, MAX_ELK_LAYER_SPACING)?;
            if let (Some(min), Some(max)) = (o.color_min, o.color_max)
                && min >= max
            {
                return Err("options.colorMin must be below options.colorMax".into());
            }
            if let Some(colors) = &o.label_colors {
                if colors.len() > MAX_LABEL_COLORS {
                    return Err(format!("options.labelColors takes at most {MAX_LABEL_COLORS} labels"));
                }
                for label in colors.keys() {
                    check_text("options.labelColors", label, MAX_GRAPH_TEXT_CHARS, false)?;
                }
            }
            if let Some(shapes) = &o.label_shapes {
                if shapes.len() > MAX_LABEL_SHAPES {
                    return Err(format!("options.labelShapes takes at most {MAX_LABEL_SHAPES} labels"));
                }
                for label in shapes.keys() {
                    check_text("options.labelShapes", label, MAX_GRAPH_TEXT_CHARS, false)?;
                }
            }
            if let Some(style) = &o.style {
                super::panel_style::check("options.style", style)?;
            }
            if let Some(filters) = &o.filters {
                // The fixed bounds here; the admin's limits apply where a dashboard is saved
                // (`routes::dashboards`), so a limit lowered later never makes a panel unreadable.
                filters.check("options.filters", super::graph_filters::Limits::CEILING)?;
            }
            if let Some(time_bar) = &o.time_bar {
                time_bar.check("options.timeBar")?;
            }
            if let Some(pinned) = &o.pinned {
                if pinned.len() > MAX_PINNED_NODES {
                    return Err(format!("options.pinned takes at most {MAX_PINNED_NODES} nodes"));
                }
                let mut seen = std::collections::HashSet::new();
                for node in pinned {
                    let chars = node.id.chars().count();
                    if chars == 0 || chars > MAX_PINNED_ID_CHARS || node.id.chars().any(char::is_control) {
                        return Err(format!(
                            "options.pinned takes ids of 1 to {MAX_PINNED_ID_CHARS} characters without control characters"
                        ));
                    }
                    if !seen.insert(node.id.as_str()) {
                        return Err("options.pinned names each node once".into());
                    }
                    let within = |v: f64| v.is_finite() && v.abs() <= MAX_PINNED_COORDINATE;
                    if !within(node.x) || !within(node.y) {
                        return Err("options.pinned takes coordinates within 1e9 of zero".into());
                    }
                }
            }
            if let Some(levels) = &o.group_levels {
                check_group_levels(levels)?;
            }
            if let Some(open) = &o.open_on_load {
                if open.len() > MAX_OPEN_ON_LOAD {
                    return Err(format!("options.openOnLoad takes at most {MAX_OPEN_ON_LOAD} groups"));
                }
                let mut seen = std::collections::HashSet::new();
                for id in open {
                    let chars = id.chars().count();
                    if !id.starts_with("g:") || chars > MAX_GROUP_ID_CHARS || id.chars().any(char::is_control) {
                        return Err(format!(
                            "options.openOnLoad takes group ids (g:...) of up to {MAX_GROUP_ID_CHARS} characters"
                        ));
                    }
                    if !seen.insert(id.as_str()) {
                        return Err("options.openOnLoad names each group once".into());
                    }
                }
            }
            if let Some(cards) = &o.info_card {
                if cards.len() > MAX_LABEL_SHAPES {
                    return Err(format!("options.infoCard takes at most {MAX_LABEL_SHAPES} labels"));
                }
                for (label, properties) in cards {
                    check_text("options.infoCard", label, MAX_GRAPH_TEXT_CHARS, false)?;
                    if label.trim().is_empty() {
                        return Err("options.infoCard takes labels that are not empty".into());
                    }
                    if properties.len() > MAX_INFO_CARD_PROPERTIES {
                        return Err(format!(
                            "options.infoCard takes at most {MAX_INFO_CARD_PROPERTIES} properties per label"
                        ));
                    }
                    let mut seen = std::collections::HashSet::new();
                    for property in properties {
                        check_text("options.infoCard", property, MAX_GRAPH_TEXT_CHARS, false)?;
                        if property.trim().is_empty() || !seen.insert(property.as_str()) {
                            return Err("options.infoCard names each property once, none empty".into());
                        }
                    }
                }
            }
            Ok(())
        }
        "map" => check_map(&parse::<MapOptions>("options", options)?),
        "path" => {
            let o: PathOptions = parse("options", options)?;
            check_data_links(o.data_links.as_ref(), MAX_GRAPH_TEXT_CHARS)?;
            check_graph_texts(&[
                ("caption", &o.caption),
                ("variable", &o.variable),
                ("variableProperty", &o.variable_property),
            ])
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn field_config() -> Value {
        json!({
            "defaults": {
                "unit": "bytes", "decimals": 2, "min": 0, "max": 100,
                "thresholds": { "mode": "absolute", "steps": [
                    { "value": null, "tone": "ok" }, { "value": 70, "tone": "warn" }, { "value": 90, "tone": "critical" }
                ] },
                "mappings": [
                    { "type": "value", "value": "1", "text": "Up", "tone": "ok" },
                    { "type": "range", "from": null, "to": 0, "text": "Down" },
                    { "type": "regex", "pattern": "^err", "tone": "critical" }
                ],
                "noValue": "–", "displayName": "Speicher", "color": "chart-3"
            },
            "overrides": [
                { "matcher": { "type": "name", "value": "url" },
                  "properties": { "cellDisplay": "link", "link": "https://example.org/q?v=${__value}", "width": 120 } },
                { "matcher": { "type": "regex", "value": "^cpu" }, "properties": { "unit": "suffix:Kerne" } }
            ]
        })
    }

    #[test]
    fn valid_options_of_every_panel_pass() {
        let legend = json!({ "mode": "table", "placement": "right", "values": ["last", "max"] });
        let tooltip = json!({ "mode": "single" });
        for (kind, options) in [
            ("timeseries", json!({ "seriesName": "{{job}}", "lineWidth": 2, "legend": legend, "tooltip": tooltip })),
            ("timeseries", json!({ "unit": "ms", "legend": "{{job}}", "lineWidth": 1, "showLegend": false })),
            (
                "stat",
                json!({ "reducer": "max", "colorMode": "background", "graphMode": "area", "textMode": "valueAndName" }),
            ),
            ("stat", json!({ "reducer": "last", "unit": "B", "sparkline": true })),
            ("bar", json!({ "showValues": true, "legend": legend, "tooltip": tooltip })),
            ("bar", json!({ "categoryLabels": "hidden" })),
            ("table", json!({ "columnFilters": true, "pagination": true, "pageSize": 50 })),
            ("table", json!({})),
            (
                "table",
                json!({ "footer": { "show": true, "over": "filtered", "numbers": "sum", "columns": [
                    { "column": "Umsatz", "calc": "p95" },
                    { "column": "Kunde", "calc": "count" },
                    { "column": "Land", "calc": "firstRow" }
                ] } }),
            ),
            ("gauge", json!({ "reducer": "mean", "showThresholdMarkers": false })),
            ("bargauge", json!({ "reducer": "last", "displayMode": "lcd", "orientation": "vertical" })),
            ("bargauge", json!({ "valueDisplay": "color", "namePlacement": "top" })),
            ("piechart", json!({ "pieType": "donut", "reducer": "sum", "labels": "name", "legend": legend })),
            ("piechart", json!({ "labelPlacement": "outside", "legendValues": ["value"] })),
            ("piechart", json!({ "legendValues": ["percent", "value"] })),
            (
                "heatmap",
                json!({ "mode": "buckets", "xBuckets": 40, "yBuckets": 10, "scale": "sqrt", "tooltip": tooltip }),
            ),
            ("histogram", json!({ "bucketCount": 20, "bucketSize": 2.5, "combine": true })),
            ("state-timeline", json!({ "legend": legend, "tooltip": tooltip })),
            ("status-history", json!({})),
            ("status-history", json!({ "colorStateWords": false })),
            ("text", json!({ "mode": "markdown", "content": "# Umsatz\n\n$region <b>bleibt Text</b>" })),
            (
                "network",
                json!({
                    "caption": "name", "colorBy": "community", "sizeBy": "degree", "edgeWidthBy": "weight",
                    "nodeLimit": MAX_NODE_LIMIT, "cluster": "label", "timeProperty": "since", "explorer": true,
                    "expandLimit": MAX_EXPAND_LIMIT, "variable": "kunde", "variableProperty": "id"
                }),
            ),
            ("network", json!({ "sizeBy": "", "nodeLimit": 1, "expandLimit": 1, "cluster": "off" })),
            (
                "network",
                json!({
                    "colorBy": "property", "colorProperty": "umsatz", "colorScheme": "gyr", "colorRange": "fixed",
                    "colorMin": 0, "colorMax": 24800.5, "labelColors": { "Kunde": "chart-3", "Händler": "chart-8" },
                    "labelShapes": { "Kunde": "diamond", "Händler": "circle", "Produkt": "square" },
                    "sizeMin": MIN_NODE_SIZE, "sizeMax": MAX_NODE_SIZE, "arrows": "selection", "edgeLabels": "always",
                    "labels": "selection", "labelTop": MAX_LABEL_TOP, "clickAction": "expand", "clickDetails": false
                }),
            ),
            (
                "network",
                json!({
                    "pinned": [{ "id": "4:abc:1042", "x": -12.5, "y": 340.25 }, { "id": "17", "x": 0, "y": 0 }],
                    "infoCard": { "Kunde": ["kundennr", "stadt", "seit", "umsatz"], "Produkt": [] }
                }),
            ),
            ("hierarchy", json!({ "colorBy": "component", "cluster": "auto", "caption": "x".repeat(100) })),
            ("hierarchy", json!({})),
            (
                "hierarchy",
                json!({
                    "hierarchyLayout": "elk", "elkDirection": "right", "elkEdgeRouting": "polyline",
                    "elkNodeSpacing": MIN_ELK_NODE_SPACING, "elkLayerSpacing": MAX_ELK_LAYER_SPACING
                }),
            ),
            (
                "hierarchy",
                json!({
                    "hierarchyLayout": "kalzit", "elkDirection": "down", "elkEdgeRouting": "orthogonal",
                    "elkNodeSpacing": MAX_ELK_NODE_SPACING, "elkLayerSpacing": MIN_ELK_LAYER_SPACING
                }),
            ),
            (
                "network",
                json!({
                    "layout": "coordinates", "layoutOrder": "degree", "layoutOrderDirection": "desc",
                    "layoutX": "umsatz", "layoutY": "bestellungen", "layoutPoint": "standort", "layoutAxes": false,
                    "layoutTime": { "Kunde": "seit", "Produkt": "eingeführt" }, "layoutLanes": "one"
                }),
            ),
            ("network", json!({ "layout": "", "layoutTime": {} })),
            ("hierarchy", json!({ "layout": "timeline", "layoutOrder": "name", "layoutLanes": "label" })),
            ("network", json!({ "layout": "map", "layoutX": "laenge", "layoutY": "breite" })),
            ("path", json!({ "caption": "title", "variable": "", "variableProperty": "" })),
            ("path", json!({})),
        ] {
            check(kind, &options, &field_config()).unwrap_or_else(|e| panic!("{kind}: {e}"));
        }
    }

    #[test]
    fn unknown_panel_types_are_left_alone() {
        assert!(check("plugin-chart", &json!({ "anything": 1 }), &json!({ "free": true })).is_ok());
    }

    #[test]
    fn map_panels_check_their_layers() {
        let good = json!({
            "layers": [
                { "kind": "points", "place": "geohash", "geohashField": "zelle", "valueField": "umsatz",
                  "color": "scale", "sizeFrom": 4, "sizeTo": 16, "result": 1 },
                { "kind": "areas", "place": "lookup", "keyField": "land", "color": "thresholds",
                  "aliases": { "UK": "GB", "Deutschland": "DEU" } },
            ],
            "outlines": "countries",
            "fit": "world",
            "edges": "none",
            "clusterDistance": 0,
            "legend": { "mode": "hidden", "placement": "bottom", "values": [] },
            "tooltip": { "mode": "single" },
        });
        assert_eq!(check("map", &good, &json!({})), Ok(()));
        let long = "x".repeat(MAX_GRAPH_TEXT_CHARS + 1);
        let five: Vec<Value> = (0..5).map(|_| json!({ "kind": "points" })).collect();
        let many: serde_json::Map<String, Value> =
            (0..=MAX_MAP_ALIASES).map(|i| (format!("k{i}"), json!("DE"))).collect();
        for (options, place) in [
            (json!({ "layers": five }), "options.layers"),
            (json!({ "layers": [{ "kind": "lines" }] }), "options"),
            (json!({ "layers": [{ "place": "gazetteer" }] }), "options"),
            (json!({ "layers": [{ "tiles": "https://example.org" }] }), "options"),
            (json!({ "layers": [{ "result": MAX_MAP_RESULT + 1 }] }), "options.layers[0].result"),
            (json!({ "layers": [{ "sizeFrom": 1 }] }), "options.layers[0].sizeFrom"),
            (json!({ "layers": [{ "sizeFrom": 20, "sizeTo": 10 }] }), "options.layers[0].sizeFrom"),
            (json!({ "layers": [{ "keyField": long }] }), "options.layers[0].keyField"),
            (json!({ "layers": [{ "aliases": { "UK": "gb" } }] }), "options.layers[0].aliases"),
            (json!({ "layers": [{ "aliases": { "UK": "GBRX" } }] }), "options.layers[0].aliases"),
            (json!({ "layers": [{ "aliases": { " ": "GB" } }] }), "options.layers[0].aliases"),
            (json!({ "layers": [{ "aliases": many }] }), "options.layers[0].aliases"),
            (json!({ "clusterDistance": MAX_MAP_CLUSTER_DISTANCE + 1 }), "options.clusterDistance"),
            (json!({ "outlines": "tiles" }), "options"),
            (json!({ "tileUrl": "https://example.org/{z}/{x}/{y}.png" }), "options"),
        ] {
            let err = check("map", &options, &json!({})).unwrap_err();
            assert!(err.starts_with(place), "{options}: {err}");
        }
    }

    #[test]
    fn trace_panels_check_their_options() {
        for options in [
            json!({}),
            json!({ "view": "waterfall", "columns": ["root", "duration"], "chart": false, "events": true }),
            json!({ "variable": "trace_id", "variableSource": "order.id", "collapseDepth": 4 }),
            json!({ "collapseDepth": 0, "columns": [] }),
        ] {
            check("trace", &options, &json!({})).unwrap_or_else(|e| panic!("{options}: {e}"));
        }
        for (options, expect) in [
            (json!({ "view": "flame" }), "options"),
            (json!({ "columns": ["root", "root"] }), "each column once"),
            (json!({ "columns": ["colour"] }), "options"),
            (json!({ "collapseDepth": 51 }), "options.collapseDepth"),
            (json!({ "variable": "x".repeat(MAX_GRAPH_TEXT_CHARS + 1) }), "options.variable"),
            (json!({ "variableSource": "a\nb" }), "control characters"),
            (json!({ "colorByService": true }), "unknown field"),
        ] {
            let refused = check("trace", &options, &json!({})).unwrap_err();
            assert!(refused.contains(expect), "{options}: {refused}");
        }
    }

    #[test]
    fn document_panels_check_their_options() {
        for (kind, options) in [
            ("documents", json!({})),
            ("schema", json!({})),
            ("distribution", json!({ "path": "items[].price" })),
            ("distribution", json!({})),
            ("document", json!({ "titlePath": "customer.name" })),
            ("document", json!({ "titlePath": "", "variable": "kunde", "variablePath": "customer.id" })),
            ("documents", json!({ "variable": "kunde", "variablePath": "" })),
            ("table", json!({ "variable": "kunde", "variableColumn": "Kunden-ID" })),
        ] {
            check(kind, &options, &json!({})).unwrap_or_else(|e| panic!("{kind}: {e}"));
        }
        for (kind, options, expect) in [
            ("documents", json!({ "columns": 3 }), "unknown field"),
            ("documents", json!({ "variable": "x".repeat(MAX_GRAPH_TEXT_CHARS + 1) }), "options.variable"),
            ("documents", json!({ "variablePath": "a\nb" }), "control characters"),
            ("document", json!({ "variablePath": "t".repeat(MAX_FIELD_PATH_CHARS + 1) }), "options.variablePath"),
            ("table", json!({ "variableColumn": "a\tb" }), "control characters"),
            ("schema", json!({ "x": 1 }), "unknown field"),
            ("distribution", json!({ "path": "p".repeat(MAX_FIELD_PATH_CHARS + 1) }), "options.path"),
            ("distribution", json!({ "path": "a\nb" }), "options.path"),
            ("distribution", json!({ "path": 3 }), "options"),
            ("document", json!({ "titlePath": "t".repeat(MAX_FIELD_PATH_CHARS + 1) }), "options.titlePath"),
            ("document", json!({ "title": "x" }), "unknown field"),
        ] {
            let err = check(kind, &options, &json!({})).unwrap_err();
            assert!(err.contains(expect), "{kind} {options}: {err}");
        }
        assert!(check("documents", &json!({}), &json!({ "anything": 1 })).unwrap_err().contains("fieldConfig"));
    }

    #[test]
    fn node_actions_pass_and_stored_data_links_stay_readable() {
        let actions = json!([
            {
                "title": "Kunde im Detail", "label": "Kunde", "target": "dashboard", "dashboardId": "d-kunde",
                "params": [{ "name": "kunde", "from": "property", "property": "kundennr" }],
                "keepTime": true, "newTab": false
            },
            {
                "title": "Im CRM", "target": "url", "url": "https://crm.example/k/${kunde}?q=${region}",
                "params": [{ "name": "kunde", "from": "property", "property": "kundennr" },
                           { "name": "name", "from": "caption" }, { "name": "art", "from": "label" },
                           { "name": "knoten", "from": "id" }, { "name": "r", "from": "variable", "variable": "region" }],
                "newTab": true, "public": true
            },
            { "title": "Mail", "target": "url", "url": "mailto:vertrieb@example.org?subject=${name}",
              "params": [{ "name": "name", "from": "caption" }] },
            { "title": "Explore", "target": "page", "url": "/explore?k=${k}", "params": [{ "name": "k", "from": "id" }] }
        ]);
        for kind in ["network", "hierarchy"] {
            check(kind, &json!({ "actions": actions }), &json!({})).unwrap_or_else(|e| panic!("{kind}: {e}"));
            // A panel saved before actions keeps its data links readable, also next to actions.
            let links = json!([{ "field": "id", "title": "Open", "url": "/dashboards/x?var-id=${__value}" }]);
            check(kind, &json!({ "dataLinks": links }), &json!({})).unwrap_or_else(|e| panic!("{kind}: {e}"));
            check(kind, &json!({ "dataLinks": links, "actions": [] }), &json!({})).unwrap();
        }
        let too_many: Vec<Value> =
            (0..=MAX_DATA_LINKS).map(|i| json!({ "title": format!("a{i}"), "target": "page", "url": "/x" })).collect();
        let action = |patch: Value| {
            let mut a = json!({ "title": "t", "target": "url", "url": "https://a.example/x" });
            for (k, v) in patch.as_object().unwrap() {
                a[k] = v.clone();
            }
            json!({ "actions": [a] })
        };
        for (options, expect) in [
            (json!({ "actions": too_many }), "at most 20"),
            (action(json!({ "title": " " })), "actions[0].title"),
            (action(json!({ "url": "https://${host}/x" })), "actions[0].url"),
            (action(json!({ "url": "https://shop.example${v}" })), "actions[0].url"),
            (action(json!({ "url": "javascript:alert(1)" })), "actions[0].url"),
            (action(json!({ "url": "//evil.example/x" })), "actions[0].url"),
            (action(json!({ "url": "/x" })), "actions[0].url"),
            (action(json!({ "url": "mailto:${to}" })), "actions[0].url"),
            (action(json!({ "target": "page", "url": "https://a.example" })), "actions[0].url"),
            (action(json!({ "target": "page", "url": "/..//evil.example" })), "actions[0].url"),
            (action(json!({ "target": "page", "url": "/a/%2e%2e//evil.example" })), "actions[0].url"),
            (action(json!({ "target": "page", "url": "/a/%2E./b?x=1" })), "actions[0].url"),
            (action(json!({ "target": "page", "url": "/a/./b" })), "actions[0].url"),
            (action(json!({ "target": "page", "url": "/x", "public": true })), "actions[0].public"),
            (
                json!({ "actions": [{ "title": "t", "target": "dashboard", "dashboardId": "d", "public": true }] }),
                "public",
            ),
            (json!({ "actions": [{ "title": "t", "target": "dashboard" }] }), "dashboardId"),
            (action(json!({ "dashboardId": "d" })), "dashboardId"),
            (action(json!({ "params": [{ "name": "1x", "from": "id" }] })), "params[0].name"),
            (action(json!({ "params": [{ "name": "a", "from": "id" }, { "name": "a", "from": "label" }] })), "twice"),
            (action(json!({ "params": [{ "name": "a", "from": "property" }] })), "params[0].property"),
            (action(json!({ "params": [{ "name": "a", "from": "variable", "variable": "" }] })), "params[0].variable"),
            (action(json!({ "params": [{ "name": "a", "from": "query" }] })), "options"),
            (action(json!({ "target": "file" })), "options"),
            (action(json!({ "extra": 1 })), "options"),
        ] {
            let err = check("network", &options, &json!({})).unwrap_err();
            assert!(err.contains(expect), "{options}: {err}");
        }
    }

    #[test]
    fn data_links_of_document_and_graph_panels_pass() {
        let links = json!([
            { "field": "customer.id", "title": "Kunde", "url": "/dashboards/kunden?var-kunde=${__value}" },
            { "field": "sku", "title": "Shop", "url": "https://shop.example/p/${__value}?f=${__field}", "newTab": true },
            { "field": "x", "title": "Plain", "url": "HTTP://intranet/${kunde}", "newTab": false },
            { "field": "x", "title": "Query", "url": "https://a.example:8443?q=${__value}#${kunde}" },
        ]);
        for kind in ["documents", "document", "network", "hierarchy", "path"] {
            check(kind, &json!({ "dataLinks": links }), &json!({})).unwrap_or_else(|e| panic!("{kind}: {e}"));
            check(kind, &json!({ "dataLinks": [] }), &json!({})).unwrap_or_else(|e| panic!("{kind}: {e}"));
        }
        let most = json!(vec![json!({ "field": "a", "title": "t", "url": "/x" }); MAX_DATA_LINKS]);
        check("documents", &json!({ "dataLinks": most }), &json!({})).unwrap();
    }

    #[test]
    fn unsafe_or_oversized_data_links_are_refused_on_every_panel_type() {
        let link = |url: &str| json!({ "dataLinks": [{ "field": "id", "title": "Open", "url": url }] });
        let refused_urls = [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            " javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "mailto:a@example.org",
            "//evil.example/x",
            "/\\evil.example",
            "https:\\\\evil.example",
            "https://",
            "https:///path",
            "https:evil",
            "${__value}",
            "${target}/x",
            // A value or a variable in the host would choose the site.
            "https://${__value}/x",
            "https://shop.example${__value}",
            "http://$host/x",
            "https://user${__value}@shop.example/x",
            "https://shop.example:${port}/x",
            "https://?q=1",
            "x/y",
            "/a\nb",
            "/a\tb",
            "https://a.example/\u{7f}",
            "",
        ];
        for kind in ["documents", "document", "network", "hierarchy", "path"] {
            for url in refused_urls {
                let err = check(kind, &link(url), &json!({})).unwrap_err();
                assert!(err.contains("options.dataLinks[0].url"), "{kind} {url:?}: {err}");
            }
        }
        let long_url = format!("https://a.example/{}", "x".repeat(MAX_DATA_LINK_URL_CHARS));
        let too_many = json!(vec![json!({ "field": "a", "title": "t", "url": "/x" }); MAX_DATA_LINKS + 1]);
        for (kind, options, expect) in [
            ("documents", link(&long_url), "options.dataLinks[0].url"),
            ("documents", json!({ "dataLinks": too_many }), "at most 20"),
            ("document", json!({ "dataLinks": [{ "field": "", "title": "t", "url": "/x" }] }), "dataLinks[0].field"),
            ("network", json!({ "dataLinks": [{ "field": "id", "title": " ", "url": "/x" }] }), "dataLinks[0].title"),
            (
                "documents",
                json!({ "dataLinks": [{ "field": "p".repeat(MAX_FIELD_PATH_CHARS + 1), "title": "t", "url": "/x" }] }),
                "dataLinks[0].field",
            ),
            (
                "hierarchy",
                json!({ "dataLinks": [{ "field": "p".repeat(MAX_GRAPH_TEXT_CHARS + 1), "title": "t", "url": "/x" }] }),
                "dataLinks[0].field",
            ),
            (
                "path",
                json!({ "dataLinks": [{ "field": "id", "title": "x".repeat(MAX_TEXT_CHARS + 1), "url": "/x" }] }),
                "dataLinks[0].title",
            ),
            (
                "network",
                json!({ "dataLinks": [{ "field": "id", "title": "a\u{0}", "url": "/x" }] }),
                "control characters",
            ),
            (
                "network",
                json!({ "dataLinks": [{ "field": "id", "title": "t", "url": "/x", "target": "_top" }] }),
                "unknown field",
            ),
            ("document", json!({ "dataLinks": [{ "field": "id", "title": "t" }] }), "options"),
            ("documents", json!({ "dataLinks": "https://a.example" }), "options"),
        ] {
            let err = check(kind, &options, &json!({})).unwrap_err();
            assert!(err.contains(expect), "{kind} {options}: {err}");
        }
    }

    #[test]
    fn invalid_graph_options_are_refused_with_the_place() {
        let long = "x".repeat(MAX_GRAPH_TEXT_CHARS + 1);
        let too_many_shapes: serde_json::Map<String, Value> =
            (0..=MAX_LABEL_SHAPES).map(|i| (format!("L{i}"), json!("circle"))).collect();
        let too_many_cards: serde_json::Map<String, Value> =
            (0..=MAX_LABEL_SHAPES).map(|i| (format!("L{i}"), json!(["name"]))).collect();
        let pinned_twice = json!([{ "id": "a", "x": 0, "y": 0 }, { "id": "a", "x": 1, "y": 1 }]);
        let too_many_pinned: Vec<Value> =
            (0..=MAX_PINNED_NODES).map(|i| json!({ "id": i.to_string(), "x": 0, "y": 0 })).collect();
        for (kind, options, expect) in [
            ("network", json!({ "nodeLimit": 0 }), "options.nodeLimit"),
            ("network", json!({ "nodeLimit": MAX_NODE_LIMIT + 1 }), "options.nodeLimit"),
            ("network", json!({ "nodeLimit": 2.5 }), "options"),
            ("network", json!({ "nodeLimit": -1 }), "options"),
            ("network", json!({ "expandLimit": 0 }), "options.expandLimit"),
            ("hierarchy", json!({ "expandLimit": MAX_EXPAND_LIMIT + 1 }), "options.expandLimit"),
            ("network", json!({ "colorBy": "degree" }), "options"),
            ("network", json!({ "layout": "spiral" }), "options"),
            ("network", json!({ "layoutOrder": "size" }), "options"),
            ("network", json!({ "layoutLanes": "none" }), "options"),
            ("network", json!({ "layoutX": long }), "options.layoutX"),
            ("network", json!({ "layoutPoint": "a\tb" }), "options.layoutPoint"),
            ("hierarchy", json!({ "layoutTime": { "Kunde": long } }), "options.layoutTime"),
            ("network", json!({ "cluster": "always" }), "options"),
            ("network", json!({ "explorer": "yes" }), "options"),
            ("network", json!({ "caption": long }), "options.caption"),
            ("hierarchy", json!({ "sizeBy": long }), "options.sizeBy"),
            ("hierarchy", json!({ "edgeWidthBy": long }), "options.edgeWidthBy"),
            ("network", json!({ "timeProperty": "a\u{0}b" }), "control characters"),
            ("network", json!({ "variable": long }), "options.variable"),
            ("network", json!({ "variableProperty": long }), "options.variableProperty"),
            ("hierarchy", json!({ "layoutFoo": 1 }), "unknown field"),
            ("hierarchy", json!({ "hierarchyLayout": "radial" }), "options"),
            ("hierarchy", json!({ "elkDirection": "diagonal" }), "options"),
            ("hierarchy", json!({ "elkEdgeRouting": "splines" }), "options"),
            ("hierarchy", json!({ "elkNodeSpacing": MIN_ELK_NODE_SPACING - 1 }), "options.elkNodeSpacing"),
            ("hierarchy", json!({ "elkLayerSpacing": MAX_ELK_LAYER_SPACING + 1 }), "options.elkLayerSpacing"),
            ("network", json!({ "sizeMin": 1 }), "options.sizeMin"),
            ("network", json!({ "sizeMax": MAX_NODE_SIZE + 1 }), "options.sizeMax"),
            ("network", json!({ "sizeMin": 20, "sizeMax": 10 }), "options.sizeMin"),
            ("network", json!({ "labelTop": MAX_LABEL_TOP + 1 }), "options.labelTop"),
            ("network", json!({ "colorMin": 5, "colorMax": 5 }), "options.colorMin"),
            ("network", json!({ "colorScheme": "rainbow" }), "options"),
            ("network", json!({ "arrows": "sometimes" }), "options"),
            ("network", json!({ "clickAction": "delete" }), "options"),
            ("network", json!({ "labelColors": { "Kunde": "#ff0000" } }), "options"),
            ("network", json!({ "labelColors": { long.clone(): "chart-1" } }), "options.labelColors"),
            ("network", json!({ "labelShapes": { "Kunde": "star" } }), "options"),
            ("network", json!({ "labelShapes": { long.clone(): "square" } }), "options.labelShapes"),
            ("network", json!({ "labelShapes": too_many_shapes }), "options.labelShapes"),
            ("network", json!({ "pinned": pinned_twice }), "options.pinned"),
            ("network", json!({ "pinned": [{ "id": "", "x": 0, "y": 0 }] }), "options.pinned"),
            ("network", json!({ "pinned": [{ "id": "a\nb", "x": 0, "y": 0 }] }), "options.pinned"),
            ("network", json!({ "pinned": [{ "id": "a", "x": 1e12, "y": 0 }] }), "options.pinned"),
            ("network", json!({ "pinned": [{ "id": "a", "x": 0 }] }), "options"),
            ("network", json!({ "pinned": [{ "id": "a", "x": 0, "y": 0, "name": "A" }] }), "options"),
            ("network", json!({ "pinned": too_many_pinned }), "options.pinned"),
            ("network", json!({ "infoCard": { "K": ["a", "b", "c", "d", "e"] } }), "options.infoCard"),
            ("network", json!({ "infoCard": { "Kunde": [long.clone()] } }), "options.infoCard"),
            ("network", json!({ "infoCard": { "Kunde": "stadt" } }), "options"),
            ("network", json!({ "infoCard": { "Kunde": ["stadt", "stadt"] } }), "options.infoCard"),
            ("network", json!({ "infoCard": { "Kunde": [""] } }), "options.infoCard"),
            ("network", json!({ "infoCard": { "Kunde": ["  "] } }), "options.infoCard"),
            ("network", json!({ "infoCard": { "": ["name"] } }), "options.infoCard"),
            ("network", json!({ "infoCard": too_many_cards }), "options.infoCard"),
            ("network", json!({ "colorProperty": long }), "options.colorProperty"),
            ("path", json!({ "caption": long }), "options.caption"),
            ("path", json!({ "variable": long }), "options.variable"),
            ("path", json!({ "variableProperty": "a\nb" }), "control characters"),
            ("path", json!({ "nodeLimit": 10 }), "unknown field"),
            ("path", json!("caption"), "options"),
        ] {
            let err = check(kind, &options, &json!({})).unwrap_err();
            assert!(err.contains(expect), "{kind} {options}: {err}");
        }
        // Their field options are checked like those of every other panel.
        let odd = json!({ "defaults": { "decimals": 99 } });
        for kind in ["network", "hierarchy", "path"] {
            assert!(check(kind, &json!({}), &odd).unwrap_err().contains("fieldConfig"), "{kind}");
        }
    }

    #[test]
    fn invalid_options_are_refused_with_the_place() {
        for (kind, options, expect) in [
            ("table", json!({ "pageSize": 4 }), "options.pageSize"),
            ("table", json!({ "pageSize": 1001 }), "options.pageSize"),
            ("table", json!({ "rowColors": true }), "unknown field"),
            ("table", json!({ "footer": { "numbers": "average" } }), "options.footer.numbers"),
            ("table", json!({ "footer": { "numbers": "p0" } }), "options.footer.numbers"),
            ("table", json!({ "footer": { "numbers": "p100" } }), "options.footer.numbers"),
            ("table", json!({ "footer": { "numbers": "p05" } }), "options.footer.numbers"),
            ("table", json!({ "footer": { "over": "visible" } }), "options"),
            ("table", json!({ "footer": { "rows": 1 } }), "unknown field"),
            (
                "table",
                json!({ "footer": { "columns": [{ "column": "a", "calc": "sum" }, { "column": "a", "calc": "max" }] } }),
                "options.footer.columns[1]",
            ),
            ("table", json!({ "footer": { "columns": [{ "column": "", "calc": "sum" }] } }), "must not be empty"),
            ("table", json!({ "footer": { "columns": [{ "column": "a\u{7}", "calc": "sum" }] } }), "control"),
            ("table", json!({ "footer": { "columns": [{ "column": "a", "calc": "total" }] } }), "columns[0].calc"),
            ("timeseries", json!({ "lineWidth": 9 }), "options.lineWidth"),
            ("timeseries", json!({ "legend": { "mode": "grid", "placement": "bottom" } }), "options"),
            ("stat", json!({ "colorMode": "rainbow" }), "options"),
            ("heatmap", json!({ "xBuckets": 1 }), "options.xBuckets"),
            ("state-timeline", json!({ "colorStateWords": "yes" }), "options"),
            ("heatmap", json!({ "yBuckets": 500 }), "options.yBuckets"),
            ("histogram", json!({ "bucketSize": 0 }), "options.bucketSize"),
            ("histogram", json!({ "bucketCount": 1000 }), "options.bucketCount"),
            ("xy", json!({ "sizeMin": 0 }), "options.sizeMin"),
            ("xy", json!({ "sizeMax": MAX_XY_POINT_SIZE + 1 }), "options.sizeMax"),
            ("xy", json!({ "sizeMin": 9, "sizeMax": 3 }), "options.sizeMin"),
            ("xy", json!({ "pointOpacity": 0 }), "options.pointOpacity"),
            ("xy", json!({ "show": "bars" }), "options"),
            ("xy", json!({ "mapping": "guess" }), "options"),
            ("xy", json!({ "x": "x".repeat(MAX_TEXT_CHARS + 1) }), "options.x"),
            ("xy", json!({ "colorBy": "a\u{0}" }), "control characters"),
            ("xy", json!({ "zoom": true }), "unknown field"),
            ("trend", json!({ "xField": "x".repeat(MAX_TEXT_CHARS + 1) }), "options.xField"),
            ("trend", json!({ "sortX": true }), "unknown field"),
            (
                "bar",
                json!({ "legend": { "mode": "list", "placement": "bottom", "values": ["last", "min", "max", "mean", "last"] } }),
                "legend.values",
            ),
            ("text", json!({ "content": "x".repeat(MAX_CONTENT_CHARS + 1) }), "options.content"),
            ("text", json!({ "html": "<script>" }), "unknown field"),
            ("gauge", json!({ "reducer": "median" }), "options"),
            ("bar", json!({ "categoryLabels": "rotated" }), "options"),
            ("bargauge", json!({ "valueDisplay": "glow" }), "options"),
            ("bargauge", json!({ "namePlacement": "right" }), "options"),
            ("piechart", json!({ "labelPlacement": "center" }), "options"),
            ("piechart", json!({ "legendValues": ["max"] }), "options"),
            ("piechart", json!({ "legendValues": ["value", "percent", "value"] }), "options.legendValues"),
            ("piechart", json!({ "legendValues": ["percent", "percent"] }), "options.legendValues"),
        ] {
            let err = check(kind, &options, &json!({})).unwrap_err();
            assert!(err.contains(expect), "{kind} {options}: {err}");
        }
    }

    #[test]
    fn legend_values_tooltip_details_and_axes_pass_at_their_bounds() {
        let legend = json!({
            "mode": "table", "placement": "right", "width": MAX_LEGEND_WIDTH, "limit": 1,
            "values": ["last", "sum", "p95", "p1", "p99", "lastRow"],
        });
        let tooltip = json!({ "mode": "all", "sort": "desc", "hideZeros": true, "maxWidth": MIN_TOOLTIP_SIZE, "maxHeight": MAX_TOOLTIP_SIZE });
        for kind in ["timeseries", "bar"] {
            check(kind, &json!({ "legend": legend, "tooltip": tooltip }), &json!({})).unwrap();
        }
        for calc in CALCS {
            check(
                "timeseries",
                &json!({ "legend": { "mode": "list", "placement": "bottom", "values": [calc] } }),
                &json!({}),
            )
            .unwrap();
        }
        let axes = json!({
            "axisPlacement": "right", "axisLabel": "a".repeat(MAX_AXIS_LABEL_CHARS), "axisWidth": MIN_AXIS_WIDTH,
            "axisGrid": "off", "axisColor": "series", "axisLine": true, "axisScale": "symlog", "axisLogBase": 2,
            "axisCenteredZero": true, "axisSoftMin": -5.5, "axisSoftMax": 100,
        });
        let config = json!({
            "defaults": { "axisScale": "log", "axisLogBase": 10, "axisWidth": MAX_AXIS_WIDTH },
            "overrides": [{ "matcher": { "type": "name", "value": "Bestellungen" }, "properties": axes }],
        });
        for kind in ["timeseries", "bar", "histogram"] {
            check(kind, &json!({}), &config).unwrap();
        }
        let cleared = json!({ "overrides": [{ "matcher": { "type": "name", "value": "a" }, "properties": { "axisPlacement": null, "axisScale": null } }] });
        check("timeseries", &json!({}), &cleared).unwrap();
    }

    #[test]
    fn invalid_legend_values_tooltips_and_axes_are_refused_with_the_place() {
        let legend = |extra: Value| {
            let mut l = json!({ "mode": "list", "placement": "right" });
            l.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            json!({ "legend": l })
        };
        for (options, expect) in [
            (legend(json!({ "values": ["last", "min", "max", "mean", "sum", "first", "range"] })), "at most 6"),
            (legend(json!({ "values": ["sum", "sum"] })), "each value once"),
            (legend(json!({ "values": ["total"] })), "legend.values[0]"),
            (legend(json!({ "values": ["p0"] })), "legend.values[0]"),
            (legend(json!({ "values": ["p100"] })), "legend.values[0]"),
            (legend(json!({ "values": ["p095"] })), "legend.values[0]"),
            (legend(json!({ "values": ["p+5"] })), "legend.values[0]"),
            (legend(json!({ "values": ["lastNotNull"] })), "legend.values[0]"),
            (legend(json!({ "width": MIN_LEGEND_WIDTH - 1 })), "options.legend.width"),
            (legend(json!({ "limit": 0 })), "options.legend.limit"),
            (legend(json!({ "limit": MAX_LEGEND_LIMIT + 1 })), "options.legend.limit"),
            (json!({ "tooltip": { "mode": "all", "sort": "random" } }), "options"),
            (json!({ "tooltip": { "mode": "all", "maxWidth": MIN_TOOLTIP_SIZE - 1 } }), "options.tooltip.maxWidth"),
            (json!({ "tooltip": { "mode": "all", "maxHeight": MAX_TOOLTIP_SIZE + 1 } }), "options.tooltip.maxHeight"),
            (json!({ "tooltip": { "mode": "all", "glow": true } }), "unknown field"),
        ] {
            let err = check("timeseries", &options, &json!({})).unwrap_err();
            assert!(err.contains(expect), "{options}: {err}");
        }
        for (key, value, expect) in [
            ("axisPlacement", json!("top"), "fieldConfig"),
            ("axisLabel", json!("a".repeat(MAX_AXIS_LABEL_CHARS + 1)), "defaults.axisLabel"),
            ("axisLabel", json!("a\nb"), "control characters"),
            ("axisWidth", json!(MIN_AXIS_WIDTH - 1), "defaults.axisWidth"),
            ("axisWidth", json!(MAX_AXIS_WIDTH + 1), "defaults.axisWidth"),
            ("axisGrid", json!(true), "fieldConfig"),
            ("axisColor", json!("accent"), "fieldConfig"),
            ("axisScale", json!("sqrt"), "fieldConfig"),
            ("axisLogBase", json!(3), "defaults.axisLogBase"),
            ("axisSoftMin", json!("low"), "fieldConfig"),
        ] {
            let config = json!({ "defaults": { key: value.clone() } });
            let err = check("timeseries", &json!({}), &config).unwrap_err();
            assert!(err.contains(expect), "{key} = {value}: {err}");
        }
    }

    #[test]
    fn invalid_and_oversized_field_options_are_refused() {
        let with = |path: &str, value: Value| {
            // Sets the value at the path, adding the last key when the sample does not have it.
            let mut config = field_config();
            let (parent, key) = path.rsplit_once('/').unwrap();
            match config.pointer_mut(parent).unwrap() {
                Value::Object(map) => {
                    map.insert(key.to_string(), value);
                }
                Value::Array(items) => items[key.parse::<usize>().unwrap()] = value,
                other => panic!("{parent} is {other}"),
            }
            check("stat", &json!({}), &config)
        };
        for (path, value, expect) in [
            ("/defaults/unit", json!("x".repeat(MAX_UNIT_CHARS + 1)), "defaults.unit"),
            ("/defaults/decimals", json!(11), "defaults.decimals"),
            ("/defaults/decimals", json!(-1), "fieldConfig"),
            ("/defaults/min", json!(100), "min must be below max"),
            ("/defaults/thresholds/steps/0/value", json!(5), "base step"),
            ("/defaults/thresholds/steps/1/value", Value::Null, "steps[1].value"),
            ("/defaults/thresholds/steps", json!([]), "1 to 20"),
            ("/defaults/thresholds/steps/1/tone", json!("pink"), "fieldConfig"),
            ("/defaults/mappings/1/from", json!(5), "from must not be above"),
            ("/defaults/mappings/0/type", json!("special"), "fieldConfig"),
            ("/defaults/mappings/0/text", json!("x".repeat(MAX_TEXT_CHARS + 1)), "mappings[0].text"),
            ("/defaults/mappings/2/pattern", json!("a\u{7}b"), "control characters"),
            ("/defaults/noValue", json!("x".repeat(MAX_NO_VALUE_CHARS + 1)), "noValue"),
            ("/defaults/color", json!("#ff00"), "defaults.color must be a palette colour"),
            ("/defaults/color", json!("red"), "defaults.color must be a palette colour"),
            ("/defaults/color", json!(7), "fieldConfig"),
            ("/defaults/thresholds/steps/1/color", json!("#12345g"), "steps[1].color"),
            ("/overrides/0/properties/link", json!("javascript:alert(1)"), "link must be"),
            ("/overrides/0/properties/link", json!("//evil.example/x"), "link must be"),
            ("/overrides/0/properties/width", json!(10), "width must be"),
            ("/overrides/0/properties/cellDisplay", json!("sparkline"), "fieldConfig"),
            ("/overrides/1/matcher/type", json!("type"), "fieldConfig"),
            ("/overrides/1/properties/colour", json!("red"), "unknown field"),
        ] {
            let err = with(path, value.clone()).unwrap_err();
            assert!(err.contains(expect), "{path} = {value}: {err}");
        }
        let many = |n: usize, item: Value| vec![item; n];
        let mut config = field_config();
        config["defaults"]["mappings"] = json!(many(MAX_MAPPINGS + 1, json!({ "type": "value", "value": "1" })));
        assert!(check("stat", &json!({}), &config).unwrap_err().contains("at most 100"));
        let mut config = field_config();
        config["overrides"] =
            json!(many(MAX_OVERRIDES + 1, json!({ "matcher": { "type": "name", "value": "a" }, "properties": {} })));
        assert!(check("stat", &json!({}), &config).unwrap_err().contains("at most 50"));
        let mut steps = vec![json!({ "value": null, "tone": "ok" })];
        steps.extend((0..MAX_THRESHOLD_STEPS).map(|i| json!({ "value": i, "tone": "warn" })));
        let mut config = field_config();
        config["defaults"]["thresholds"]["steps"] = json!(steps);
        assert!(check("stat", &json!({}), &config).unwrap_err().contains("1 to 20"));
    }

    #[test]
    fn graph_styles_pass_at_their_bounds_per_series() {
        let style = json!({
            "drawStyle": "bars", "lineInterpolation": "stepBefore", "lineWidth": MAX_LINE_WIDTH,
            "lineStyle": "dashed", "fill": "hatch", "fillOpacity": 100, "gradientMode": "scheme",
            "showPoints": "never", "pointSize": MAX_POINT_SIZE, "connectGaps": "threshold",
            "connectGapsBelow": MAX_GAP_DURATION_MS, "breakAfter": 1, "stack": "percent",
            "stackGroup": "g".repeat(MAX_STACK_GROUP_CHARS), "barAlignment": "after",
            "barWidth": MIN_BAR_WIDTH, "comparison": true
        });
        let lowest = json!({
            "lineWidth": 0, "fillOpacity": 0, "pointSize": MIN_POINT_SIZE, "barWidth": MAX_BAR_WIDTH,
            "drawStyle": "points", "lineInterpolation": "smooth", "fill": "none", "gradientMode": "hue",
            "stack": "none", "connectGaps": "always", "showPoints": "auto", "barAlignment": "center"
        });
        let config = json!({
            "defaults": style,
            "overrides": [
                { "matcher": { "type": "name", "value": "previous" }, "properties": lowest },
                { "matcher": { "type": "regex", "value": "^p" },
                  "properties": { "comparison": null, "lineStyle": null, "stack": "normal", "stackGroup": "B" } }
            ]
        });
        check("timeseries", &json!({}), &config).unwrap();
    }

    #[test]
    fn graph_styles_out_of_bounds_are_refused_with_the_place() {
        for (key, value, expect) in [
            ("lineWidth", json!(MAX_LINE_WIDTH + 1), "defaults.lineWidth"),
            ("lineWidth", json!(-1), "fieldConfig"),
            ("lineWidth", json!(1.5), "fieldConfig"),
            ("fillOpacity", json!(101), "defaults.fillOpacity"),
            ("pointSize", json!(0), "defaults.pointSize"),
            ("pointSize", json!(MAX_POINT_SIZE + 1), "defaults.pointSize"),
            ("barWidth", json!(MIN_BAR_WIDTH - 1), "defaults.barWidth"),
            ("barWidth", json!(MAX_BAR_WIDTH + 1), "defaults.barWidth"),
            ("connectGapsBelow", json!(0), "defaults.connectGapsBelow"),
            ("breakAfter", json!(MAX_GAP_DURATION_MS + 1), "defaults.breakAfter"),
            ("stackGroup", json!(""), "defaults.stackGroup"),
            ("stackGroup", json!("g".repeat(MAX_STACK_GROUP_CHARS + 1)), "defaults.stackGroup"),
            ("stackGroup", json!("a\nb"), "control characters"),
            ("drawStyle", json!("area"), "fieldConfig"),
            ("lineInterpolation", json!("cubic"), "fieldConfig"),
            ("lineStyle", json!("dashdot"), "fieldConfig"),
            ("fill", json!("gradient"), "fieldConfig"),
            ("gradientMode", json!("rainbow"), "fieldConfig"),
            ("showPoints", json!(true), "fieldConfig"),
            ("connectGaps", json!(true), "fieldConfig"),
            ("stack", json!("stacked"), "fieldConfig"),
            ("barAlignment", json!(-1), "fieldConfig"),
            ("comparison", json!("yes"), "fieldConfig"),
        ] {
            let config = json!({ "defaults": { key: value.clone() } });
            let err = check("timeseries", &json!({}), &config).unwrap_err();
            assert!(err.contains(expect), "{key} = {value}: {err}");
        }
        // Overrides are checked the same way.
        let config = json!({ "overrides": [{ "matcher": { "type": "name", "value": "a" }, "properties": { "pointSize": 99 } }] });
        assert!(check("timeseries", &json!({}), &config).unwrap_err().contains("overrides[0].properties.pointSize"));
    }

    #[test]
    fn colours_schemes_and_series_overrides_pass() {
        let config = json!({
            "defaults": {
                "colorScheme": "thresholds", "color": "#6AA3D8", "opacity": 85, "thresholdDisplay": "linesAndAreas",
                "thresholds": { "mode": "absolute", "steps": [
                    { "value": null, "tone": "neutral", "color": "#8a8a93" }, { "value": 80, "tone": "warn" },
                    { "value": 95, "tone": "critical", "color": "#e0115f" }
                ] }
            },
            "overrides": [
                { "matcher": { "type": "name", "value": "Umsatz" },
                  "properties": { "color": "chart-2", "lineStyle": "solid", "opacity": 100 } },
                { "matcher": { "type": "name", "value": "Vortag" },
                  "properties": { "color": "#4fb3a9", "lineStyle": "dashed", "opacity": 0 } }
            ]
        });
        assert_eq!(check("timeseries", &json!({}), &config), Ok(()));
        for scheme in ["palette", "single", "thresholds", "greenYellowRed", "blues", "grays"] {
            let config = json!({ "defaults": { "colorScheme": scheme } });
            assert_eq!(check("timeseries", &json!({}), &config), Ok(()), "{scheme}");
        }
        // Stored tones stay valid as they were.
        assert_eq!(check("stat", &json!({}), &json!({ "defaults": { "color": "ok" } })), Ok(()));
    }

    #[test]
    fn colour_options_out_of_bounds_are_refused_with_the_place() {
        for (key, value, expect) in [
            ("opacity", json!(101), "defaults.opacity"),
            ("opacity", json!(-1), "fieldConfig"),
            ("colorScheme", json!("rainbow"), "fieldConfig"),
            ("thresholdDisplay", json!("dots"), "fieldConfig"),
            ("color", json!("#GGGGGG"), "defaults.color"),
            ("color", json!("#1234567"), "defaults.color"),
            ("color", json!(" #123456"), "defaults.color"),
        ] {
            let config = json!({ "defaults": { key: value.clone() } });
            let err = check("timeseries", &json!({}), &config).unwrap_err();
            assert!(err.contains(expect), "{key} = {value}: {err}");
        }
        let config = json!({ "overrides": [{ "matcher": { "type": "name", "value": "a" }, "properties": { "color": "#abc" } }] });
        assert!(check("timeseries", &json!({}), &config).unwrap_err().contains("overrides[0].properties.color"));
    }

    #[test]
    fn older_time_series_keep_their_line_width_option() {
        check("timeseries", &json!({ "lineWidth": 3 }), &json!({})).unwrap();
        assert!(check("timeseries", &json!({ "lineWidth": 4 }), &json!({})).is_err());
    }

    #[test]
    fn patterns_must_be_re2_syntax() {
        let with_pattern = |pattern: &str| {
            let config = json!({ "defaults": { "mappings": [{ "type": "regex", "pattern": pattern, "text": "x" }] },
                                 "overrides": [] });
            check("stat", &json!({}), &config)
        };
        assert!(with_pattern("^err(or)?\\b").is_ok());
        assert!(with_pattern("(a+)+$").is_ok(), "linear-time engines run it safely");
        for bad in ["(a)\\1", "(?<=a)b", "(?=a)", "(unclosed", "[z-a]"] {
            let err = with_pattern(bad).unwrap_err();
            assert!(err.contains("not a valid regular expression"), "{bad}: {err}");
        }
        let override_with = |value: &str| {
            let config = json!({ "overrides": [{ "matcher": { "type": "regex", "value": value }, "properties": {} }] });
            check("table", &json!({}), &config)
        };
        assert!(override_with("^cpu_").is_ok());
        assert!(override_with("(?!x)").unwrap_err().contains("matcher.value"));
        // A name matcher is plain text, not a pattern.
        let by_name = json!({ "overrides": [{ "matcher": { "type": "name", "value": "(" }, "properties": {} }] });
        assert!(check("table", &json!({}), &by_name).is_ok());
    }

    /// Every panel's default options with the field options the UI editor writes, generated by
    /// `ui/src/panels/contract.test.ts`: what the UI saves, the server accepts.
    #[test]
    fn the_ui_fixture_passes() {
        let fixture: Vec<Value> = serde_json::from_str(include_str!("panel_options_fixture.json")).unwrap();
        assert!(fixture.len() >= PANEL_TYPES.len());
        for entry in &fixture {
            let kind = entry["type"].as_str().unwrap();
            assert!(PANEL_TYPES.contains(&kind), "{kind} has no server check");
            check(kind, &entry["options"], &entry["fieldConfig"]).unwrap_or_else(|e| panic!("{kind}: {e}"));
        }
    }

    /// The shared pattern cases, also checked against re2js by
    /// `ui/src/panels/fieldConfig/patternSyntax.test.ts`.
    #[test]
    fn patterns_agree_with_the_ui() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("pattern_fixture.json")).unwrap();
        assert!(cases.len() > 300);
        let wrong: Vec<String> = cases
            .iter()
            .filter_map(|case| {
                let pattern = case["pattern"].as_str().unwrap();
                let valid = case["valid"].as_bool().unwrap();
                (check_pattern("p", pattern).is_ok() != valid).then(|| format!("{pattern}: expected {valid}"))
            })
            .collect();
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[test]
    fn null_in_an_override_clears_the_default() {
        let config = json!({
            "defaults": { "unit": "ms", "thresholds": { "mode": "absolute", "steps": [{ "value": null, "tone": "ok" }] } },
            "overrides": [{ "matcher": { "type": "name", "value": "a" },
                            "properties": { "unit": null, "thresholds": null, "mappings": null, "color": null } }]
        });
        check("stat", &json!({}), &config).unwrap();
    }

    #[test]
    fn the_text_panel_checks_its_field_options_too() {
        assert!(check("text", &json!({ "content": "x" }), &json!({})).is_ok());
        assert!(check("text", &json!({}), &json!({ "anything": 1 })).unwrap_err().contains("fieldConfig"));
    }

    #[test]
    fn safe_links_pass() {
        for ok in
            ["https://a.example/x", "http://a", "mailto:a@b.example", "/d/abc", "./x", "?q=1", "#top", "${__value}"]
        {
            assert!(is_safe_link(ok), "{ok}");
        }
        for bad in [
            "javascript:alert(1)",
            "JavaScript:x",
            "data:text/html,x",
            "//evil.example",
            "/\\evil.example",
            "https://a.example\\@evil",
            "vbscript:x",
            "ftp://x",
        ] {
            assert!(!is_safe_link(bad), "{bad}");
        }
    }
}
