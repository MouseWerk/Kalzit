import type { QueryClient } from "@tanstack/react-query";
import { ApiError, isRecord, requestLines } from "../../api/client";
import type { Edge, GraphSet, Node, QueryResponse, TimeRange } from "../../api/generated/shapes";
import { PANEL_DATA_KEY } from "../dashboards/usePanelResults";
import { GraphStream } from "../datasources/graphStream";
import {
  type FrozenHeld,
  type HeldGraphSet,
  type HeldOpened,
  type HeldRef,
  type HeldSource,
  type HeldSummary,
  heldOf,
  openAt,
  rowsAt,
  searchAt,
  summaryAt,
} from "../datasources/heldResults";
import { heldViewOf, panelLevelsOf } from "../datasources/heldViews";
import { errorReason } from "../datasources/reasons";

/*
 * Large graph results on shared pages (board Graph087, frame 16; D18 and D19).
 *
 * - A public link's network and hierarchy panels read as a stream. A result too large to go to
 *   the browser whole is held on the server once for all visitors of the link; its groups,
 *   openings and search come from the link's own routes, which keep the panel's levels.
 * - A snapshot keeps what the canvas drew when it was made: the overview, the open groups and the
 *   pulled-out nodes, with a `frozen` entry on the graph that says how they were drawn. Its page
 *   draws them read-only; what was closed stays closed.
 */

const enc = encodeURIComponent;

/** What a visitor's held result reports back to its panel. */
export interface PublicHeldEvents {
  /** The result is not held any more (expired, released): the panel reads again, once. */
  onResultGone: () => void;
  /** The link stopped working: the whole page says so. */
  onLinkGone: () => void;
}

/** The routes of the result a public link holds for one of its panels. */
export function publicHeldSource(
  token: string,
  resultId: string,
  events: PublicHeldEvents,
): HeldSource {
  const path = `/api/public/dashboards/${enc(token)}/graph/results/${enc(resultId)}`;
  async function guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const reason = errorReason(error)?.reason;
      if (reason === "graph.result_gone") events.onResultGone();
      else if (reason === "sharing.unavailable") events.onLinkGone();
      throw error;
    }
  }
  return {
    summary: (body, signal) => guarded(() => summaryAt(path, body, signal)),
    open: (body, signal) => guarded(() => openAt(path, body, signal)),
    search: (body, signal) => guarded(() => searchAt(path, body, signal)),
    rows: (body, signal) => guarded(() => rowsAt(path, body, signal)),
    fixedLevels: true,
  };
}

/** A public panel's stored queries for `timeRange`, read as a stream to its end. */
export async function queryPublicPanelStreamed(
  token: string,
  panelId: string,
  timeRange: TimeRange,
  events: PublicHeldEvents,
  signal?: AbortSignal,
): Promise<QueryResponse> {
  const stream = new GraphStream();
  await requestLines(
    `/api/public/dashboards/${enc(token)}/panels/${enc(panelId)}/query/stream`,
    { timeRange },
    (line) => {
      stream.add(line);
    },
    { signal },
  );
  if (!stream.done) {
    // Without its last line the answer broke off: never taken for a whole one.
    throw new ApiError("network", 200, "the answer ended before its last line");
  }
  return mapHeld(stream.response(), (held) => ({
    ...held,
    source: publicHeldSource(token, held.resultId, events),
  }));
}

function mapHeld(response: QueryResponse, change: (held: HeldRef) => HeldRef): QueryResponse {
  const results: QueryResponse["results"] = {};
  for (const [refId, outcome] of Object.entries(response.results)) {
    if (outcome === undefined) continue;
    const held =
      "result" in outcome && outcome.result.shape === "graph"
        ? heldOf(outcome.result.graph)
        : undefined;
    if (held === undefined || !("result" in outcome) || outcome.result.shape !== "graph") {
      results[refId] = outcome;
      continue;
    }
    const graph: HeldGraphSet = { ...outcome.result.graph, held: change(held) };
    results[refId] = { ...outcome, result: { shape: "graph", graph } };
  }
  return { ...response, results };
}

/** One answer of a frozen canvas, by positions into the graph's nodes and edges. */
interface FrozenAnswer {
  group?: string;
  /** The two open groups whose edges between them this answer holds (the bundled arcs). */
  between?: [string, string];
  nodes: number[];
  edges: number[];
  nodesOf: number;
  edgesOf: number;
  missing: number;
  /** With the panel's dimming filters: the positions drawn pale. */
  fadedNodes?: number[];
  fadedEdges?: number[];
}

/** The `frozen` entry of a snapshot's graph (`server/src/graph_hold/frozen.rs`). */
interface FrozenEntry extends FrozenHeld {
  summary: HeldSummary;
  answers: FrozenAnswer[];
  complete: boolean;
}

function frozenOf(graph: GraphSet): FrozenEntry | undefined {
  const frozen: unknown = (graph as { frozen?: unknown }).frozen;
  if (
    !isRecord(frozen) ||
    !isRecord(frozen.summary) ||
    !Array.isArray(frozen.summary.groups) ||
    !Array.isArray(frozen.answers) ||
    !Array.isArray(frozen.open) ||
    !Array.isArray(frozen.pulled)
  ) {
    return undefined;
  }
  return {
    levels: Array.isArray(frozen.levels) ? (frozen.levels as FrozenHeld["levels"]) : [],
    expand: Array.isArray(frozen.expand) ? (frozen.expand as string[]) : [],
    open: frozen.open as FrozenHeld["open"],
    pulled: frozen.pulled as FrozenHeld["pulled"],
    ...(typeof frozen.pulledEdges === "number" ? { pulledEdges: frozen.pulledEdges } : {}),
    summary: frozen.summary as unknown as HeldSummary,
    answers: frozen.answers as FrozenAnswer[],
    complete: frozen.complete !== false,
  };
}

/** A snapshot's frozen canvas: its answers come from what it stored, nothing else opens. */
export function frozenHeldSource(
  entry: FrozenEntry,
  nodes: readonly Node[],
  edges: readonly Edge[],
  dashboardHref: string | undefined,
): HeldSource {
  const shown = (answer: FrozenAnswer): HeldOpened => ({
    nodes: answer.nodes.flatMap((at) => (nodes[at] === undefined ? [] : [nodes[at]])),
    edges: answer.edges.flatMap((at) => (edges[at] === undefined ? [] : [edges[at]])),
    nodesOf: answer.nodesOf,
    edgesOf: answer.edgesOf,
    missing: answer.missing,
    // The panel's dimming filters, as frozen.
    fadedNodes: (answer.fadedNodes ?? []).flatMap((at) =>
      nodes[at] === undefined ? [] : [nodes[at].id],
    ),
    fadedEdges: (answer.fadedEdges ?? []).flatMap((at) =>
      edges[at] === undefined ? [] : [edges[at].id],
    ),
  });
  const answerOf = (group: string | undefined): HeldOpened => {
    const answer = entry.answers.find((a) => a.group === group && a.between === undefined);
    if (answer === undefined) {
      throw new ApiError("not_found", 404, "the snapshot holds no nodes of this group");
    }
    return shown(answer);
  };
  // The edges between two open groups, as frozen for this pair in either order; none otherwise.
  const betweenOf = ([a, b]: readonly [string, string]): HeldOpened => {
    const answer = entry.answers.find(
      (x) =>
        x.between !== undefined &&
        ((x.between[0] === a && x.between[1] === b) || (x.between[0] === b && x.between[1] === a)),
    );
    return answer === undefined
      ? { nodes: [], edges: [], nodesOf: 0, edgesOf: 0, missing: 0, fadedNodes: [], fadedEdges: [] }
      : shown(answer);
  };
  return {
    summary: async () => entry.summary,
    open: async (body) =>
      body.between === undefined ? answerOf(body.group) : betweenOf(body.between),
    // A snapshot's page has no search: it would find nodes the snapshot does not hold.
    search: async () => ({ hits: [], total: 0 }),
    fixedLevels: true,
    frozen: {
      levels: entry.levels,
      expand: entry.expand,
      open: entry.open,
      pulled: entry.pulled,
      ...(entry.pulledEdges === undefined ? {} : { pulledEdges: entry.pulledEdges }),
      dashboardHref,
    },
  };
}

let frozenCount = 0;

/**
 * A snapshot's answers with each frozen graph standing for its stored view, drawn as the canvas
 * drew it; every other answer as it is.
 */
export function withFrozenViews(
  results: Record<string, QueryResponse>,
  dashboardHref?: string,
): Record<string, QueryResponse> {
  frozenCount += 1;
  const tag = `frozen:${frozenCount}`;
  const out: Record<string, QueryResponse> = {};
  for (const [panelId, response] of Object.entries(results)) {
    const shown: QueryResponse["results"] = {};
    for (const [refId, outcome] of Object.entries(response.results)) {
      if (outcome === undefined) continue;
      const entry =
        "result" in outcome && outcome.result.shape === "graph"
          ? frozenOf(outcome.result.graph)
          : undefined;
      if (entry === undefined || !("result" in outcome) || outcome.result.shape !== "graph") {
        shown[refId] = outcome;
        continue;
      }
      const { nodes, edges, ...rest } = outcome.result.graph;
      const held: HeldRef = {
        resultId: `${tag}:${panelId}:${refId}`,
        orgId: "",
        nodes: entry.summary.totals.nodes,
        edges: entry.summary.totals.edges,
        complete: entry.complete,
        source: frozenHeldSource(entry, nodes, edges, dashboardHref),
      };
      const graph: HeldGraphSet = { ...rest, nodes: [], edges: [], held };
      delete (graph as { frozen?: unknown }).frozen;
      shown[refId] = { ...outcome, result: { shape: "graph", graph } };
    }
    out[panelId] = { ...response, results: shown };
  }
  return out;
}

/**
 * What the canvases of a dashboard's graph panels draw of their held results now, by panel id:
 * a snapshot keeps those views (D19). `closed` names groups to leave closed per panel (a
 * snapshot that would be too large otherwise, frame 16). A public snapshot groups as visitors
 * do (`byLabel`): by label, or by the levels saved with the panel; a view grouped otherwise
 * keeps its label groups.
 */
export function graphViewsOf(
  client: QueryClient,
  orgId: string,
  dashboardId: string,
  closed: Readonly<Record<string, readonly string[]>> = {},
  byLabel = false,
): Record<string, FrozenHeld> {
  const views: Record<string, FrozenHeld> = {};
  for (const [key, data] of client.getQueriesData({
    queryKey: [PANEL_DATA_KEY, orgId, dashboardId],
  })) {
    const panelId = key[3];
    if (typeof panelId !== "string" || !Array.isArray(data)) continue;
    for (const outcome of data) {
      if (!isRecord(outcome) || !isRecord(outcome.result) || outcome.result.shape !== "graph") {
        continue;
      }
      const held = heldOf(outcome.result.graph as GraphSet);
      const view = held === undefined ? undefined : heldViewOf(held.resultId);
      if (held === undefined || view === undefined || views[panelId] !== undefined) continue;
      const shut = closed[panelId] ?? [];
      const open = view.open.filter((o) => !shut.includes(o.group));
      const labelled = view.levels.length <= 1 && view.levels.every((l) => l.by === "label");
      const saved = panelLevelsOf(held.resultId);
      const asPanel = saved.length > 0 && JSON.stringify(view.levels) === JSON.stringify(saved);
      views[panelId] =
        !byLabel || labelled || asPanel
          ? { ...view, open, result: held.resultId }
          : {
              levels: [],
              expand: [],
              // A label group's id has one step; deeper groups do not exist by label.
              open: open.filter((o) => !o.group.includes("/")),
              pulled: view.pulled,
              ...(view.pulledEdges === undefined ? {} : { pulledEdges: view.pulledEdges }),
            };
    }
  }
  return views;
}

/** A snapshot too large for its cap that fits once one open group closes (frame 16). */
export interface TooLargeByGroup {
  size: number;
  max: number;
  panelId: string;
  group: string;
  caption: string;
  groupBytes: number;
}

export function tooLargeByGroup(error: unknown): TooLargeByGroup | null {
  const reason = errorReason(error);
  const params = reason?.params ?? {};
  if (reason?.reason !== "sharing.snapshot_too_large" || typeof params.group !== "string") {
    return null;
  }
  return {
    size: Number(params.size) || 0,
    max: Number(params.max) || 0,
    panelId: String(params.panelId ?? ""),
    group: params.group,
    caption: String(params.groupCaption ?? ""),
    groupBytes: Number(params.groupBytes) || 0,
  };
}
