import { searchTemplate } from "../../features/datasources/editors/SearchQueryEditor";
import type { EditorFamily } from "../../features/datasources/queryKinds";
import { familyOf } from "../../features/datasources/queryKinds";
import type { MessageKey } from "../../i18n/i18n";
import type { HandbookTarget } from "../handbook";
import { defineRegistry, type HelpTopic, type Snippet } from "../registry";
import { ERROR_RULES, type ErrorRule } from "./errors";
import { groupField, numberField, type ObjectKind, type SchemaObject, timeField } from "./objects";

/**
 * One guide per data source kind (docs/guide/query-languages.md): what the source holds, starter
 * actions that fill in a ready query, schema actions, a cheat sheet of the language's common
 * patterns, and hints for errors. Every query here is read-only and bounded (a row limit, the
 * time range of the screen, a sample), and names nothing but objects of the source's own schema;
 * a guide never holds a host or a credential.
 */

/** What the builders get: the object picked (a table, a collection, a node label) and the rest. */
export interface GuideContext {
  object: SchemaObject | undefined;
  objects: readonly SchemaObject[];
  /** TigerGraph: the source's graph, or a visible gap when its settings cannot be read. */
  graph: string;
}

export interface Starter {
  id: string;
  title: MessageKey;
  /** Builds the query; null when the object picked does not allow it (no time field). */
  build: (context: GuideContext) => unknown;
}

/** The actions on one object of the schema list. */
export type ObjectAction = "rows" | "count" | "structure";
export const OBJECT_ACTIONS: readonly ObjectAction[] = ["rows", "count", "structure"];

export interface SourceGuide {
  /** The kind's name (`postgres`), or `plugin` for kinds a plugin adds. */
  id: string;
  family: EditorFamily;
  /** The language's own name, shown as is (`SQL`, `PromQL`). */
  language: string;
  holds: MessageKey;
  /** What the picker of the start panel offers; null when the source has nothing to pick. */
  pick: { kinds: readonly ObjectKind[]; label: MessageKey } | null;
  starters: readonly Starter[];
  /** The schema actions per object kind; a missing one is not offered. */
  actions: Partial<Record<ObjectAction, (object: SchemaObject, context: GuideContext) => unknown>>;
  cheats: (context: GuideContext) => Snippet[];
  errors: readonly ErrorRule[];
  notes: { time: MessageKey; variables: MessageKey };
  /** The tip after a first result: one pattern of the language. */
  tip: MessageKey;
  /** The section of docs/guide/query-languages.md. */
  docs: string;
  /** Whether a result can be shaped with steps without writing a query. */
  steps: boolean;
}

export const CHEAT_TOPICS: readonly HelpTopic[] = [
  { id: "basics", title: "help.topic.basics" },
  { id: "filter", title: "help.topic.filter" },
  { id: "sort", title: "help.topic.sort" },
  { id: "group", title: "help.topic.group" },
  { id: "join", title: "help.topic.join" },
  { id: "time", title: "help.topic.time" },
  { id: "variables", title: "help.topic.variables" },
];

/** Rows a starter asks for; panels and tables stay quick with this many. */
export const LIMIT = 100;
/** Points of a time series starter. */
export const SERIES_LIMIT = 1000;

const snippet = (
  id: string,
  topic: string,
  title: MessageKey,
  text: MessageKey,
  code: string,
  value?: unknown,
): Snippet => ({ id, topic, title, text, code, ...(value === undefined ? {} : { value }) });

// ---------------------------------------------------------------------------------------------
// SQL

export type SqlDialect =
  | "postgres"
  | "mysql"
  | "sqlite"
  | "mssql"
  | "clickhouse"
  | "clickhouse_native"
  | "oracle"
  | "bigquery"
  | "snowflake"
  | "databricks";

/** Oracle keeps unquoted names in upper case, so only those stay plain. */
const PLAIN_ORACLE_NAME = /^[A-Z][A-Z0-9_$#]*$/;

/** Oracle's reserved words beyond the common ones, which a name must quote. */
const ORACLE_RESERVED = new Set(
  `access audit cluster comment compress connect date decimal file float identified immediate
  increment initial integer level long maxextents minus mode modify noaudit nocompress nowait number
  offline online option pctfree prior privileges public raw rename resource rowid rownum session
  share size smallint start successful synonym sysdate trigger uid validate varchar varchar2
  whenever`.split(/\s+/),
);

/**
 * A name a guide cannot write safely for its source (ClickHouse refuses a backslash in a quoted
 * name, GSQL and LogQL have no quoting): the starter or snippet that needs it is left out.
 */
export class Unwritable extends Error {}

/** The result of a builder, or null when it needs a name it cannot write. */
export function attempt<T>(build: () => T): T | null {
  try {
    return build();
  } catch (problem) {
    if (problem instanceof Unwritable) {
      return null;
    }
    throw problem;
  }
}

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Lower case only: PostgreSQL folds unquoted names to lower case, the others ignore case. */
const PLAIN_SQL_NAME = /^[a-z_][a-z0-9_]*$/;

/** Words that are reserved in at least one of the SQL dialects; such names are always quoted. */
const SQL_RESERVED = new Set(
  `all alter analyze and any array as asc between both by case cast check collate column
  constraint create cross current current_date current_time current_timestamp current_user
  database date day default delete desc describe distinct drop else end except exists explain
  false fetch filter first for foreign from full function grant group having hour in index inner
  insert intersect interval into is join key last lateral leading left like limit lock minute
  month natural not null offset on only or order outer over partition primary range read
  references returning right row rows schema second select session_user set show some table
  then time timestamp to top trailing true union unique update user using value values view
  when where window with write year zone`.split(/\s+/),
);

/** A name as the dialect quotes it; lower-case names that are no reserved word stay plain. */
export function sqlName(dialect: SqlDialect, name: string): string {
  if (dialect === "oracle") {
    const lower = name.toLowerCase();
    if (PLAIN_ORACLE_NAME.test(name) && !SQL_RESERVED.has(lower) && !ORACLE_RESERVED.has(lower)) {
      return name;
    }
    // A quoted Oracle name cannot hold a double quote at all.
    if (name.includes('"')) {
      throw new Unwritable(name);
    }
    return `"${name}"`;
  }
  if (PLAIN_SQL_NAME.test(name) && !SQL_RESERVED.has(name)) {
    return name;
  }
  switch (dialect) {
    case "mysql":
      return `\`${name.replaceAll("`", "``")}\``;
    case "clickhouse":
    case "clickhouse_native":
    case "databricks":
      if (name.includes("\\")) {
        throw new Unwritable(name);
      }
      return `\`${name.replaceAll("`", "``")}\``;
    case "bigquery":
      // BigQuery reads escapes in quoted names and has no doubled backtick.
      if (name.includes("\\") || name.includes("`")) {
        throw new Unwritable(name);
      }
      return `\`${name}\``;
    case "mssql":
      return `[${name.replaceAll("]", "]]")}]`;
    default:
      return `"${name.replaceAll('"', '""')}"`;
  }
}

/** A table with its schema, left out where the source's default schema holds it. */
function sqlTable(dialect: SqlDialect, object: SchemaObject | undefined): string {
  const name = sqlName(dialect, object?.name ?? "my_table");
  const schema = object?.schema;
  if (schema === undefined || schema === "" || ["public", "dbo", "main"].includes(schema)) {
    return name;
  }
  return `${sqlName(dialect, schema)}.${name}`;
}

/** Dialects that read backslash escapes in strings. */
const BACKSLASH_STRINGS: readonly SqlDialect[] = [
  "mysql",
  "clickhouse",
  "clickhouse_native",
  "bigquery",
  "snowflake",
  "databricks",
];

/** A string literal; MySQL, ClickHouse and the warehouses also read backslash escapes in strings. */
export function sqlText(dialect: SqlDialect, text: string): string {
  const escaped = BACKSLASH_STRINGS.includes(dialect) ? text.replaceAll("\\", "\\\\") : text;
  // BigQuery has no doubled quote in strings; it takes a backslash escape instead.
  if (dialect === "bigquery") {
    return `'${escaped.replaceAll("'", "\\'")}'`;
  }
  return `'${escaped.replaceAll("'", "''")}'`;
}

/** `SELECT <columns> FROM <rest>` with a row limit in the dialect's form. */
function select(dialect: SqlDialect, columns: string, rest: string, limit: number): string {
  if (dialect === "mssql") {
    return `SELECT TOP ${limit} ${columns}\nFROM ${rest}`;
  }
  if (dialect === "oracle") {
    return `SELECT ${columns}\nFROM ${rest}\nFETCH FIRST ${limit} ROWS ONLY`;
  }
  return `SELECT ${columns}\nFROM ${rest}\nLIMIT ${limit}`;
}

const sql = (text: string) => ({ sql: text });

function sqlStructure(dialect: SqlDialect, object: SchemaObject): string {
  const name = sqlText(dialect, object.name);
  const schema = object.schema === undefined || object.schema === "" ? undefined : object.schema;
  switch (dialect) {
    case "sqlite":
      return `SELECT name, type, "notnull", pk\nFROM pragma_table_info(${name})`;
    case "oracle":
      return `SELECT column_name, data_type, nullable\nFROM all_tab_columns\nWHERE table_name = ${name}${
        schema === undefined ? "" : ` AND owner = ${sqlText(dialect, schema)}`
      }\nORDER BY column_id\nFETCH FIRST 500 ROWS ONLY`;
    case "clickhouse":
    case "clickhouse_native":
      return `SELECT name, type\nFROM system.columns\nWHERE table = ${name} AND database = ${
        schema === undefined ? "currentDatabase()" : sqlText(dialect, schema)
      }\nLIMIT 500`;
    case "mssql":
      return `SELECT TOP 500 COLUMN_NAME, DATA_TYPE, IS_NULLABLE\nFROM INFORMATION_SCHEMA.COLUMNS\nWHERE TABLE_NAME = ${name} AND TABLE_SCHEMA = ${
        schema === undefined ? "SCHEMA_NAME()" : sqlText(dialect, schema)
      }\nORDER BY ORDINAL_POSITION`;
    case "bigquery": {
      // BigQuery keeps INFORMATION_SCHEMA per dataset; without one the source's default dataset.
      const view =
        schema === undefined
          ? "INFORMATION_SCHEMA.COLUMNS"
          : `${sqlName(dialect, schema)}.INFORMATION_SCHEMA.COLUMNS`;
      return `SELECT column_name, data_type, is_nullable\nFROM ${view}\nWHERE table_name = ${name}\nORDER BY ordinal_position\nLIMIT 500`;
    }
    default: {
      const inSchema =
        schema === undefined ? "" : ` AND table_schema = ${sqlText(dialect, schema)}`;
      return `SELECT column_name, data_type, is_nullable\nFROM information_schema.columns\nWHERE table_name = ${name}${inSchema}\nORDER BY ordinal_position\nLIMIT 500`;
    }
  }
}

/** Two tables and the column they likely share, for the join pattern. */
function joinOf(context: GuideContext): { other: SchemaObject; left: string; right: string } {
  const object = context.object;
  const others = context.objects.filter((o) => o.kind === "table" && o !== object);
  for (const other of others) {
    const shared = (object?.fields ?? []).find(
      (f) => /id$/i.test(f.name) && other.fields.some((g) => g.name === f.name),
    );
    if (shared !== undefined) {
      return { other, left: shared.name, right: shared.name };
    }
  }
  const other = others[0] ?? { kind: "table" as const, name: "other_table", fields: [] };
  return { other, left: "id", right: `${(object?.name ?? "my_table").replace(/s$/, "")}_id` };
}

function sqlGuide(dialect: SqlDialect): SourceGuide {
  const q = (name: string) => sqlName(dialect, name);
  const rows = (o: SchemaObject | undefined) => select(dialect, "*", sqlTable(dialect, o), LIMIT);
  const count = (o: SchemaObject | undefined) =>
    `SELECT COUNT(*) AS n\nFROM ${sqlTable(dialect, o)}`;
  const countBy = (o: SchemaObject | undefined) => {
    const field = groupField(o);
    if (field === undefined) return null;
    return select(
      dialect,
      `${q(field)}, COUNT(*) AS n`,
      `${sqlTable(dialect, o)}\nGROUP BY ${q(field)}\nORDER BY n DESC`,
      LIMIT,
    );
  };
  const latest = (o: SchemaObject | undefined) => {
    const time = timeField(o);
    if (time === undefined) return null;
    return select(
      dialect,
      "*",
      `${sqlTable(dialect, o)}\nWHERE $__timeFilter(${q(time)})\nORDER BY ${q(time)} DESC`,
      LIMIT,
    );
  };
  const overTime = (o: SchemaObject | undefined) => {
    const time = timeField(o);
    const value = numberField(o);
    if (time === undefined || value === undefined) return null;
    return select(
      dialect,
      `${q(time)} AS time, ${q(value)}`,
      `${sqlTable(dialect, o)}\nWHERE $__timeFilter(${q(time)})\nORDER BY ${q(time)}`,
      SERIES_LIMIT,
    );
  };
  const orNull = (text: string | null) => (text === null ? null : sql(text));
  return {
    id: dialect,
    family: "sql",
    language: "SQL",
    holds: "help.source.sql.holds",
    pick: { kinds: ["table"], label: "help.pick.table" },
    starters: [
      { id: "rows", title: "help.starter.sql.rows", build: (c) => sql(rows(c.object)) },
      { id: "countBy", title: "help.starter.sql.countBy", build: (c) => orNull(countBy(c.object)) },
      { id: "latest", title: "help.starter.sql.latest", build: (c) => orNull(latest(c.object)) },
      {
        id: "overTime",
        title: "help.starter.sql.overTime",
        build: (c) => orNull(overTime(c.object)),
      },
      { id: "count", title: "help.starter.sql.count", build: (c) => sql(count(c.object)) },
    ],
    actions: {
      rows: (o) => sql(rows(o)),
      count: (o) => sql(count(o)),
      structure: (o) => sql(sqlStructure(dialect, o)),
    },
    cheats: (c) => {
      const table = sqlTable(dialect, c.object);
      const field = groupField(c.object) ?? "status";
      const time = timeField(c.object) ?? "created_at";
      const value = numberField(c.object);
      const join = joinOf(c);
      // Oracle takes no AS before a table's alias.
      const as = dialect === "oracle" ? "" : " AS";
      const order = `SELECT columns\nFROM table\nWHERE condition\nGROUP BY columns\nORDER BY columns\nLIMIT number`;
      const limited = (cols: string, rest: string, n = LIMIT) => select(dialect, cols, rest, n);
      const entry = (id: string, topic: string, code: string, insert = true) =>
        snippet(
          id,
          topic,
          `help.cheat.sql.${id}.title` as MessageKey,
          `help.cheat.sql.${id}.text` as MessageKey,
          code,
          insert ? sql(code) : undefined,
        );
      return [
        entry("order", "basics", order, false),
        entry("rows", "basics", rows(c.object)),
        entry("columns", "basics", limited(`${q(field)}, ${q(time)}`, table)),
        entry(
          "where",
          "filter",
          limited("*", `${table}\nWHERE ${q(field)} = ${sqlText(dialect, "value")}`),
        ),
        entry("like", "filter", limited("*", `${table}\nWHERE ${q(field)} LIKE '%part%'`)),
        entry(
          "and",
          "filter",
          limited("*", `${table}\nWHERE ${q(field)} IN ('a', 'b')\n  AND ${q(field)} IS NOT NULL`),
        ),
        entry("orderBy", "sort", limited("*", `${table}\nORDER BY ${q(time)} DESC`)),
        entry("top", "sort", limited("*", `${table}\nORDER BY ${q(value ?? field)} DESC`, 10)),
        entry(
          "groupBy",
          "group",
          limited(
            `${q(field)}, COUNT(*) AS n${value === undefined ? "" : `, SUM(${q(value)}) AS total`}`,
            `${table}\nGROUP BY ${q(field)}\nORDER BY n DESC`,
          ),
        ),
        entry("distinct", "group", limited(`DISTINCT ${q(field)}`, table)),
        entry(
          "join",
          "join",
          limited(
            "a.*, b.*",
            `${table}${as} a\nJOIN ${sqlTable(dialect, join.other)}${as} b ON b.${q(join.right)} = a.${q(join.left)}`,
          ),
        ),
        entry(
          "timeFilter",
          "time",
          limited("*", `${table}\nWHERE $__timeFilter(${q(time)})\nORDER BY ${q(time)} DESC`),
        ),
        entry(
          "variable",
          "variables",
          limited("*", `${table}\nWHERE ${q(field)} IN ($${field.replace(/\W/g, "_")})`),
          false,
        ),
      ];
    },
    errors: ERROR_RULES.sql,
    notes: { time: "help.source.sql.time", variables: "help.source.sql.variables" },
    tip: "help.source.sql.tip",
    docs: {
      postgres: "postgresql",
      mysql: "mysql-and-mariadb",
      sqlite: "sqlite",
      mssql: "sql-server",
      clickhouse: "clickhouse",
      clickhouse_native: "clickhouse",
      oracle: "oracle",
      bigquery: "bigquery",
      snowflake: "snowflake",
      databricks: "databricks-sql",
    }[dialect],
    steps: true,
  };
}

// ---------------------------------------------------------------------------------------------
// Prometheus

const promLabelValue = (value: string) =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;

const PROM_NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;

/** A label name: plain, or quoted (Prometheus 3 takes any UTF-8 name in quotes). */
const promLabel = (name: string) => (PLAIN_NAME.test(name) ? name : promLabelValue(name));

/** A series selector: `metric{m}` for a plain name, else the quoted form `{"metric", m}`. */
function promSelector(metric: string, ...matchers: string[]): string {
  if (PROM_NAME.test(metric)) {
    return matchers.length === 0 ? metric : `${metric}{${matchers.join(", ")}}`;
  }
  return `{${[promLabelValue(metric), ...matchers].join(", ")}}`;
}

const promGuide: SourceGuide = (() => {
  const name = (c: GuideContext) => c.object?.name ?? "up";
  const metric = (c: GuideContext) => promSelector(name(c));
  const label = (c: GuideContext) => promLabel(c.object?.fields[0]?.name ?? "job");
  const isCounter = (name: string) => /_(total|count|sum|bucket)$/.test(name);
  const rate = (name: string) => `rate(${name}[$__rate_interval])`;
  const prom = (expr: string, instant = false) => (instant ? { expr, instant: true } : { expr });
  const entry = (id: string, topic: string, expr: string, insert = true) =>
    snippet(
      id,
      topic,
      `help.cheat.promql.${id}.title` as MessageKey,
      `help.cheat.promql.${id}.text` as MessageKey,
      expr,
      insert ? prom(expr) : undefined,
    );
  return {
    id: "prometheus",
    family: "promql",
    language: "PromQL",
    holds: "help.source.promql.holds",
    pick: { kinds: ["metric"], label: "help.pick.metric" },
    starters: [
      { id: "series", title: "help.starter.promql.series", build: (c) => prom(metric(c)) },
      {
        id: "rate",
        title: "help.starter.promql.rate",
        build: (c) => (isCounter(name(c)) ? prom(rate(metric(c))) : null),
      },
      {
        id: "sumBy",
        title: "help.starter.promql.sumBy",
        build: (c) =>
          prom(`sum by (${label(c)}) (${isCounter(name(c)) ? rate(metric(c)) : metric(c)})`),
      },
      {
        id: "topk",
        title: "help.starter.promql.topk",
        build: (c) => prom(`topk(5, ${metric(c)})`, true),
      },
      { id: "down", title: "help.starter.promql.down", build: () => prom("up == 0", true) },
    ],
    actions: {
      rows: (o) => prom(promSelector(o.name)),
      count: (o) => prom(`count(${promSelector(o.name)})`, true),
      structure: (o) => prom(`last_over_time(${promSelector(o.name)}[5m])`, true),
    },
    cheats: (c) => {
      const m = metric(c);
      const l = label(c);
      return [
        entry("selector", "basics", m),
        entry("match", "filter", promSelector(name(c), `${l}=${promLabelValue("value")}`)),
        entry("regex", "filter", promSelector(name(c), `${l}=~${promLabelValue("a|b")}`)),
        entry("compare", "filter", `${m} > 0`),
        entry("topk", "sort", `topk(5, ${m})`),
        entry("sort", "sort", `sort_desc(${m})`),
        entry("sumBy", "group", `sum by (${l}) (${m})`),
        entry("count", "group", `count by (${l}) (${m})`),
        entry("rate", "time", rate(isCounter(name(c)) ? m : "http_requests_total")),
        entry("avgOverTime", "time", `avg_over_time(${m}[$__interval])`),
        entry(
          "ratio",
          "join",
          `sum(${rate(`http_requests_total{status=~${promLabelValue("5..")}}`)})
/
sum(${rate("http_requests_total")})`,
        ),
        entry(
          "variable",
          "variables",
          promSelector(name(c), `${l}=~${promLabelValue(`$${l.replace(/\W/g, "_")}`)}`),
          false,
        ),
      ];
    },
    errors: ERROR_RULES.promql,
    notes: { time: "help.source.promql.time", variables: "help.source.promql.variables" },
    tip: "help.source.promql.tip",
    docs: "prometheus",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// InfluxDB (InfluxQL; Flux and SQL in the cheat sheet)

/** Backslashes and double quotes escaped, for a quoted InfluxQL name or a Flux string. */
const backslashed = (text: string) => text.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
const influxName = (name: string) => `"${backslashed(name)}"`;
/** A Flux string: `${` would start an interpolation, so its `$` is escaped too. */
const fluxString = (text: string) => `"${backslashed(text).replaceAll("${", "\\${")}"`;
/** An InfluxQL string literal in single quotes. */
const influxText = (text: string) => `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

const influxGuide: SourceGuide = (() => {
  const m = (c: GuideContext) => influxName(c.object?.name ?? "cpu");
  const field = (c: GuideContext) => numberField(c.object) ?? "value";
  const tag = (c: GuideContext) => groupField(c.object) ?? "host";
  const iql = (influxql: string) => ({ influxql });
  const entry = (id: string, topic: string, code: string, value: unknown) =>
    snippet(
      id,
      topic,
      `help.cheat.influx.${id}.title` as MessageKey,
      `help.cheat.influx.${id}.text` as MessageKey,
      code,
      value,
    );
  const text = (id: string, topic: string, code: string, insert = true) =>
    entry(id, topic, code, insert ? iql(code) : undefined);
  return {
    id: "influxdb",
    family: "influx",
    language: "InfluxQL",
    holds: "help.source.influx.holds",
    pick: { kinds: ["table"], label: "help.pick.measurement" },
    starters: [
      {
        id: "latest",
        title: "help.starter.influx.latest",
        build: (c) =>
          iql(`SELECT * FROM ${m(c)} WHERE $__timeFilter ORDER BY time DESC LIMIT ${LIMIT}`),
      },
      {
        id: "mean",
        title: "help.starter.influx.mean",
        build: (c) =>
          iql(
            `SELECT mean(${influxName(field(c))}) FROM ${m(c)} WHERE $__timeFilter GROUP BY time($__interval) fill(none)`,
          ),
      },
      {
        id: "byTag",
        title: "help.starter.influx.byTag",
        build: (c) =>
          iql(
            `SELECT mean(${influxName(field(c))}) FROM ${m(c)} WHERE $__timeFilter GROUP BY time($__interval), ${influxName(tag(c))} fill(none)`,
          ),
      },
      {
        id: "measurements",
        title: "help.starter.influx.measurements",
        build: () => iql("SHOW MEASUREMENTS LIMIT 100"),
      },
    ],
    actions: {
      rows: (o) =>
        iql(
          `SELECT * FROM ${influxName(o.name)} WHERE $__timeFilter ORDER BY time DESC LIMIT ${LIMIT}`,
        ),
      count: (o) => iql(`SELECT count(*) FROM ${influxName(o.name)} WHERE $__timeFilter`),
      structure: (o) => iql(`SHOW FIELD KEYS FROM ${influxName(o.name)}`),
    },
    cheats: (c) => [
      text(
        "select",
        "basics",
        `SELECT ${influxName(field(c))} FROM ${m(c)} WHERE $__timeFilter LIMIT ${LIMIT}`,
      ),
      text(
        "where",
        "filter",
        `SELECT * FROM ${m(c)} WHERE ${influxName(tag(c))} = ${influxText("value")} AND $__timeFilter LIMIT ${LIMIT}`,
      ),
      text(
        "orderBy",
        "sort",
        `SELECT * FROM ${m(c)} WHERE $__timeFilter ORDER BY time DESC LIMIT 10`,
      ),
      text(
        "groupBy",
        "group",
        `SELECT mean(${influxName(field(c))}) FROM ${m(c)} WHERE $__timeFilter GROUP BY ${influxName(tag(c))}`,
      ),
      text(
        "timeBuckets",
        "time",
        `SELECT max(${influxName(field(c))}) FROM ${m(c)} WHERE $__timeFilter GROUP BY time($__interval)`,
      ),
      entry(
        "flux",
        "basics",
        `from(bucket: v.bucket)\n  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)\n  |> filter(fn: (r) => r._measurement == ${fluxString(c.object?.name ?? "cpu")})\n  |> limit(n: ${LIMIT})`,
        undefined,
      ),
      text(
        "variable",
        "variables",
        `SELECT * FROM ${m(c)} WHERE ${influxName(tag(c))} = '$${tag(c).replace(/\W/g, "_")}' AND $__timeFilter`,
        false,
      ),
    ],
    errors: ERROR_RULES.influx,
    notes: { time: "help.source.influx.time", variables: "help.source.influx.variables" },
    tip: "help.source.influx.tip",
    docs: "influxdb",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// Loki

/** A Loki label name; Loki has no quoting for names that are not plain. */
function lokiLabel(name: string): string {
  if (!PLAIN_NAME.test(name)) {
    throw new Unwritable(name);
  }
  return name;
}

const lokiGuide: SourceGuide = (() => {
  const selector = (c: GuideContext) => {
    const label = lokiLabel(c.object?.name ?? "job");
    const value = c.object?.fields[0]?.name ?? "value";
    return `{${label}=${promLabelValue(value)}}`;
  };
  const logs = (logql: string) => ({ logql, limit: LIMIT });
  const metric = (logql: string) => ({ logql });
  const entry = (id: string, topic: string, code: string, value?: unknown) =>
    snippet(
      id,
      topic,
      `help.cheat.logql.${id}.title` as MessageKey,
      `help.cheat.logql.${id}.text` as MessageKey,
      code,
      value,
    );
  return {
    id: "loki",
    family: "logql",
    language: "LogQL",
    holds: "help.source.logql.holds",
    pick: { kinds: ["label"], label: "help.pick.label" },
    starters: [
      { id: "latest", title: "help.starter.logql.latest", build: (c) => logs(selector(c)) },
      {
        id: "errors",
        title: "help.starter.logql.errors",
        build: (c) => logs(`${selector(c)} |~ "(?i)error"`),
      },
      {
        id: "volume",
        title: "help.starter.logql.volume",
        build: (c) => metric(`sum(count_over_time(${selector(c)}[$__interval]))`),
      },
      {
        id: "byLevel",
        title: "help.starter.logql.byLevel",
        build: (c) =>
          metric(
            `sum by (${lokiLabel(c.object?.name ?? "job")}) (count_over_time(${selector(c)}[$__interval]))`,
          ),
      },
    ],
    actions: {
      rows: (o, c) => logs(selector({ ...c, object: o })),
      count: (o, c) =>
        metric(`sum(count_over_time(${selector({ ...c, object: o })}[$__interval]))`),
      structure: (o) =>
        metric(
          `count by (${lokiLabel(o.name)}) (count_over_time({${lokiLabel(o.name)}=~".+"}[$__interval]))`,
        ),
    },
    cheats: (c) => {
      const s = selector(c);
      return [
        entry("selector", "basics", s, logs(s)),
        entry("contains", "filter", `${s} |= "error"`, logs(`${s} |= "error"`)),
        entry("excludes", "filter", `${s} != "debug"`, logs(`${s} != "debug"`)),
        entry(
          "json",
          "filter",
          `${s} | json | level = "error"`,
          logs(`${s} | json | level = "error"`),
        ),
        entry(
          "count",
          "group",
          `sum by (level) (count_over_time(${s} | json [$__interval]))`,
          metric(`sum by (level) (count_over_time(${s} | json [$__interval]))`),
        ),
        entry("rate", "time", `rate(${s}[$__interval])`, metric(`rate(${s}[$__interval])`)),
        entry(
          "variable",
          "variables",
          `{${lokiLabel(c.object?.name ?? "job")}=~"$${(c.object?.name ?? "job").replace(/\W/g, "_")}"}`,
        ),
      ];
    },
    errors: ERROR_RULES.logql,
    notes: { time: "help.source.logql.time", variables: "help.source.logql.variables" },
    tip: "help.source.logql.tip",
    docs: "loki",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// Traces (Tempo, Jaeger): searches without a query language (docs/guide/traces.md). Jaeger
// searches inside one service, so its starters take the first service it lists; the search form
// offers the others.

const traceGuide = (
  id: "tempo" | "jaeger",
  language: string,
  starters: readonly Starter[],
): SourceGuide => ({
  id,
  family: "trace",
  language,
  holds: "help.source.trace.holds",
  pick: null,
  starters,
  actions: {},
  cheats: () => [],
  errors: ERROR_RULES.trace,
  notes: { time: "help.source.trace.time", variables: "help.source.trace.variables" },
  tip: "help.source.trace.tip",
  docs: id,
  steps: true,
});

const tempoGuide = traceGuide("tempo", "TraceQL", [
  { id: "latest", title: "help.starter.trace.latest", build: () => ({ limit: 20 }) },
  {
    id: "errors",
    title: "help.starter.trace.errors",
    build: () => ({ status: "error", limit: 20 }),
  },
  {
    id: "slow",
    title: "help.starter.trace.slow",
    build: () => ({ minDuration: "500ms", limit: 20 }),
  },
  {
    id: "services",
    title: "help.starter.trace.services",
    build: () => ({ tagValues: "resource.service.name" }),
  },
]);

/** A Jaeger search inside the first service the source lists; null when it lists none. */
const inService = (c: GuideContext, fields: Record<string, unknown>) => {
  const service = c.objects.find((object) => object.kind === "label");
  return service === undefined ? null : { service: service.name, ...fields };
};

const jaegerGuide = traceGuide("jaeger", "Jaeger", [
  { id: "latest", title: "help.starter.trace.latest", build: (c) => inService(c, {}) },
  {
    id: "errors",
    title: "help.starter.trace.errors",
    build: (c) => inService(c, { status: "error" }),
  },
  {
    id: "slow",
    title: "help.starter.trace.slow",
    build: (c) => inService(c, { minDuration: "500ms" }),
  },
  { id: "services", title: "help.starter.trace.services", build: () => ({ list: "services" }) },
]);

// ---------------------------------------------------------------------------------------------
// Elasticsearch and OpenSearch

/** A field name in Lucene text, with the characters of the query syntax escaped. */
export function luceneName(name: string): string {
  return name.replace(/[\\+\-=&|><!(){}[\]^"~*?:/\s]/g, (c) => `\\${c}`);
}

const searchGuide: SourceGuide = (() => {
  const index = (c: GuideContext) => c.object?.name;
  const fields = (c: GuideContext) => c.object?.fields ?? [];
  const time = (c: GuideContext) => timeField(c.object) ?? "";
  const keyword = (c: GuideContext) =>
    fields(c).find((f) => ["keyword", "constant_keyword", "ip", "boolean"].includes(f.type))?.name;
  const at = (c: GuideContext, rest: Record<string, unknown>) => {
    const name = index(c);
    return {
      ...(name === undefined ? {} : { index: name }),
      ...(time(c) === "" ? {} : { timeField: time(c) }),
      ...rest,
    };
  };
  const lucene = (c: GuideContext, text: string) => at(c, { lucene: text, size: LIMIT });
  const dsl = (c: GuideContext, body: Record<string, unknown>) => at(c, { dsl: body });
  const entry = (id: string, topic: string, code: string, value?: unknown) =>
    snippet(
      id,
      topic,
      `help.cheat.search.${id}.title` as MessageKey,
      `help.cheat.search.${id}.text` as MessageKey,
      code,
      value,
    );
  return {
    id: "elasticsearch",
    family: "search",
    language: "Lucene / Query DSL",
    holds: "help.source.search.holds",
    pick: { kinds: ["index"], label: "help.pick.index" },
    starters: [
      { id: "latest", title: "help.starter.search.latest", build: (c) => lucene(c, "") },
      { id: "errors", title: "help.starter.search.errors", build: (c) => lucene(c, "error") },
      {
        id: "terms",
        title: "help.starter.search.terms",
        build: (c) =>
          keyword(c) === undefined ? null : dsl(c, searchTemplate("terms", time(c), fields(c))),
      },
      {
        id: "histogram",
        title: "help.starter.search.histogram",
        build: (c) => dsl(c, searchTemplate("histogram", time(c), fields(c))),
      },
    ],
    actions: {
      rows: (o, c) => lucene({ ...c, object: o }, ""),
      count: (o, c) =>
        dsl({ ...c, object: o }, searchTemplate("histogram", time({ ...c, object: o }), o.fields)),
      structure: (o, c) => at({ ...c, object: o }, { lucene: "", size: 1 }),
    },
    cheats: (c) => {
      const keywordName = keyword(c) ?? "status";
      const numberName = numberField(c.object) ?? "bytes";
      // In Lucene text the names are escaped; in a Query DSL body they are JSON strings.
      const k = luceneName(keywordName);
      const n = luceneName(numberName);
      return [
        entry("all", "basics", "*", lucene(c, "")),
        entry("field", "filter", `${k}:value`, lucene(c, `${k}:value`)),
        entry("bool", "filter", `${k}:a OR ${k}:b`, lucene(c, `${k}:a OR ${k}:b`)),
        entry("range", "filter", `${n}:>1000`, lucene(c, `${n}:>1000`)),
        entry("exists", "filter", `_exists_:${k}`, lucene(c, `_exists_:${k}`)),
        entry("wildcard", "filter", `${k}:err*`, lucene(c, `${k}:err*`)),
        entry(
          "sort",
          "sort",
          JSON.stringify(
            { query: { match_all: {} }, sort: [{ [numberName]: { order: "desc" } }], size: 10 },
            null,
            2,
          ),
          dsl(c, {
            query: { match_all: {} },
            sort: [{ [numberName]: { order: "desc" } }],
            size: 10,
          }),
        ),
        entry(
          "terms",
          "group",
          JSON.stringify(
            { aggs: { [keywordName]: { terms: { field: keywordName, size: 10 } } } },
            null,
            2,
          ),
          dsl(c, { aggs: { [keywordName]: { terms: { field: keywordName, size: 10 } } } }),
        ),
        entry(
          "histogram",
          "time",
          JSON.stringify(searchTemplate("histogram", time(c), fields(c)), null, 2),
          dsl(c, searchTemplate("histogram", time(c), fields(c))),
        ),
        entry("variable", "variables", `${k}:$${keywordName.replace(/\W/g, "_")}`),
      ];
    },
    errors: ERROR_RULES.search,
    notes: { time: "help.source.search.time", variables: "help.source.search.variables" },
    tip: "help.source.search.tip",
    docs: "elasticsearch-and-opensearch",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// MongoDB

/** A pipeline as the editor shows it: one stage per line. */
export function pipelineText(stages: readonly unknown[]): string {
  return stages.length === 0
    ? "[]"
    : `[\n${stages.map((s) => `  ${JSON.stringify(s)}`).join(",\n")}\n]`;
}

const mongoGuide: SourceGuide = (() => {
  const collection = (c: GuideContext) => c.object?.name ?? "";
  const field = (c: GuideContext) => groupField(c.object) ?? "status";
  const time = (c: GuideContext) => timeField(c.object);
  const pipeline = (c: GuideContext | string, stages: unknown[]) => ({
    collection: typeof c === "string" ? c : collection(c),
    pipeline: pipelineText(stages),
  });
  const limit = { $limit: LIMIT };
  const countBy = (name: string) => [
    { $group: { _id: `$${name}`, n: { $sum: 1 } } },
    { $sort: { n: -1 } },
    limit,
  ];
  const structure = [
    { $limit: 1000 },
    { $project: { fields: { $objectToArray: "$$ROOT" } } },
    { $unwind: "$fields" },
    { $group: { _id: "$fields.k", types: { $addToSet: { $type: "$fields.v" } }, n: { $sum: 1 } } },
    { $sort: { _id: 1 } },
    limit,
  ];
  const entry = (
    id: string,
    topic: string,
    c: GuideContext,
    stages: unknown[] | null,
    insert = true,
  ) =>
    snippet(
      id,
      topic,
      `help.cheat.mongo.${id}.title` as MessageKey,
      `help.cheat.mongo.${id}.text` as MessageKey,
      stages === null ? "" : pipelineText(stages),
      insert && stages !== null ? pipeline(c, stages) : undefined,
    );
  return {
    id: "mongodb",
    family: "mongo",
    language: "MongoDB",
    holds: "help.source.mongo.holds",
    pick: { kinds: ["collection"], label: "help.pick.collection" },
    starters: [
      { id: "rows", title: "help.starter.mongo.rows", build: (c) => pipeline(c, [limit]) },
      {
        id: "countBy",
        title: "help.starter.mongo.countBy",
        build: (c) => pipeline(c, countBy(field(c))),
      },
      {
        id: "latest",
        title: "help.starter.mongo.latest",
        build: (c) => {
          const t = time(c);
          return t === undefined
            ? null
            : pipeline(c, [{ $match: { $__timeFilter: t } }, { $sort: { [t]: -1 } }, limit]);
        },
      },
      {
        id: "count",
        title: "help.starter.mongo.count",
        build: (c) => pipeline(c, [{ $count: "n" }]),
      },
    ],
    actions: {
      rows: (o) => pipeline(o.name, [limit]),
      count: (o) => pipeline(o.name, [{ $count: "n" }]),
      structure: (o) => pipeline(o.name, structure),
    },
    cheats: (c) => {
      const f = field(c);
      const t = time(c) ?? "createdAt";
      const n = numberField(c.object) ?? "total";
      const other =
        c.objects.find((o) => o.kind === "collection" && o !== c.object)?.name ?? "customers";
      return [
        entry("limit", "basics", c, [limit]),
        entry("match", "filter", c, [{ $match: { [f]: "value" } }, limit]),
        entry("in", "filter", c, [
          { $match: { [f]: { $in: ["a", "b"] }, [n]: { $gt: 0 } } },
          limit,
        ]),
        entry("project", "basics", c, [{ $project: { _id: 0, [f]: 1, [t]: 1 } }, limit]),
        entry("sort", "sort", c, [{ $sort: { [t]: -1 } }, { $limit: 10 }]),
        entry("group", "group", c, [
          { $group: { _id: `$${f}`, n: { $sum: 1 }, total: { $sum: `$${n}` } } },
          { $sort: { n: -1 } },
          limit,
        ]),
        entry("lookup", "join", c, [
          limit,
          {
            $lookup: {
              from: other,
              localField: `${other.replace(/s$/, "")}Id`,
              foreignField: "_id",
              as: other,
            },
          },
        ]),
        entry("time", "time", c, [{ $match: { $__timeFilter: t } }, { $sort: { [t]: -1 } }, limit]),
        entry(
          "variable",
          "variables",
          c,
          [{ $match: { [f]: `\${${f.replace(/\W/g, "_")}}` } }, limit],
          false,
        ),
      ];
    },
    errors: ERROR_RULES.mongo,
    notes: { time: "help.source.mongo.time", variables: "help.source.mongo.variables" },
    tip: "help.source.mongo.tip",
    docs: "mongodb",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// Cypher (Neo4j, Memgraph)

/** Cypher's reserved words, compared without case; such names are quoted. */
const CYPHER_RESERVED = new Set(
  `all and as asc ascending by call case contains count create delete desc descending detach
  distinct else end ends exists false foreach in is limit load match merge not null on optional
  or order remove return set skip starts then true union unwind use when where with xor yield`.split(
    /\s+/,
  ),
);

/** A label, edge type or property key: plain, or in backticks. */
export function cypherName(name: string): string {
  return PLAIN_NAME.test(name) && !CYPHER_RESERVED.has(name.toLowerCase())
    ? name
    : `\`${name.replaceAll("`", "``")}\``;
}

function cypherGuide(kind: "neo4j" | "memgraph"): SourceGuide {
  const label = (c: GuideContext) => cypherName(c.object?.name ?? "Person");
  const edge = (c: GuideContext) =>
    cypherName(c.objects.find((o) => o.kind === "edgeType")?.name ?? "KNOWS");
  const key = (c: GuideContext) => cypherName(c.object?.fields[0]?.name ?? "name");
  const cypher = (text: string) => ({ cypher: text });
  const entry = (id: string, topic: string, code: string, insert = true) =>
    snippet(
      id,
      topic,
      `help.cheat.cypher.${id}.title` as MessageKey,
      `help.cheat.cypher.${id}.text` as MessageKey,
      code,
      insert ? cypher(code) : undefined,
    );
  const nodes = (name: string) => `MATCH (n:${name})\nRETURN n\nLIMIT ${LIMIT}`;
  const edges = (name: string) => `MATCH (a)-[r:${name}]->(b)\nRETURN a, r, b\nLIMIT ${LIMIT}`;
  return {
    id: kind,
    family: "cypher",
    language: "Cypher",
    holds: "help.source.cypher.holds",
    pick: { kinds: ["nodeLabel"], label: "help.pick.nodeLabel" },
    starters: [
      { id: "nodes", title: "help.starter.cypher.nodes", build: (c) => cypher(nodes(label(c))) },
      {
        id: "neighbours",
        title: "help.starter.cypher.neighbours",
        build: (c) => cypher(`MATCH (n:${label(c)})-[r]-(m)\nRETURN n, r, m\nLIMIT ${LIMIT}`),
      },
      {
        id: "labels",
        title: "help.starter.cypher.labels",
        build: () =>
          cypher(
            `MATCH (n)\nRETURN labels(n) AS label, count(*) AS n\nORDER BY n DESC\nLIMIT ${LIMIT}`,
          ),
      },
      {
        id: "edgeTypes",
        title: "help.starter.cypher.edgeTypes",
        build: () =>
          cypher(
            `MATCH ()-[r]->()\nRETURN type(r) AS type, count(*) AS n\nORDER BY n DESC\nLIMIT ${LIMIT}`,
          ),
      },
      {
        id: "paths",
        title: "help.starter.cypher.paths",
        build: (c) => cypher(`MATCH p = (a:${label(c)})-[*1..3]-(b)\nRETURN p\nLIMIT 25`),
      },
    ],
    actions: {
      rows: (o) =>
        cypher(o.kind === "edgeType" ? edges(cypherName(o.name)) : nodes(cypherName(o.name))),
      count: (o) =>
        cypher(
          o.kind === "edgeType"
            ? `MATCH ()-[r:${cypherName(o.name)}]->()\nRETURN count(r) AS n`
            : `MATCH (n:${cypherName(o.name)})\nRETURN count(n) AS n`,
        ),
      structure: (o) =>
        cypher(
          o.kind === "edgeType"
            ? `MATCH ()-[r:${cypherName(o.name)}]->()\nWITH r LIMIT ${LIMIT}\nUNWIND keys(r) AS key\nRETURN key, count(*) AS n\nORDER BY n DESC`
            : `MATCH (n:${cypherName(o.name)})\nWITH n LIMIT ${LIMIT}\nUNWIND keys(n) AS key\nRETURN key, count(*) AS n\nORDER BY n DESC`,
        ),
    },
    cheats: (c) => {
      const l = label(c);
      const k = key(c);
      return [
        entry("match", "basics", nodes(l)),
        entry(
          "where",
          "filter",
          `MATCH (n:${l})\nWHERE n.${k} = 'value'\nRETURN n\nLIMIT ${LIMIT}`,
        ),
        entry(
          "contains",
          "filter",
          `MATCH (n:${l})\nWHERE n.${k} CONTAINS 'part'\nRETURN n\nLIMIT ${LIMIT}`,
        ),
        entry(
          "orderBy",
          "sort",
          `MATCH (n:${l})\nRETURN n.${k} AS value\nORDER BY value DESC\nLIMIT 10`,
        ),
        entry(
          "count",
          "group",
          `MATCH (n:${l})\nRETURN n.${k} AS value, count(*) AS n\nORDER BY n DESC\nLIMIT ${LIMIT}`,
        ),
        entry(
          "traverse",
          "join",
          `MATCH (a:${l})-[r:${edge(c)}]->(b)\nRETURN a, r, b\nLIMIT ${LIMIT}`,
        ),
        entry(
          "degree",
          "join",
          `MATCH (n:${l})-[r]-()\nRETURN n, count(r) AS degree\nORDER BY degree DESC\nLIMIT 10`,
        ),
        entry(
          "path",
          "join",
          `MATCH p = shortestPath((a:${l})-[*..5]-(b:${l}))\nWHERE a <> b\nRETURN p\nLIMIT 1`,
        ),
        entry(
          "time",
          "time",
          `MATCH (n:${l})\nWHERE n.createdAt >= $__timeFrom AND n.createdAt < $__timeTo\nRETURN n\nLIMIT ${LIMIT}`,
        ),
        entry(
          "variable",
          "variables",
          `MATCH (n:${l})\nWHERE n.${k} = $${k.replace(/\W/g, "_")}\nRETURN n\nLIMIT ${LIMIT}`,
          false,
        ),
      ];
    },
    errors: ERROR_RULES.cypher,
    notes: { time: "help.source.cypher.time", variables: "help.source.cypher.variables" },
    tip: "help.source.cypher.tip",
    docs: "neo4j-and-memgraph",
    steps: true,
  };
}

// ---------------------------------------------------------------------------------------------
// TigerGraph (GSQL)

/** A GSQL name; GSQL has no quoting, so a name that is not plain cannot be written. */
function gsqlName(name: string): string {
  if (!PLAIN_NAME.test(name)) {
    throw new Unwritable(name);
  }
  return name;
}

/** An interpreted query around `body`, for the source's graph. */
export function interpret(graph: string, body: string): string {
  return `INTERPRET QUERY () FOR GRAPH ${graph} {\n${body
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n")}\n}`;
}

const gsqlGuide: SourceGuide = (() => {
  const vertex = (c: GuideContext) => gsqlName(c.object?.name ?? "Person");
  const edgeType = (c: GuideContext) =>
    gsqlName(c.objects.find((o) => o.kind === "edgeType")?.name ?? "KNOWS");
  const gsql = (graph: string, body: string) => ({ gsql: interpret(graph, body) });
  const vertices = (name: string, n = LIMIT) =>
    `Start = {${name}.*};\nResult = SELECT s FROM Start:s LIMIT ${n};\nPRINT Result;`;
  const entry = (id: string, topic: string, c: GuideContext, body: string) =>
    snippet(
      id,
      topic,
      `help.cheat.gsql.${id}.title` as MessageKey,
      `help.cheat.gsql.${id}.text` as MessageKey,
      interpret(c.graph, body),
      gsql(c.graph, body),
    );
  return {
    id: "tigergraph",
    family: "gsql",
    language: "GSQL",
    holds: "help.source.gsql.holds",
    pick: { kinds: ["nodeLabel"], label: "help.pick.vertexType" },
    starters: [
      {
        id: "vertices",
        title: "help.starter.gsql.vertices",
        build: (c) => gsql(c.graph, vertices(vertex(c))),
      },
      {
        id: "neighbours",
        title: "help.starter.gsql.neighbours",
        build: (c) =>
          gsql(
            c.graph,
            `Start = {${vertex(c)}.*};\nResult = SELECT t FROM Start:s -(${edgeType(c)}:e)- :t LIMIT ${LIMIT};\nPRINT Result;`,
          ),
      },
      {
        id: "count",
        title: "help.starter.gsql.count",
        build: (c) =>
          gsql(
            c.graph,
            `SumAccum<INT> @@n;\nStart = {${vertex(c)}.*};\nResult = SELECT s FROM Start:s ACCUM @@n += 1;\nPRINT @@n;`,
          ),
      },
      {
        id: "installed",
        title: "help.starter.gsql.installed",
        build: (c) => {
          const installed = c.objects.find((o) => o.kind === "installed");
          return installed === undefined ? null : { installed: installed.name };
        },
      },
    ],
    actions: {
      rows: (o, c) =>
        o.kind === "installed" ? { installed: o.name } : gsql(c.graph, vertices(gsqlName(o.name))),
      count: (o, c) =>
        o.kind === "nodeLabel"
          ? gsql(
              c.graph,
              `SumAccum<INT> @@n;\nStart = {${gsqlName(o.name)}.*};\nResult = SELECT s FROM Start:s ACCUM @@n += 1;\nPRINT @@n;`,
            )
          : null,
      structure: (o, c) =>
        o.kind === "nodeLabel" ? gsql(c.graph, vertices(gsqlName(o.name), 5)) : null,
    },
    cheats: (c) => {
      const v = vertex(c);
      const e = edgeType(c);
      const key = gsqlName(c.object?.fields[0]?.name ?? "name");
      return [
        entry("select", "basics", c, vertices(v)),
        entry(
          "where",
          "filter",
          c,
          `Start = {${v}.*};\nResult = SELECT s FROM Start:s WHERE s.${key} == "value" LIMIT ${LIMIT};\nPRINT Result;`,
        ),
        entry(
          "orderBy",
          "sort",
          c,
          `Start = {${v}.*};\nResult = SELECT s FROM Start:s ORDER BY s.${key} DESC LIMIT 10;\nPRINT Result;`,
        ),
        entry(
          "accum",
          "group",
          c,
          `SumAccum<INT> @degree;\nStart = {${v}.*};\nResult = SELECT s FROM Start:s -(${e}:e)- :t ACCUM s.@degree += 1 ORDER BY s.@degree DESC LIMIT 10;\nPRINT Result;`,
        ),
        entry(
          "traverse",
          "join",
          c,
          `Start = {${v}.*};\nResult = SELECT t FROM Start:s -(${e}:e)- :t LIMIT ${LIMIT};\nPRINT Result;`,
        ),
      ];
    },
    errors: ERROR_RULES.gsql,
    notes: { time: "help.source.gsql.time", variables: "help.source.gsql.variables" },
    tip: "help.source.gsql.tip",
    docs: "tigergraph",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// Graphite

/**
 * A metric path as a Graphite target: dots, wildcards and the characters of names. A path with
 * characters Graphite reads as syntax (commas, brackets, quotes, spaces) cannot be written.
 */
function graphitePath(name: string): string {
  if (!/^[\p{L}\p{N}_.:#@*?{}\-[\]]+$/u.test(name)) {
    throw new Unwritable(name);
  }
  return name;
}

const graphiteGuide: SourceGuide = (() => {
  const path = (c: GuideContext) => graphitePath(c.object?.name ?? "app.requests.count");
  /** The metric's siblings: its last part replaced by a wildcard. */
  const siblings = (c: GuideContext) => {
    const p = path(c);
    return p.includes(".") ? `${p.slice(0, p.lastIndexOf("."))}.*` : "*";
  };
  const g = (target: string) => ({ target });
  const entry = (id: string, topic: string, target: string, insert = true) =>
    snippet(
      id,
      topic,
      `help.cheat.graphite.${id}.title` as MessageKey,
      `help.cheat.graphite.${id}.text` as MessageKey,
      target,
      insert ? g(target) : undefined,
    );
  return {
    id: "graphite",
    family: "graphite",
    language: "Graphite",
    holds: "help.source.graphite.holds",
    pick: { kinds: ["metric"], label: "help.pick.metric" },
    starters: [
      { id: "series", title: "help.starter.graphite.series", build: (c) => g(path(c)) },
      {
        id: "summarize",
        title: "help.starter.graphite.summarize",
        build: (c) => g(`summarize(${path(c)}, '$__interval', 'avg')`),
      },
      {
        id: "sumSiblings",
        title: "help.starter.graphite.sumSiblings",
        build: (c) => g(`sumSeries(${siblings(c)})`),
      },
      {
        id: "top",
        title: "help.starter.graphite.top",
        build: (c) => g(`highestAverage(${siblings(c)}, 5)`),
      },
    ],
    actions: {
      rows: (o) => g(graphitePath(o.name)),
      count: (o) => g(`countSeries(${graphitePath(o.name)})`),
    },
    cheats: (c) => {
      const p = path(c);
      const s = siblings(c);
      return [
        entry("path", "basics", p),
        entry("wildcard", "filter", s),
        entry("alias", "basics", `aliasByNode(${s}, 1)`),
        entry("top", "sort", `highestMax(${s}, 5)`),
        entry("sum", "group", `sumSeries(${s})`),
        entry("groupByNode", "group", `groupByNode(${s}, 1, 'sum')`),
        entry("summarize", "time", `summarize(${p}, '1h', 'sum')`),
        entry("movingAverage", "time", `movingAverage(${p}, '10min')`),
        entry("timeShift", "join", `timeShift(${p}, '1d')`),
        entry("variable", "variables", "servers.$host.cpu.load", false),
      ];
    },
    errors: ERROR_RULES.graphite,
    notes: { time: "help.source.graphite.time", variables: "help.source.graphite.variables" },
    tip: "help.source.graphite.tip",
    docs: "graphite",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// Redis

/**
 * A key as one argument of a command: plain where it can be, in single quotes (which keep a `$`
 * as text) unless it holds a backslash, else in double quotes. A key with both a backslash and a
 * `$` cannot be written.
 */
export function redisArgument(text: string): string {
  if (/^[^\s"'\\$]+$/.test(text)) {
    return text;
  }
  if (!text.includes("\\")) {
    return `'${text.replaceAll("'", "\\'")}'`;
  }
  if (!text.includes("$")) {
    return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  }
  throw new Unwritable(text);
}

/** How to read a key of each type, bounded where the type can grow. */
function redisRead(type: string, key: string): string {
  switch (type) {
    case "hash":
      return `HGETALL ${key}`;
    case "list":
      return `LRANGE ${key} 0 ${LIMIT - 1}`;
    case "set":
      return `SSCAN ${key} 0 COUNT ${LIMIT}`;
    case "zset":
      return `ZREVRANGE ${key} 0 ${LIMIT - 1} WITHSCORES`;
    case "stream":
      return `XREVRANGE ${key} + - COUNT ${LIMIT}`;
    case "ReJSON-RL":
      return `JSON.GET ${key} $`;
    case "TSDB-TYPE":
      return `TS.RANGE ${key} $__timeFrom $__timeTo AGGREGATION avg $__interval`;
    case "string":
      return `GET ${key}`;
    default:
      return `TYPE ${key}`;
  }
}

/** How many entries a key of each type holds. */
function redisLength(type: string, key: string): string {
  switch (type) {
    case "hash":
      return `HLEN ${key}`;
    case "list":
      return `LLEN ${key}`;
    case "set":
      return `SCARD ${key}`;
    case "zset":
      return `ZCARD ${key}`;
    case "stream":
      return `XLEN ${key}`;
    case "TSDB-TYPE":
      return `TS.INFO ${key}`;
    default:
      return `STRLEN ${key}`;
  }
}

const redisGuide: SourceGuide = (() => {
  const keyOf = (o: SchemaObject | undefined) => redisArgument(o?.name ?? "user:1");
  const typeOf = (o: SchemaObject | undefined) => o?.fields[0]?.name ?? "hash";
  /** The key's prefix up to its first `:`, as a pattern for SCAN. */
  const prefix = (o: SchemaObject | undefined) => {
    const name = o?.name ?? "user:1";
    const at = name.indexOf(":");
    return redisArgument(at > 0 ? `${name.slice(0, at + 1)}*` : "*");
  };
  const r = (command: string) => ({ command });
  const entry = (id: string, topic: string, command: string, insert = true) =>
    snippet(
      id,
      topic,
      `help.cheat.redis.${id}.title` as MessageKey,
      `help.cheat.redis.${id}.text` as MessageKey,
      command,
      insert ? r(command) : undefined,
    );
  return {
    id: "redis",
    family: "redis",
    language: "Redis",
    holds: "help.source.redis.holds",
    pick: { kinds: ["key"], label: "help.pick.key" },
    starters: [
      {
        id: "read",
        title: "help.starter.redis.read",
        build: (c) => r(redisRead(typeOf(c.object), keyOf(c.object))),
      },
      {
        id: "scan",
        title: "help.starter.redis.scan",
        build: (c) => r(`SCAN 0 MATCH ${prefix(c.object)} COUNT ${LIMIT}`),
      },
      {
        id: "series",
        title: "help.starter.redis.series",
        build: (c) =>
          typeOf(c.object) === "TSDB-TYPE"
            ? r(`TS.RANGE ${keyOf(c.object)} $__timeFrom $__timeTo AGGREGATION avg $__interval`)
            : null,
      },
      { id: "ttl", title: "help.starter.redis.ttl", build: (c) => r(`TTL ${keyOf(c.object)}`) },
      { id: "info", title: "help.starter.redis.info", build: () => r("INFO keyspace") },
    ],
    actions: {
      rows: (o) => r(redisRead(typeOf(o), keyOf(o))),
      count: (o) => r(redisLength(typeOf(o), keyOf(o))),
      structure: (o) => r(`TYPE ${keyOf(o)}`),
    },
    cheats: (c) => {
      return [
        entry("scan", "basics", `SCAN 0 MATCH ${prefix(c.object)} COUNT ${LIMIT}`),
        entry("get", "basics", "GET counter:a"),
        entry("hash", "basics", "HGETALL user:42"),
        entry("mget", "basics", "MGET counter:a counter:b"),
        entry("top", "sort", `ZREVRANGE leaderboard 0 9 WITHSCORES`),
        entry("range", "filter", "ZRANGEBYSCORE scores 10 100 WITHSCORES"),
        entry("search", "filter", `FT.SEARCH idx '@city:{Graz}' LIMIT 0 ${LIMIT}`),
        entry("json", "basics", "JSON.GET doc:1 $"),
        entry("stream", "time", `XRANGE events $__timeFrom $__timeTo COUNT ${LIMIT}`),
        entry(
          "series",
          "time",
          "TS.RANGE temperature $__timeFrom $__timeTo AGGREGATION avg $__interval",
        ),
        entry(
          "group",
          "group",
          "TS.MRANGE $__timeFrom $__timeTo WITHLABELS AGGREGATION avg $__interval FILTER area=north",
        ),
        entry("variable", "variables", "HGETALL user:$user", false),
      ];
    },
    errors: ERROR_RULES.redis,
    notes: { time: "help.source.redis.time", variables: "help.source.redis.variables" },
    tip: "help.source.redis.tip",
    docs: "redis",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// ArangoDB (AQL)

/** AQL's keywords, compared without case; such names are quoted. */
const AQL_RESERVED = new Set(
  `aggregate all and any asc collect desc distinct false filter for graph in inbound insert into
  k_paths k_shortest_paths keep like limit let none not null options or outbound prune remove
  replace return search shortest_path sort true update upsert window with`.split(/\s+/),
);

/** A collection or attribute name: plain, or in backticks with `\` and `` ` `` escaped. */
export function aqlName(name: string): string {
  return PLAIN_NAME.test(name) && !AQL_RESERVED.has(name.toLowerCase())
    ? name
    : `\`${name.replaceAll("\\", "\\\\").replaceAll("`", "\\`")}\``;
}

const aqlGuide: SourceGuide = (() => {
  const collection = (c: GuideContext) => aqlName(c.object?.name ?? "persons");
  const edges = (c: GuideContext) =>
    aqlName(c.objects.find((o) => o.kind === "edgeType")?.name ?? "knows");
  const key = (c: GuideContext) => aqlName(c.object?.fields[0]?.name ?? "name");
  const aql = (text: string) => ({ aql: text });
  const rows = (name: string) => `FOR d IN ${name}\n  LIMIT ${LIMIT}\n  RETURN d`;
  const count = (name: string) => `FOR d IN ${name}\n  COLLECT WITH COUNT INTO n\n  RETURN n`;
  const entry = (id: string, topic: string, code: string, insert = true) =>
    snippet(
      id,
      topic,
      `help.cheat.aql.${id}.title` as MessageKey,
      `help.cheat.aql.${id}.text` as MessageKey,
      code,
      insert ? aql(code) : undefined,
    );
  return {
    id: "arangodb",
    family: "aql",
    language: "AQL",
    holds: "help.source.aql.holds",
    pick: { kinds: ["nodeLabel"], label: "help.pick.collection" },
    starters: [
      {
        id: "documents",
        title: "help.starter.aql.documents",
        build: (c) => aql(rows(collection(c))),
      },
      { id: "count", title: "help.starter.aql.count", build: (c) => aql(count(collection(c))) },
      {
        id: "neighbours",
        title: "help.starter.aql.neighbours",
        build: (c) =>
          aql(
            `FOR d IN ${collection(c)}\n  LIMIT 10\n  FOR v, e IN 1..1 ANY d ${edges(c)}\n    LIMIT ${LIMIT}\n    RETURN {v, e}`,
          ),
      },
      {
        id: "paths",
        title: "help.starter.aql.paths",
        build: (c) =>
          aql(
            `FOR d IN ${collection(c)}\n  LIMIT 5\n  FOR v, e, p IN 1..3 ANY d ${edges(c)}\n    LIMIT 25\n    RETURN p`,
          ),
      },
    ],
    actions: {
      rows: (o) => aql(rows(aqlName(o.name))),
      count: (o) => aql(count(aqlName(o.name))),
      structure: (o) =>
        aql(
          `FOR d IN ${aqlName(o.name)}\n  LIMIT ${LIMIT}\n  FOR k IN ATTRIBUTES(d, true)\n    COLLECT key = k WITH COUNT INTO n\n    SORT n DESC\n    RETURN {key, n}`,
        ),
    },
    cheats: (c) => {
      const col = collection(c);
      const k = key(c);
      return [
        entry("for", "basics", rows(col)),
        entry(
          "filter",
          "filter",
          `FOR d IN ${col}\n  FILTER d.${k} == 'value'\n  LIMIT ${LIMIT}\n  RETURN d`,
        ),
        entry("sort", "sort", `FOR d IN ${col}\n  SORT d.${k} DESC\n  LIMIT 10\n  RETURN d`),
        entry(
          "collect",
          "group",
          `FOR d IN ${col}\n  COLLECT value = d.${k} WITH COUNT INTO n\n  SORT n DESC\n  LIMIT ${LIMIT}\n  RETURN {value, n}`,
        ),
        entry(
          "traverse",
          "join",
          `FOR d IN ${col}\n  LIMIT 10\n  FOR v, e IN 1..2 OUTBOUND d ${edges(c)}\n    LIMIT ${LIMIT}\n    RETURN {v, e}`,
        ),
        entry(
          "time",
          "time",
          `FOR d IN ${col}\n  FILTER d.createdAt >= @__timeFrom AND d.createdAt < @__timeTo\n  LIMIT ${LIMIT}\n  RETURN d`,
        ),
        entry(
          "variable",
          "variables",
          `FOR d IN ${col}\n  FILTER d.${k} == @${(c.object?.fields[0]?.name ?? "name").replace(/\W/g, "_")}\n  LIMIT ${LIMIT}\n  RETURN d`,
          false,
        ),
      ];
    },
    errors: ERROR_RULES.aql,
    notes: { time: "help.source.aql.time", variables: "help.source.aql.variables" },
    tip: "help.source.aql.tip",
    docs: "arangodb",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// Gremlin

/** A Gremlin string literal in single quotes. */
export function gremlinText(text: string): string {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

const gremlinGuide: SourceGuide = (() => {
  const label = (c: GuideContext) => gremlinText(c.object?.name ?? "person");
  const edge = (c: GuideContext) =>
    gremlinText(c.objects.find((o) => o.kind === "edgeType")?.name ?? "knows");
  const key = (c: GuideContext) => gremlinText(c.object?.fields[0]?.name ?? "name");
  const gremlin = (text: string) => ({ gremlin: text });
  const vertices = (l: string) => `g.V().hasLabel(${l}).limit(${LIMIT})`;
  const entry = (id: string, topic: string, code: string, insert = true) =>
    snippet(
      id,
      topic,
      `help.cheat.gremlin.${id}.title` as MessageKey,
      `help.cheat.gremlin.${id}.text` as MessageKey,
      code,
      insert ? gremlin(code) : undefined,
    );
  const of = (o: SchemaObject) => (o.kind === "edgeType" ? "E" : "V");
  return {
    id: "gremlin",
    family: "gremlin",
    language: "Gremlin",
    holds: "help.source.gremlin.holds",
    pick: { kinds: ["nodeLabel"], label: "help.pick.nodeLabel" },
    starters: [
      {
        id: "vertices",
        title: "help.starter.gremlin.vertices",
        build: (c) => gremlin(vertices(label(c))),
      },
      {
        id: "neighbours",
        title: "help.starter.gremlin.neighbours",
        build: (c) =>
          gremlin(`g.V().hasLabel(${label(c)}).limit(25).outE().inV().path().limit(${LIMIT})`),
      },
      {
        id: "labels",
        title: "help.starter.gremlin.labels",
        build: () => gremlin("g.V().groupCount().by(label)"),
      },
      {
        id: "edgeLabels",
        title: "help.starter.gremlin.edgeLabels",
        build: () => gremlin("g.E().groupCount().by(label)"),
      },
    ],
    actions: {
      rows: (o) => gremlin(`g.${of(o)}().hasLabel(${gremlinText(o.name)}).limit(${LIMIT})`),
      count: (o) => gremlin(`g.${of(o)}().hasLabel(${gremlinText(o.name)}).count()`),
      structure: (o) =>
        gremlin(
          `g.${of(o)}().hasLabel(${gremlinText(o.name)}).limit(${LIMIT}).properties().key().groupCount()`,
        ),
    },
    cheats: (c) => {
      const l = label(c);
      const k = key(c);
      return [
        entry("vertices", "basics", vertices(l)),
        entry("has", "filter", `g.V().hasLabel(${l}).has(${k}, 'value').limit(${LIMIT})`),
        entry(
          "order",
          "sort",
          `g.V().hasLabel(${l}).order().by(${k}, desc).limit(10).elementMap()`,
        ),
        entry("groupCount", "group", `g.V().hasLabel(${l}).groupCount().by(${k})`),
        entry(
          "traverse",
          "join",
          `g.V().hasLabel(${l}).limit(25).outE(${edge(c)}).inV().path().limit(${LIMIT})`,
        ),
        entry(
          "time",
          "time",
          `g.V().hasLabel(${l}).has('createdAt', between(__timeFrom, __timeTo)).limit(${LIMIT})`,
        ),
        entry(
          "variable",
          "variables",
          `g.V().hasLabel(${l}).has(${k}, ${(c.object?.fields[0]?.name ?? "name").replace(/\W/g, "_")}).limit(${LIMIT})`,
          false,
        ),
      ];
    },
    errors: ERROR_RULES.gremlin,
    notes: { time: "help.source.gremlin.time", variables: "help.source.gremlin.variables" },
    tip: "help.source.gremlin.tip",
    docs: "gremlin",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// Couchbase (SQL++)

/** A name in backticks; a name with a backtick or backslash cannot be written. */
function sqlppName(name: string): string {
  if (/[`\\]/.test(name)) {
    throw new Unwritable(name);
  }
  return `\`${name}\``;
}

/** `bucket.scope.collection` as a quoted keyspace path; the bucket may hold dots itself. */
export function sqlppKeyspace(name: string): string {
  const parts = name.split(".");
  if (parts.length < 3) {
    return sqlppName(name);
  }
  const collection = parts.pop() ?? "";
  const scope = parts.pop() ?? "";
  return [parts.join("."), scope, collection].map(sqlppName).join(".");
}

const sqlppGuide: SourceGuide = (() => {
  const keyspace = (c: GuideContext) =>
    sqlppKeyspace(c.object?.name ?? "travel-sample.inventory.airline");
  const sqlpp = (text: string) => ({ sqlpp: text });
  const rows = (ks: string) => `SELECT d.*\nFROM ${ks} AS d\nLIMIT ${LIMIT}`;
  const count = (ks: string) => `SELECT COUNT(*) AS n\nFROM ${ks} AS d`;
  const entry = (id: string, topic: string, code: string, insert = true) =>
    snippet(
      id,
      topic,
      `help.cheat.sqlpp.${id}.title` as MessageKey,
      `help.cheat.sqlpp.${id}.text` as MessageKey,
      code,
      insert ? sqlpp(code) : undefined,
    );
  return {
    id: "couchbase",
    family: "sqlpp",
    language: "SQL++",
    holds: "help.source.sqlpp.holds",
    pick: { kinds: ["collection"], label: "help.pick.collection" },
    starters: [
      { id: "rows", title: "help.starter.sqlpp.rows", build: (c) => sqlpp(rows(keyspace(c))) },
      { id: "count", title: "help.starter.sqlpp.count", build: (c) => sqlpp(count(keyspace(c))) },
      {
        id: "countBy",
        title: "help.starter.sqlpp.countBy",
        build: (c) => {
          const field = groupField(c.object);
          if (field === undefined) return null;
          const f = sqlppName(field);
          return sqlpp(
            `SELECT d.${f} AS value, COUNT(*) AS n\nFROM ${keyspace(c)} AS d\nGROUP BY d.${f}\nORDER BY n DESC\nLIMIT ${LIMIT}`,
          );
        },
      },
      {
        id: "keys",
        title: "help.starter.sqlpp.keys",
        build: (c) => sqlpp(`SELECT META(d).id\nFROM ${keyspace(c)} AS d\nLIMIT ${LIMIT}`),
      },
    ],
    actions: {
      rows: (o) => sqlpp(rows(sqlppKeyspace(o.name))),
      count: (o) => sqlpp(count(sqlppKeyspace(o.name))),
      structure: (o) =>
        sqlpp(
          `SELECT k AS field, COUNT(*) AS n\nFROM (SELECT RAW d FROM ${sqlppKeyspace(o.name)} AS d LIMIT ${LIMIT}) AS s\nUNNEST OBJECT_NAMES(s) AS k\nGROUP BY k\nORDER BY n DESC`,
        ),
    },
    cheats: (c) => {
      const ks = keyspace(c);
      const f = sqlppName(groupField(c.object) ?? "name");
      const n = numberField(c.object);
      const t = timeField(c.object) ?? "createdAt";
      return [
        entry("select", "basics", rows(ks)),
        entry(
          "where",
          "filter",
          `SELECT d.*\nFROM ${ks} AS d\nWHERE d.${f} = 'value'\nLIMIT ${LIMIT}`,
        ),
        entry(
          "orderBy",
          "sort",
          `SELECT d.*\nFROM ${ks} AS d\nORDER BY d.${sqlppName(n ?? groupField(c.object) ?? "name")} DESC\nLIMIT 10`,
        ),
        entry(
          "groupBy",
          "group",
          `SELECT d.${f} AS value, COUNT(*) AS n\nFROM ${ks} AS d\nGROUP BY d.${f}\nORDER BY n DESC\nLIMIT ${LIMIT}`,
        ),
        entry(
          "unnest",
          "join",
          `SELECT META(d).id, item\nFROM ${ks} AS d\nUNNEST d.items AS item\nLIMIT ${LIMIT}`,
        ),
        entry(
          "time",
          "time",
          `SELECT d.*\nFROM ${ks} AS d\nWHERE STR_TO_MILLIS(d.${sqlppName(t)}) BETWEEN $__timeFrom AND $__timeTo\nLIMIT ${LIMIT}`,
        ),
        entry(
          "variable",
          "variables",
          `SELECT d.*\nFROM ${ks} AS d\nWHERE d.${f} = $${(groupField(c.object) ?? "name").replace(/\W/g, "_")}\nLIMIT ${LIMIT}`,
          false,
        ),
      ];
    },
    errors: ERROR_RULES.sqlpp,
    notes: { time: "help.source.sqlpp.time", variables: "help.source.sqlpp.variables" },
    tip: "help.source.sqlpp.tip",
    docs: "couchbase",
    steps: true,
  };
})();

// ---------------------------------------------------------------------------------------------
// Files, HTTP JSON and plugin kinds: no query language to learn.

const noLanguage = (
  id: string,
  family: EditorFamily,
  language: string,
  prefix: "file" | "http" | "plugin",
  docs: string,
  starters: readonly Starter[],
): SourceGuide => ({
  id,
  family,
  language,
  holds: `help.source.${prefix}.holds` as MessageKey,
  pick: null,
  starters,
  actions: {},
  cheats: () => [],
  errors: ERROR_RULES[prefix],
  notes: {
    time: `help.source.${prefix}.time` as MessageKey,
    variables: `help.source.${prefix}.variables` as MessageKey,
  },
  tip: `help.source.${prefix}.tip` as MessageKey,
  docs,
  steps: prefix !== "plugin",
});

const fileGuide = noLanguage("file", "file", "CSV / JSON", "file", "csv-and-json-files", [
  { id: "read", title: "help.starter.file.read", build: () => ({}) },
]);
const httpGuide = noLanguage("http_json", "http", "HTTP JSON", "http", "http-json", [
  { id: "read", title: "help.starter.http.read", build: () => ({}) },
]);
/**
 * Jira: JQL, one result kind per query. The starters read issues that are not done and the
 * created/resolved curve; the cheat sheet holds the JQL patterns of board Jira, frame 5.
 */
const jiraGuide: SourceGuide = (() => {
  const q = (jql: string) => ({ result: "issues", jql });
  const entry = (id: string, topic: string, jql: string) =>
    snippet(
      id,
      topic,
      `help.cheat.jira.${id}.title` as MessageKey,
      `help.cheat.jira.${id}.text` as MessageKey,
      jql,
      q(jql),
    );
  return {
    id: "jira",
    family: "jira",
    language: "JQL",
    holds: "help.source.jira.holds",
    pick: null,
    starters: [
      {
        id: "open",
        title: "help.starter.jira.open",
        build: () => q("resolution is EMPTY ORDER BY created DESC"),
      },
      {
        id: "recent",
        title: "help.starter.jira.recent",
        build: () => q("$__timeFilter(created) ORDER BY created DESC"),
      },
      {
        id: "curve",
        title: "help.starter.jira.curve",
        build: () => ({
          result: "timeseries",
          jql: "resolution is EMPTY OR resolution is not EMPTY",
        }),
      },
    ],
    actions: {},
    cheats: () => [
      entry("project", "basics", "project = SHOP"),
      entry("values", "filter", 'status in (Open, "In Progress")'),
      entry("range", "time", "$__timeFilter(created)"),
      entry("notDone", "filter", "resolution is EMPTY"),
      entry("mine", "filter", "assignee = currentUser()"),
      entry("sprint", "filter", "sprint in openSprints()"),
      entry("text", "filter", 'text ~ "voucher"'),
      entry("variable", "variables", "labels in ($team)"),
      entry("order", "sort", "ORDER BY created DESC"),
    ],
    errors: ERROR_RULES.jira,
    notes: { time: "help.source.jira.time", variables: "help.source.jira.variables" },
    tip: "help.source.jira.tip",
    docs: "jira",
    steps: true,
  };
})();
/**
 * Zabbix: no language, a form with the item's key or ID. Its starters read `agent.ping`, the key
 * Zabbix's agent answers on every host it watches; a key from the schema list reads that item.
 */
const zabbixGuide: SourceGuide = {
  id: "zabbix",
  family: "zabbix",
  language: "Zabbix",
  holds: "help.source.zabbix.holds",
  pick: null,
  starters: [
    {
      id: "latest",
      title: "help.starter.zabbix.latest",
      build: () => ({ key: "agent.ping", latest: true }),
    },
    { id: "history", title: "help.starter.zabbix.history", build: () => ({ key: "agent.ping" }) },
  ],
  actions: { rows: (o) => ({ key: o.name }) },
  cheats: () => [],
  errors: ERROR_RULES.zabbix,
  notes: { time: "help.source.zabbix.time", variables: "help.source.zabbix.variables" },
  tip: "help.source.zabbix.tip",
  docs: "zabbix",
  steps: true,
};
/** Kinds a plugin adds: the plugin defines its query form, so the guide explains only that. */
export const PLUGIN_GUIDE = noLanguage("plugin", "plugin", "JSON", "plugin", "", []);

/** Every built-in kind's guide; a test checks that each kind the server registers has one. */
export const SOURCE_GUIDES = defineRegistry<SourceGuide>("source guides", [
  sqlGuide("postgres"),
  sqlGuide("mysql"),
  sqlGuide("sqlite"),
  sqlGuide("mssql"),
  sqlGuide("clickhouse"),
  sqlGuide("bigquery"),
  sqlGuide("snowflake"),
  sqlGuide("databricks"),
  promGuide,
  influxGuide,
  lokiGuide,
  tempoGuide,
  jaegerGuide,
  searchGuide,
  fileGuide,
  httpGuide,
  mongoGuide,
  cypherGuide("neo4j"),
  cypherGuide("memgraph"),
  gsqlGuide,
  graphiteGuide,
  redisGuide,
  sqlGuide("oracle"),
  sqlGuide("clickhouse_native"),
  aqlGuide,
  gremlinGuide,
  sqlppGuide,
  jiraGuide,
  zabbixGuide,
]);

/** The guide of a kind: its own, the plugin guide for a plugin's kind, else none. */
export function guideFor(kind: string): SourceGuide | undefined {
  return SOURCE_GUIDES.get(kind) ?? (familyOf(kind) === "plugin" ? PLUGIN_GUIDE : undefined);
}

/** The guide's section of "Query languages for beginners" in the handbook. */
export function guideDocs(guide: SourceGuide): HandbookTarget {
  return guide.docs === ""
    ? { page: "query-languages" }
    : { page: "query-languages", section: guide.docs };
}

/** The objects a guide's picker offers, from all the schema's objects. */
export function pickable(guide: SourceGuide, objects: readonly SchemaObject[]): SchemaObject[] {
  const kinds = guide.pick?.kinds ?? [];
  return objects.filter((o) => kinds.includes(o.kind));
}
