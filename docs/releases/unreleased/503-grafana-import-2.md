## Improved

- The Grafana import carries over more of a dashboard: the old graph and singlestat panels keep
  their unit, limits, decimals, legend, thresholds and value maps; HTML text panels become
  Markdown; row repeats of the old layout and a panel's own height stay; `now/d` panel times
  work; Prometheus and Loki step options become the query's minimum step; Elasticsearch extended
  stats, percentiles, derivative, cumulative sum, serial difference, histogram and filters
  buckets are imported, and Elasticsearch terms lookups of variables too.
- Grafana's variable formats (`${x:sqlstring}`, `${x:csv}` in `IN (...)`, `${x:regex}` and
  more) become Kalzit's way of binding values; a variable used as a column or table name becomes
  a checked name.
- What the import cannot take over is named in its report: "all values" and field picks of stat
  panels, legend formats, lookups by country name, link and annotation options, variable
  descriptions and other query options. Annotation colours take the nearest annotation colour.
- The mapping step has a row for Grafana's default data source, and constants an export for
  another instance asks for get a field each. A folder named in Grafana's answer is proposed.
- On the command line: `--list-sources` shows the data sources a file names and the Kalzit
  source proposed for each, `--map` takes a Kalzit data source by name too, `--input` sets a
  constant, and `--replace-version` stops the import when the dashboard was saved since.
- Text panels show a Markdown mark after a backslash as text: `\*`, `\_`, `` \` ``, `\[`, `\]`,
  and `\#`, `\>`, `\-`, `\+` or `1\.` at the start of a line. Every other backslash stays as
  typed, such as in `C:\Users`.

## Fixed

- SQL Server panels with a `CASE` in the select list, or a `[...]` column name holding `=`, keep
  their multi-value variable comparisons correct after the import.
- Imported HTML text that looks like Markdown (`*`, `#` at a line start, `[...]`) stays text.
- Dashboard links without a title or with a `d/...` address are no longer skipped.
- The override Grafana's legend click leaves is no longer reported as a lost setting.

## Checklist for Windows (manual)

- In PowerShell, run `kalzit provision import-grafana <file> --list-sources` on a Grafana JSON
  file and check that each data source shows with a proposed Kalzit source; then import it with
  `--map <grafana>=<Kalzit name>`.
