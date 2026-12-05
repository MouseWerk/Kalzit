import { isRecord } from "../../api/client";

/*
 * What the import reads from a Grafana dashboard file before it asks the server: the dashboard
 * inside a wrapping export, what it holds, and the data sources its panels name, by the keys the
 * server's mapping takes (docs/guide/grafana-import.md). The conversion itself is the server's.
 */

/** The largest file the import page reads. */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export interface GrafanaSource {
  /** The key of the mapping: the uid, the name, `${DS_X}` or `default`. */
  key: string;
  /** How the file names it. */
  label: string;
  /** Grafana's plugin id (`prometheus`), when the file says. */
  type: string;
  /** Panels, variables and annotation queries that use it. */
  uses: number;
  /** A variable picks the source (`${datasource}`); it becomes a fixed source. */
  variable: boolean;
}

/** A constant an export for another instance asks for (`__inputs` of type `constant`). */
export interface GrafanaConstant {
  name: string;
  /** How the file names it. */
  label: string;
  /** The value the export holds; Grafana asks for it on import. */
  value: string;
}

export interface GrafanaFile {
  /** What goes to the server: the file as read. */
  document: unknown;
  title: string;
  /** The folder Grafana's API answer names (`meta.folderTitle`); empty when it names none. */
  folderTitle: string;
  constants: GrafanaConstant[];
  schemaVersion: number | null;
  panels: number;
  rows: number;
  variables: number;
  annotations: number;
  libraryPanels: number;
  sources: GrafanaSource[];
}

export type GrafanaProblem = "json" | "notDashboard";

const SPECIAL = new Set([
  "-- Mixed --",
  "-- Dashboard --",
  "-- Grafana --",
  "grafana",
  "__expr__",
  "-- Expression --",
]);
const SPECIAL_TYPES = new Set(["datasource", "grafana", "__expr__"]);

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** Every panel of the file: the new layout's, those inside folded rows, and the old rows'. */
function panelsOf(dashboard: Record<string, unknown>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const panel of list(dashboard.panels)) {
    if (panel.type === "row") {
      out.push(...list(panel.panels));
    } else {
      out.push(panel);
    }
  }
  for (const row of list(dashboard.rows)) {
    out.push(...list(row.panels));
  }
  return out;
}

/** The variable a `$name` or `${name}` reference names, or null. */
function variableName(raw: string): string | null {
  const match = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(raw);
  return match?.[1] ?? null;
}

/** A v2 query's data source reference as the classic form writes it. */
function v2Source(query: unknown, outer: Record<string, unknown>): unknown {
  if (!isRecord(query)) return outer.datasource;
  if (query.kind === "DataQuery") {
    const name = isRecord(query.datasource) ? text(query.datasource.name) : "";
    const type = text(query.group);
    if (name !== "") return { type, uid: name };
    return type === "" ? undefined : { type };
  }
  return outer.datasource;
}

/**
 * Grafana's v2 resource (`spec.elements` and `spec.layout`) in the classic form, as far as this
 * page reads it: panels with their queries' sources, rows, variables and annotations. The
 * conversion itself is the server's (`provisioning/grafana/v2.rs`).
 */
function classicOfV2(spec: Record<string, unknown>): Record<string, unknown> {
  const elements = isRecord(spec.elements) ? spec.elements : {};
  const panels: Record<string, unknown>[] = [];
  for (const element of Object.values(elements)) {
    if (!isRecord(element) || !isRecord(element.spec)) continue;
    const s = element.spec;
    if (element.kind === "LibraryPanel") {
      panels.push({ type: "library", libraryPanel: s.libraryPanel ?? {} });
      continue;
    }
    const viz = isRecord(s.vizConfig) ? s.vizConfig : {};
    const data = isRecord(s.data) && isRecord(s.data.spec) ? s.data.spec : {};
    const targets = list(data.queries).map((q) => {
      const qs = isRecord(q.spec) ? q.spec : {};
      const query = isRecord(qs.query) ? qs.query : {};
      const fields = isRecord(query.spec) ? query.spec : {};
      return { ...fields, datasource: v2Source(query, qs) };
    });
    panels.push({ type: text(viz.group) || text(viz.kind), targets });
  }
  let rows = 0;
  const countRows = (layout: unknown) => {
    if (!isRecord(layout) || !isRecord(layout.spec)) return;
    for (const row of [...list(layout.spec.rows), ...list(layout.spec.tabs)]) {
      rows += 1;
      if (isRecord(row.spec)) countRows(row.spec.layout);
    }
  };
  countRows(spec.layout);
  const KINDS: Record<string, string> = {
    QueryVariable: "query",
    CustomVariable: "custom",
    ConstantVariable: "constant",
    TextVariable: "textbox",
    IntervalVariable: "interval",
    DatasourceVariable: "datasource",
    AdhocVariable: "adhoc",
    GroupByVariable: "groupby",
  };
  const variables = list(spec.variables).map((v) => {
    const s = isRecord(v.spec) ? v.spec : {};
    const type = KINDS[text(v.kind)] ?? text(v.kind);
    return {
      ...s,
      type,
      datasource: v2Source(s.query, s),
      ...(type === "datasource" ? { query: s.pluginId } : {}),
    };
  });
  const annotations = list(spec.annotations).map((a) => {
    const s = isRecord(a.spec) ? a.spec : {};
    return {
      name: s.name,
      builtIn: s.builtIn === true ? 1 : 0,
      datasource: v2Source(s.query, s),
    };
  });
  return {
    title: spec.title,
    panels,
    rows: Array.from({ length: rows }, () => ({ panels: [] })),
    templating: { list: variables },
    annotations: { list: annotations },
  };
}

/**
 * The classic dashboard inside whichever form the file has: the dashboard itself, the API's
 * `{ dashboard, meta }`, the v1 resource (classic JSON in `spec`) or the v2 resource.
 */
function dashboardOf(document: Record<string, unknown>): Record<string, unknown> | null {
  if (typeof document.apiVersion === "string" && isRecord(document.spec)) {
    if (document.kind !== "Dashboard") return null;
    const spec = document.spec;
    return document.apiVersion.includes("/v2") || spec.elements !== undefined
      ? classicOfV2(spec)
      : spec;
  }
  const dashboard =
    isRecord(document.dashboard) && document.panels === undefined ? document.dashboard : document;
  if (dashboard.elements !== undefined && dashboard.layout !== undefined) {
    return classicOfV2(dashboard);
  }
  return dashboard;
}

/** The reference as the server keys it; null for Grafana's own pseudo sources. */
function sourceOf(
  raw: unknown,
  inputs: ReadonlyMap<string, string>,
): Omit<GrafanaSource, "uses"> | null {
  if (raw === undefined || raw === null) {
    return { key: "default", label: "", type: "", variable: false };
  }
  if (typeof raw === "string") {
    if (SPECIAL.has(raw)) return null;
    const inner = raw.replace(/^\$\{?/, "").replace(/\}$/, "");
    return {
      key: raw,
      label: raw.startsWith("$") ? (inputs.get(inner) ?? raw) : raw,
      type: "",
      variable: raw.startsWith("$") && !inputs.has(inner),
    };
  }
  if (!isRecord(raw)) {
    return null;
  }
  const uid = text(raw.uid);
  const type = text(raw.type);
  if (SPECIAL.has(uid) || SPECIAL_TYPES.has(type)) return null;
  if (uid === "") {
    return { key: "default", label: "", type, variable: false };
  }
  const inner = uid.replace(/^\$\{?/, "").replace(/\}$/, "");
  return {
    key: uid,
    label: uid.startsWith("$") ? (inputs.get(inner) ?? uid) : uid,
    type,
    variable: uid.startsWith("$") && !inputs.has(inner),
  };
}

/** Reads a Grafana dashboard file; a problem when it is not JSON or not a dashboard. */
export function readGrafana(source: string): GrafanaFile | GrafanaProblem {
  let document: unknown;
  try {
    document = JSON.parse(source);
  } catch {
    return "json";
  }
  if (!isRecord(document)) {
    return "notDashboard";
  }
  const dashboard = dashboardOf(document);
  if (dashboard === null || (dashboard.panels === undefined && dashboard.rows === undefined)) {
    return "notDashboard";
  }
  const inputs = new Map<string, string>();
  const constants: GrafanaConstant[] = [];
  for (const input of list(document.__inputs ?? dashboard.__inputs)) {
    const name = text(input.name);
    const label = text(input.label) || text(input.pluginName);
    if (name !== "" && label !== "" && input.type !== "constant") inputs.set(name, label);
    if (name !== "" && input.type === "constant") {
      constants.push({
        name,
        label: label || name,
        value: typeof input.value === "string" ? input.value : "",
      });
    }
  }
  // Library panels an export for another instance carries (`__elements`): their queries count.
  const library = new Map<string, Record<string, unknown>>();
  const elements = document.__elements ?? dashboard.__elements;
  for (const [key, element] of Object.entries(isRecord(elements) ? elements : {})) {
    if (isRecord(element) && isRecord(element.model) && (element.kind ?? 1) === 1) {
      library.set(text(element.uid) || key, element.model);
    }
  }
  const panels = panelsOf(dashboard).map((panel) => {
    const uid = isRecord(panel.libraryPanel) ? text(panel.libraryPanel.uid) : "";
    return library.get(uid) ?? panel;
  });
  const variables = list(isRecord(dashboard.templating) ? dashboard.templating.list : undefined);
  const annotations = list(
    isRecord(dashboard.annotations) ? dashboard.annotations.list : undefined,
  ).filter((annotation) => annotation.builtIn !== 1 && annotation.type !== "dashboard");
  // Data source variables stay variables in Kalzit: their panels follow the pick, so they need
  // no mapping of their own; the source they start with does.
  const sourceVariables = new Set(
    variables.filter((v) => text(v.type) === "datasource").map((v) => text(v.name)),
  );

  const sources = new Map<string, GrafanaSource>();
  const use = (raw: unknown) => {
    const reference = typeof raw === "string" ? raw : isRecord(raw) ? text(raw.uid) : "";
    const variable = variableName(reference);
    if (variable !== null && sourceVariables.has(variable)) return;
    const found = sourceOf(raw, inputs);
    if (found === null) return;
    const known = sources.get(found.key);
    if (known === undefined) {
      sources.set(found.key, { ...found, uses: 1 });
    } else {
      known.uses += 1;
      if (known.type === "") known.type = found.type;
    }
  };
  for (const panel of panels) {
    if (text(panel.type) === "text" || isRecord(panel.libraryPanel)) continue;
    const targets = list(panel.targets);
    const own = new Set<string>();
    for (const target of targets) {
      const raw = target.datasource ?? panel.datasource;
      const key = sourceOf(raw, inputs)?.key;
      // One use per panel and source, however many queries it has.
      if (key !== undefined && !own.has(key)) {
        own.add(key);
        use(raw);
      }
    }
    if (targets.length === 0 && panel.datasource !== undefined) {
      use(panel.datasource);
    }
  }
  for (const variable of variables) {
    const type = text(variable.type);
    if (type === "query" || type === "adhoc") use(variable.datasource);
    // The source a data source variable starts with: by its uid or name, of its plugin.
    if (type === "datasource") {
      const current = isRecord(variable.current) ? text(variable.current.value) : "";
      if (current !== "" && variableName(current) === null) {
        use({ uid: current, type: text(variable.query) });
      }
    }
  }
  for (const annotation of annotations) {
    use(annotation.datasource);
  }
  const version = dashboard.schemaVersion;
  return {
    document,
    title: text(dashboard.title),
    folderTitle: isRecord(document.meta) ? text(document.meta.folderTitle) : "",
    constants,
    schemaVersion: typeof version === "number" ? version : null,
    panels: panels.length,
    rows:
      list(dashboard.panels).filter((panel) => panel.type === "row").length +
      list(dashboard.rows).length,
    variables: variables.length,
    annotations: annotations.length,
    libraryPanels: panels.filter((panel) => isRecord(panel.libraryPanel)).length,
    sources: [...sources.values()],
  };
}

/** The file with another title, as the import form lets people name the dashboard. */
export function withTitle(document: unknown, title: string): unknown {
  if (!isRecord(document)) return document;
  if (typeof document.apiVersion === "string" && isRecord(document.spec)) {
    return { ...document, spec: { ...document.spec, title } };
  }
  if (isRecord(document.dashboard) && document.panels === undefined) {
    return { ...document, dashboard: { ...document.dashboard, title } };
  }
  return { ...document, title };
}

/**
 * The file with other values for its constants (`__inputs` of type `constant`), as people may
 * change them before the import, as Grafana asks for them on its import.
 */
export function withConstants(
  document: unknown,
  values: Readonly<Record<string, string>>,
): unknown {
  if (!isRecord(document)) return document;
  const fill = (inputs: unknown) =>
    Array.isArray(inputs)
      ? inputs.map((input) =>
          isRecord(input) && input.type === "constant" && typeof input.name === "string"
            ? { ...input, value: values[input.name.trim()] ?? input.value }
            : input,
        )
      : inputs;
  if (Array.isArray(document.__inputs)) {
    return { ...document, __inputs: fill(document.__inputs) };
  }
  if (isRecord(document.dashboard) && Array.isArray(document.dashboard.__inputs)) {
    return {
      ...document,
      dashboard: { ...document.dashboard, __inputs: fill(document.dashboard.__inputs) },
    };
  }
  return document;
}

/** Kalzit's data source kind for a Grafana plugin id; undefined for one the import does not know. */
export function kindOf(type: string): string | undefined {
  return KIND_OF[type];
}

/** Kalzit's data source kind for a Grafana plugin id. */
const KIND_OF: Record<string, string> = {
  prometheus: "prometheus",
  loki: "loki",
  postgres: "postgres",
  "grafana-postgresql-datasource": "postgres",
  mysql: "mysql",
  mssql: "mssql",
  "frser-sqlite-datasource": "sqlite",
  "grafana-clickhouse-datasource": "clickhouse",
  "vertamedia-clickhouse-datasource": "clickhouse",
  elasticsearch: "elasticsearch",
  // Kalzit's search source speaks to Elasticsearch and OpenSearch alike.
  "grafana-opensearch-datasource": "elasticsearch",
  opensearch: "elasticsearch",
  sqlite: "sqlite",
  clickhouse: "clickhouse",
  influxdb: "influxdb",
  tempo: "tempo",
  jaeger: "jaeger",
};

export type Suggestion = "orgDefault" | "sameName" | "sameKind" | "none";

/**
 * The Kalzit source proposed for one of the file: for Grafana's default source the
 * organization's default, else the one of the same name, else the only one of its kind. Nothing
 * is proposed when several of the kind exist; people pick then.
 */
export function suggestSource(
  source: GrafanaSource,
  available: readonly {
    id: string;
    kind: string;
    name: string;
    isDefault?: boolean;
    /** Whether the importer may query it; the default is proposed only then. */
    query?: boolean;
  }[],
): { id: string; why: Suggestion } {
  const orgDefault = available.find(
    (candidate) => candidate.isDefault === true && candidate.query === true,
  );
  if (source.key === "default" && orgDefault !== undefined) {
    return { id: orgDefault.id, why: "orgDefault" };
  }
  const fold = (value: string) => value.trim().toLowerCase();
  const kind = KIND_OF[source.type];
  const named = available.filter(
    (candidate) =>
      source.label !== "" &&
      fold(candidate.name) === fold(source.label) &&
      (kind === undefined || candidate.kind === kind),
  );
  if (named.length === 1 && named[0] !== undefined) {
    return { id: named[0].id, why: "sameName" };
  }
  const ofKind = kind === undefined ? [] : available.filter((c) => c.kind === kind);
  if (ofKind.length === 1 && ofKind[0] !== undefined) {
    return { id: ofKind[0].id, why: "sameKind" };
  }
  return { id: "", why: "none" };
}
