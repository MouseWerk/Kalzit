import { ApiError, errorFromResponse, isRecord, requestLines } from "../../api/client";
import type {
  Edge,
  ErrorBody,
  GraphSchema,
  GraphSet,
  Node,
  Notice,
  PanelQueryRequest,
  QueryOutcome,
  QueryRequest,
  QueryResponse,
} from "../../api/generated/shapes";
import { orgPath } from "./api";

/**
 * Graph queries as a stream (docs/api/datasources.md, "Streamed graph queries"): the server
 * writes one JSON line after another while it reads. A small graph comes whole; a large one stays
 * held on the server, and the canvas draws as many of its best connected nodes as it draws today
 * (`DRAW_NODES`), with a notice that the rest is not drawn.
 *
 * Not used by Explore and the panels yet: they keep `POST /query` until the canvas works with
 * held results (the next 0.8.7 slice).
 */

/** An answer that broke off before its last line: never taken for a whole one. */
function cutShort(): ApiError {
  return new ApiError("network", 200, "the answer ended before its last line");
}

/** As many nodes and edges of a held result as the canvas drew before results were held. */
export const DRAW_NODES = 10_000;
export const DRAW_EDGES = 50_000;

/** A result the server holds for a query of the request. */
export interface HeldGraph {
  refId: string;
  resultId: string;
  nodes: number;
  edges: number;
}

interface Building {
  nodes: Node[];
  edges: Edge[];
  notices: Notice[];
  graph: Partial<GraphSet>;
  outcome?: QueryOutcome;
  extra: Omit<Extract<QueryOutcome, { result: unknown }>, "result">;
}

const STATUS: Record<string, number> = {
  forbidden: 403,
  not_found: 404,
  busy: 503,
  validation: 422,
  conflict: 409,
  unauthorized: 401,
};

function failure(error: unknown) {
  const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
  return errorFromResponse(STATUS[code] ?? 500, { error });
}

/** Puts the lines of one streamed request together into the answer `POST /query` gives. */
export class GraphStream {
  private readonly parts = new Map<string, Building>();
  readonly held: HeldGraph[] = [];
  /** Whether the `done` line came: without it the answer broke off. */
  done = false;

  private part(refId: string): Building {
    let part = this.parts.get(refId);
    if (part === undefined) {
      part = { nodes: [], edges: [], notices: [], graph: {}, extra: {} };
      this.parts.set(refId, part);
    }
    return part;
  }

  /** Takes one line; a refusal of the whole request throws it as an ApiError. */
  add(line: unknown): void {
    if (!isRecord(line) || typeof line.type !== "string") {
      return;
    }
    const refId = typeof line.refId === "string" ? line.refId : undefined;
    if (refId === undefined) {
      if (line.type === "error") {
        throw failure(line.error);
      }
      if (line.type === "done") {
        this.done = true;
      }
      return;
    }
    const part = this.part(refId);
    switch (line.type) {
      case "nodes":
        part.nodes.push(...(line.items as Node[]));
        break;
      case "edges":
        part.edges.push(...(line.items as Edge[]));
        break;
      case "paths":
        part.graph.paths = line.items as NonNullable<GraphSet["paths"]>;
        break;
      case "suggested":
        part.graph.suggested = line.items as Edge[];
        break;
      case "notice": {
        const { type: _type, refId: _ref, ...notice } = line;
        part.notices.push(notice as unknown as Notice);
        break;
      }
      case "error":
        part.outcome = { error: line.error as ErrorBody };
        break;
      case "result":
        part.outcome = line.outcome as QueryOutcome;
        break;
      case "end": {
        part.graph.schema = line.schema as GraphSchema;
        if (isRecord(line.truncated)) {
          part.graph.truncated = line.truncated as NonNullable<GraphSet["truncated"]>;
        }
        if (Array.isArray(line.steps))
          part.extra.steps = line.steps as NonNullable<typeof part.extra.steps>;
        if (isRecord(line.cache))
          part.extra.cache = line.cache as NonNullable<typeof part.extra.cache>;
        if (typeof line.elapsedMs === "number") part.extra.elapsedMs = line.elapsedMs;
        if (line.held === true && typeof line.resultId === "string") {
          this.held.push({
            refId,
            resultId: line.resultId,
            nodes: Number(line.nodes),
            edges: Number(line.edges),
          });
        }
        break;
      }
      default:
        break;
    }
  }

  /** The nodes and edges a held result's opening sent for `refId`. */
  fill(refId: string, nodes: Node[], edges: Edge[]): void {
    const part = this.part(refId);
    part.nodes = nodes;
    part.edges = edges;
  }

  /** Adds a notice to the graph of `refId`. */
  notice(refId: string, notice: Notice): void {
    this.part(refId).notices.push(notice);
  }

  /** Marks the graph of `refId` cut at `limit` nodes. */
  cut(refId: string, limit: number): void {
    this.part(refId).graph.truncated = { limit, reason: "graph.node_limit" };
  }

  response(): QueryResponse {
    const results: QueryResponse["results"] = {};
    for (const [refId, part] of this.parts) {
      if (part.outcome !== undefined) {
        results[refId] = part.outcome;
        continue;
      }
      const graph: GraphSet = {
        nodes: part.nodes,
        edges: part.edges,
        schema: part.graph.schema ?? { labels: [], edgeTypes: [], propertyKeys: {} },
        ...(part.graph.paths === undefined ? {} : { paths: part.graph.paths }),
        ...(part.graph.suggested === undefined ? {} : { suggested: part.graph.suggested }),
        ...(part.graph.truncated === undefined ? {} : { truncated: part.graph.truncated }),
        ...(part.notices.length === 0 ? {} : { notices: part.notices }),
      };
      results[refId] = { result: { shape: "graph", graph }, ...part.extra };
    }
    return { results };
  }
}

/** Opens the best connected part of each held result, as much as the canvas draws. */
async function openHeld(
  orgId: string,
  stream: GraphStream,
  signal: AbortSignal | undefined,
): Promise<void> {
  for (const held of stream.held) {
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    let of = held.nodes;
    let ended = false;
    await requestLines(
      orgPath(orgId, "graph", "results", held.resultId, "open"),
      { maxNodes: DRAW_NODES, maxEdges: DRAW_EDGES, partial: true },
      (line) => {
        if (!isRecord(line)) return;
        if (line.type === "nodes") nodes.push(...(line.items as Node[]));
        if (line.type === "edges") edges.push(...(line.items as Edge[]));
        if (line.type === "end") {
          ended = true;
          if (typeof line.nodesOf === "number") of = line.nodesOf;
        }
      },
      { signal },
    );
    if (!ended) {
      throw cutShort();
    }
    stream.fill(held.refId, nodes, edges);
    if (nodes.length < of) {
      stream.cut(held.refId, nodes.length);
      stream.notice(held.refId, {
        severity: "warning",
        code: "graph.node_limit",
        text: `only the first ${nodes.length} nodes are shown (node limit)`,
        params: { limit: String(nodes.length) },
      });
    }
  }
}

async function streamed(
  orgId: string,
  path: string,
  body: unknown,
  signal: AbortSignal | undefined,
): Promise<QueryResponse> {
  const stream = new GraphStream();
  await requestLines(path, body, (line) => stream.add(line), { signal });
  if (!stream.done) {
    throw cutShort();
  }
  await openHeld(orgId, stream, signal);
  return stream.response();
}

/** `POST /query` for graph sources, read as a stream to its end. */
export function runQueryStreamed(
  orgId: string,
  body: QueryRequest,
  signal?: AbortSignal,
): Promise<QueryResponse> {
  return streamed(orgId, orgPath(orgId, "query", "stream"), body, signal);
}

/** A panel's stored graph queries, read as a stream to its end. */
export function runPanelQueryStreamed(
  orgId: string,
  dashboardId: string,
  panelId: string,
  body: PanelQueryRequest,
  signal?: AbortSignal,
): Promise<QueryResponse> {
  const path = orgPath(orgId, "dashboards", dashboardId, "panels", panelId, "query", "stream");
  return streamed(orgId, path, body, signal);
}
