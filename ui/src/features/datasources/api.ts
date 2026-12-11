import { queryOptions } from "@tanstack/react-query";
import { ApiError, expectShape, isApiError, isRecord, request } from "../../api/client";
import type {
  CertificateOffer,
  DatasourceAccess,
  DistributionRequest,
  FieldDistribution,
  FieldSchema,
  Page,
  Permission,
  QueryRequest,
  QueryResponse,
  Shape,
} from "../../api/generated/shapes";
import { BUSY_RETRY } from "../../api/retry";
import { stringParams } from "./reasons";
import { parseCertificateOffer } from "./tlsTrust";

/*
 * Data sources and free queries as docs/api/datasources.md (stream C) specifies them. Every call
 * of the data areas to these routes lives here, so a contract change is one module to adjust.
 * Request bodies carry exactly the documented fields: unknown fields answer 422 validation.
 */

/** `/api/orgs/{orgId}/...` with every segment encoded. */
export function orgPath(orgId: string, ...segments: string[]): string {
  return ["/api/orgs", orgId, ...segments]
    .map((part, i) => (i === 0 ? part : encodeURIComponent(part)))
    .join("/");
}

type Method = Parameters<typeof request>[0];

/**
 * The one place the data areas send requests. A cancelled request rejects with the AbortError,
 * which TanStack Query treats as a cancellation, not as a failure.
 */
export function send(
  method: Method,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  return request(method, path, body, { signal });
}

export const SETTING_TYPES = ["string", "text", "number", "bool", "select"] as const;
export type SettingType = (typeof SETTING_TYPES)[number];

/** One field of a data source kind's settings form, described by the server. */
export interface SettingSpec {
  name: string;
  /** Catalog key of the label, `datasources.settings.<name>`. */
  labelKey: string;
  /** `string` one line, `text` several lines (a PEM certificate), `number` a whole number >= 0. */
  type: SettingType;
  required: boolean;
  /** Write-only: stored encrypted, never sent back; the API only says whether it is set. */
  secret: boolean;
  /**
   * Decides where the stored secrets are sent (host, port, TLS checks, URL). Changing it needs
   * every stored secret again in the same update.
   */
  target: boolean;
  options?: string[];
  /** What the server uses when the field is left out; the form starts with it. */
  default?: unknown;
  /** Shown only while `field` holds `value` (Jira's sign-in fields per deployment). */
  showWhen?: { field: string; value: string };
  /** A plugin field's label and help from its manifest, by language (`en`, maybe `de`). */
  labels?: Record<string, string>;
  help?: Record<string, string>;
}

/** What a plugin kind carries besides its form (docs/api/plugins.md, "Data sources of plugin kinds"). */
export interface PluginKindInfo {
  plugin: string;
  version: string;
  /** As the manifest names it: a neutral badge, not a verified identity. */
  publisher?: string;
}

export interface DatasourceKind {
  kind: string;
  name: string;
  shapes: Shape[];
  /** Catalog key of the advice on the form: a read-only, least-privilege login. */
  hintKey: string;
  settings: SettingSpec[];
  /** Set for a kind a plugin adds. */
  plugin?: PluginKindInfo;
}

/**
 * What the caller may do with one source, grants included (generated from the server):
 * `read` (see it), `query` (Explore, Test connection, schema), `write` (name, other settings,
 * limits, secrets, trash and restore), `permissions` (manage its grants), `changeTarget` (change
 * where it connects, with its secrets).
 */
export type { DatasourceAccess };

export interface DatasourceSummary {
  id: string;
  name: string;
  kind: string;
  createdAt: number;
  /** Set for items of the trash. */
  deletedAt?: number;
  /** Items of the trash: when they are deleted for good at the earliest. */
  purgeAt?: number;
  /** The organization's default data source: Explore and new panels start with it. */
  isDefault?: boolean;
  /** Always sent by the server; `sourceAccess` covers an answer without it. */
  access?: DatasourceAccess;
  /** The list's columns, on live sources the caller may read (docs/api/datasources.md). */
  details?: SourceDetails;
}

/** A team the source is shared with, with the level of its grant. */
export interface TeamShare {
  id: string;
  name: string;
  level: string;
}

/** One hour of queries: its start and the median duration of the queries that ran. */
export interface LatencyPoint {
  at: number;
  ms: number;
}

/** What the list shows of a source the caller may read; nothing here ran a connection test. */
export interface SourceDetails {
  /** Where it connects, without login or query; absent for kinds without a target. */
  address?: string;
  /** The certificate check is turned off: the connection is encrypted, the server not verified. */
  tlsSkipVerify?: boolean;
  lastTest?: LastTest;
  /** The hours of the last 24 with queries, oldest first. */
  latency: LatencyPoint[];
  /** The start of the last hour a query ran. */
  lastUsedAt?: number;
  /** Dashboards the caller may see that use the source. */
  usedIn: number;
  updatedAt: number;
  /** Who made the last change. */
  updatedBy?: string;
  /** Teams with a grant; absent when the caller may not read teams. */
  teams?: TeamShare[];
}

function parseLatency(value: unknown): LatencyPoint[] {
  return Array.isArray(value)
    ? value.flatMap((point): LatencyPoint[] =>
        isRecord(point) && typeof point.at === "number" && typeof point.ms === "number"
          ? [{ at: point.at, ms: point.ms }]
          : [],
      )
    : [];
}

function parseDetails(value: Record<string, unknown>): SourceDetails | undefined {
  if (typeof value.usedIn !== "number" || typeof value.updatedAt !== "number") {
    return undefined;
  }
  const teams = Array.isArray(value.teams)
    ? value.teams.flatMap((team): TeamShare[] =>
        isRecord(team) &&
        typeof team.id === "string" &&
        typeof team.name === "string" &&
        typeof team.level === "string"
          ? [{ id: team.id, name: team.name, level: team.level }]
          : [],
      )
    : undefined;
  return {
    ...(typeof value.address === "string" ? { address: value.address } : {}),
    ...(value.tlsSkipVerify === true ? { tlsSkipVerify: true } : {}),
    ...lastTestOf(value.lastTest),
    latency: parseLatency(value.latency),
    ...(typeof value.lastUsedAt === "number" ? { lastUsedAt: value.lastUsedAt } : {}),
    usedIn: value.usedIn,
    updatedAt: value.updatedAt,
    ...(typeof value.updatedBy === "string" ? { updatedBy: value.updatedBy } : {}),
    ...(teams === undefined ? {} : { teams }),
  };
}

export interface Datasource {
  id: string;
  name: string;
  kind: string;
  settings: Record<string, unknown>;
  /** Only the secret fields that have a value. */
  secrets: Record<string, { set: boolean }>;
  access?: DatasourceAccess;
  /** When it was last changed; a save or delete sends it back to refuse overwriting a newer one. */
  updatedAt?: number;
  /** When it was added. */
  createdAt?: number;
  /** The last connection test since the settings last changed, kept by the server for everyone. */
  lastTest?: LastTest;
  /** The organization's default data source. */
  isDefault?: boolean;
}

/** A stored connection test: whether it passed, its warnings and when it ran. */
export interface LastTest {
  ok: boolean;
  warnings: HealthWarning[];
  testedAt: number;
  /** How long it took; absent for tests kept by servers before 0.6.0. */
  latencyMs?: number;
  /** Since when the source fails its tests without a passing one in between. */
  failingSince?: number;
}

function parseLastTest(value: unknown): LastTest | undefined {
  if (!isRecord(value) || typeof value.ok !== "boolean" || typeof value.testedAt !== "number") {
    return undefined;
  }
  return {
    ok: value.ok,
    warnings: parseWarnings(value.warnings),
    testedAt: value.testedAt,
    ...(typeof value.latencyMs === "number" ? { latencyMs: value.latencyMs } : {}),
    ...(typeof value.failingSince === "number" ? { failingSince: value.failingSince } : {}),
  };
}

/**
 * The caller's rights on one source: the server's `access`, which it always sends. Kept as the
 * one place with a fallback for robustness: an answer without `access` (a proxy cache, a
 * mismatched server) uses the organization permissions instead of hiding every action.
 */
export function sourceAccess(
  access: DatasourceAccess | undefined,
  permissions: { has: (permission: Permission) => boolean },
): DatasourceAccess {
  return (
    access ?? {
      read: permissions.has("datasources:read"),
      query: permissions.has("datasources:query"),
      write: permissions.has("datasources:write"),
      permissions: permissions.has("datasources:permissions"),
      // The org-wide write includes moving the target; a grant needs `admin` for it.
      changeTarget: permissions.has("datasources:write"),
    }
  );
}

function parseAccess(value: unknown): DatasourceAccess | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const flag = (name: string) => value[name] === true;
  return {
    read: flag("read"),
    query: flag("query"),
    write: flag("write"),
    permissions: flag("permissions"),
    changeTarget: flag("changeTarget"),
  };
}

/** The answer of "Test connection" (docs/api/datasources.md, Test connection). */
export interface Health {
  ok: boolean;
  /** What happened, as a reason the UI translates (`health.connected`, `source.error`, ...). */
  reason?: string;
  params?: Record<string, string>;
  /** The English text of the reason. */
  message: string;
  latencyMs: number;
  /** Only when the test failed: datasource_error, datasource_target_blocked or query_timeout. */
  code?: string;
  /** What works but needs attention (TigerGraph: REST++ without authentication); the test passed. */
  warnings?: HealthWarning[];
  /** Only when the test failed because of the server's certificate: that certificate to trust. */
  certificate?: CertificateOffer;
}

/** One warning of a connection test: a reason the UI translates, with the English text. */
export interface HealthWarning {
  reason: string;
  params?: Record<string, string>;
  message: string;
}

export interface SqlSchema {
  kind: "tables";
  tables: { schema?: string; name: string; columns: { name: string; type: string }[] }[];
}

export interface PromSchema {
  kind: "metrics";
  metrics: string[];
  labels: string[];
}

/**
 * MongoDB's schema answer (docs/api/datasources.md, "Schema"): the database's collections by name,
 * up to 1,000; the first 100 with their indexes and the field paths of a sample of up to 100
 * documents in the result envelope's `FieldSchema` form (`sampled` is 0 where no sample ran).
 */
export interface CollectionsSchema {
  kind: "collections";
  database: string;
  collections: CollectionInfo[];
}

export interface CollectionInfo {
  name: string;
  type: "collection" | "view" | "timeseries";
  indexes: { name: string; keys: { field: string; kind: unknown }[]; unique: boolean }[];
  fields: FieldSchema[];
  sampled: number;
}

/**
 * Graph sources (Neo4j, Memgraph, TigerGraph): labels, edge types and the property keys of the
 * whole source; TigerGraph also its installed and approved queries.
 */
export interface GraphSourceSchema {
  kind: "graph";
  labels: string[];
  edgeTypes: string[];
  propertyKeys: string[];
  queries: string[];
  /** TigerGraph: the declared parameters of installed queries whose info is readable, by name. */
  queryParams: Record<string, QueryParam[]>;
}

/** One declared parameter of an installed query, its type as GSQL writes it (`SET<INT>`). */
export interface QueryParam {
  name: string;
  type: string;
}

function parseQueryParams(value: unknown): Record<string, QueryParam[]> {
  if (!isRecord(value)) return {};
  const out: Record<string, QueryParam[]> = {};
  for (const [name, list] of Object.entries(value)) {
    if (!Array.isArray(list)) continue;
    out[name] = list.flatMap((p) =>
      isRecord(p) && typeof p.name === "string" && typeof p.type === "string"
        ? [{ name: p.name, type: p.type }]
        : [],
    );
  }
  return out;
}

function parseWarnings(value: unknown): HealthWarning[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((w) => {
    if (!isRecord(w) || typeof w.reason !== "string") return [];
    const warning: HealthWarning = {
      reason: w.reason,
      message: typeof w.message === "string" ? w.message : "",
    };
    const params = stringParams(w.params);
    if (params !== undefined) warning.params = params;
    return [warning];
  });
}

/**
 * Elasticsearch and OpenSearch: the indices matching the source's `index` (all when it is empty),
 * without hidden ones, each with its mapped fields as dotted paths and their mapping types.
 */
export interface IndicesSchema {
  kind: "indices";
  indices: { name: string; columns: { name: string; type: string }[] }[];
}

/** JSON and NDJSON files and HTTP JSON: the sampled document schema of the first documents. */
export interface FieldsSchema {
  kind: "fields";
  fields: FieldSchema[];
}

/**
 * Redis: up to 1,000 keys found with SCAN, each with its type (`string`, `hash`, `ReJSON-RL`,
 * `TSDB-TYPE`); `complete` when the scan reached the end of the database.
 */
export interface KeysSchema {
  kind: "keys";
  keys: { name: string; type: string }[];
  complete: boolean;
}

/** Loki: the stream labels with some of their values, for label matchers. */
export interface LabelsSchema {
  kind: "labels";
  labels: string[];
  values: Record<string, string[]>;
}

/** Jira: its fields (id, name as Jira names it, type) and the boards the account sees. */
export interface JiraSchema {
  kind: "jira";
  fields: { id: string; name: string; type: string; items?: string; custom: boolean }[];
  boards: { id: number; name: string; type: string }[];
  projects: { key: string; name: string }[];
}

export type SourceSchema =
  | JiraSchema
  | SqlSchema
  | PromSchema
  | LabelsSchema
  | CollectionsSchema
  | GraphSourceSchema
  | IndicesSchema
  | FieldsSchema
  | KeysSchema;

export interface DatasourceInput {
  name: string;
  kind: string;
  settings: Record<string, unknown>;
  secrets: Record<string, string>;
}

/**
 * Every field optional; `settings` replaces all settings. Per secret: a key left out keeps the
 * stored value, null removes it, a string sets it.
 */
export interface DatasourcePatch {
  name?: string;
  settings?: Record<string, unknown>;
  secrets?: Record<string, string | null>;
  /** The `updatedAt` the form was loaded from; a newer stored source answers `version_conflict`. */
  expectedUpdatedAt?: number;
}

function invalid(what: string): never {
  throw new ApiError("invalid_response", 200, `unexpected ${what} response`);
}

function parseSetting(value: unknown): SettingSpec | null {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    typeof value.type !== "string" ||
    !(SETTING_TYPES as readonly string[]).includes(value.type)
  ) {
    return null;
  }
  const spec: SettingSpec = {
    name: value.name,
    labelKey: typeof value.labelKey === "string" ? value.labelKey : value.name,
    type: value.type as SettingType,
    required: value.required === true,
    secret: value.secret === true,
    target: value.target === true,
  };
  if (Array.isArray(value.options)) {
    spec.options = value.options.filter((option): option is string => typeof option === "string");
  }
  if (value.default !== undefined) {
    spec.default = value.default;
  }
  if (
    isRecord(value.showWhen) &&
    typeof value.showWhen.field === "string" &&
    typeof value.showWhen.value === "string"
  ) {
    spec.showWhen = { field: value.showWhen.field, value: value.showWhen.value };
  }
  return spec;
}

/** Texts by language, as a manifest gives them (`{ en, de }`). */
function languageTexts(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const texts = Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  return Object.keys(texts).length === 0 ? undefined : texts;
}

function parseKind(item: unknown): DatasourceKind | null {
  if (!isRecord(item) || typeof item.kind !== "string" || !Array.isArray(item.settings)) {
    return null;
  }
  const plugin = isRecord(item.plugin) ? item.plugin : undefined;
  const settings = item.settings.map(parseSetting).filter((spec) => spec !== null);
  if (plugin !== undefined) {
    const labels = isRecord(plugin.labels) ? plugin.labels : {};
    const help = isRecord(plugin.help) ? plugin.help : {};
    for (const spec of settings) {
      const label = languageTexts(labels[spec.name]);
      const text = languageTexts(help[spec.name]);
      if (label !== undefined) spec.labels = label;
      if (text !== undefined) spec.help = text;
    }
  }
  const kind: DatasourceKind = {
    kind: item.kind,
    name: typeof item.name === "string" ? item.name : item.kind,
    shapes: Array.isArray(item.shapes) ? (item.shapes as Shape[]) : ["frame"],
    hintKey: typeof item.hintKey === "string" ? item.hintKey : "",
    settings,
  };
  if (plugin !== undefined) {
    kind.plugin = {
      plugin: typeof plugin.plugin === "string" ? plugin.plugin : item.kind,
      version: typeof plugin.version === "string" ? plugin.version : "",
      ...(typeof plugin.publisher === "string" ? { publisher: plugin.publisher } : {}),
    };
  }
  return kind;
}

function parsePage<T>(value: unknown, item: (v: unknown) => T | null, what: string): Page<T> {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return invalid(what);
  }
  return {
    items: value.items.map(item).filter((v): v is T => v !== null),
    nextCursor: typeof value.nextCursor === "string" ? value.nextCursor : null,
  };
}

function parseSummary(value: unknown): DatasourceSummary | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.kind !== "string"
  ) {
    return null;
  }
  const summary: DatasourceSummary = {
    id: value.id,
    name: value.name,
    kind: value.kind,
    createdAt: typeof value.createdAt === "number" ? value.createdAt : 0,
  };
  if (typeof value.deletedAt === "number") {
    summary.deletedAt = value.deletedAt;
  }
  if (typeof value.purgeAt === "number") {
    summary.purgeAt = value.purgeAt;
  }
  if (value.isDefault === true) {
    summary.isDefault = true;
  }
  const access = parseAccess(value.access);
  if (access !== undefined) {
    summary.access = access;
  }
  const details = parseDetails(value);
  if (details !== undefined) {
    summary.details = details;
  }
  return summary;
}

function parseDatasource(value: unknown): Datasource {
  const summary = parseSummary(value);
  if (summary === null || !isRecord(value) || !isRecord(value.settings)) {
    return invalid("data source");
  }
  const secrets: Datasource["secrets"] = {};
  if (isRecord(value.secrets)) {
    for (const [field, state] of Object.entries(value.secrets)) {
      secrets[field] = { set: isRecord(state) && state.set === true };
    }
  }
  return {
    id: summary.id,
    name: summary.name,
    kind: summary.kind,
    settings: value.settings,
    secrets,
    ...(summary.access === undefined ? {} : { access: summary.access }),
    ...(typeof value.updatedAt === "number" ? { updatedAt: value.updatedAt } : {}),
    createdAt: summary.createdAt,
    ...lastTestOf(value.lastTest),
    ...(summary.isDefault === true ? { isDefault: true } : {}),
  };
}

function lastTestOf(value: unknown): { lastTest?: LastTest } {
  const lastTest = parseLastTest(value);
  return lastTest === undefined ? {} : { lastTest };
}

/** A source as the start page sees it (docs/api/datasources.md, "Status of the sources"). */
export interface SourceStatusItem {
  id: string;
  name: string;
  kind: string;
  /** The last stored connection test; absent when none ran since the settings last changed. */
  lastTest?: LastTest;
  /** Whether nothing uses it; only sent for sources the caller may change. */
  unused?: boolean;
}

/** The stored status of the sources the caller may read or query, newest first; runs no test. */
export async function fetchSourceStatus(
  orgId: string,
  signal?: AbortSignal,
): Promise<SourceStatusItem[]> {
  const value = await send("GET", orgPath(orgId, "datasources", "status"), undefined, signal);
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return invalid("data source status");
  }
  return value.items.flatMap((item): SourceStatusItem[] => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.kind !== "string"
    ) {
      return [];
    }
    return [
      {
        id: item.id,
        name: item.name,
        kind: item.kind,
        ...lastTestOf(item.lastTest),
        ...(typeof item.unused === "boolean" ? { unused: item.unused } : {}),
      },
    ];
  });
}

/** The stored data source of a `version_conflict` answer, or null when it is not one. */
export function conflictingDatasource(error: unknown): Datasource | null {
  if (!isApiError(error, "version_conflict")) {
    return null;
  }
  try {
    return parseDatasource(error.current);
  } catch {
    return null;
  }
}

function isHealth(value: unknown): value is Health {
  return isRecord(value) && typeof value.ok === "boolean";
}

function isQueryResponse(value: unknown): value is QueryResponse {
  return isRecord(value) && isRecord(value.results);
}

export async function fetchKinds(orgId: string, signal?: AbortSignal): Promise<DatasourceKind[]> {
  const page = parsePage(
    await send("GET", orgPath(orgId, "datasource-kinds"), undefined, signal),
    parseKind,
    "data source kinds",
  );
  return page.items;
}

/** One page of the list, or of the trash. */
export async function fetchDatasourcePage(
  orgId: string,
  options: { cursor?: string | undefined; trash?: boolean } = {},
  signal?: AbortSignal,
): Promise<Page<DatasourceSummary>> {
  const params = new URLSearchParams();
  if (options.trash === true) params.set("trash", "true");
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  const query = params.toString();
  const path = orgPath(orgId, "datasources") + (query === "" ? "" : `?${query}`);
  return parsePage(await send("GET", path, undefined, signal), parseSummary, "data source list");
}

/** Pages after this are not read for pickers; no organization keeps that many sources. */
const PICKER_PAGES = 20;

/** Every data source, for pickers in Explore and the panel editor. */
export async function fetchAllDatasources(
  orgId: string,
  signal?: AbortSignal,
): Promise<DatasourceSummary[]> {
  const all: DatasourceSummary[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < PICKER_PAGES; page++) {
    const next = await fetchDatasourcePage(orgId, { cursor }, signal);
    all.push(...next.items);
    if (next.nextCursor === null) {
      break;
    }
    cursor = next.nextCursor;
  }
  return all;
}

export async function fetchDatasource(
  orgId: string,
  id: string,
  signal?: AbortSignal,
): Promise<Datasource> {
  return parseDatasource(await send("GET", orgPath(orgId, "datasources", id), undefined, signal));
}

export async function createDatasource(orgId: string, input: DatasourceInput): Promise<Datasource> {
  return parseDatasource(await send("POST", orgPath(orgId, "datasources"), input));
}

/**
 * Adds the sample database that ships with Kalzit (docs/api/datasources.md, "Sample data"). A
 * second call answers the source the first one made.
 */
export async function addSampleDatasource(orgId: string, name: string): Promise<Datasource> {
  return parseDatasource(await send("POST", orgPath(orgId, "datasources", "sample"), { name }));
}

export async function updateDatasource(
  orgId: string,
  id: string,
  patch: DatasourcePatch,
): Promise<Datasource> {
  return parseDatasource(await send("PATCH", orgPath(orgId, "datasources", id), patch));
}

/** Moves a source to the trash; with `expectedUpdatedAt`, only while nobody changed it since. */
export async function deleteDatasource(
  orgId: string,
  id: string,
  expectedUpdatedAt?: number,
): Promise<void> {
  const path = orgPath(orgId, "datasources", id);
  await send(
    "DELETE",
    expectedUpdatedAt === undefined ? path : `${path}?expectedUpdatedAt=${expectedUpdatedAt}`,
  );
}

export async function restoreDatasource(orgId: string, id: string): Promise<void> {
  await send("POST", orgPath(orgId, "datasources", id, "restore"));
}

/** Moves several sources to the trash, or brings them back: all of them or none. */
export async function bulkDatasources(
  orgId: string,
  action: "delete" | "restore",
  ids: readonly string[],
): Promise<void> {
  await send("POST", orgPath(orgId, "datasources", "bulk"), { action, ids });
}

/** A dashboard that uses a source. */
export interface UsedBy {
  id: string;
  title: string;
  updatedAt: number;
}

/** Where a source is used and how much (docs/api/datasources.md, "Usage of a source"). */
export interface SourceUsage {
  dashboards: UsedBy[];
  queries: number;
  errors: number;
  latency: LatencyPoint[];
}

export async function fetchSourceUsage(
  orgId: string,
  id: string,
  signal?: AbortSignal,
): Promise<SourceUsage> {
  const value = await send("GET", orgPath(orgId, "datasources", id, "usage"), undefined, signal);
  if (!isRecord(value) || !Array.isArray(value.dashboards)) {
    return invalid("data source usage");
  }
  return {
    dashboards: value.dashboards.flatMap((item): UsedBy[] =>
      isRecord(item) &&
      typeof item.id === "string" &&
      typeof item.title === "string" &&
      typeof item.updatedAt === "number"
        ? [{ id: item.id, title: item.title, updatedAt: item.updatedAt }]
        : [],
    ),
    queries: typeof value.queries === "number" ? value.queries : 0,
    errors: typeof value.errors === "number" ? value.errors : 0,
    latency: parseLatency(value.latency),
  };
}

/** One entry of a source's history: what happened, who did it, when. */
export interface HistoryEntry {
  id: string;
  action: string;
  actorName?: string;
  at: number;
}

export async function fetchSourceHistory(
  orgId: string,
  id: string,
  signal?: AbortSignal,
): Promise<HistoryEntry[]> {
  const value = await send("GET", orgPath(orgId, "datasources", id, "history"), undefined, signal);
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return invalid("data source history");
  }
  return value.items.flatMap((item): HistoryEntry[] =>
    isRecord(item) &&
    typeof item.id === "string" &&
    typeof item.action === "string" &&
    typeof item.at === "number"
      ? [
          {
            id: item.id,
            action: item.action,
            at: item.at,
            ...(typeof item.actorName === "string" ? { actorName: item.actorName } : {}),
          },
        ]
      : [],
  );
}

/** The answer of a connection test, with only what it documents. */
function parseHealth(value: unknown): Health {
  const health = expectShape(value, isHealth, "connection test");
  const result: Health = {
    ok: health.ok,
    message: typeof health.message === "string" ? health.message : "",
    latencyMs: typeof health.latencyMs === "number" ? health.latencyMs : 0,
  };
  if (!health.ok && typeof health.code === "string") {
    result.code = health.code;
  }
  if (typeof health.reason === "string" && health.reason !== "") {
    result.reason = health.reason;
  }
  const params = stringParams(health.params);
  if (params !== undefined) {
    result.params = params;
  }
  const warnings = parseWarnings(health.warnings);
  if (warnings.length > 0) {
    result.warnings = warnings;
  }
  const certificate = health.ok ? undefined : parseCertificateOffer(health.certificate);
  if (certificate !== undefined) {
    result.certificate = certificate;
  }
  return result;
}

/**
 * Makes the source the organization's default data source (the previous one stops being it), or
 * stops it being the default (docs/api/datasources.md, "Default data source").
 */
export async function setDefaultDatasource(
  orgId: string,
  id: string,
  isDefault: boolean,
): Promise<Datasource> {
  return parseDatasource(
    await send("PUT", orgPath(orgId, "datasources", id, "default"), { default: isDefault }),
  );
}

/** The source new work starts with when none is chosen: the default, else the first. */
export function preferredSource<T extends { isDefault?: boolean }>(
  sources: readonly T[],
): T | undefined {
  return sources.find((source) => source.isDefault === true) ?? sources[0];
}

export async function checkHealth(orgId: string, id: string): Promise<Health> {
  return parseHealth(await send("POST", orgPath(orgId, "datasources", id, "health")));
}

/** What a form holds, tested before anything is saved. */
export interface DatasourceTestInput {
  kind: string;
  /** The stored source an edit form tests: unchanged secrets come from it. */
  datasourceId?: string;
  /** Left out to test the stored settings of `datasourceId`. */
  settings?: Record<string, unknown> | undefined;
  /** As in a patch: a key left out keeps the stored secret, null removes it, a string sets it. */
  secrets: Record<string, string | null>;
}

/** "Test connection" for unsaved settings: nothing is stored. */
export async function testDatasource(orgId: string, input: DatasourceTestInput): Promise<Health> {
  return parseHealth(await send("POST", orgPath(orgId, "datasources", "test"), input));
}

/** Deletes a source in the trash for good. */
export async function purgeDatasource(orgId: string, id: string): Promise<void> {
  await send("DELETE", orgPath(orgId, "datasources", id, "purge"));
}

export async function fetchSchema(
  orgId: string,
  id: string,
  signal?: AbortSignal,
): Promise<SourceSchema> {
  const value = await send("GET", orgPath(orgId, "datasources", id, "schema"), undefined, signal);
  const strings = (list: unknown) =>
    Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  if (isRecord(value) && value.kind === "metrics") {
    return { kind: "metrics", metrics: strings(value.metrics), labels: strings(value.labels) };
  }
  // Loki's stream labels, Tempo's tags and Jaeger's services, each with some of their values.
  if (isRecord(value) && value.kind === "labels") {
    return {
      kind: "labels",
      labels: strings(value.labels),
      values: Object.fromEntries(
        Object.entries(isRecord(value.values) ? value.values : {}).map(([name, list]) => [
          name,
          strings(list),
        ]),
      ),
    };
  }
  if (isRecord(value) && value.kind === "collections" && Array.isArray(value.collections)) {
    return {
      kind: "collections",
      database: typeof value.database === "string" ? value.database : "",
      collections: value.collections.flatMap(parseCollection),
    };
  }
  if (isRecord(value) && value.kind === "graph") {
    return {
      kind: "graph",
      labels: strings(value.labels),
      edgeTypes: strings(value.edgeTypes),
      propertyKeys: strings(value.propertyKeys),
      queries: strings(value.queries),
      queryParams: parseQueryParams(value.queryParams),
    };
  }
  if (isRecord(value) && value.kind === "tables" && Array.isArray(value.tables)) {
    return { kind: "tables", tables: value.tables as SqlSchema["tables"] };
  }
  if (isRecord(value) && value.kind === "indices" && Array.isArray(value.indices)) {
    return { kind: "indices", indices: value.indices.flatMap(parseIndex) };
  }
  if (isRecord(value) && value.kind === "fields" && Array.isArray(value.fields)) {
    return { kind: "fields", fields: value.fields.flatMap(parseFieldSchema) };
  }
  if (isRecord(value) && value.kind === "jira") {
    return parseJiraSchema(value);
  }
  if (isRecord(value) && value.kind === "keys" && Array.isArray(value.keys)) {
    return {
      kind: "keys",
      keys: value.keys.flatMap((key) =>
        isRecord(key) && typeof key.name === "string"
          ? [{ name: key.name, type: typeof key.type === "string" ? key.type : "" }]
          : [],
      ),
      complete: value.complete === true,
    };
  }
  return invalid("schema");
}

/** One index of the schema answer, its columns with their names and mapping types checked. */
function parseIndex(item: unknown): IndicesSchema["indices"] {
  if (!isRecord(item) || typeof item.name !== "string") {
    return [];
  }
  const columns = Array.isArray(item.columns)
    ? item.columns.flatMap((column) =>
        isRecord(column) && typeof column.name === "string"
          ? [{ name: column.name, type: typeof column.type === "string" ? column.type : "" }]
          : [],
      )
    : [];
  return [{ name: item.name, columns }];
}

const COLLECTION_TYPES = ["collection", "view", "timeseries"] as const;

function parseFieldSchema(value: unknown): FieldSchema[] {
  if (!isRecord(value) || typeof value.path !== "string" || typeof value.coverage !== "number") {
    return [];
  }
  const types = Array.isArray(value.types)
    ? value.types.flatMap((type) =>
        isRecord(type) && typeof type.name === "string" && typeof type.share === "number"
          ? [{ name: type.name, share: type.share }]
          : [],
      )
    : [];
  return [{ path: value.path, coverage: value.coverage, types }];
}

/** One collection of the schema answer, every documented field read with its type checked. */
function parseCollection(item: unknown): CollectionInfo[] {
  if (!isRecord(item) || typeof item.name !== "string") {
    return [];
  }
  const type = (COLLECTION_TYPES as readonly unknown[]).includes(item.type)
    ? (item.type as CollectionInfo["type"])
    : "collection";
  const indexes = Array.isArray(item.indexes)
    ? item.indexes.flatMap((index) =>
        isRecord(index) && typeof index.name === "string" && Array.isArray(index.keys)
          ? [
              {
                name: index.name,
                keys: index.keys.flatMap((key) =>
                  isRecord(key) && typeof key.field === "string"
                    ? [{ field: key.field, kind: key.kind }]
                    : [],
                ),
                unique: index.unique === true,
              },
            ]
          : [],
      )
    : [];
  return [
    {
      name: item.name,
      type,
      indexes,
      fields: Array.isArray(item.fields) ? item.fields.flatMap(parseFieldSchema) : [],
      sampled: typeof item.sampled === "number" ? item.sampled : 0,
    },
  ];
}

/** `POST /query`: free queries for members with `datasources:query`. */
export async function runQuery(
  orgId: string,
  body: QueryRequest,
  signal?: AbortSignal,
): Promise<QueryResponse> {
  return expectShape(
    await send("POST", orgPath(orgId, "query"), body, signal),
    isQueryResponse,
    "query",
  );
}

/** A field distribution as the server answers it; enough to draw it. */
export function isFieldDistribution(value: unknown): value is FieldDistribution {
  return (
    isRecord(value) &&
    ["total", "documents", "missing", "values", "nulls", "distinct"].every(
      (key) => typeof value[key] === "number",
    ) &&
    Array.isArray(value.top) &&
    value.top.every((entry) => isRecord(entry) && typeof entry.count === "number") &&
    Array.isArray(value.bins) &&
    value.bins.every(
      (bin) =>
        isRecord(bin) &&
        typeof bin.from === "number" &&
        typeof bin.to === "number" &&
        typeof bin.count === "number",
    )
  );
}

/**
 * `POST /query/distribution`: how a field's values are spread over the whole result of a free
 * query, computed in the database. Aborting the signal cancels the request.
 */
export async function fetchDistribution(
  orgId: string,
  body: DistributionRequest,
  signal?: AbortSignal,
): Promise<FieldDistribution> {
  return expectShape(
    await send("POST", orgPath(orgId, "query", "distribution"), body, signal),
    isFieldDistribution,
    "field distribution",
  );
}

/** The kinds of an organization; plugin pages invalidate them when a plugin kind comes or goes. */
export const KINDS_KEY = "datasource-kinds";

export function kindsQuery(orgId: string) {
  return queryOptions({
    queryKey: [KINDS_KEY, orgId],
    queryFn: ({ signal }) => fetchKinds(orgId, signal),
    // Built-in kinds change only with an update; plugin kinds when an administrator turns a
    // plugin on or off, blocks it or removes it, which invalidates this list in their browser.
    staleTime: 10 * 60_000,
  });
}

export const DATASOURCES_KEY = "datasources";

/** All data sources, for pickers. */
/** Pickers and the nav read the list often; changes here invalidate it (DATASOURCES_KEY). */
const LIST_STALE_MS = 60_000;

export function datasourcesQuery(orgId: string) {
  return queryOptions({
    queryKey: [DATASOURCES_KEY, orgId, "all"],
    queryFn: ({ signal }) => fetchAllDatasources(orgId, signal),
    staleTime: LIST_STALE_MS,
  });
}

export function datasourceQuery(orgId: string, id: string) {
  return queryOptions({
    queryKey: [DATASOURCES_KEY, orgId, "one", id],
    queryFn: ({ signal }) => fetchDatasource(orgId, id, signal),
  });
}

/** Under the area's key, so a change to a source refreshes it. */
export function sourceStatusQuery(orgId: string) {
  return queryOptions({
    queryKey: [DATASOURCES_KEY, orgId, "status"],
    queryFn: ({ signal }) => fetchSourceStatus(orgId, signal),
    staleTime: LIST_STALE_MS,
  });
}

/** The side panel's "Usage" tab. */
export function sourceUsageQuery(orgId: string, id: string) {
  return queryOptions({
    queryKey: [DATASOURCES_KEY, orgId, "usage", id],
    queryFn: ({ signal }) => fetchSourceUsage(orgId, id, signal),
  });
}

/** The side panel's "History" tab. */
export function sourceHistoryQuery(orgId: string, id: string) {
  return queryOptions({
    queryKey: [DATASOURCES_KEY, orgId, "history", id],
    queryFn: ({ signal }) => fetchSourceHistory(orgId, id, signal),
  });
}

export function schemaQuery(orgId: string, id: string) {
  return queryOptions({
    queryKey: [DATASOURCES_KEY, orgId, "schema", id],
    queryFn: ({ signal }) => fetchSchema(orgId, id, signal),
    staleTime: 5 * 60_000,
    ...BUSY_RETRY,
  });
}

/** Jira's schema: fields and boards, each kept only when its id and name are there. */
export function parseJiraSchema(value: Record<string, unknown>): JiraSchema {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []);
  return {
    kind: "jira",
    fields: list(value.fields).flatMap((f) =>
      typeof f.id === "string" && typeof f.name === "string"
        ? [
            {
              id: f.id,
              name: f.name,
              type: typeof f.type === "string" ? f.type : "",
              ...(typeof f.items === "string" ? { items: f.items } : {}),
              custom: f.custom === true,
            },
          ]
        : [],
    ),
    boards: list(value.boards).flatMap((b) =>
      typeof b.id === "number" && typeof b.name === "string"
        ? [{ id: b.id, name: b.name, type: typeof b.type === "string" ? b.type : "" }]
        : [],
    ),
    projects: list(value.projects).flatMap((p) =>
      typeof p.key === "string"
        ? [{ key: p.key, name: typeof p.name === "string" ? p.name : p.key }]
        : [],
    ),
  };
}
