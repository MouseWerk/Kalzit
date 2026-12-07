# Grafana import: audit 2026-12-03

The whole import between Grafana and Kalzit: the converter (`server/src/provisioning/grafana.rs`,
`grafana/fields.rs`), the API route (`POST /api/orgs/{orgId}/dashboards/import/grafana`,
`server/src/routes/dashboards.rs`), the command `kalzit provision import-grafana`
(`server/src/provisioning/cli.rs`, `server/src/main.rs`) and the import screens
(`ui/src/features/provisioning/GrafanaImportPage.tsx`, `grafana.ts`, `ImportReport.tsx`). An
audit only: nothing is fixed here. Target for every finding: 0.8.4. Each finding is marked fixed
(with the commit) or not fixed (with the reason or the release it moves to) as the fixes land.

File:line references are on `main` at `fd95c1e9`.

## How it was checked

- **Code**: every branch of the converter read against Grafana's published dashboard format, the
  UI's pre-reading of the file (`grafana.ts`) against the server's, and the converted queries
  against what Kalzit's sources actually accept (`datasources/sql.rs`, `datasources/prometheus.rs`).
- **Grafana 13.0.2** on 127.0.0.1:3300 (the comparison instance, `C:/Users/klein/kz-compare`):
  every corpus file was saved into it through its API, and the comparison dashboard "Shop
  operations" was exported in every form Grafana 13 offers (the export drawer, the v1beta1 and v2
  resource API).
- **Kalzit** on localhost:3310 with the comparison data (PostgreSQL, Prometheus, Loki), every
  corpus file imported through the API (dry run and save), the command line and the import
  screens, and opened next to Grafana. Screenshots: `C:/Users/klein/kz-ci/shots/import-audit/`.

## The corpus

`server/tests/fixtures/grafana/corpus/` (next to the fixtures `server/tests/provisioning.rs`
already reads), described in its `README.md`. Hand-written files for each area (panels, rows and
repeats, library panels, variables, queries of every source, transformations and field config,
annotations, links and time, the old rows layout, the v1 and v2 resource forms, the API answer
with `meta`) and three real exports of Grafana 13 (`grafana13-shop-ops-classic.json`,
`-v1beta1.json`, `-v2.json`). Each finding names the file and the item that reproduces it, so the
builders can turn the corpus into regression tests (one test per file: convert with the mapping
`prom`, `loki`, `shop-pg`, assert the statuses and notes the finding expects).

## What the import maps today

| Area | Converted | Approximated (with a note) | Skipped (with a reason) |
| --- | --- | --- | --- |
| File forms | classic JSON `schemaVersion` 6 to 41, `{ dashboard, meta }` wrapper, `__inputs` | old `rows` layout (laid out on the grid) | schema 42 and newer, v1 and v2 resources (GI-1, GI-2) |
| Panels | timeseries, stat, gauge, bargauge, table, piechart, barchart, heatmap, histogram, xychart, trend, state-timeline, status-history, text, geomap (as map), nodeGraph (as network) | graph, singlestat, table-old, grafana-piechart-panel | logs, traces (GI-7), library panels (GI-4), candlestick, canvas, dashlist, alertlist, annolist, news, flamegraph, plugins |
| Queries | Prometheus, Loki, PostgreSQL, MySQL, SQL Server, SQLite, ClickHouse (SQL text), InfluxQL and Flux text | Elasticsearch (Lucene only, aggregations dropped), SQL `time_series` format | Tempo, Jaeger (GI-7), OpenSearch (GI-19), query builders without text, `-- Mixed --` children keep their own, `-- Dashboard --`, `-- Grafana --`, expressions |
| Variables | query (helpers on Prometheus), custom, constant, textbox, interval, datasource, adhoc, two-value custom as switch | natural sort, regex left out, filters left out | Loki and other object-form queries (GI-15), helpers on other sources, `groupby`, unknown types |
| Rows and repeats | rows, collapsed rows, panel repeat and row repeat on multi-value variables | | repeats on single-value variables with "All" (GI-11), old-layout row repeats (GI-24) |
| Transformations | organize, filterFieldsByName, filterByValue, limit, convertFieldType, reduce, merge (as stack), seriesToRows | | calculateField, joinByField, groupBy, sortBy (GI-8) and all others |
| Field config | units, decimals, min/max, display name, no value, thresholds, mappings, colours, links (tables), graph styles, axes, overrides by name, names and regex | nearest tone, suffix units, sample spread | overrides by type, query, value |
| Dashboard | title, tags, time range, refresh, time zone, week start, fiscal year, now delay, refresh intervals, shared cursor, links (url, dashboards by first tag), annotations from mapped sources | | built-in annotations, Grafana tag annotations, links of other types |

## Summary

45 findings: 3 blocker, 14 major, 23 minor, 5 polish.

The ten to fix first, in this order:

1. **GI-1** (blocker) Every classic export of Grafana 12.1 and newer is refused: Grafana 13 writes
   `schemaVersion` 42, the import reads up to 41.
2. **GI-2** (blocker) Grafana 13's default export is the v2 resource, refused; the v1 resource is
   refused with the wrong reason.
3. **GI-3** (blocker) SQL with Grafana's quoted variables (`host = '$host'`) is taken over as
   "converted" and silently matches nothing.
4. **GI-37** (major) One imported variable whose current value is not among its options makes
   every panel of the dashboard fail.
5. **GI-5** (major) PromQL and LogQL with a variable outside a quoted label value
   (`[$interval]`, `topk($n, ...)`) are "converted" but fail on every run.
6. **GI-38** (major) A panel that lost queries (mixed, expressions) is still reported as
   "converted".
7. **GI-4** (major) Library panels are skipped although the external export carries them in
   `__elements`.
8. **GI-6** (major) Data source variables are taken over, but their panels are pinned to one
   source (or skipped), so the variable does nothing.
9. **GI-9** (major) The org's default source is mapped to Grafana's default without checking the
   kind; wrong-kind mappings pass and the reason names the wrong cause.
10. **GI-8** (major) calculateField, joinByField, groupBy and sortBy are dropped although Kalzit has
    Calculate, Join, Group and Sort steps.

Next in line: GI-7 (logs and traces), GI-10 (importing again), GI-17 (repeat clones), GI-20
(the UI hides why a file is refused).

## Findings

### Files and versions

**GI-1** (blocker) Grafana 12.1+ classic exports are refused (schemaVersion 42)
- Where: `server/src/provisioning/grafana.rs:25` (`MAX_SCHEMA_VERSION = 41`), check at
  `grafana.rs:2563-2570`; guide `docs/guide/grafana-import.md` ("6 to 41").
- Problem: Grafana 13.0.2 migrates every dashboard to `schemaVersion` 42 when it is opened, and its
  export drawer ("Export as code", model Classic) writes 42; so does the v1beta1 API
  (`spec.schemaVersion`). The import answers "schemaVersion 42 is not read; the import reads 6 to
  41" and refuses the whole file, which the UI shows as the generic "cannot read this file"
  (GI-20). The comparison dashboard exported on 24 Nov was still 41 only because it had not been
  opened since. In practice every dashboard exported from a current Grafana fails.
- Repro: `corpus/grafana13-shop-ops-classic.json`.
- Proposed fix: read 42 (the step from 41 to 42 changes nothing the converter reads: check the
  published migration and add what it moves); above the newest known version, convert anyway with
  a dashboard note "schema N is newer than the import knows; check the report" instead of refusing.
  Keep the lower bound.
- Status: fixed in PR #491.

**GI-2** (blocker) Grafana 13's default export (v2 resource) is refused; the v1 resource is refused as "v2"
- Where: `grafana.rs:2552-2562`; `ui/src/features/provisioning/grafana.ts:117-123`.
- Problem: Grafana 13's "Export as code" opens on **V2 Resource** (`apiVersion
  dashboard.grafana.app/v2`, `spec.elements` and `spec.layout`); people must find "Advanced
  options > Classic" to get a file Kalzit reads (and that one is refused by GI-1). The check
  `kind` + `spec` also catches the **v1 resource** (`dashboard.grafana.app/v1beta1`), whose `spec`
  is the classic JSON, and tells people it is "the newer schema (v2)". The UI's pre-check calls
  both "not a dashboard" (no top-level `panels`), so the server's message is never seen.
- Repro: `corpus/grafana13-shop-ops-v2.json`, `corpus/grafana13-shop-ops-v1beta1.json`,
  `corpus/schema-v1-resource.json`, `corpus/schema-v2-resource.json`.
- Proposed fix: unwrap a v1 resource (`spec`, uid from `metadata.name`) in the server and in
  `readGrafana`. For v2: convert it (elements to panels, `GridLayout`/`RowsLayout` items to grid
  places and rows, `QueryGroup` to targets, `vizConfig.group` to the panel type, `variables`
  and `timeSettings`), see decision D1. Until then the refusal names the exact menu path
  ("Export > Export as code > Advanced options > Classic").
- Status: fixed in PR #491; the UI reads both resources too.

### Queries

**GI-3** (blocker) Quoted SQL variables are taken over unchanged and match nothing
- Where: `grafana.rs:335-361` (`sql_query`), `grafana.rs:278-333` (`plain_variables`);
  `server/src/datasources/sql.rs:880-1060` (strings are skipped, so `$name` inside quotes is text).
- Problem: Grafana interpolates variables as text, so its SQL quotes them: `WHERE host = '$host'`,
  `LIKE '%$host%'`, `'${product}'`. Kalzit binds variables as parameters and only outside strings;
  inside quotes `$host` stays the literal text `$host`. The import keeps the text, reports the query
  as **converted**, and the panel shows "no data" with no error. This is the most common way SQL is
  written in Grafana dashboards. The fixture test enshrines it
  (`server/tests/provisioning.rs:697`, `host = '$host'`).
- Repro: `corpus/queries-sources.json` panel 4 (queries A and B), `corpus/rows-repeats.json`
  panel 3, `corpus/templating-all.json` panel 4, `server/tests/fixtures/grafana/legacy.json`.
- Proposed fix: in `sql_query`, rewrite a string literal that is exactly one variable
  (`'$x'`, `'${x}'`, `'[[x]]'`, also with `:sqlstring`/`:singlequote`) to the bare `$x` with a note
  `sql_quoted_variable`; for a variable inside a longer literal (`'%$x%'`) rewrite to the engine's
  concatenation (`'%' || $x || '%'`, `CONCAT(...)` on MySQL, `+` on SQL Server) or, where that is
  not safe, report it as approximated with a note naming the literal. Same for double-quoted
  identifiers (`"$metric"`): `${metric:identifier}` (GI-14).
- Status: fixed in PR #491: quotes removed per dialect, concatenation for text around a variable, quoted names become identifier variables, each noted.

**GI-5** (major) PromQL and LogQL variables outside quoted label values fail at run time
- Where: `grafana.rs:374-391`; `server/src/datasources/prometheus.rs:695-730` (`promql.variable_outside_string`, `promql.macro_unknown`).
- Problem: Kalzit takes a variable in PromQL/LogQL only inside a quoted label value. Grafana
  dashboards put them everywhere: range selectors (`rate(x[$interval])`, the very interval
  variable the import converts), `topk($n, ...)`, `by ($group)`, metric names (`$metric`). The
  import reports these queries as **converted**; every run fails with "variable must be inside a
  quoted label value". Macros Kalzit lacks (`$__range_s`, `$__range_ms`, `$__auto`,
  `$__dashboard`, `$__user`) also pass as converted and fail with "unknown macro".
- Repro: `corpus/queries-sources.json` panel 1 (A, C), panel 3 (A, B);
  `corpus/templating-all.json` panel 2; `corpus/legacy-rows-schema-12.json` panel 3.
- Proposed fix: two parts. Server (decision D2): let interval, constant and custom variables
  (checked values) and `$__range_s`, `$__range_ms`, `$__auto` stand outside strings where PromQL
  expects a duration or number, validated against a strict pattern. Import: scan PromQL/LogQL like
  `sql_query` scans SQL and report what still will not run (`promql_variable_position`,
  `promql_macro`) as approximated, naming the variable.
- Status: fixed in PR #491: checked interval, constant and custom values pass outside quotes where a duration or number fits; the converter notes every other place.

**GI-7** (major) Logs and traces panels and Tempo/Jaeger queries are skipped
- Where: `grafana.rs:1156-1206` (no `logs`, `traces`), `grafana.rs:369-435` (no `tempo`,
  `jaeger`: "queries of Kalzit data sources of type tempo are not converted").
- Problem: Kalzit's Loki answers `documents` and Kalzit has the documents panel; Tempo and Jaeger
  are Kalzit sources with the `trace` shape and the trace panel (0.7.5). The import still skips
  every logs panel (already found on 24 Nov, comparison section 3.2) and every Tempo query, so a
  log or tracing dashboard loses its main content. The node graph on Tempo's service map is also
  skipped (its query).
- Repro: `corpus/panels-all-types.json` panels 10, 17, 18; `corpus/queries-sources.json` panels
  10, 12; `corpus/templating-all.json` panel 3; `corpus/grafana13-shop-ops-classic.json` (logs row).
- Proposed fix: `logs` becomes the documents panel (`showTime`, `sortOrder`, `wrapLogMessage` to
  its options, the rest noted); `traces` becomes the trace panel; Tempo `traceql` queries keep
  their text (`queryType` `traceql`, `limit`), `serviceMap` becomes a TraceQL search with a
  visible Trace → Graph (service map) step; Jaeger by service and operation.
- Status: fixed in PR #491: logs as documents, traces as trace panels, Tempo and Jaeger queries.

**GI-12** (major) Elasticsearch metric panels lose their aggregations and show documents
- Where: `grafana.rs:404-418`.
- Problem: a time series on Elasticsearch (count or average over a date histogram, the normal
  Grafana use) becomes a raw Lucene document query; the time series then has no numbers to draw.
  The report says "approximated", but the panel is empty. Logs-type ES queries (`metrics` of
  type `logs` or `raw_data`) are flagged as "aggregations dropped" although nothing is lost.
- Repro: `corpus/queries-sources.json` panels 9 and 10.
- Proposed fix: map `date_histogram` + count/avg/sum/min/max (one bucket level, optional terms)
  to Kalzit's Elasticsearch aggregation form if the source has one, else add a visible Group step
  over the documents (time bucket + aggregation); treat `logs`/`raw_data`/`raw_document` metrics
  as plain document queries without a note.
- Status: fixed in PR #491 for date histograms with an optional terms bucket and avg, sum, min, max, cardinality or count; PR #503 adds extended stats, percentiles, derivative, cumulative sum and serial difference, histogram and filters buckets, and names any other aggregation in the note `aggregations`. Not fixed: geohash grid, nested, moving functions, bucket scripts, top metrics and rate; they need new aggregations in Kalzit's Elasticsearch source (moved to the M8 Explore work, 0.8.6).

**GI-13** (major) SQL `time_series` format with a `metric` column becomes one series
- Where: `grafana.rs:396-401`.
- Problem: Grafana turns a long result (`time`, `metric`, `value`) into one series per metric.
  The import keeps the table with a note; the time series draws one line "value" (or nothing
  useful). Kalzit has a Pivot step that does exactly this.
- Repro: `corpus/queries-sources.json` panel 5; `corpus/grafana13-shop-ops-classic.json`
  "Revenue per region".
- Proposed fix: when `format` is `time_series` and the SQL selects a column named (or aliased)
  `metric`, add a visible Pivot step (row = time column, column = `metric`, value = the other
  number column, op `last`) and report it as approximated with a note naming the step.
- Status: fixed in PR #491: a Pivot step per long SQL answer.

**GI-14** (minor) Variable formats are all dropped, including those Kalzit has
- Where: `grafana.rs:298-331`; Kalzit SQL knows `${x:identifier}` (`sql.rs:985-1000`).
- Problem: `${col:raw}` in `ORDER BY ${col:raw}` or `max(${metric:raw})` becomes a bound
  parameter: the query orders by a constant or fails. `"$metric"` as a quoted identifier stays
  literal (GI-3). `:csv`, `:sqlstring`, `:singlequote`, `:pipe`, `:regex` lose their meaning
  silently except for one generic note.
- Repro: `corpus/queries-sources.json` panel 4 C, `corpus/templating-all.json` panel 4.
- Proposed fix: `:raw` and `"$x"` in identifier positions (after `ORDER BY`, `GROUP BY`, inside a
  function's argument list where a column is expected, as a quoted identifier) become
  `${x:identifier}`; `:sqlstring`, `:singlequote`, `:csv` inside `IN (...)` become `$x` without a
  note (Kalzit expands lists there); `:regex` in PromQL becomes `$x` in a `=~` matcher; the rest
  keep the note, naming each format.
- Status: fixed in PR #503: `[[x:fmt]]` takes Kalzit syntax; in SQL `:sqlstring`, `:singlequote` and `:raw`/`:csv` inside `IN (...)` become the bound `$x`, `:raw` and `:doublequote` as names become `${x:identifier}` (`variable_format_identifier`); in PromQL and LogQL `:regex` and `:pipe` inside `=~"..."` become `$x`; every other format is named in `variable_formats`.

**GI-19** (minor) OpenSearch and the old ClickHouse plugin are offered but never converted
- Where: `ui/src/features/provisioning/grafana.ts:208-210` (`vertamedia-clickhouse-datasource`,
  `grafana-opensearch-datasource` → `opensearch`); `grafana.rs:369-435` (no `opensearch`),
  `grafana.rs:1880-1893` (`kalzit_kind` lacks both).
- Problem: the mapping step proposes a Kalzit OpenSearch source; the server then skips every
  query of it ("queries of Kalzit data sources of type opensearch are not converted"). Data source
  variables of either plugin are skipped.
- Repro: any panel on `{ "type": "grafana-opensearch-datasource" }`.
- Proposed fix: one shared table of plugin ids to kinds (generated into the UI, as the shapes
  are); OpenSearch handled as Elasticsearch.
- Status: fixed in PR #491: OpenSearch maps to the Elasticsearch source, the old ClickHouse plugin to ClickHouse.

**GI-25** (minor) Query options per target are dropped without a note
- Where: `grafana.rs:374-383`, `grafana.rs:439-498`.
- Problem: `interval` and `intervalFactor` per Prometheus target, `format: table` and
  `format: heatmap` (Prometheus), Loki `queryType: instant` and `step`, `exemplar` are dropped and
  the query is reported converted. An instant Loki metric query becomes a range query.
- Repro: `corpus/queries-sources.json` panel 1 C and D, panel 3 B.
- Proposed fix: carry `queryType: instant` (Loki) like `instant` (Prometheus); per-target
  `interval` becomes the panel's `minInterval` when the panel has none; the rest get one note
  `query_options` naming them.
- Status: fixed in PR #503: Prometheus and Loki `interval`/`step` become the query's minimum step (`minStepMs`) or `query_step`; Loki instant queries stay instant; interval factor, exemplars, resolution and formats other than time series are named in `query_options`.

**GI-38** (major) A panel that lost queries is still reported as "converted"
- Where: `grafana.rs:1208-1210` and `grafana.rs:1346` (the panel's notes do not include its
  skipped queries); query items `grafana.rs:440-497`.
- Problem: a panel is only skipped when **no** query converts. When some of its queries are
  skipped (a `-- Mixed --` panel with a Tempo child, a panel with a server-side expression, a
  query of an unmapped source) the panel item says "converted", the summary counts it as fully
  taken over, and the panel shows fewer series than in Grafana without a hint on the panel.
- Repro: `corpus/queries-sources.json` panels 13 (mixed) and 18 (expression).
- Proposed fix: every skipped query of a panel adds a note `query_skipped` (with its refId) to the
  panel, which makes it approximated; the report groups query lines under their panel.
- Status: fixed in PR #491: the panel is approximated with `query_skipped`.

### Data sources and mapping

**GI-6** (major) Data source variables do nothing: their panels are pinned or skipped
- Where: `grafana.rs:193-232` and `grafana.rs:450-469` (a `${ds}` target is looked up in the
  mapping); `ui/src/features/provisioning/grafana.ts:93-108` (`variable: true`);
  `ui/src/i18n/en/provisioning.json:135` (`variableHint`).
- Problem: since 0.8.x Kalzit has data source variables and targets on `$name`
  (`dashboards/model.rs`, test `data_source_variables_stand_for_their_default_when_saving`). The
  import converts the `datasource` variable, but a panel on `${ds}` is either pinned to whatever
  the user mapped `${ds}` to, or, unmapped, skipped with "no mapping for the data source ${ds}".
  The variable is left without effect. The UI still says "Kalzit has no variables that pick a data
  source. Their panels use the chosen source for good."
- Repro: `corpus/templating-all.json` (variable `ds`, panel 1, variables `job` and `instance`).
- Proposed fix: when a target or variable names `$x`/`${x}` and `x` is a converted data source
  variable, write `datasourceId: "$x"` and convert the query in the variable's kind; the UI does
  not list such references in the mapping step; drop the outdated hint.
- Status: fixed in PR #491: targets keep `$ds`; the UI maps only the variable's starting source.

**GI-9** (major) Wrong-kind mappings pass; the default source is taken without a kind check
- Where: `server/src/routes/dashboards.rs:1058-1078`; `grafana.rs:466-495`;
  `GrafanaImportPage.tsx:446-452` (the select lists every source).
- Problem: (a) Grafana's default source is mapped to the org's default whatever its kind: a
  Prometheus dashboard in an org whose default is PostgreSQL gets its PromQL treated as SQL; the
  query is skipped with "built with Grafana's query builder; no SQL text" (wrong reason) or, for
  `query`-keyed sources, its text is taken as SQL. (b) The UI offers every Kalzit source for every
  Grafana source and the server accepts a Prometheus uid mapped to a Loki or SQL source without a
  word. (c) The select also offers sources the importer may not query; the save then fails at the
  end with a generic rights error.
- Repro: `corpus/queries-sources.json` panel 16 with the org default set to PostgreSQL; map `prom`
  to the PostgreSQL source.
- Proposed fix: the reference's Grafana type (when the file says) must match the target's kind
  (`kalzit_kind`); the default is only used when its kind fits the panels' queries (else
  unmapped with a clear note "the organization's default is a PostgreSQL source; this query is
  PromQL"); the UI groups the select by kind, shows matching kinds first and marks the others,
  and leaves out sources without query rights.
- Status: fixed in PR #491: kind checked per query (`source_kind_mismatch`, `default_kind`); the UI groups the select by kind and leaves out sources without query rights.

**GI-16** (major) Ad hoc variables' sources are not in the mapping step
- Where: `ui/src/features/provisioning/grafana.ts:167-169` (only `query` variables count).
- Problem: an ad hoc variable on a source that no panel uses (or uses under another key) never
  appears in the mapping list, so it is always skipped "no mapping". Grafana's own `-- Grafana --`
  annotations and variables on special sources are reported as "no mapping for the data source
  grafana", which reads like a user mistake.
- Repro: `corpus/templating-all.json` variable `sqlfilter`; `corpus/annotations-links-time.json`
  "Deploys (Grafana tags)".
- Proposed fix: count `adhoc` variables (and every variable or annotation with a `datasource`)
  in `readGrafana`; for special sources use the `grafana_source` note, not `no_mapping`.
- Status: fixed in PR #491: ad hoc (and data source) variables count in the mapping step; special sources say `grafana_source`.

**GI-26** (minor) Constant inputs of an external export are not filled in
- Where: `grafana.rs:2574-2579` (only data source inputs), `grafana.rs:1485-1488`.
- Problem: an export for sharing externally turns constants into `__inputs` of type `constant`
  (`${VAR_SITE}`); the import stores the constant as the text `${VAR_SITE}`. Grafana asks for the
  value on import.
- Repro: `corpus/library-panels-export.json` variable `site`.
- Proposed fix: replace `${VAR_X}` by the input's `value`; in the UI let people edit those
  values next to the mapping.
- Status: fixed: PR #491 fills constant inputs from `__inputs`; PR #503 shows one field per constant in the file step and `--input NAME=VALUE` on the command line.

**GI-45** (minor) A panel without a data source (Grafana's default) is skipped
- Where: `server/src/routes/dashboards.rs:1067-1078`; `grafana.rs:193-232`.
- Problem: old dashboards leave `datasource` out (or `null`) for "the default source". When the
  org has no default source of a fitting kind the panel is skipped with "no mapping", although
  the user could simply map Grafana's default in the mapping step.
- Repro: `corpus/legacy-rows-schema-12.json` (the panel without a `datasource`).
- Proposed fix: list "Grafana's default source" as its own entry in the mapping step (UI and
  `--map default=...`) whenever a panel, variable or annotation relies on it; combine with the kind
  check of GI-9.
- Status: fixed in PR #503: the mapping step has a row for the default data source (key `default`, as `--map default=...`), so panels without a data source follow the choice; a test covers the row.

### Panels and layout

**GI-4** (major) Library panels are skipped although the file carries them
- Where: `grafana.rs:1146-1154`; `ui/src/i18n/en/provisioning.json:112`.
- Problem: Grafana's "Share dashboard with another instance" export holds every library panel's
  full model in `__elements` (`kind` 1, `model`), and the panel itself only `libraryPanel.uid`.
  The import skips all of them with "its content is not in the dashboard JSON", which is wrong for
  these files; the UI hint tells people to "export the dashboard with embedded panels", which
  Grafana does not offer under that name.
- Repro: `corpus/library-panels-export.json` panels 1 and 2 (panel 3 references an element that
  is missing).
- Proposed fix: resolve `libraryPanel.uid` in `__elements` (merging the reference's `gridPos`,
  `id`, `title`), convert it like a panel and note "library panel X became a normal panel"; or
  create a Kalzit library panel (decision D3). Skip only when the element is missing; say in the
  hint which export setting includes them.
- Status: fixed in PR #491 (decision D3): models from `__elements` become normal panels with `library_panel_converted`.

**GI-11** (minor) Repeats over single-value variables with "All" are dropped
- Where: `grafana.rs:1309-1321`, `grafana.rs:2618-2624`, `grafana.rs:1545`.
- Problem: Grafana repeats a panel or row over a variable that is multi-value **or** includes
  "All". A single-select custom or query variable with "All" (common for "per region" pages) loses
  its repeat with "that variable does not take several values here", though Kalzit's repeat would
  work when "All" is picked.
- Repro: `corpus/rows-repeats.json` panel 4 (`channel`).
- Proposed fix: record `include_all` with the variable and allow the repeat when it is multi or
  includes All; check what Kalzit's repeat does with a single value and with All.
- Status: fixed in PR #491: such a variable becomes multi-value when a panel or row repeats over it (`variable_multi_for_repeat`), and SQL comparisons with variables that may hold several values become `IN` (`sql_list_comparison`); before, the panel ran `channel = $1, $2, $3` and failed the read-only check.

**GI-17** (major) Saved repeat clones are imported as extra panels and rows
- Where: `grafana.rs:2603-2647` (no check of `repeatPanelId`, `repeatIteration`, `scopedVars`).
- Problem: dashboards saved by Grafana before 10 and many provisioned files still hold the
  repeated copies (`repeatPanelId`, `repeatIteration`). Each copy is imported as its own panel,
  and repeated rows as extra rows, next to Kalzit's own repeat, so the dashboard shows every
  repeated panel twice and stale copies with fixed titles.
- Repro: `corpus/rows-repeats.json` panels 30, 10, 11.
- Proposed fix: leave out panels and rows with `repeatPanelId` (or `repeatIteration`) whose source
  panel is in the file, with one dashboard note "N repeated copies were left out; Kalzit repeats
  them itself".
- Status: fixed in PR #491: saved repeat clones (`repeatPanelId`, rows after a repeated row) are left out with `repeat_copies`.

**GI-18** (minor) Silent caps and silently dropped settings
- Where: `grafana.rs:2594` (variables `take(100)`), `grafana.rs:2692` (annotations `< 20`),
  `grafana.rs:2699` (links `take(50)`), `grafana.rs:1323` (panel links `take(20)`),
  `grafana.rs:1261-1266` (`timeFrom` not starting with `now-`), `grafana.rs:2364`
  (`limitField` as text becomes 10).
- Problem: the items past a cap have no report line at all; a panel time like `now/d` ("today so
  far") is dropped without a note; a limit driven by a variable (`"$rows"`) silently becomes 10.
- Repro: `corpus/annotations-links-time.json` (27 annotations, panel 1 `timeFrom: now/d`),
  `corpus/transformations-fields.json` panel 1 (`limitField: "$rows"`).
- Proposed fix: one skipped item per capped item (or one per kind with the count); keep
  `now/d`-style panel times (`model::is_time` accepts them); a non-numeric limit is skipped with
  `step_dropped`-like note.
- Status: fixed: PR #491 reports variables and annotations past their caps and variable-driven steps; PR #503 reports dashboard links past 50 (`links_capped`) and panel links past 20 (`panel_links_capped`), takes `now/d` panel times as `now-0d/d` and names any other panel time it cannot take (`time_from`).

**GI-21** (minor) Stat, gauge and pie chart: "all values" and the field pick are dropped silently
- Where: `grafana.rs:563-580`, `grafana.rs:833-906`.
- Problem: `reduceOptions.values: true` (one stat or slice per row, typical for SQL tables),
  `reduceOptions.fields` and `limit` are ignored and the panel is reported as converted; in Kalzit
  the stat then reduces the whole column. Calculations other than last, mean, min, max, sum (count,
  range, diff, first, delta) fall back to "last" with a note, although several of them exist as
  Kalzit calculations elsewhere (`panel_options::CALCS`). `lastNotNull` and `last` both become
  `last`, while legends and footers map `last` to `lastRow`.
- Repro: `corpus/transformations-fields.json` panel 4, `corpus/panels-all-types.json` panels 2, 3, 6.
- Proposed fix: note `values: true` and `fields` (or, for stat, map them if Kalzit's stat gains
  "one per row"); widen `Reducer` to the CALCS the stat can compute; one mapping table for all
  calculation names.
- Status: partly fixed in PR #503: "all values" (`reduce_all_values`) and the field pick (`reduce_fields`) are named in the report; a pie chart whose queries are all SQL answering a table takes "all values" over without a note, since Kalzit's pie gives an answer with a text column one slice per row; any other pie keeps a note that says so (`reduce_all_values_pie`). Not fixed: showing every value in Kalzit's stat, gauge and bar gauge and picking fields in them and the pie chart is a panel feature across the editors and the PDF renderer, not an import fix (moved to the M8 panel work, 0.8.6).

**GI-22** (minor) Old graph and singlestat panels lose their unit, thresholds and legend switch silently
- Where: `grafana.rs:1158-1168`, legend `grafana.rs:664-735`.
- Problem: the note says "its own display options are not carried", but the unit (`yaxes[0].format`,
  singlestat `format`), min/max, thresholds (`"50,80"` with `colors`), `valueMaps`, `prefix`/`postfix`
  and `legend.show: false` are easy to carry and matter most: a percent graph becomes unitless and
  a hidden legend shows up (the old legend has `show`, not `showLegend`).
- Repro: `corpus/panels-all-types.json` panels 27, 28; `corpus/legacy-rows-schema-12.json` panels 1, 2.
- Proposed fix: map `yaxes[0]` (format, min, max, decimals), `legend.show`, singlestat `format`,
  `thresholds`+`colors`, `valueMaps`, `valueName` (reducer), `prefix`/`postfix` (suffix unit) the
  way Grafana's own panel migration does; note the rest by name.
- Status: fixed in PR #503: graph and singlestat options move to the new panels before conversion (unit, min, max, decimals, legend, tooltip, thresholds, value and range maps, value name, background or value colour, sparkline, postfix); what has no place is named in `old_panel_options`.

**GI-24** (minor) Old rows layout: row repeats and panel heights are dropped silently
- Where: `grafana.rs:2648-2686`.
- Problem: in the `rows` layout a row's `repeat` is never read (the `gridPos` path reads it), a
  panel's own `height` is ignored, and `sharedCrosshair` (the old shared cursor) is dropped.
- Repro: `corpus/legacy-rows-schema-12.json` row 2, panel 2, `sharedCrosshair`.
- Proposed fix: read row `repeat` as in the `gridPos` path; panel `height` sets its `h`; map
  `sharedCrosshair: true` to `sharedCursor: "crosshair"`.
- Status: fixed in PR #503: old-layout row repeats are kept on multi-value variables (otherwise `repeat_dropped`) and a panel's own `height` sets its grid height.

**GI-27** (minor) Panels without `gridPos` or with a duplicate id
- Where: `grafana.rs:2606-2608`, `grafana.rs:1116-1126`.
- Problem: a panel without `gridPos` gets `w` 0 and is fitted to one column at the top (with a
  "fitted" note but an unusable panel); live, "No gridPos" became `w` 1, `h` 1.
- Repro: `corpus/rows-repeats.json` panels 13, 14 and the second 13.
- Proposed fix: a panel without a place gets Grafana's defaults (`w` 12, `h` 8, placed after the
  previous panel).
- Status: fixed in PR #491: a panel without `gridPos` gets 12 by 8 below the others.

**GI-39** (minor) Series name templates only reach time series panels
- Where: `grafana.rs:486-490` (legend templates collected for Prometheus and Loki),
  `grafana.rs:800-815` (`seriesName` only when the kind is `timeseries`).
- Problem: `legendFormat` (`{{job}}`) names the series in Grafana's bar gauge, bar chart, state
  timeline, status history, pie chart and stat too. The import drops it for every kind but time
  series without a note, so these panels show raw label sets such as
  `{__name__="up", instance="prometheus:9090", job="prometheus"}` as names.
- Repro: `corpus/panels-all-types.json` (bar gauge, state timeline, status history); screenshot
  `05-kalzit-panels-all-types-top.jpg`.
- Proposed fix: write `seriesName` for every panel kind whose Kalzit options have it; where a kind
  has none, add the note `legend_format` naming the template.
- Status: partly fixed in PR #503: `legend_format` names the template. Not fixed: series names on bar gauge, state timeline, status history and the other panels are a panel feature (moved to the M8 panel work, 0.8.6).

**GI-40** (minor) HTML text panels show their markup
- Where: `grafana.rs:950-965` (`html` becomes `plain` with the note `html_text`).
- Problem: the note is honest, but the panel then shows the tags themselves (`<b>`, `<ul><li>`,
  `<a href>`), which reads like a broken panel. Most HTML text panels hold simple formatting.
- Repro: `corpus/panels-all-types.json` (text panel in HTML mode); screenshot
  `05-kalzit-panels-all-types-top.jpg`.
- Proposed fix: convert the common tags (`b`, `strong`, `i`, `em`, `a`, `ul`/`ol`/`li`, `h1`-`h6`,
  `p`, `br`, `code`, `pre`) to Markdown and drop all others (scripts and styles with their content),
  keeping the note when anything was dropped.
- Status: fixed in PR #503: HTML text panels become Markdown (headings, paragraphs, emphasis, code, lists, safe links, line breaks), text that looks like Markdown is escaped and emphasis keeps its spaces outside; scripts, styles and other tags are dropped with `html_text`.

**GI-41** (minor) Geomap lookup by country name finds nothing, without a note
- Where: `grafana.rs:1809-1825`.
- Problem: Grafana's default lookup list (`countries`) matches country names and codes; Kalzit
  looks up codes only. The note fires only for other lists, so a geomap keyed by names
  ("Germany") is reported converted and shows "Codes not found: 8".
- Repro: `corpus/panels-all-types.json` (geomap, lookup on `country`); screenshot
  `06-kalzit-panels-geomap-timeline.jpg`.
- Proposed fix: let Kalzit's lookup also accept English country names; until then always add the
  note "Kalzit looks up ISO country codes" for lookup layers.
- Status: partly fixed in PR #503: lookups by country or an empty gazetteer are named in `geomap_lookup_codes`. Not fixed: a country-name lookup in Kalzit's map panel is a map feature (moved to the M8 map panel work, 0.8.6).

**GI-42** (polish) Old `[[var]]` syntax stays in row and panel titles
- Where: `grafana.rs:1137-1145` (titles are taken as they are), `grafana.rs:277-290`
  (`plain_variables` is used for queries only).
- Problem: queries turn `[[job]]` into `$job`, titles do not, so a row "Per job: [[job]]" keeps
  the brackets and shows them literally.
- Repro: `corpus/legacy-rows-schema-12.json` (row and panel titles).
- Proposed fix: run titles, descriptions and links through the same rewrite.
- Status: fixed in PR #491: `[[name]]` in titles becomes `$name`.

**GI-43** (polish) Skipped panels leave holes in the grid
- Where: `grafana.rs:2603-2647`.
- Problem: each skipped panel keeps its place empty, so a dashboard with a skipped logs panel or
  library panel shows a blank area of that size with no hint where the content went.
- Repro: `corpus/templating-all.json` (panel 1), `corpus/panels-all-types.json`; screenshot
  `04-kalzit-templating-all.jpg`.
- Proposed fix: either a text panel in the same place ("Not imported: logs panel 'Errors'. See the
  import report.") or move the following panels up; decision D7.
- Status: fixed in PR #491 (decision D7): a skipped panel leaves a text placeholder in the caller's language.

### Transformations and field config

**GI-8** (major) Four common transformations are dropped although Kalzit has the step
- Where: `grafana.rs:2449-2455` (`step_dropped`); Kalzit steps `server/src/analysis/mod.rs:68-205`
  (`Calculate`, `Join`, `Group`, `Sort`).
- Problem: `calculateField` (binary and reduce-row modes), `joinByField`, `groupBy` and `sortBy`
  are among the most used transformations; all four have a Kalzit step, but the import drops them,
  so the table shows other columns and rows than in Grafana.
- Repro: `corpus/transformations-fields.json` panel 1.
- Proposed fix: `calculateField` binary → Calculate (`left op right`, alias as name),
  reduceRow → Calculate with the function where one exists; `joinByField` → Join (by field, mode
  outer/inner); `groupBy` → Group (`groupby` fields as `by`, aggregations mapped by `reducer()`);
  `sortBy` → Sort. Others (`renameByRegex`, `labelsToFields`, `extractFields`,
  `partitionByValues`, `concatenate`, `prepareTimeSeries`) stay noted.
- Status: fixed in PR #491: Calculate, Join, Group and Sort steps.

**GI-23** (minor) Transformations with a variable option silently change
- Where: `grafana.rs:2308-2348` (`byVariable`), `grafana.rs:2363-2367` (limit).
- Problem: `filterFieldsByName` with `byVariable: true` returns no step and the note says "had
  nothing Kalzit could take over" (true but unhelpful); see GI-18 for `limitField` as a variable.
- Repro: `corpus/transformations-fields.json` panel 1.
- Proposed fix: a dedicated note "driven by the variable $fields; Kalzit steps take fixed names".
- Status: fixed in PR #491: the step is left out with `step_by_variable` instead of a silent default.

**GI-28** (minor) Hidden series from the legend click are reported as a hidden-series loss
- Where: `server/src/provisioning/grafana/fields.rs:704-708`, overrides `fields.rs:942-1027`.
- Problem: the override Grafana writes when someone clicks a legend entry (`__systemRef:
  hideSeriesFrom`, `byNames` with `mode: exclude`) is a view state, not a design decision; it is
  reported with the note `hide_from` ("hiding series is not taken over"), so the panel counts as
  approximated for something nobody designed. The converter reads `byNames` without looking at
  `mode`, so the exclude form would be read as include where it reaches the override path.
- Repro: `corpus/transformations-fields.json` panel 3 (last override).
- Proposed fix: skip overrides with `__systemRef: hideSeriesFrom` silently; for `byNames` read
  `mode` and drop (with a note) the exclude form.
- Status: fixed in PR #503: the override the legend click leaves (`__systemRef: hideSeriesFrom`) is dropped without a note; `byNames` with `mode: exclude` is named as a dropped matcher.

### Variables

**GI-15** (minor) Loki and other object-form variable queries are skipped
- Where: `grafana.rs:1373-1377`.
- Problem: Grafana 10+ stores Loki variable queries as an object (`{ type: 1, label, stream }`)
  and so do Elasticsearch (`{ find: "terms", field }`) and Tempo; there is no `query` key, so the
  variable is skipped "it has no query" and every panel using `$app` then fails.
- Repro: `corpus/templating-all.json` variable `app`.
- Proposed fix: Loki `type` 0/1 → Kalzit's Loki label names/values helper (or the LogQL text from
  `definition`); fall back to `definition` for other kinds with a note.
- Status: partly fixed in PR #503: Elasticsearch `find: terms` lookups become a terms query of the source; every other object form is skipped with `variable_query_object`, which names the lookup. Loki and Tempo lookups: not fixed, Kalzit's Loki and Tempo sources have no variable helper queries yet (moved to the M8 variables work, 0.8.6).

**GI-29** (minor) Custom variables: escaped commas and hidden variables
- Where: `grafana.rs:1470-1484`; model `server/src/dashboards/model.rs:341-410` (no hide).
- Problem: `a\,b,c` is split into `a\`, `b`, `c`; variables with `hide` 1 or 2 (labels hidden,
  whole variable hidden, typical for constants) appear in Kalzit's bar; `description` is dropped.
  None of this is in the report.
- Repro: `corpus/templating-all.json` variables `quoted`, `env`, `hidden_label`.
- Proposed fix: split on unescaped commas; note `hide` until Kalzit can hide a variable (D4).
- Status: fixed: PR #491 keeps escaped commas and `hide`; PR #503 names a variable's description in `variable_description` (Kalzit variables have none).

**GI-30** (minor) Interval variables lose "auto" and their current value may break the import
- Where: `grafana.rs:1495-1508`, current at `grafana.rs:1534-1544`.
- Problem: `auto: true` is noted, but the stored current value `$__auto_interval_<name>` is copied
  as the current value of a variable whose options do not hold it; live, the bar shows
  `$__auto_interval_bucket` as the value. The general case is GI-37.
- Repro: `corpus/templating-all.json` variable `bucket`.
- Proposed fix: with `auto`, take the first option (or Kalzit's automatic interval if there is
  one) as current; never copy a `$__auto_interval_*` value.
- Status: fixed in PR #491 through GI-37's check: a current value outside the options becomes the first option (`current_reset`).

**GI-37** (major) One variable with an invalid current value makes every panel fail
- Where: `grafana.rs:1534-1544` (the stored current value is copied without checking it against
  the variable's options); see GI-29 (escaped commas) and GI-30 (auto interval).
- Problem: when the copied current value is not one of the converted options, Kalzit refuses
  every query of the dashboard, not only those using the variable. Live: the custom variable
  `quoted` (`a\,b,c`) became the options `a\`, `b`, `c` with the current value `a,b`, and all
  panels showed '"a,b" is not one of the values of quoted'. The import reported the variable as
  converted.
- Repro: `corpus/templating-all.json` variable `quoted`; screenshot `04-kalzit-templating-all.jpg`.
- Proposed fix: in the converter, keep a current value only when it is among the options (or the
  variable takes custom values), otherwise take the first option with a note `current_reset`; at
  run time, an invalid value of a variable a query does not use must not fail that query (check
  what the dashboard run validates and limit it to the variables the query uses).
- Status: converter part fixed in PR #491 (`current_reset`). Not fixed: the run-time part (validate only the variables a query uses) changes the query route's variable check, a security path, and goes with its own review (moved to 0.8.6).

### Annotations and links

**GI-31** (minor) Annotation options are dropped while the annotation reports "converted"
- Where: `grafana.rs:1646-1690`.
- Problem: `titleFormat`, `textFormat`, `tagKeys`, `step`, `iconColor`, the panel filter
  (`filter.ids`, `exclude`) and Grafana's tag annotations are not taken over, yet the item says
  converted; the Prometheus annotation then shows values instead of "Restart of job".
- Repro: `corpus/annotations-links-time.json` "Restarts (Prometheus)", "Errors (Loki)", "Refunds".
- Proposed fix: carry what Kalzit's annotation query has (colour, title/text templates, tags);
  note the rest by name so the item is approximated.
- Status: fixed in PR #503: `iconColor` becomes the nearest of Kalzit's eight annotation colours (else `annotation_color`); title and text formats, tag keys, step, filters and `useValueForTime` are named in `annotation_options`.

**GI-32** (polish) Link options dropped without a note
- Where: `grafana.rs:1692-1750`, `grafana.rs:1322-1339`.
- Problem: `includeVars`, `keepTime`, `asDropdown`, `tooltip` of dashboard links and Grafana's
  `${__url_time_range}`, `${__field...}`, `${__series.name}` in panel links are not checked; links
  are reported converted though they no longer carry the time and variables.
- Repro: `corpus/annotations-links-time.json` links and panel 1 links.
- Proposed fix: map `keepTime`/`includeVars` if Kalzit links have them, else note; rewrite the
  data link variables Kalzit knows (`${__value...}`, `${__field...}`) and note the others.
- Status: fixed in PR #503: `keepTime`, `includeVars` and tooltips of dashboard links are named in `link_options`; Grafana's link variables (`${__url_time_range}`, `$__all_variables`, ...) in `link_variables`.

**GI-44** (minor) Relative dashboard links and untitled links are refused
- Where: `grafana.rs:1724-1732` (`link_invalid`).
- Problem: Grafana's link to another dashboard is often relative (`d/<uid>/<slug>`), and a link
  without a title shows its URL. The import skips both as "it needs a title and an http, https,
  mailto or path address", so such cross-dashboard links are lost.
- Repro: `corpus/annotations-links-time.json` (the `d/...` link and the untitled link).
- Proposed fix: treat `d/...` as `/d/...` (Kalzit resolves `/d/<uid>` for imported dashboards,
  see GI-33); an untitled link gets its URL as title with a note.
- Status: fixed in PR #503: `d/...` links become `/d/...`; untitled links take their address as title with `link_untitled`.

### Import flow, re-import and rights

**GI-10** (major) Importing again creates a second dashboard every time
- Where: `server/src/routes/dashboards.rs:1049-1103`, `kept_source_uid` `dashboards.rs:1116-1145`.
- Problem: there is no "update the dashboard imported from this uid" and no warning. Importing the
  same Grafana dashboard after a change makes "Shop operations" twice in the same folder; the
  uid check only looks at Kalzit ids and provisioned uids, not at earlier imports, so both keep
  the same Grafana uid and `/d/<uid>` silently moves to the newest. Grafana's own import offers
  "Overwrite".
- Repro: import `corpus/api-wrapper-meta.json` twice.
- Proposed fix: on a uid (or same title in the target folder) that an earlier import holds, the
  report step shows "already imported as <link>" with the choice "Replace (new version of that
  dashboard)" or "Import as a copy"; the API takes `replace: <dashboardId>`, saving a new version
  with the report (decision D5).
- Status: fixed in PR #491 (decision D5): `previous` in the answer, `replace` in the request and `--replace` on the command line; the board Provisioning.dc.html has no frame for it yet.

**GI-20** (major) The UI hides why a file is refused
- Where: `ui/src/features/provisioning/GrafanaImportPage.tsx:170-175`;
  `ui/src/i18n/en/provisioning.json:104`.
- Problem: every server refusal of the file (`dashboards.import_unreadable`: schema too new, v2,
  model checks failed) becomes "The import cannot read this file. Export the dashboard from Grafana
  as classic JSON." and sends people back to step 1, also when the file **is** classic JSON
  (GI-1), and also when one converted panel fails a model check (an import bug, not the file's
  fault). The reason the server gives is never shown.
- Repro: `corpus/grafana13-shop-ops-classic.json` in the UI.
- Proposed fix: give the conversion errors codes (`schema_too_new`, `resource_v2`,
  `model_check`) with params and word them; for `model_check` say it is a Kalzit problem and show
  the detail.
- Status: fixed in PR #491: `problem` codes with params, worded per code in the UI.

**GI-33** (minor) The Grafana uid is not kept for the `{ dashboard, meta }` form
- Where: `server/src/routes/dashboards.rs:1123` (reads `uid` at the top level of the file).
- Problem: for the API answer form the uid sits in `dashboard.uid`, so `/d/<uid>` does not lead to
  the imported dashboard; nothing says so.
- Repro: `corpus/api-wrapper-meta.json`, then open `/d/audit-api`.
- Proposed fix: take the uid from the same object `convert` reads (return it from `convert`).
- Status: fixed in PR #491: the uid is read from `dashboard.uid` of the wrapper (corpus test).

**GI-34** (minor) The command line maps only by id and cannot list what to map
- Where: `server/src/provisioning/cli.rs:756-796`, `server/src/main.rs:215-230`.
- Problem: `--map prom=<id>` needs the Kalzit id (the UI picks by name); there is no way to see
  which Grafana sources a file names before mapping (people dry-run and read the skipped lines).
- Repro: `kalzit provision import-grafana corpus/queries-sources.json --dry-run`.
- Proposed fix: accept a Kalzit source name or id on the right side (`--map prom=Prometheus`); a
  `--list-sources` (or the dry run's first lines) prints each Grafana source with its uses and the
  suggested Kalzit source, as the UI's step 2 does.
- Status: fixed in PR #503: `--map` takes a Kalzit id or name (a name several sources share is refused with their ids), `--list-sources` prints each source of the file with its uses and the suggested Kalzit source, as the mapping step does.

**GI-35** (polish) Texts and docs out of step with the screens
- Where: `docs/guide/grafana-import.md` ("three steps", the UI has four; "6 to 41"; the
  library panel advice); `ui/src/i18n/en/provisioning.json:116` ("For folders managed by files
  there is kalzit provision import-grafana": the command goes through the same API and rights).
- Problem: the guide and the hints describe steps, versions and a workaround that the import does
  not have, so people follow advice that does not match the screens.
- Repro: read `docs/guide/grafana-import.md` next to the import screens with any corpus file.
- Proposed fix: correct with the fixes above.
- Status: fixed in PR #491: the guide, the API docs, the step count and the library panel, variable and rights hints match the screens.

**GI-36** (polish) Grafana's folder is not offered as the target folder
- Where: `GrafanaImportPage.tsx` (folder starts empty or from `?folder`).
- Problem: the `{ dashboard, meta }` form carries `meta.folderTitle`; the import could propose
  the Kalzit folder of that name.
- Repro: `corpus/api-wrapper-meta.json`.
- Proposed fix: preselect a folder with the same name when the importer may write there.
- Status: fixed in PR #503: the folder named in `meta.folderTitle` is preselected when the importer may write there and no folder was given.

## Review findings of PR #491

**N7** (low) A `CASE` at the top level of an MSSQL select list was not rewritten
- Where: `server/src/provisioning/grafana.rs`, `list_comparisons`.
- Problem: `=` after a name in an MSSQL select list was taken as an alias (`label = expr`)
  anywhere, so `CASE WHEN channel = $channel` at the top level of the list kept a single-value
  comparison for a multi-value variable.
- Proposed fix: take `=` as an alias only right after `select`, `distinct`, `all`, `top n` or a
  comma.
- Status: fixed in PR #503 (`starts_select_item`, which also looks past comments before the name; unit tests).

**N8** (low) `list_comparisons` did not skip `[...]` names for MSSQL
- Where: `server/src/provisioning/grafana.rs`, `list_comparisons` and `quoted_sql_variables`.
- Problem: `[a = $channel]` is a bracketed name, not a comparison, but was rewritten to `IN`.
- Proposed fix: skip bracketed names in the MSSQL dialect like quoted ones; `[$x]` becomes
  `${x:identifier}`.
- Status: fixed in PR #503 (unit tests for `]]` escapes and apostrophes inside brackets).

## Review findings of PR #503

**F4** (minor) PDF reports print a text panel's Markdown as it is written
- Where: `server/src/reports/gather.rs:263` (the text panel's content taken as it is),
  `server/src/reports/pdf.rs:623` (`Body::Text`, only a leading `#` is read).
- Problem: imported text panels are now Markdown (GI-40) with escapes such as `\*` and marks such
  as `**bold**` and `[label](address)`; the report's PDF shows those characters instead of the
  formatting the panel shows in the UI.
- Proposed fix: read the panel's Markdown in the PDF renderer (headings, emphasis, code, lists,
  links as their label, escapes), as the UI does.
- Status: not fixed; outside the import, moved to 0.8.6 (report renderer).

## Decisions checked

The follow-up import PR checked D1 to D7 against the code: D1 `grafana/v2.rs` converts v2 and
v1 resources in the server; D2 the Prometheus and Loki expanders accept checked interval,
constant and custom variables in duration and number positions; D3 `__elements` models become
normal panels with `library_panel_converted`; D4 `hide` is kept on variables; D5 `previous` and
`replace` with `replaceVersion` in the API and the UI, and since PR #503 `--replace-version` on the
command line (the current version is used when it is left out); D6 quoted SQL variables are
rewritten per dialect with a note; D7 skipped panels leave a text placeholder. All complete.

## Live results

Kalzit (a build of `main` at `fd95c1e9`, port 3310) with the comparison sources; Grafana 13.0.2
on 127.0.0.1:3300 with the same corpus. Every corpus file was converted through
`POST /api/orgs/{orgId}/dashboards/import/grafana` (dry run, mapping `prom`, `loki`, `shop-pg`),
six were saved and opened next to Grafana.

| File | Import answer | Seen when opened |
| --- | --- | --- |
| `grafana13-shop-ops-classic.json` | refused, 422 "schemaVersion 42 is not read" | (GI-1, GI-20) |
| `grafana13-shop-ops-v1beta1.json`, `schema-v1-resource.json` | refused as "v2" | (GI-2) |
| `grafana13-shop-ops-v2.json`, `schema-v2-resource.json` | refused | (GI-2) |
| `queries-sources.json` | panels "converted" | `topk($topn ...)` and `[$__range_s]` fail ("Put the variable topn inside a quoted label value", "There is no macro __range_s"); LogQL `$__auto` and `[$win]` the same; SQL `'$host'` empty, `"$metric"` 'column "$metric" does not exist'; `${size:raw}` became `ORDER BY $size` (GI-3, GI-5, GI-14); mixed and expression panels "converted" (GI-38) |
| `templating-all.json` | variables converted; panel 1, `job`, `instance`, `app` skipped | every panel fails because of `quoted` (GI-37); `bucket` shows `$__auto_interval_bucket` (GI-30); hidden variables visible (GI-29); hole for panel 1 (GI-43) |
| `panels-all-types.json` | logs, traces, candlestick, canvas, lists, flame graph skipped | bar gauge, state timeline and status history show raw label sets (GI-39); HTML text shows tags (GI-40); geomap "Codes not found: 8" (GI-41) |
| `rows-repeats.json` | converted | repeat clones (panel 30, row 10, panel 11) imported as extra panels and a second "Per job" row (GI-17); "No gridPos" became 1 x 1 (GI-27); repeat on `channel` dropped (GI-11) |
| `api-wrapper-meta.json` | converted | importing twice gives two dashboards (GI-10); `/d/audit-api` answers 404 while `/d/audit-rows` works (GI-33) |
| `annotations-links-time.json` | 20 of 27 annotations, no line for the other 7 | "Deploys (Grafana tags)" reported `no_mapping` (GI-16, GI-18); options dropped but "converted" (GI-31); untitled and `d/...` links skipped (GI-44); panel `timeFrom: now/d` dropped silently (GI-18) |
| `library-panels-export.json` | library panels skipped with empty titles | constant stays `${VAR_SITE}` (GI-4, GI-26) |
| `transformations-fields.json` | only organize and limit kept | limit silently 10; calculateField, joinByField, groupBy, sortBy `step_dropped` (GI-8, GI-18); overrides by type, query and value `override_matcher`; stat `values: true` dropped silently (GI-21); legend-click override noted as `hide_from` (GI-28) |
| `legacy-rows-schema-12.json` | converted | row repeat dropped (GI-24); `[[job]]` in titles (GI-42); panel without a data source skipped (GI-45); the old graph's hidden legend shows (GI-22) |

Screenshots in `C:/Users/klein/kz-ci/shots/import-audit/` (outside the repository):
`01-grafana-panels-all-types.jpg`, `02-grafana-templating-all.jpg`,
`03-kalzit-queries-sources.jpg`, `04-kalzit-templating-all.jpg`,
`05-kalzit-panels-all-types-top.jpg`, `06-kalzit-panels-geomap-timeline.jpg`,
`07-kalzit-rows-repeats.jpg`.

The command line was not run against the instance (it needs a service-account token); it sends
the file and mapping to the same API, so the results above apply to it, and GI-34 comes from the
code.

## Decisions

Decided by the owner on 3 Dec 2026: the recommended option (a) in every case. The options not
chosen stay listed for the record.

- **D1 Grafana's v2 resource (default export of Grafana 13).** Decided (a): convert v2 in the
  server (same converter behind a v2-to-classic reader, so one report and one set of tests). Not
  chosen: (b) refuse v2 with exact export instructions only; (c) ask the user to paste the
  classic JSON.
- **D2 PromQL/LogQL variables outside label values.** Decided (a): allow variables written into
  the query text outside label values only for checked interval, constant and custom variables
  whose values are validated by a strict pattern, plus `$__range_s`/`$__range_ms`/`$__auto`, and
  only in duration and number positions in the Prometheus and Loki expanders; the import reports
  the rest. Not chosen: (b) keep the rule; the import rewrites nothing and reports every such
  query as approximated with a note; (c) keep the rule and skip such queries.
- **D3 Library panels from `__elements`.** Decided (a): import them as normal panels with a note
  (simple, no new shared state). Not chosen: (b) create Kalzit library panels from them, matched
  by uid on a later import; (c) keep skipping.
- **D4 Hidden variables.** Decided (a): add `hide` (label / variable) to Kalzit's variable model,
  small and used by many Grafana dashboards (constants). Not chosen: (b) note them in the report
  only.
- **D5 Importing again.** Decided (a): detect an earlier import of the same Grafana uid and offer
  "Replace" (new version, keeps the dashboard id, links and shares) or "Import as a copy". Not
  chosen: (b) always a copy with a warning; (c) always replace.
- **D6 Quoted SQL variables (GI-3).** Decided (a): rewrite exact `'$x'` literals to `$x` and
  partial ones to the engine's concatenation, with a note. Not chosen: (b) only note them; (c)
  make Kalzit's SQL expand variables inside string literals (changes the binding guarantee).
- **D7 Skipped panels in the grid (GI-43).** Decided (a): put a small text panel in the skipped
  panel's place that names what was not imported and points to the report. Not chosen: (b) close
  the gap by moving later panels up; (c) leave the hole.
