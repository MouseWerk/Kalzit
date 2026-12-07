import { isRecord } from "../../api/client";
import type { GraphSet, Node, Notice } from "../../api/generated/shapes";

/*
 * Everything the graph panels assume about the `graph` shape and the graph sources beyond the
 * generated `GraphSet` type, in one place. The server side (Neo4j, Memgraph, TigerGraph) is built
 * in parallel; when its contract settles, this is the module to adjust.
 *
 * The contract (docs/api/datasources.md, "Graph results", on m3/graph-sources):
 * - Node and edge ids are unique strings within one result and stable across queries of the same
 *   source, so an expanded neighbourhood merges into the graph by id. Neo4j and Memgraph send the
 *   element id (Bolt 4.4: the internal number as text); TigerGraph `Type:id`, split at the first
 *   colon, and edges `Type:<from>-><to>`.
 * - Property values arrive as JSON; values JSON has no type for come as
 *   `{"$type": "int64" | "date" | "dateTime" | "localDateTime" | ..., "value": string}`.
 *   Numbers that are times are read as Unix milliseconds (seconds when below 10^11).
 * - Query forms: Cypher `{"cypher": "..."}`; TigerGraph `{"gsql": "..."}` or
 *   `{"installed": "name", "params"?: {...}}`. Dashboard variables reach the source as parameters
 *   (`$name`), never as text.
 * - The schema route answers `{"kind": "graph", "labels", "edgeTypes", "propertyKeys", "queries"?}`
 *   with property keys as one list for the whole source.
 * - `truncated.reason` and `notices` say which limit cut a graph (`graph.node_limit`, ...). They
 *   are part of the generated `GraphSet`; `graphExtras` still checks each notice, so one odd entry
 *   cannot break the panel.
 */

/** What the source said about a graph beyond the generated type: notices and the cut's reason. */
export interface GraphExtras {
  notices: Notice[];
  /** The notice code of the limit that cut the result (`graph.node_limit`), if it says. */
  truncatedReason: string | null;
}

function readNotice(value: unknown): Notice | null {
  if (!isRecord(value) || typeof value.code !== "string" || value.code === "") {
    return null;
  }
  const params = isRecord(value.params)
    ? Object.fromEntries(
        Object.entries(value.params).flatMap(([k, v]) =>
          typeof v === "string" || typeof v === "number" ? [[k, String(v)]] : [],
        ),
      )
    : undefined;
  return {
    severity: value.severity === "info" ? "info" : "warning",
    code: value.code,
    ...(params === undefined ? {} : { params }),
    text: typeof value.text === "string" ? value.text : "",
  };
}

/** Notices and the cut's reason, whatever the answer carries; nothing when it has none. */
export function graphExtras(set: GraphSet): GraphExtras {
  const raw = set as unknown as Record<string, unknown>;
  const notices = Array.isArray(raw.notices)
    ? raw.notices.flatMap((n) => {
        const notice = readNotice(n);
        return notice === null ? [] : [notice];
      })
    : [];
  const truncated = raw.truncated;
  const reason =
    isRecord(truncated) && typeof truncated.reason === "string" ? truncated.reason : "";
  return { notices, truncatedReason: reason === "" ? null : reason };
}

/** Property keys tried, in order, for a node's caption when the panel names none. */
const CAPTION_KEYS = ["name", "title", "label", "displayName", "caption", "id", "key"];

/** A property value as short text for captions, tables and variables. */
export function propertyText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (isRecord(value) && typeof value.$type === "string" && "value" in value) {
    return String(value.value);
  }
  return JSON.stringify(value);
}

/**
 * The text a node is shown with: the named property, else the first of the usual name
 * properties, else its first label and id.
 */
export function nodeCaption(node: Node, property: string): string {
  const fallback = typedId(node);
  if (property !== "") {
    const text = propertyText(node.properties[property]);
    if (text !== "") {
      return text;
    }
  }
  for (const key of CAPTION_KEYS) {
    const text = propertyText(node.properties[key]);
    if (text !== "") {
      return text;
    }
  }
  return fallback;
}

/**
 * A node's id as people read it: TigerGraph ids are `Type:id`, where the type is already the
 * node's label, so the part after the first colon is enough.
 */
export function typedId(node: Node): string {
  const colon = node.id.indexOf(":");
  if (colon > 0 && node.labels.includes(node.id.slice(0, colon))) {
    return node.id.slice(colon + 1);
  }
  return node.id;
}

/** Above this a number is milliseconds, below it seconds (10^11 s is the year 5138). */
const MS_THRESHOLD = 1e11;

/** Typed values that are points in time (`localDateTime` is read as UTC). */
const TEMPORAL_TYPES = new Set(["date", "dateTime", "localDateTime"]);

/** A temporal property as Unix milliseconds, or null when it is not one. */
export function readTime(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return null;
    }
    return Math.abs(value) > MS_THRESHOLD ? value : value * 1000;
  }
  if (typeof value === "string") {
    // Only date-like text: a bare number in a string is an id more often than a time.
    if (!/^\d{4}-\d{2}-\d{2}/.test(value)) {
      return null;
    }
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (
    isRecord(value) &&
    typeof value.$type === "string" &&
    TEMPORAL_TYPES.has(value.$type) &&
    typeof value.value === "string"
  ) {
    return readTime(value.value);
  }
  return null;
}

/** A property as a number for sizes and widths: numbers, int64 text and typed numbers. */
export function readNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) {
    return Number(value);
  }
  if (isRecord(value) && (value.$type === "int64" || value.$type === "decimal")) {
    return readNumber(value.value);
  }
  return null;
}

/** A graph result as the server should send it, with defaults where a field is missing. */
export function normalizeGraph(value: GraphSet): GraphSet {
  return {
    nodes: Array.isArray(value.nodes) ? value.nodes : [],
    edges: Array.isArray(value.edges) ? value.edges : [],
    ...(Array.isArray(value.paths) ? { paths: value.paths } : {}),
    schema: {
      labels: value.schema?.labels ?? [],
      edgeTypes: value.schema?.edgeTypes ?? [],
      propertyKeys: value.schema?.propertyKeys ?? {},
    },
    ...(value.truncated === undefined ? {} : { truncated: value.truncated }),
  };
}

/** The variable the explorer's queries receive the node id in. */
export const EXPAND_NODE_VARIABLE = "nodeId";
/** The variable the query for pinned nodes receives their ids in. */
export const NODE_IDS_VARIABLE = "nodeIds";
/** At most this many neighbours per expansion step, whatever the panel asks for. */
export const MAX_EXPAND_LIMIT = 200;
/** Explore opens an exploration of at most this many nodes as a query. */
export const MAX_QUERY_NODES = 1_000;

export interface ExpandQuery {
  query: unknown;
  variables: Record<string, unknown>;
}

/** Which edges a step follows: from the node, to it, or both. */
export type Direction = "both" | "out" | "in";

export interface ExpandOptions {
  limit: number;
  /** Neighbours already loaded for the node, skipped by "load more". */
  skip?: number;
  /** Edge types to follow; empty follows every type. */
  types?: readonly string[];
  direction?: Direction;
}

/**
 * The source kinds the explorer works with: Cypher over Bolt, and TigerGraph, whose steps the
 * server writes as GSQL from the graph's schema (`{"explore": {...}}`).
 */
export function canExplore(kind: string): boolean {
  return isCypher(kind) || kind === "tigergraph";
}

/** Kinds whose explorer queries are Cypher written here; TigerGraph's are written by the server. */
function isCypher(kind: string): boolean {
  return kind === "neo4j" || kind === "memgraph";
}

/** Whether what the explorer shows opens as a query of its own in Explore (`explorationQuery`). */
export function canOpenAsQuery(kind: string): boolean {
  return isCypher(kind);
}

/**
 * A TigerGraph explorer form (docs/api/datasources.md, "TigerGraph explorer"): the server makes
 * the interpreted GSQL from the schema and the vertex id goes in as a typed parameter, so the
 * request carries no variables.
 */
function tigerGraphForm(form: Record<string, unknown>): ExpandQuery {
  return { query: { explore: form }, variables: {} };
}

/** A neighbours or count form; edge types only when the step names some (none: all). */
function tigerGraphStep(
  op: "neighbours" | "count",
  nodeId: string,
  types: readonly string[],
  direction: Direction,
): Record<string, unknown> {
  return {
    op,
    node: nodeId,
    ...(types.length === 0 ? {} : { edgeTypes: [...types] }),
    direction,
  };
}

/** The variable the explorer's queries receive the edge types to follow in. */
export const EDGE_TYPES_VARIABLE = "edgeTypes";

/** A text as a Cypher string literal (JSON's escapes are Cypher's). */
function cypherString(text: string): string {
  return JSON.stringify(text);
}

/** `(n)-[r]->(m)` for the step's direction. Types are a condition on `r`, never in the text. */
function pattern(r: string, direction: Direction): string {
  if (direction === "out") return `(n)-[${r}]->(m)`;
  if (direction === "in") return `(n)<-[${r}]-(m)`;
  return `(n)-[${r}]-(m)`;
}

/**
 * How a source's Cypher names a node: Neo4j 5 by `elementId(n)`; Bolt 4.4 sends the internal
 * number, which `id(n)` matches, as does Memgraph's integer id (sent as text, converted in the
 * query). The degree for ordering neighbours: a `COUNT {}` subquery in Neo4j 5, `degree` in
 * Memgraph.
 */
function dialect(kind: string, nodeId: string) {
  const numeric = kind === "memgraph" || /^\d+$/.test(nodeId);
  return {
    match: (v: string) =>
      numeric
        ? `id(${v}) = toInteger($${EXPAND_NODE_VARIABLE})`
        : `elementId(${v}) = $${EXPAND_NODE_VARIABLE}`,
    key: (v: string) => (numeric ? `id(${v})` : `elementId(${v})`),
    degree: (v: string) => (kind === "memgraph" ? `degree(${v})` : `COUNT { (${v})--() }`),
  };
}

/** The node id and, when the step follows chosen types, those types: both as parameters. */
function stepVariables(nodeId: string, types: readonly string[]): Record<string, unknown> {
  return types.length === 0
    ? { [EXPAND_NODE_VARIABLE]: nodeId }
    : { [EXPAND_NODE_VARIABLE]: nodeId, [EDGE_TYPES_VARIABLE]: [...types] };
}

function typeCondition(r: string, types: readonly string[]): string {
  return types.length === 0 ? "" : ` AND type(${r}) IN $${EDGE_TYPES_VARIABLE}`;
}

/**
 * The explorer's step: the node, up to `limit` of its neighbours (the best connected first, after
 * the `skip` already loaded) and every edge between it and them of the chosen types, in the
 * chosen direction. The node id and the edge types go in as parameters; limit and skip are
 * numbers made here, so they are safe as text.
 *
 * TigerGraph has no generic expand: a GSQL query needs the vertex and edge types spelled out, so
 * the step goes to the server as a form and the server writes the GSQL from the graph's schema.
 * Undirected edge types are followed in every direction, directed ones against their direction
 * only through a reverse edge type; the answer's notice names the types it could not follow.
 */
export function expandQuery(
  kind: string,
  nodeId: string,
  options: ExpandOptions,
): ExpandQuery | null {
  if (!canExplore(kind)) return null;
  const n = Math.max(1, Math.min(MAX_EXPAND_LIMIT, Math.floor(options.limit)));
  const skip = Math.max(0, Math.floor(options.skip ?? 0));
  const types = options.types ?? [];
  const direction = options.direction ?? "both";
  if (kind === "tigergraph") {
    return tigerGraphForm({
      ...tigerGraphStep("neighbours", nodeId, types, direction),
      limit: n,
      skip,
    });
  }
  const d = dialect(kind, nodeId);
  const cypher = [
    `MATCH ${pattern("e", direction)} WHERE ${d.match("n")}${typeCondition("e", types)}`,
    `WITH DISTINCT n, m ORDER BY ${d.degree("m")} DESC, ${d.key("m")} SKIP ${skip} LIMIT ${n}`,
    `MATCH ${pattern("r", direction)}${types.length === 0 ? "" : ` WHERE type(r) IN $${EDGE_TYPES_VARIABLE}`}`,
    "RETURN n, r, m",
  ].join("\n");
  return { query: { cypher }, variables: stepVariables(nodeId, types) };
}

/**
 * How many neighbours the step would reach in all: one number, for "25 of 312". Asked with a
 * node's first step only; "load more" knows it already.
 */
export function countQuery(
  kind: string,
  nodeId: string,
  options: Pick<ExpandOptions, "types" | "direction">,
): ExpandQuery | null {
  if (!canExplore(kind)) return null;
  const types = options.types ?? [];
  if (kind === "tigergraph") {
    return tigerGraphForm(tigerGraphStep("count", nodeId, types, options.direction ?? "both"));
  }
  const d = dialect(kind, nodeId);
  const cypher = `MATCH ${pattern("e", options.direction ?? "both")} WHERE ${d.match("n")}${typeCondition("e", types)} RETURN count(DISTINCT m) AS total`;
  return { query: { cypher }, variables: stepVariables(nodeId, types) };
}

/**
 * Nodes by their ids, for pins kept from an earlier visit; the ids go in as a parameter. Numeric
 * ids (Memgraph, Bolt 4.4) are matched as numbers, so the database seeks them by id. TigerGraph
 * ids (`Type:id`) go to the server as a form, at most MAX_QUERY_NODES of them.
 */
export function nodesQuery(kind: string, ids: readonly string[]): ExpandQuery | null {
  if (!canExplore(kind) || ids.length === 0) return null;
  if (kind === "tigergraph") {
    return ids.length > MAX_QUERY_NODES ? null : tigerGraphForm({ op: "nodes", ids: [...ids] });
  }
  const numeric = ids.every((id) => /^\d+$/.test(id));
  if (kind === "memgraph" && !numeric) return null;
  const condition = numeric
    ? `id(n) IN [x IN $${NODE_IDS_VARIABLE} | toInteger(x)]`
    : `elementId(n) IN $${NODE_IDS_VARIABLE}`;
  return {
    query: { cypher: `MATCH (n) WHERE ${condition} RETURN n` },
    variables: { [NODE_IDS_VARIABLE]: [...ids] },
  };
}
/**
 * The nodes shown as a Cypher query of their own, for Explore: the nodes by id and the edges
 * between them. The ids are written into the query (Explore has no variables), as string
 * literals or, for numeric ids, as numbers. Null for other kinds (TigerGraph's GSQL is written by
 * the server, so there is no text to open) and more than MAX_QUERY_NODES.
 */
export function explorationQuery(kind: string, ids: readonly string[]): string | null {
  if (!isCypher(kind) || ids.length === 0 || ids.length > MAX_QUERY_NODES) return null;
  const numeric = ids.every((id) => /^\d+$/.test(id));
  if (kind === "memgraph" && !numeric) return null;
  const list = numeric ? ids.join(", ") : ids.map(cypherString).join(", ");
  const key = (v: string) => (numeric ? `id(${v})` : `elementId(${v})`);
  return [
    `WITH [${list}] AS ids`,
    `MATCH (n) WHERE ${key("n")} IN ids`,
    `OPTIONAL MATCH (n)-[r]->(m) WHERE ${key("m")} IN ids`,
    "RETURN n, r, m",
  ].join("\n");
}

/**
 * The communities of the nodes shown, by the database's own algorithm (Memgraph MAGE, Neo4j
 * GDS): the server runs fixed queries for it, the node ids go in as data. Null for other kinds
 * (TigerGraph has no such form), and for Memgraph with ids that are not numbers.
 */
export function communitiesQuery(kind: string, ids: readonly string[]): ExpandQuery | null {
  if (!isCypher(kind) || ids.length === 0) return null;
  if (kind === "memgraph" && !ids.every((id) => /^\d+$/.test(id))) return null;
  return { query: { communities: { nodeIds: [...ids] } }, variables: {} };
}

/** Node id to community from the answer to `communitiesQuery`, or null when it is not one. */
export function readCommunities(frame: {
  fields: { name: string; values: unknown[] }[];
}): Map<string, number> | null {
  const ids = frame.fields.find((f) => f.name === "id")?.values;
  const communities = frame.fields.find((f) => f.name === "community")?.values;
  if (ids === undefined || communities === undefined) return null;
  const out = new Map<string, number>();
  ids.forEach((id, i) => {
    const community = readNumber(communities[i]);
    if (typeof id === "string" && community !== null) out.set(id, community);
  });
  return out;
}

/** The number in a one-value table answer (a count), or null when it is not one. */
export function frameNumber(frame: { fields: { values: unknown[] }[] }): number | null {
  return readNumber(frame.fields[0]?.values[0]);
}
