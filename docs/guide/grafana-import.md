English | [Deutsch](de/grafana-import.md)

# Importing Grafana dashboards

Kalzit converts dashboards exported from Grafana as JSON into Kalzit dashboards. The import reads
the JSON file only: no query runs and no data source is contacted. Each data source of the
dashboard is mapped to a Kalzit data source by you. The import covers dashboards; alerts, users,
data sources and other Grafana content are not imported.

## What is read

- The classic dashboard JSON from `schemaVersion` 6 on (42 is Grafana 13's; a newer one is read
  and the report says so): the old layout with `rows` and widths in twelfths (before 16) is laid
  out on the 24-column grid, the `gridPos` layout is taken over as it is. An export that wraps
  the dashboard (`{ "dashboard": ..., "meta": ... }`) works too, and so do Grafana 12 and 13's
  "Export as code" resources: the v1 resource (the classic JSON in `spec`) and the v2 resource
  (`elements` and `layout`, Grafana 13's default). From v2, grid and rows layouts are taken over,
  tabs become rows one after the other and the automatic grid is laid out in fixed columns; the
  report says so.
- **Panels** with a Kalzit counterpart: time series (also the old graph panel), stat (also the
  old singlestat), gauge, bar gauge, table (also the old table), pie chart, bar chart, heatmap,
  histogram, XY chart (its first series mapping: X, Y, size and colour fields, points or lines),
  trend (with its X field), state timeline, status history, text, node graph (as a network
  panel), geomap (as a map), logs (as a documents panel) and traces (as a trace panel). A panel
  none of whose queries could be converted is skipped, and one that lost some of its queries is
  approximated. The old graph and singlestat panels bring their unit, limits, decimals, legend,
  thresholds and value maps along; options the new panels lack are reported. HTML text panels
  become Markdown (headings, emphasis, code, lists, links, line breaks); scripts, styles and
  other tags are dropped and reported. A skipped panel leaves a text panel in its place that names it and points to the
  report, so the layout keeps its gaps visible.
- **Library panels**: an export made with "Export for sharing externally" carries them
  (`__elements`); they become normal panels of the dashboard, and the report says so. A library
  panel the file only refers to is skipped and leaves a text panel. Copies a repeat saved in the
  file are left out: Kalzit repeats the panel itself.
- **Geomap**: marker layers become point layers with their place (coordinates, geohash or a
  country code lookup), size field, sizes and query; the base map becomes the bundled outlines.
  Heatmap, route, GeoJSON and other layers, lookup lists other than countries and a fixed view
  are named in the report, and so is a lookup by country name, since Kalzit's map takes country
  codes only.
- **Queries** for Prometheus (PromQL), Loki (LogQL), PostgreSQL, MySQL, SQL Server, SQLite and
  ClickHouse (the SQL text; `$__timeFilter`, `$__timeFrom`, `$__timeTo` and `$__interval` work in
  Kalzit, other macros are reported), Elasticsearch and OpenSearch (the Lucene query; a date
  histogram with a terms, histogram or filters bucket and average, sum, min, max, unique count,
  count, extended stats, percentiles, derivative, cumulative sum or serial difference becomes the
  same aggregation, others are reported), InfluxDB (InfluxQL or Flux text), Tempo (TraceQL or a
  trace id) and Jaeger (service and operation, or a trace id). Queries made with Grafana's query
  builders without text are skipped. `[[name]]` becomes `$name`. Kalzit binds variable values as
  parameters, so formats that only quote or join values (`:sqlstring`, `:singlequote`, `:csv` in
  `IN (...)`, `:regex` and `:pipe` in a PromQL or LogQL regex match) become the plain variable,
  `:raw` and `:doublequote` used as a name become `${name:identifier}`, and other formats are
  reported. Prometheus and Loki step options become the query's minimum step, instant Loki
  queries stay instant, and other query options are reported. A SQL variable Grafana needs in
  quotes (`host = '$host'`) loses them, since a bound value needs none; a quoted text around a
  variable (`'%$host%'`) becomes a concatenation, and a comparison with a variable that may
  hold several values (multi-value or with "All") becomes a list test (`channel = $channel` to
  `channel IN ($channel)`); the report names each change. A SQL time
  series answer in the long form becomes one series per metric through a Pivot step.
- **PromQL and LogQL**: a variable outside a quoted label value (`[$interval]`, `topk($n, ...)`,
  `offset $shift`) runs only from an interval, constant or custom variable whose values are all
  durations or numbers; the report names every such place. `$__range_s`, `$__range_ms` and
  `$__auto` work in Kalzit; other macros are reported.
- **Data sources**: a mapping must fit the query. A query for another kind (PromQL on a SQL
  source, for example) is skipped with the reason, also when Grafana's default source becomes
  the organization's default of another kind.
- **Variables**: custom, query (with the query in the mapped source's language), constant,
  textbox and interval, with "All" (`includeAll`, its custom value and a saved selection of
  "All"), typed values (`allowCustomValue`), and for query variables the regex, the sort order
  (natural sorting becomes sorting by name) and when the values are read again. A regex Kalzit
  cannot run (lookaround, backreferences) is left out and reported. On Prometheus sources
  Grafana's helper functions `label_values(...)`, `label_names(...)`, `metrics(...)` and
  `query_result(...)` become Kalzit's helper forms (one that cannot be read is skipped and
  reported); on other sources they are skipped. **Data source** variables keep their type of
  source and regex, with a mapped source of that type as the default (the current pick when it
  is mapped); panels on `${ds}` follow the variable, so only the source it starts with needs a
  mapping. A stored value that is not among a variable's values is replaced by its first value,
  and the report says so. Hidden variables (Grafana's `hide`) stay hidden: the label only, or the
  whole variable, whose value still applies. **Ad hoc** variables keep their source, if it can apply filters, and those of their
  filters whose comparison the source applies: `=`, `!=`, `=~` and `!~` for Prometheus and Loki,
  all of these plus `<` and `>` for Elasticsearch, `=`, `!=`, `<` and `>` for SQL sources. A
  dashboard holds at most 20 filters over all its ad hoc variables. Filters left out are counted
  in the report. A
  custom variable of exactly two values such as `true, false`, `on, off`, `yes, no` or `1, 0`,
  without several values, "All" or typed values, becomes a **switch**, and the report says so.
- **Rows** with their title, collapsed state and repeat, **repeats** of panels, **annotation
  queries** (not Grafana's built-in ones), **links**, **tags** and the **time settings**: range,
  refresh, time zone, week start, fiscal year, now delay, refresh intervals and the shared
  crosshair or tooltip.
- **Options**: see the next section. Every option goes only where the Kalzit panel's editor
  shows it, so an imported panel holds nothing its options do not show.
- **Transformations** that have a Kalzit step: organize (arrange and rename fields), filter fields
  by name, filter data by values (filter rows), limit, convert field type, reduce, merge (as stack
  tables: rows with equal values are not combined), series to rows, add field from calculation
  (binary operations and row sums, means, minimums and maximums, as a Calculate step), join by
  field (as Join steps), group by (as a Group step) and sort by (as a Sort step). A step driven by
  a variable is left out and reported, since Kalzit steps take fixed names and numbers. Steps that work on one
  table work on the first query until a merge or series to rows put the queries together; the
  report says so. Other transformations, calculations and conditions without a counterpart are
  left out and reported. A name pattern without slashes matches the whole name, as in Grafana. A
  regular expression Kalzit cannot read leaves out only its condition, or the name filter, with a
  note that names it.

## Options: what maps and what does not

| Grafana | In Kalzit |
| --- | --- |
| Units (`currencyEUR`, `percent`, `percentunit`, `ms`, `s`, `bytes`, `decbytes`, `bps`, `binBps`, `short`, `none`, `reqps`, ...) | The same catalog unit (Euro, Percent, Bytes, ...). The ISO and US date formats become Kalzit's date and time in local time, reported as the nearest unit. Units without one, also those that scale in other steps (`kbytes`, `Bps` as SI bytes per second, `bits` and `binbps` as binary bits, `pps`, `rpm` as reads per minute, other currencies, `prefix:`), become a **Custom suffix** with their symbol and are reported; an unknown id is dropped and reported. |
| Decimals, min and max, display name, "no value" text | Taken over. |
| Thresholds | Colours become the nearest tone (green, yellow and orange, red, blue, purple) or stay a free colour; `transparent` becomes neutral and is reported. |
| Value mappings: value, range, regex | Taken over with text and tone on every panel with value mappings (stat, gauge, bar gauge, bar chart, pie chart, table, time series, state timeline, status history). Special matches (null, NaN, true, false, empty) are reported. |
| Field overrides by name, by a list of names, by regular expression | Overrides **With the name** or **Matching a regular expression**, with colour, unit, min and max, decimals, display name, value mappings, thresholds, line width and the other graph style options, cell display, column width and the first data link. Other matchers (by type, by query, by value) and other properties are reported. |
| Prometheus and Loki `legendFormat` | The time series' **Series names** template (`{{label}}` and text). Queries with different formats share the first one; other panel types report it. |
| Time series: draw style, line interpolation, line width, fill opacity, stacking (normal, percent), points, line style, gaps, bar alignment, threshold display (`line`, `area`, `line+area`; dashed becomes plain) | The graph style options of the same name. Hiding series and series transforms are reported. |
| Colour schemes | On time series: palette, fixed colour, thresholds, `shades` (single colour) and the continuous schemes (green-yellow-red, blues; others become the nearest one and are reported). On bar charts the green-to-red schemes become threshold colours; other schemes are reported. |
| Legends (mode, placement, width, values) and tooltips (mode) | Taken over on time series, XY chart, trend, bar, pie chart, histogram, state timeline and status history. Legend values on time series and bar charts: last, first, total, percentiles and the other calculations Kalzit has (standard deviation and variance over a sample); the others are reported. The tooltip's sort, hidden zeros and size on time series; elsewhere its sort order is reported. |
| Value axis (placement, label, width, grid lines, colour, axis line, linear, logarithmic or log-around-zero scale, zero in the middle, soft limits) | Taken over on time series, bar charts and histograms. The linear range of log around zero is reported: Kalzit's is fixed. |
| Stat, gauge, bar gauge, pie chart | Calculation (last, mean, min, max, sum; others reported), colour, graph and text mode, threshold markers, LCD display, orientation, value and name display, pie type and legend values. |
| Bar chart | Values shown or not. Horizontal bars and stacking are reported: Kalzit's bar chart stands upright with bars side by side. |
| Heatmap | Counting into buckets or reading buckets, bucket counts, the square root colour scale and the axis unit. Bucket sizes, log buckets and colour schemes are reported. |
| Table | Cell types gauge, coloured background and coloured text become the cell display, column filters and widths. The organize step becomes a step that hides, orders and renames the columns (see transformations above); overrides then match the new names, as in Grafana. The footer and the starting sort order are reported. |

## The report

Every item gets a line: **converted**, **approximated** (with what changed) or **skipped** (with
the reason). The report is kept with the dashboard; the API serves it at
`GET /api/orgs/{orgId}/dashboards/{dashboardId}/import-report`. The converted dashboard goes
through the same checks as every save, including the right to query each mapped data source.

## In the interface

**Dashboards > Import from Grafana** leads through four steps; the last, Done, opens the dashboard. First the file: upload it or
paste its JSON, name the dashboard and choose its folder (a folder of the name Grafana's answer
gives, `meta.folderTitle`, is proposed when you may add dashboards there). Constants an export
for another instance asks for get a field each, as in Grafana's import. Then the data sources: each one the
file names gets one of Kalzit's, proposed by name and kind (Grafana's default source: the
organization's [default data source](data-sources.md#default-data-source)), or is left out, which skips its
panels. Last the report, before anything exists; **Import** creates the dashboard and opens it
with a line that leads back to the report (the dashboard's address with `/import-report`).
When the file cannot be read, the first step says why: another kind of Grafana resource, a
schema that is too old, or a fault of the import itself.

Importing the same Grafana dashboard again (the same `uid`) shows the earlier import in the
report step, with the choice **Replace it** (a new version of that dashboard, which keeps its
links, shares and history; the default when you may change it) or **Import as a copy**.

## From the command line

```text
kalzit provision import-grafana lager.json --server https://kalzit.example.com --org ID \
  --map '${DS_LAGER}=0199...' --map prom-uid=Prometheus [--input VAR_SITE=Nord] \
  [--folder-id ID | --replace DASHBOARD_ID [--replace-version N]] [--dry-run] [--output json]
kalzit provision import-grafana lager.json --server https://kalzit.example.com --org ID --list-sources
```

`--list-sources` imports nothing: it lists each data source the file names with its uses and the
Kalzit source the mapping step would propose, with the `--map` to use (with `--output json` as
`suggested`, its `id` and `name`, or null). `--replace` saves the
import as a new version of an earlier import of the same dashboard; the command names such an
earlier import and its version when it finds one. `--replace-version` is the version you checked:
when the dashboard was saved since, the import stops. Without it the version the dashboard has
when the command starts is used. `--input` sets a constant an export for another instance asks
for.

`kalzit import grafana` is the same command. `--map` maps a Grafana data source to a Kalzit
data source, given by its id or its name (a name several sources share needs the id): by its uid, its name, the
`${DS_X}` input of an export, or `default` for panels without one (left out, `default` is the
organization's default data source, if it has one). `--dry-run` converts and shows
the report without saving. The token comes from `KALZIT_API_TOKEN`, as for
[provisioning](provisioning.md); the role needs `dashboards:write` where the dashboard goes and
`datasources:query` on the mapped sources.

The API route is `POST /api/orgs/{orgId}/dashboards/import/grafana` with
`{ dashboard, datasources: { <grafana>: <kalzit id> }, folderId?, dryRun?, replace?, placeholder? }`;
it answers the report, the converted model, the saved dashboard and the earlier import, if any
([API](../api/provisioning.md#grafana-import)).

To keep an imported dashboard as code, export it with `kalzit provision export` afterwards.

Kalzit keeps the dashboard's Grafana `uid`, so an old Grafana address still works: `/d/<uid>` and
`/d/<uid>/<slug>` open the imported dashboard (or the dashboards list when the uid is unknown).
`/datasources` and `/connections/datasources` lead to the data sources, `/explore` is the same
in both.
