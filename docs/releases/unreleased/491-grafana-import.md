## Improved

- The Grafana import reads Grafana 13 files: schema version 42, the v1 resource and the v2
  resource that "Export as code" writes by default
  ([Grafana import](../../guide/grafana-import.md)).
- Importing the same Grafana dashboard again offers to replace the earlier import with a new
  version, keeping its links, shares and history, or to import a copy; on the command line with
  `--replace`. Replacing stays in the dashboard's folder, takes only the same Grafana dashboard,
  and says so when someone saved the dashboard in the meantime.
- Library panels carried in an "Export for sharing externally" file become normal panels, and a
  skipped panel leaves a text panel in its place that points to the import report.
- Logs and traces panels, Tempo and Jaeger queries, OpenSearch sources and Elasticsearch date
  histograms with metrics are imported; so are the transformations add field from calculation,
  join by field, group by and sort by.
- Data source variables keep working after the import: their panels follow the variable, and only
  the source it starts with needs a mapping. Ad hoc variables' sources are in the mapping step.
- Dashboard variables can be hidden from the variable bar, the label only or the whole variable;
  hidden Grafana variables stay hidden.
- PromQL and LogQL take a variable outside quotes where its checked value fits: a duration in
  `[...]` or after `offset`, a number in `topk($n, ...)`; `$__range_s`, `$__range_ms` and
  `$__auto` work too.
- The import's data source list is grouped by kind and offers only sources you may query.

## Fixed

- SQL with Grafana's quoted variables (`host = '$host'`) no longer imports as a query that
  silently matches nothing: the quotes are taken away and the report names the change.
- An imported SQL panel that compares a variable with "All" or several values
  (`channel = $channel`) no longer fails with a statement Kalzit cannot read: the comparison
  becomes `IN ($channel)`, and a panel Grafana repeats over a single-value variable with "All"
  keeps repeating. Dashboards imported before need to be imported again (Replace).
- PromQL with a variable outside a quoted label value is no longer reported as converted while it
  fails on every run.
- A panel that lost some of its queries, or a query mapped to a data source of another kind
  (also through the organization's default), is no longer reported as converted.
- A variable whose stored value is not among its values no longer makes every panel fail after
  the import.
- Repeated panel copies saved in a Grafana file are no longer imported as extra panels.
- When the server cannot read a file, the import says why instead of a general message.

## Checklist for Windows (manual)

- In PowerShell, run `kalzit provision import-grafana` with a Grafana JSON file twice, the second time with `--replace <id>` as the first run suggests; check that the dashboard gets a new version instead of a copy.
