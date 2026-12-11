import { ApiError, isRecord, requestLines } from "../../api/client";
import type { Edge, GraphSet, Node } from "../../api/generated/shapes";
import { orgPath, send } from "./api";
import { errorReason } from "./reasons";

/**
 * Held graph results (docs/api/datasources.md, "Held graph results"; board Graph087): a graph
 * query that read more than 5,000 nodes or 20,000 edges leaves its nodes and edges on the server
 * that read it. The browser gets its groups, opens one group or pulls out single nodes, and
 * searches the whole result there. Nothing here asks the data source again.
 */

/** A result the server holds, as the stream announced it; rides on the graph it stands for. */
export interface HeldRef {
  resultId: string;
  /** The organization whose routes reach it. */
  orgId: string;
  nodes: number;
  edges: number;
  /** False when the read ended early (cancelled, or the source's time ran out). */
  complete: boolean;
  /**
   * Where its groups, openings and search come from when not from the organization's routes: a
   * public link's routes for its visitors, or a snapshot's frozen view (board Graph087, D18, D19).
   */
  source?: HeldSource | undefined;
  /** The overview by label the stream ended with, so the canvas need not ask for it again. */
  summary?: HeldSummary;
}

export interface SummaryBody {
  levels: readonly GroupLevel[];
  expand: readonly string[];
}

export interface OpenBody {
  levels: readonly GroupLevel[];
  group?: string;
  ids?: readonly string[];
  maxNodes: number;
  /** The edges still free on the canvas; more answer `409 graph.draw_budget`. */
  maxEdges?: number;
  partial?: boolean;
  /** Two open groups: only the edges between them, no nodes (the bundled arcs, frame 11). */
  between?: readonly [string, string];
}

export interface SearchBody {
  levels: readonly GroupLevel[];
  text: string;
  limit?: number;
}

/** The answers of a held result that does not live under the organization's routes. */
export interface HeldSource {
  summary: (body: SummaryBody, signal?: AbortSignal) => Promise<HeldSummary>;
  open: (body: OpenBody, signal?: AbortSignal) => Promise<HeldOpened>;
  search: (body: SearchBody, signal?: AbortSignal) => Promise<{ hits: HeldHit[]; total: number }>;
  /** Pages of its tables (frame 14); without, the panel shows the drawn graph's own table. */
  rows?: (body: HeldRowsRequest, signal?: AbortSignal) => Promise<HeldRows>;
  /** Visitors and snapshot readers see the groups as the panel shows them: no other levels. */
  fixedLevels: boolean;
  /** A snapshot's view: open on load, read-only; what was closed stays closed (D19). */
  frozen?: FrozenHeld | undefined;
}

/** What a snapshot froze of a canvas (`HeldState` without its path). */
export interface FrozenHeld {
  levels: GroupLevel[];
  expand: string[];
  open: { group: string; max: number; edges?: number; partial: boolean }[];
  pulled: { id: string; path: string[] }[];
  /** The edges free for the pulled-out nodes when the last one was pulled out. */
  pulledEdges?: number;
  /** Where the dashboard is, for readers who may open it; absent on public pages. */
  dashboardHref?: string | undefined;
}

/**
 * A graph that stands for a held result: no nodes or edges of its own, its schema and notices,
 * and the result it stands for. The field is the browser's own (the server's graph shape has
 * none): it travels with the graph through the query cache and the panel's steps.
 */
export type HeldGraphSet = GraphSet & { held: HeldRef };

/** The held result a graph stands for, if it stands for one. */
export function heldOf(graph: GraphSet): HeldRef | undefined {
  const held = (graph as Partial<HeldGraphSet>).held;
  return held !== undefined && isRecord(held) && typeof held.resultId === "string"
    ? held
    : undefined;
}

/** One level of grouping: by label, or by a property (for all nodes or one label's). */
export type GroupLevel =
  | { by: "label" }
  | { by: "property"; key: string; label?: string; unit?: "year" | "quarter" | "month" };

export type GroupKind = "label" | "value" | "range" | "period" | "other" | "none";

export interface HeldGroup {
  id: string;
  parent?: string;
  depth: number;
  kind: GroupKind;
  /** The label, the value or the period; empty for `other` and `none`. */
  caption: string;
  key?: string;
  min?: number;
  max?: number;
  /** How many values an `other` group stands for. */
  values?: number;
  nodes: number;
  innerEdges: number;
  hasNext: boolean;
}

export interface HeldBundle {
  from: string;
  to: string;
  edges: number;
  types: Record<string, number>;
}

export interface HeldSummary {
  levels: GroupLevel[];
  groups: HeldGroup[];
  bundles: HeldBundle[];
  totals: { nodes: number; edges: number; groups: number; bundles: number; innerEdges: number };
  complete: boolean;
}

export interface HeldHit {
  node: Node;
  /** Group ids from the top level down. */
  path: string[];
}

export interface HeldOpened {
  nodes: Node[];
  edges: Edge[];
  /** How many nodes and edges were asked for; more than came when `partial` cut them. */
  nodesOf: number;
  edgesOf: number;
  /** Pulled-out ids the result does not have (any more, with these filters). */
  missing: number;
}

function resultPath(held: HeldRef, ...rest: string[]): string {
  return orgPath(held.orgId, "graph", "results", held.resultId, ...rest);
}

function isSummary(value: unknown): value is HeldSummary {
  return (
    isRecord(value) &&
    Array.isArray(value.groups) &&
    Array.isArray(value.bundles) &&
    Array.isArray(value.levels) &&
    isRecord(value.totals)
  );
}

function invalid(what: string): ApiError {
  return new ApiError("invalid_response", 200, `the ${what} answer is not as expected`);
}

/** The groups and bundles of a held result for these levels, with `expand` divided further. */
export async function fetchSummary(
  held: HeldRef,
  body: SummaryBody,
  signal?: AbortSignal,
): Promise<HeldSummary> {
  if (held.source !== undefined) return held.source.summary(body, signal);
  return summaryAt(resultPath(held), body, signal);
}

/** `fetchSummary` for the result at `path` (`.../graph/results/{id}`, of any route). */
export async function summaryAt(
  path: string,
  body: SummaryBody,
  signal?: AbortSignal,
): Promise<HeldSummary> {
  const answer = await send("POST", `${path}/summary`, body, signal);
  if (!isSummary(answer)) throw invalid("summary");
  return answer;
}

/**
 * The nodes of one group (best connected first) and pulled-out nodes, with the edges among them,
 * within `maxNodes` free places. Without `partial` a group that does not fit answers
 * `409 graph.draw_budget`.
 */
export async function openHeld(
  held: HeldRef,
  body: OpenBody,
  signal?: AbortSignal,
): Promise<HeldOpened> {
  if (held.source !== undefined) return held.source.open(body, signal);
  return openAt(resultPath(held), body, signal);
}

/** `openHeld` for the result at `path`. */
export async function openAt(
  path: string,
  body: OpenBody,
  signal?: AbortSignal,
): Promise<HeldOpened> {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  let end: Record<string, unknown> | null = null;
  await requestLines(
    `${path}/open`,
    body,
    (line) => {
      if (!isRecord(line)) return;
      if (line.type === "nodes" && Array.isArray(line.items)) nodes.push(...(line.items as Node[]));
      if (line.type === "edges" && Array.isArray(line.items)) edges.push(...(line.items as Edge[]));
      if (line.type === "end") end = line;
    },
    { signal },
  );
  const last = end as Record<string, unknown> | null;
  if (last === null) {
    // Without its last line the answer broke off: never taken for a whole one.
    throw new ApiError("network", 200, "the answer ended before its last line");
  }
  const count = (key: string, fallback: number) =>
    typeof last[key] === "number" ? (last[key] as number) : fallback;
  return {
    nodes,
    edges,
    nodesOf: count("nodesOf", nodes.length),
    edgesOf: count("edgesOf", edges.length),
    missing: count("missing", 0),
  };
}

/** Nodes of the whole held result whose label or a value holds `text`, with their groups. */
export async function searchHeld(
  held: HeldRef,
  body: SearchBody,
  signal?: AbortSignal,
): Promise<{ hits: HeldHit[]; total: number }> {
  if (held.source !== undefined) return held.source.search(body, signal);
  return searchAt(resultPath(held), body, signal);
}

/** `searchHeld` for the result at `path`. */
export async function searchAt(
  path: string,
  body: SearchBody,
  signal?: AbortSignal,
): Promise<{ hits: HeldHit[]; total: number }> {
  const answer = await send("POST", `${path}/search`, body, signal);
  if (!isRecord(answer) || !Array.isArray(answer.hits) || typeof answer.total !== "number") {
    throw invalid("search");
  }
  return { hits: answer.hits as HeldHit[], total: answer.total };
}

/** Whether an error says the held result is not there any more (expired, released, elsewhere). */
export function isResultGone(error: unknown): boolean {
  return errorReason(error)?.reason === "graph.result_gone";
}

/**
 * Why a held result is gone (`graph.result_gone`): expired or released (`gone`), the right it was
 * read with lost (`rights`), or held by another Kalzit server (`elsewhere`); null for any other
 * error.
 */
export function goneCauseOf(error: unknown): "gone" | "rights" | "elsewhere" | null {
  const reason = errorReason(error);
  if (reason?.reason !== "graph.result_gone") return null;
  const cause = reason.params?.cause;
  return cause === "rights" || cause === "elsewhere" ? cause : "gone";
}

/** The tables of a held result (board Graph087, frame 14), worked out on the server. */
export type HeldTable = "groups" | "nodes" | "edges" | "bundles";

/** A node found again by the value of its label's key property. */
export interface HeldKeyMatch {
  label: string;
  key: string;
  value: unknown;
}

export interface HeldRowsRequest {
  table: HeldTable;
  levels: readonly GroupLevel[];
  /** Groups open in the tree. */
  expand?: readonly string[];
  /** Nodes of this group only; edges with an end in it. */
  group?: string;
  /** Edges of one bundle: from the first group to the second. */
  between?: readonly [string, string];
  text?: string;
  keys?: readonly HeldKeyMatch[];
  /** Nodes by id (a person's pulled-out nodes, kept in their view state). */
  ids?: readonly string[];
  /** A column (`label`, `degree`, `group`, `id`, `type`, `from`, `to`) or `p:<key>`. */
  sort?: { by: string; desc?: boolean };
  offset?: number;
  /** At most 200 rows; 50 without. */
  limit?: number;
}

export interface HeldGroupRow extends HeldGroup {
  /** Its nodes' share of the row above, or of all nodes at the top. */
  share: number;
  outerEdges: number;
  expanded: boolean;
}

export interface HeldNodeRow {
  node: Node;
  path: string[];
  degree: number;
}

export interface HeldEdgeRow {
  edge: Edge;
  fromPath: string[];
  toPath: string[];
}

interface Page<T> {
  rows: T[];
  total: number;
  /** The offset of the following page, if there is one. */
  next?: number;
}

export type HeldRows =
  | ({ table: "groups"; nodes: number } & Page<HeldGroupRow>)
  | ({ table: "nodes" } & Page<HeldNodeRow>)
  | ({ table: "edges"; ends: Node[] } & Page<HeldEdgeRow>)
  | ({ table: "bundles" } & Page<HeldBundle>);

/** One page of a table of a held result. */
export async function fetchRows(
  held: HeldRef,
  body: HeldRowsRequest,
  signal?: AbortSignal,
): Promise<HeldRows> {
  if (held.source !== undefined) {
    if (held.source.rows === undefined) throw invalid("rows");
    return held.source.rows(body, signal);
  }
  return rowsAt(resultPath(held), body, signal);
}

/** `fetchRows` for the result at `path`. */
export async function rowsAt(
  path: string,
  body: HeldRowsRequest,
  signal?: AbortSignal,
): Promise<HeldRows> {
  const answer = await send("POST", `${path}/rows`, body, signal);
  if (
    !isRecord(answer) ||
    answer.table !== body.table ||
    !Array.isArray(answer.rows) ||
    typeof answer.total !== "number"
  ) {
    throw invalid("rows");
  }
  return answer as unknown as HeldRows;
}

/** Whether an error says the group does not fit into the free places (`graph.draw_budget`). */
export function drawBudgetOf(error: unknown): { nodes: number; max: number; next: boolean } | null {
  const reason = errorReason(error);
  if (reason?.reason !== "graph.draw_budget") return null;
  const params = reason.params ?? {};
  return {
    nodes: Number(params.nodes) || 0,
    max: Number(params.max) || 0,
    next: params.next === "true",
  };
}
