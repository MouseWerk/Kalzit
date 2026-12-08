import { monogram } from "../../lib/monogram";

/**
 * The family of data each data source kind belongs to, and the helpers that need nothing else.
 * Kept apart from kindMarks.tsx, which bundles the logos, so that the shell (the Start page's
 * source status) can ask for a kind's family without loading every logo with the first page.
 */
export type KindFamily =
  | "sql"
  | "sqlFile"
  | "metrics"
  | "documents"
  | "search"
  | "file"
  | "http"
  | "graph"
  | "issues"
  | "plugin"
  | "generic";

export const KIND_FAMILIES: Readonly<Record<string, KindFamily>> = {
  postgres: "sql",
  mysql: "sql",
  mssql: "sql",
  sqlite: "sqlFile",
  clickhouse: "sql",
  clickhouse_native: "sql",
  oracle: "sql",
  bigquery: "sql",
  snowflake: "sql",
  databricks: "sql",
  prometheus: "metrics",
  graphite: "metrics",
  influxdb: "metrics",
  loki: "search",
  tempo: "search",
  jaeger: "search",
  mongodb: "documents",
  elasticsearch: "search",
  opensearch: "search",
  file: "file",
  http_json: "http",
  neo4j: "graph",
  memgraph: "graph",
  tigergraph: "graph",
  redis: "documents",
  arangodb: "graph",
  gremlin: "graph",
  couchbase: "documents",
  jira: "issues",
  zabbix: "metrics",
};

/**
 * Whether a kind comes from a plugin: plugin ids are reverse domain names with at least one dot
 * (docs/ARCHITECTURE.md, "Manifest"), built-in kinds never have one.
 */
export function isPluginKind(kind: string): boolean {
  return kind.includes(".");
}

export function kindFamily(kind: string): KindFamily {
  if (Object.hasOwn(KIND_FAMILIES, kind)) {
    return KIND_FAMILIES[kind] as KindFamily;
  }
  return isPluginKind(kind) ? "plugin" : "generic";
}

/** The two letters of a plugin kind's tile: "Sn" for Snowflake, "SH" for SAP HANA. */
export function kindMonogram(name: string): string {
  return monogram(name);
}
