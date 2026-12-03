# Grafana import audit corpus (3 Dec 2026)

Hand-written Grafana dashboard files for the import audit in
`docs/quality/import/grafana-import-2026-12-03.md`. Each file names the findings (`GI-n`) it
reproduces there. They use the data source uids of the comparison setup (`prom`, `loki`,
`shop-pg`); the other uids (`tempo`, `es-logs`, `influx`, `mysql-shop`, `mssql-erp`, `pyro`,
`sheets`) stand for sources that setup does not have.

| File | What it covers |
| --- | --- |
| `panels-all-types.json` | Every common panel type, old graph, singlestat and table panels, a plugin panel |
| `rows-repeats.json` | Open, collapsed and empty rows, panel and row repeats, saved repeat clones, odd grid places, a duplicate id |
| `library-panels-export.json` | An "export for sharing externally" file with `__inputs`, `__elements` and library panel references |
| `templating-all.json` | Every variable type, a data source variable used by panels, Loki and SQL variable queries, variable formats |
| `queries-sources.json` | Queries of Prometheus, Loki, PostgreSQL, MySQL, SQL Server, Elasticsearch, InfluxDB, Tempo, mixed, `-- Dashboard --`, `-- Grafana --`, expressions, the default source and an unknown source type |
| `transformations-fields.json` | Common transformations, field config, units, thresholds, mappings, links and overrides of every matcher |
| `annotations-links-time.json` | Annotations of every kind (more than 20), dashboard and panel links, time settings, panel time overrides |
| `legacy-rows-schema-12.json` | The old `rows` layout with row repeats, `[[var]]` syntax and data source names |
| `schema-v1-resource.json` | Grafana 12/13 "export as code", v1 resource (classic JSON inside `spec`) |
| `schema-v2-resource.json` | Grafana 12/13 "export as code", v2 resource (`elements` and `layout`) |
| `api-wrapper-meta.json` | The answer of Grafana's `GET /api/dashboards/uid/<uid>` (`{ dashboard, meta }`) |
| `grafana13-shop-ops-classic.json` | Grafana 13.0.2's classic export of the comparison dashboard "Shop operations" (`schemaVersion` 42) |
| `grafana13-shop-ops-v1beta1.json` | The same dashboard from Grafana 13's v1beta1 resource API (metadata trimmed) |
| `grafana13-shop-ops-v2.json` | The same dashboard as Grafana 13's default export, the v2 resource (metadata trimmed) |

The three `grafana13-*` files are exports of "Shop operations", a test dashboard written for
Kalzit's comparison instance, not one of Grafana's sample dashboards. In the resource files the
`metadata` keeps only `name` and `namespace`; Grafana's internal ids and user references are
removed.
