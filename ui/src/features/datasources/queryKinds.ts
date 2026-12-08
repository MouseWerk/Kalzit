import { isRecord } from "../../api/client";
import { httpQueryText, isHttpQuery, parseHttpQuery } from "./editors/httpQuery";
import { isSearchQuery, parseSearchQuery, searchQueryText } from "./editors/searchQuery";
import { emptyMongoQuery, isMongoQuery, mongoQueryText } from "./mongoQuery";

/**
 * The query forms of the M1 data source kinds (docs/api/datasources.md): SQL sources take exactly
 * `{sql}`, Prometheus takes `{expr, instant?, minStepMs?}`. Anything else is rejected as a wrong
 * query form, so these are the only shapes the editors produce. Whether a result is drawn as a
 * table or a time series is the panel's choice from the frame, not part of the query.
 */

export const SQL_KINDS = [
  "postgres",
  "mysql",
  "mssql",
  "sqlite",
  "clickhouse",
  "oracle",
  "clickhouse_native",
  "bigquery",
  "snowflake",
  "databricks",
] as const;
/** Graph sources queried in Cypher; their query form is `{cypher}` (panels/graph/adapter.ts). */
export const CYPHER_KINDS = ["neo4j", "memgraph"] as const;
/** Kinds whose results are documents and whose queries are pipelines (mongoQuery.ts). */
export const MONGO_KINDS = ["mongodb"] as const;
/**
 * Elasticsearch and OpenSearch (`{lucene}` or `{dsl}`), CSV and JSON files (`{}`: the source names
 * the file) and HTTP JSON (`{path?, params?, documentsPath?}`).
 */
export const SEARCH_KINDS = ["elasticsearch"] as const;
/**
 * Trace sources (docs/guide/traces.md): Tempo takes `{traceql}`, `{traceId}` or `{tagValues}`,
 * Jaeger `{traceId}`, `{service, ...}` or `{list}` (editors/TraceQueryEditor.tsx).
 */
export const TRACE_KINDS = ["tempo", "jaeger"] as const;
export type EditorFamily =
  | "sql"
  | "promql"
  | "influx"
  | "logql"
  | "mongo"
  | "cypher"
  | "gsql"
  | "aql"
  | "gremlin"
  | "sqlpp"
  | "search"
  | "trace"
  | "file"
  | "http"
  | "graphite"
  | "redis"
  | "jira"
  | "zabbix"
  | "plugin";

export interface SqlQuery {
  sql: string;
}

export interface PromQuery {
  expr: string;
  instant?: boolean;
  /** Lower bound of the range query's step, in milliseconds. */
  minStepMs?: number;
}

/** InfluxDB: one language per query; which ones the source answers depends on its version. */
export type InfluxLanguage = "flux" | "influxql" | "sql";
export const INFLUX_LANGUAGES: readonly InfluxLanguage[] = ["flux", "influxql", "sql"];

export type InfluxQuery = { flux: string } | { influxql: string } | { sql: string };

/** Loki: LogQL with the line limit and direction of log queries. */
export interface LokiQuery {
  logql: string;
  limit?: number;
  direction?: "backward" | "forward";
  instant?: boolean;
  minStepMs?: number;
}

/** Graphite: one render target, Graphite's functions included. */
export interface GraphiteQuery {
  target: string;
}

/** Redis: one read-only command as redis-cli takes it (`HGETALL user:42`). */
export interface RedisQuery {
  command: string;
}

/**
 * Zabbix: the history of items, found by item key (with an optional host) or by item ID. The
 * history type is the item's own unless set (0 float, 1 character, 2 log, 3 unsigned, 4 text);
 * `latest` reads only the newest value of each item.
 */
export interface ZabbixQuery {
  key?: string;
  itemid?: string;
  host?: string;
  history?: number;
  latest?: boolean;
}

export const ZABBIX_HISTORY_TYPES = [0, 1, 2, 3, 4] as const;

export interface CypherQuery {
  cypher: string;
}

/**
 * TigerGraph: an interpreted GSQL query, or an installed query by name, each with typed
 * parameters; a declared parameter without one takes the dashboard variable of its name.
 */
export type GsqlQuery =
  | { gsql: string; params?: Record<string, unknown> }
  | { installed: string; params?: Record<string, unknown> };

/**
 * The kinds queried in one text language of their own: ArangoDB in AQL (`{aql}`), Gremlin
 * servers in Gremlin traversals (`{gremlin}`), Couchbase in SQL++ (`{sqlpp}`).
 */
export const TEXT_LANGUAGE_KINDS = {
  arangodb: "aql",
  gremlin: "gremlin",
  couchbase: "sqlpp",
} as const satisfies Record<string, EditorFamily>;
export type TextLanguage = (typeof TEXT_LANGUAGE_KINDS)[keyof typeof TEXT_LANGUAGE_KINDS];

export function familyOf(kind: string): EditorFamily | undefined {
  // A plugin's kind is its id, a reverse domain name; built-in kinds never have a dot. Its query
  // form is the plugin's own, edited as JSON.
  if (kind.includes(".")) {
    return "plugin";
  }
  if ((SQL_KINDS as readonly string[]).includes(kind)) {
    return "sql";
  }
  if ((MONGO_KINDS as readonly string[]).includes(kind)) {
    return "mongo";
  }
  if ((CYPHER_KINDS as readonly string[]).includes(kind)) {
    return "cypher";
  }
  if (kind === "tigergraph") {
    return "gsql";
  }
  if (Object.hasOwn(TEXT_LANGUAGE_KINDS, kind)) {
    return TEXT_LANGUAGE_KINDS[kind as keyof typeof TEXT_LANGUAGE_KINDS];
  }
  if ((SEARCH_KINDS as readonly string[]).includes(kind)) {
    return "search";
  }
  if (kind === "file") {
    return "file";
  }
  if (kind === "http_json") {
    return "http";
  }
  if (kind === "influxdb") {
    return "influx";
  }
  if ((TRACE_KINDS as readonly string[]).includes(kind)) {
    return "trace";
  }
  if (kind === "loki") {
    return "logql";
  }
  if (kind === "graphite") {
    return "graphite";
  }
  if (kind === "redis") {
    return "redis";
  }
  if (kind === "jira") {
    return "jira";
  }
  if (kind === "zabbix") {
    return "zabbix";
  }
  return kind === "prometheus" ? "promql" : undefined;
}

/** Jira's result kinds: each has one shape (issues, time series, sprints, worklogs: frame). */
/** The result kinds the query editor offers; `links` answers a graph, the others a table. */
export const JIRA_RESULTS = ["issues", "timeseries", "sprints", "worklogs", "links"] as const;
/** The result kinds of the annotation templates (board Jira, frame 11). */
export const JIRA_MARK_RESULTS = ["versions", "events"] as const;
export type JiraResult = (typeof JIRA_RESULTS)[number] | (typeof JIRA_MARK_RESULTS)[number];
export const JIRA_VERSION_CHOICES = ["released", "all"] as const;
export type JiraVersionChoice = (typeof JIRA_VERSION_CHOICES)[number];
export const JIRA_SERIES = ["created", "resolved", "open"] as const;
export type JiraSeries = (typeof JIRA_SERIES)[number];
export const JIRA_INTERVALS = ["hour", "day", "week"] as const;
export type JiraInterval = (typeof JIRA_INTERVALS)[number];
export const JIRA_SPRINT_STATES = ["all", "active", "closed", "future"] as const;
export type JiraSprintState = (typeof JIRA_SPRINT_STATES)[number];
/** The server's highest issue limit for one query. */
export const JIRA_MAX_ISSUES = 10_000;
/** The most issues a graph of links reads from the JQL. */
export const JIRA_MAX_LINK_ISSUES = 500;

/** How a row becomes an annotation; each part has the template's default when absent. */
export interface JiraMapping {
  time?: string;
  /** "" makes a point. */
  end?: string;
  openUntilNow?: boolean;
  text?: string;
  tags?: string[];
}

/**
 * Jira (docs/api/datasources.md, "Jira"): one result kind, JQL, and the options of that kind.
 * Fields are ids (`summary`, `customfield_10016`); empty means Kalzit's default columns.
 */
export interface JiraQuery {
  result: JiraResult;
  jql: string;
  fields?: string[];
  limit?: number;
  series?: JiraSeries[];
  interval?: JiraInterval;
  board?: number;
  sprintState?: JiraSprintState;
  linkEdges?: boolean;
  hierarchy?: boolean;
  neighbours?: boolean;
  project?: string;
  versions?: JiraVersionChoice;
  mapping?: JiraMapping;
}

/** A new Jira annotation query: the versions template (board Jira, frame 11). */
export const JIRA_ANNOTATION_QUERY: JiraQuery = { result: "versions", jql: "" };

function oneOf<T extends string>(list: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (list as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

export function parseJiraQuery(query: unknown): JiraQuery {
  const value = isRecord(query) ? query : {};
  const parsed: JiraQuery = {
    result: oneOf([...JIRA_RESULTS, ...JIRA_MARK_RESULTS], value.result) ?? "issues",
    jql: typeof value.jql === "string" ? value.jql : "",
  };
  if (Array.isArray(value.fields)) {
    const fields = value.fields.filter((f): f is string => typeof f === "string");
    if (fields.length > 0) {
      parsed.fields = fields;
    }
  }
  if (
    typeof value.limit === "number" &&
    Number.isInteger(value.limit) &&
    value.limit >= 1 &&
    value.limit <= JIRA_MAX_ISSUES
  ) {
    parsed.limit = value.limit;
  }
  if (Array.isArray(value.series)) {
    const series = value.series.flatMap((s) => oneOf(JIRA_SERIES, s) ?? []);
    if (series.length > 0) {
      parsed.series = series;
    }
  }
  const interval = oneOf(JIRA_INTERVALS, value.interval);
  if (interval !== undefined) {
    parsed.interval = interval;
  }
  if (typeof value.board === "number" && Number.isInteger(value.board) && value.board > 0) {
    parsed.board = value.board;
  }
  const state = oneOf(JIRA_SPRINT_STATES, value.sprintState);
  if (state !== undefined) {
    parsed.sprintState = state;
  }
  for (const key of ["linkEdges", "hierarchy", "neighbours"] as const) {
    if (typeof value[key] === "boolean") {
      parsed[key] = value[key];
    }
  }
  if (typeof value.project === "string" && value.project !== "") {
    parsed.project = value.project;
  }
  const versions = oneOf(JIRA_VERSION_CHOICES, value.versions);
  if (versions !== undefined) {
    parsed.versions = versions;
  }
  if (isRecord(value.mapping)) {
    const m = value.mapping;
    const mapping: JiraMapping = {};
    for (const key of ["time", "end", "text"] as const) {
      if (typeof m[key] === "string") {
        mapping[key] = m[key];
      }
    }
    if (typeof m.openUntilNow === "boolean") {
      mapping.openUntilNow = m.openUntilNow;
    }
    if (Array.isArray(m.tags)) {
      mapping.tags = m.tags.filter((tag): tag is string => typeof tag === "string");
    }
    parsed.mapping = mapping;
  }
  return parsed;
}

export function parseSqlQuery(query: unknown): SqlQuery {
  const value = isRecord(query) ? query : {};
  return { sql: typeof value.sql === "string" ? value.sql : "" };
}

export function parsePromQuery(query: unknown): PromQuery {
  const value = isRecord(query) ? query : {};
  const parsed: PromQuery = { expr: typeof value.expr === "string" ? value.expr : "" };
  if (value.instant === true) {
    parsed.instant = true;
  }
  if (
    typeof value.minStepMs === "number" &&
    Number.isInteger(value.minStepMs) &&
    value.minStepMs > 0
  ) {
    parsed.minStepMs = value.minStepMs;
  }
  return parsed;
}

/** The language and text of an InfluxDB query; InfluxQL when the form names none. */
export function parseInfluxQuery(query: unknown): { language: InfluxLanguage; text: string } {
  const value = isRecord(query) ? query : {};
  for (const language of INFLUX_LANGUAGES) {
    const text = value[language];
    if (typeof text === "string") {
      return { language, text };
    }
  }
  return { language: "influxql", text: "" };
}

export function influxQuery(language: InfluxLanguage, text: string): InfluxQuery {
  switch (language) {
    case "flux":
      return { flux: text };
    case "sql":
      return { sql: text };
    default:
      return { influxql: text };
  }
}

export function parseLokiQuery(query: unknown): LokiQuery {
  const value = isRecord(query) ? query : {};
  const parsed: LokiQuery = { logql: typeof value.logql === "string" ? value.logql : "" };
  if (typeof value.limit === "number" && Number.isInteger(value.limit) && value.limit > 0) {
    parsed.limit = value.limit;
  }
  if (value.direction === "forward" || value.direction === "backward") {
    parsed.direction = value.direction;
  }
  if (value.instant === true) {
    parsed.instant = true;
  }
  if (
    typeof value.minStepMs === "number" &&
    Number.isInteger(value.minStepMs) &&
    value.minStepMs > 0
  ) {
    parsed.minStepMs = value.minStepMs;
  }
  return parsed;
}

export function parseGraphiteQuery(query: unknown): GraphiteQuery {
  const value = isRecord(query) ? query : {};
  return { target: typeof value.target === "string" ? value.target : "" };
}

export function parseRedisQuery(query: unknown): RedisQuery {
  const value = isRecord(query) ? query : {};
  return { command: typeof value.command === "string" ? value.command : "" };
}

export function parseZabbixQuery(query: unknown): ZabbixQuery {
  const value = isRecord(query) ? query : {};
  const parsed: ZabbixQuery = {};
  for (const name of ["key", "itemid", "host"] as const) {
    const text = value[name];
    if (typeof text === "string") {
      parsed[name] = text;
    }
  }
  if (
    typeof value.history === "number" &&
    (ZABBIX_HISTORY_TYPES as readonly number[]).includes(value.history)
  ) {
    parsed.history = value.history;
  }
  if (value.latest === true) {
    parsed.latest = true;
  }
  return parsed;
}

export function parseCypherQuery(query: unknown): CypherQuery {
  const value = isRecord(query) ? query : {};
  return { cypher: typeof value.cypher === "string" ? value.cypher : "" };
}

export function parseGsqlQuery(query: unknown): GsqlQuery {
  const value = isRecord(query) ? query : {};
  const params = isRecord(value.params) ? { params: value.params } : {};
  if (typeof value.installed === "string") {
    return { installed: value.installed, ...params };
  }
  return { gsql: typeof value.gsql === "string" ? value.gsql : "", ...params };
}

/** The text of an AQL, Gremlin or SQL++ query; the key is the language's name. */
export function parseTextQuery(language: TextLanguage, query: unknown): string {
  const value = isRecord(query) ? query[language] : undefined;
  return typeof value === "string" ? value : "";
}

/** A new, empty query in the form the kind expects. */
export function emptyQuery(kind: string): unknown {
  switch (familyOf(kind)) {
    case "promql":
      return { expr: "" };
    case "influx":
      return { influxql: "" };
    case "logql":
      return { logql: "" };
    case "mongo":
      return emptyMongoQuery();
    case "cypher":
      return { cypher: "" };
    case "gsql":
      return { gsql: "" };
    case "graphite":
      return { target: "" };
    case "redis":
      return { command: "" };
    case "zabbix":
      return { key: "" };
    case "aql":
      return { aql: "" };
    case "gremlin":
      return { gremlin: "" };
    case "sqlpp":
      return { sqlpp: "" };
    case "search":
      return { lucene: "" };
    case "trace":
      return { service: "" };
    case "jira":
      return { result: "issues", jql: "" };
    case "file":
    case "http":
    case "plugin":
      return {};
    default:
      return { sql: "" };
  }
}

/** The query text alone, for summaries and for deciding whether there is anything to run. */
export function queryText(query: unknown): string {
  if (isRecord(query)) {
    if (typeof query.sql === "string") {
      return query.sql;
    }
    if (typeof query.expr === "string") {
      return query.expr;
    }
    if (typeof query.flux === "string") {
      return query.flux;
    }
    if (typeof query.influxql === "string") {
      return query.influxql;
    }
    if (typeof query.logql === "string") {
      return query.logql;
    }
    if (isMongoQuery(query)) {
      return mongoQueryText(query);
    }
    if (typeof query.cypher === "string") {
      return query.cypher;
    }
    // TigerGraph: interpreted GSQL, or the name of an installed query.
    if (typeof query.gsql === "string") {
      return query.gsql;
    }
    if (typeof query.installed === "string") {
      return query.installed;
    }
    if (typeof query.target === "string") {
      return query.target;
    }
    if (typeof query.command === "string") {
      return query.command;
    }
    if (typeof query.jql === "string") {
      return query.jql;
    }
    // Zabbix: the item ID, else the item key.
    if (typeof query.itemid === "string" && query.itemid.trim() !== "") {
      return query.itemid;
    }
    if (typeof query.key === "string") {
      return query.key;
    }
    for (const language of Object.values(TEXT_LANGUAGE_KINDS)) {
      const text = query[language];
      if (typeof text === "string") {
        return text;
      }
    }
    if (typeof query.lucene === "string" || isRecord(query.dsl)) {
      return searchQueryText(parseSearchQuery(query));
    }
    // Traces: TraceQL, a trace id, a tag's values, a Jaeger list or search.
    for (const key of ["traceql", "traceId", "tagValues"]) {
      const value = query[key];
      if (typeof value === "string") {
        return value;
      }
    }
    if (typeof query.list === "string") {
      return typeof query.service === "string" ? `${query.list} ${query.service}` : query.list;
    }
    if (typeof query.service === "string") {
      return query.service;
    }
    // HTTP JSON by its path; parameters alone could be TigerGraph's.
    if (typeof query.path === "string" || typeof query.documentsPath === "string") {
      return httpQueryText(parseHttpQuery(query));
    }
  }
  return "";
}

/** The text forms: a query of these runs only with text in it. */
const TEXT_FAMILIES: readonly (EditorFamily | undefined)[] = [
  "sql",
  "promql",
  "influx",
  "logql",
  "mongo",
  "cypher",
  "gsql",
  "graphite",
  "redis",
  "zabbix",
  "aql",
  "gremlin",
  "sqlpp",
];
const TEXT_KEYS = [
  "sql",
  "expr",
  "flux",
  "influxql",
  "logql",
  "cypher",
  "gsql",
  "installed",
  "target",
  "command",
  "jql",
  "itemid",
  "key",
  "aql",
  "gremlin",
  "sqlpp",
  "traceql",
  "traceId",
  "tagValues",
];

/**
 * Whether a query has something to run, by the form of its data source's kind. The text forms
 * need text. The search, file and HTTP JSON forms run as they are: `{}` reads the file or
 * requests the source's URL, and a search without a query matches every document in the time
 * range; a stored search or HTTP query with fields the server refuses does not run.
 *
 * Without the kind (a source the caller cannot see) the form is told by its fields, and only a
 * query that names itself counts: text, a Lucene or DSL search, an HTTP path. `{}` does not, since
 * it is also what an unfinished query of any other kind looks like.
 */
export function hasQuery(query: unknown, kind?: string): boolean {
  if (!isRecord(query)) {
    return false;
  }
  // A Prometheus helper (`{"helper": "labelValues", ...}`): its fields are the query.
  if (typeof query.helper === "string" && (kind === undefined || kind === "prometheus")) {
    return true;
  }
  // A graph pattern (docs/api/datasources.md, "Graph patterns") runs once it has a node.
  if (isRecord(query.pattern)) {
    return Array.isArray(query.pattern.nodes) && query.pattern.nodes.length > 0;
  }
  const family = kind === undefined ? undefined : familyOf(kind);
  if (family === "search") {
    return isSearchQuery(query);
  }
  if (family === "file") {
    // Any other form is replaced by `{}` before it is sent (normalizeQuery).
    return true;
  }
  if (family === "plugin") {
    // The plugin decides what its query needs; `{}` may well be a whole query.
    return true;
  }
  if (family === "http") {
    return isHttpQuery(query);
  }
  if (family === "jira") {
    // Sprints need their board; the other kinds need JQL, so nothing reads every issue unasked.
    const jira = parseJiraQuery(query);
    if (jira.result === "sprints") {
      return jira.board !== undefined;
    }
    if (jira.result === "versions") {
      return jira.project !== undefined;
    }
    return jira.jql.trim() !== "";
  }
  if (family === "trace") {
    // A text form needs its text; a search without a query language needs one field.
    const text = ["traceql", "traceId", "tagValues", "service", "operation", "list"];
    const search = ["status", "minDuration", "maxDuration", "tags", "limit"];
    return (
      text.some((key) => typeof query[key] === "string" && (query[key] as string).trim() !== "") ||
      search.some((key) => query[key] !== undefined)
    );
  }
  if (
    (family !== undefined && TEXT_FAMILIES.includes(family)) ||
    TEXT_KEYS.some((key) => key in query) ||
    isMongoQuery(query)
  ) {
    return queryText(query).trim() !== "";
  }
  if (typeof query.lucene === "string" || isRecord(query.dsl)) {
    return isSearchQuery(query);
  }
  return typeof query.path === "string" && isHttpQuery(query);
}

/**
 * The query as it is sent. A file query has no fields, so whatever a target kept from another
 * kind is sent as `{}`; the stored target is left as it is until it is saved again.
 */
export function normalizeQuery(query: unknown, kind: string | undefined): unknown {
  return kind !== undefined && familyOf(kind) === "file" ? {} : query;
}
