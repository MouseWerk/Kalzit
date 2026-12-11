import type { GraphPath, GraphSet, Notice } from "../../api/generated/shapes";
import { graphExtras, nodeCaption, normalizeGraph, readNumber, readTime } from "./adapter";
import { IdTable } from "./idTable";

/** Node colors cycle through this many palette entries (`--chart-1` ... `--chart-8`). */
export const GRAPH_COLORS = 8;

export interface ModelNode {
  id: string;
  labels: string[];
  properties: Record<string, unknown>;
  caption: string;
  /** Index of the node's first label in `GraphModel.labels`; -1 without a label. */
  label: number;
  degree: number;
  inDegree: number;
  outDegree: number;
}

export interface ModelEdge {
  id: string;
  type: string;
  /** Indexes into `GraphModel.nodes`. */
  source: number;
  target: number;
  properties: Record<string, unknown>;
}

/**
 * An edge a link prediction step suggests (board Graph082, frame 11): no data of the source, so
 * apart from the edges. It is drawn dotted with an open diamond, not counted, read by no rule
 * and left out of exports.
 */
export interface SuggestedEdge {
  id: string;
  type: string;
  /** Indexes into `GraphModel.nodes`. */
  source: number;
  target: number;
  score: number | null;
}

/**
 * One or more graph results merged by id and cut to the node limit, the form every graph panel
 * and the layout work on. Nodes and edges are arrays, so typed arrays can mirror them by index.
 */
export interface GraphModel {
  nodes: ModelNode[];
  edges: ModelEdge[];
  index: Map<string, number>;
  /** Distinct first labels in order of appearance; colors follow this order. */
  labels: string[];
  edgeTypes: string[];
  paths: GraphPath[];
  /** Suggested edges whose ends are both drawn; never among `edges`. */
  suggested: SuggestedEdge[];
  /** Node and edge counts before the node limit. */
  total: { nodes: number; edges: number };
  /** The node limit dropped nodes (and their edges). */
  cut: boolean;
  /** Edges whose ends are not in the result, which cannot be drawn. */
  dangling: number;
  /** The server cut the result at its own limit. */
  truncated: boolean;
  /** What the sources said about their results, each code once. */
  notices: Notice[];
}

export interface ModelOptions {
  nodeLimit: number;
  caption: string;
}

/**
 * TigerGraph's explorer steps name the directed edge types they could not follow against their
 * direction (no reverse edge type); steps from different vertices may name different ones.
 */
const NO_REVERSE_EDGE = "tigergraph.explore_no_reverse_edge";

/** One such notice naming the edge types of both, each once, in the order they came. */
function withTypes(kept: Notice, added: Notice): Notice {
  const list = (n: Notice) =>
    (n.params?.types ?? "")
      .split(",")
      .map((type) => type.trim())
      .filter((type) => type !== "");
  const types = [...new Set([...list(kept), ...list(added)])].join(", ");
  // The English fallback as the server words it (explore.rs, `no_reverse`), for the merged list.
  const text = `${types} cannot be followed against their direction: the schema has no reverse edge type for them (create the edge type WITH REVERSE_EDGE)`;
  return { ...kept, params: { ...kept.params, types }, text };
}

/**
 * Merges results by id (a later one adds labels and properties to a node it repeats), then keeps
 * the `nodeLimit` best connected nodes when there are more. Ties keep the order of the result, so
 * the same data always draws the same graph.
 */
export function buildGraphModel(sets: readonly GraphSet[], options: ModelOptions): GraphModel {
  // Results reach 100,000 nodes and 500,000 edges, of which the panel keeps a part: nodes and
  // edges are gathered by position (a node's place in `nodeIdList`), each id looked up once, and a
  // node's labels and properties are the result's own until a later result adds to them.
  // Node positions by id: the ends of every edge are looked up here (idTable.ts says how).
  const nodeAt = new IdTable(
    sets.flatMap((raw) => (Array.isArray(raw.nodes) ? raw.nodes.map((node) => node.id) : [])),
  );
  const nodeIdList: string[] = [];
  const nodeLabels: string[][] = [];
  const nodeProps: Record<string, unknown>[] = [];
  const copied: boolean[] = [];
  // Edge ids are unique within one result (adapter.ts; the server's GraphBuilder keeps each edge
  // once): only edges of several results are merged by id before the cut. The kept edges are
  // checked once more, so a repeated id never draws twice whatever a source sends.
  const merge = sets.length > 1;
  const edgeAt = new Map<string, number>();
  const edgeList: GraphSet["edges"][number][] = [];
  const paths: GraphPath[] = [];
  const suggestedRaw: GraphSet["edges"] = [];
  const labelOrder: string[] = [];
  const seenLabels = new Set<string>();
  const edgeTypes: string[] = [];
  const seenTypes = new Set<string>();
  let truncated = false;
  const notices: Notice[] = [];

  for (const raw of sets) {
    const set = normalizeGraph(raw);
    const extras = graphExtras(raw);
    truncated ||= set.truncated !== undefined;
    for (const notice of extras.notices) {
      const at = notices.findIndex((n) => n.code === notice.code);
      if (at < 0) notices.push(notice);
      else if (notice.code === NO_REVERSE_EDGE) {
        notices[at] = withTypes(notices[at] as Notice, notice);
      }
    }
    // A cut without its own notice still says so, by the reason it names: a code the UI
    // translates, with no English text of its own (the panel's generic text stands in).
    const reason = extras.truncatedReason;
    if (reason !== null && !notices.some((n) => n.code === reason)) {
      notices.push({
        severity: "warning",
        code: reason,
        params: { limit: String(set.truncated?.limit ?? "") },
        text: "",
      });
    }
    for (const label of set.schema.labels) {
      if (!seenLabels.has(label)) {
        seenLabels.add(label);
        labelOrder.push(label);
      }
    }
    for (const node of set.nodes) {
      const at = nodeAt.get(node.id);
      if (at === undefined) {
        nodeAt.set(node.id, nodeIdList.length);
        nodeIdList.push(node.id);
        nodeLabels.push(node.labels);
        nodeProps.push(node.properties ?? {});
        copied.push(false);
      } else {
        // Copied before the first change: the results stay as they came.
        if (copied[at] !== true) {
          nodeLabels[at] = [...(nodeLabels[at] as string[])];
          nodeProps[at] = { ...nodeProps[at] };
          copied[at] = true;
        }
        const labels = nodeLabels[at] as string[];
        for (const label of node.labels) {
          if (!labels.includes(label)) labels.push(label);
        }
        Object.assign(nodeProps[at] as Record<string, unknown>, node.properties);
      }
      const first = node.labels[0];
      if (first !== undefined && !seenLabels.has(first)) {
        seenLabels.add(first);
        labelOrder.push(first);
      }
    }
    for (const edge of set.edges) {
      if (merge) {
        // A repeated id takes the later edge, in the place of the first.
        const at = edgeAt.get(edge.id);
        if (at === undefined) {
          edgeAt.set(edge.id, edgeList.length);
          edgeList.push(edge);
        } else {
          edgeList[at] = edge;
        }
      } else {
        edgeList.push(edge);
      }
      if (!seenTypes.has(edge.type)) {
        seenTypes.add(edge.type);
        edgeTypes.push(edge.type);
      }
    }
    paths.push(...(set.paths ?? []));
    if (Array.isArray(raw.suggested)) suggestedRaw.push(...raw.suggested);
  }

  // Degrees over every edge whose ends exist, before the cut, so the cut keeps the hubs.
  const count = nodeIdList.length;
  // Each edge's ends by node position, -1 for an end that is not in the result.
  const from = new Int32Array(edgeList.length);
  const to = new Int32Array(edgeList.length);
  const fullDegree = new Uint32Array(count);
  let dangling = 0;
  for (let e = 0; e < edgeList.length; e++) {
    const edge = edgeList[e] as GraphSet["edges"][number];
    const s = nodeAt.get(edge.from) ?? -1;
    const t = nodeAt.get(edge.to) ?? -1;
    from[e] = s;
    to[e] = t;
    if (s < 0 || t < 0) {
      dangling++;
      continue;
    }
    fullDegree[s] = (fullDegree[s] as number) + 1;
    fullDegree[t] = (fullDegree[t] as number) + 1;
  }

  // Each node's index among the kept ones, -1 for one the limit drops.
  const limit = Math.max(0, options.nodeLimit);
  const keptAt = new Int32Array(count);
  let keptCount = count;
  if (count > limit) {
    // The `limit` best connected, ties in the order of the result, without sorting: every node
    // above the degree where the limit falls, and those at that degree in order until it is full.
    let top = 0;
    for (let i = 0; i < count; i++) top = Math.max(top, fullDegree[i] as number);
    const atDegree = new Uint32Array(top + 1);
    for (let i = 0; i < count; i++) {
      const d = fullDegree[i] as number;
      atDegree[d] = (atDegree[d] as number) + 1;
    }
    let cutDegree = top;
    let above = 0;
    while (cutDegree > 0 && above + (atDegree[cutDegree] as number) < limit) {
      above += atDegree[cutDegree] as number;
      cutDegree--;
    }
    let room = limit - above;
    keptAt.fill(-1);
    for (let i = 0; i < count; i++) {
      const d = fullDegree[i] as number;
      if (d > cutDegree) keptAt[i] = 0;
      else if (d === cutDegree && room > 0) {
        keptAt[i] = 0;
        room--;
      }
    }
    keptCount = limit;
  }
  let next = 0;
  for (let i = 0; i < count; i++) {
    if (keptAt[i] === 0) keptAt[i] = next++;
  }

  const index = new Map<string, number>();
  const labelIndex = new Map(labelOrder.map((label, i) => [label, i]));
  const nodes: ModelNode[] = new Array(keptCount);
  for (let i = 0; i < count; i++) {
    const at = keptAt[i] as number;
    if (at < 0) continue;
    const id = nodeIdList[i] as string;
    index.set(id, at);
    const node = {
      id,
      labels: nodeLabels[i] as string[],
      properties: nodeProps[i] as Record<string, unknown>,
    };
    const first = node.labels[0];
    nodes[at] = {
      ...node,
      caption: nodeCaption(node, options.caption),
      label: first === undefined ? -1 : (labelIndex.get(first) ?? -1),
      degree: 0,
      inDegree: 0,
      outDegree: 0,
    };
  }

  // The kept edges, a repeated id as the later edge in the place of the first.
  const candidates: number[] = [];
  for (let e = 0; e < edgeList.length; e++) {
    const sourceAt = from[e] as number;
    const targetAt = to[e] as number;
    if (sourceAt >= 0 && targetAt >= 0 && keptAt[sourceAt] !== -1 && keptAt[targetAt] !== -1) {
      candidates.push(e);
    }
  }
  const keptEdges: number[] = [];
  const keptEdgeAt = new IdTable(
    candidates.map((e) => (edgeList[e] as GraphSet["edges"][number]).id),
  );
  for (const e of candidates) {
    const id = (edgeList[e] as GraphSet["edges"][number]).id;
    const at = keptEdgeAt.get(id);
    if (at === undefined) {
      keptEdgeAt.set(id, keptEdges.length);
      keptEdges.push(e);
    } else {
      keptEdges[at] = e;
    }
  }
  const edges: ModelEdge[] = [];
  for (const e of keptEdges) {
    const source = keptAt[from[e] as number] as number;
    const target = keptAt[to[e] as number] as number;
    const edge = edgeList[e] as GraphSet["edges"][number];
    edges.push({ id: edge.id, type: edge.type, source, target, properties: edge.properties });
    const s = nodes[source] as ModelNode;
    const t = nodes[target] as ModelNode;
    s.degree++;
    s.outDegree++;
    t.degree++;
    t.inDegree++;
  }

  const suggested: SuggestedEdge[] = [];
  for (const edge of suggestedRaw) {
    const source = index.get(edge.from);
    const target = index.get(edge.to);
    if (source === undefined || target === undefined) continue;
    const score = readNumber(edge.properties?.score);
    suggested.push({ id: edge.id, type: edge.type, source, target, score });
  }

  return {
    nodes,
    edges,
    index,
    labels: labelOrder,
    edgeTypes,
    paths,
    suggested,
    total: { nodes: count, edges: edgeList.length - dangling },
    cut: keptCount < count,
    dangling,
    truncated,
    notices,
  };
}

/** Every property key of the model's nodes, sorted, for option pickers. */
export function nodePropertyKeys(model: GraphModel): string[] {
  const keys = new Set<string>();
  for (const node of model.nodes) {
    for (const key of Object.keys(node.properties)) keys.add(key);
  }
  return [...keys].sort();
}

export function edgePropertyKeys(model: GraphModel): string[] {
  const keys = new Set<string>();
  for (const edge of model.edges) {
    for (const key of Object.keys(edge.properties)) keys.add(key);
  }
  return [...keys].sort();
}

export const MIN_NODE_SIZE = 4;
export const MAX_NODE_SIZE = 14;
export const MIN_EDGE_WIDTH = 0.5;
export const MAX_EDGE_WIDTH = 4;

/**
 * Values mapped onto [min, max] by square root, so a hub with 1,000 edges is bigger than one with
 * 10 without hiding everything else. Missing values take the minimum; equal values the middle.
 */
export function scaleValues(values: readonly (number | null)[], min: number, max: number) {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    if (v !== null && v >= 0) {
      if (v < low) low = v;
      if (v > high) high = v;
    }
  }
  const out = new Float32Array(values.length);
  if (!Number.isFinite(low)) {
    out.fill(min);
    return out;
  }
  const a = Math.sqrt(low);
  const span = Math.sqrt(high) - a;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? null;
    out[i] =
      v === null || v < 0
        ? min
        : span === 0
          ? (min + max) / 2
          : min + ((Math.sqrt(v) - a) / span) * (max - min);
  }
  return out;
}

/** Node sizes in px: by degree, by a numeric property, or all the same, within [min, max]. */
export function nodeSizes(
  model: GraphModel,
  sizeBy: string,
  min = MIN_NODE_SIZE,
  max = MAX_NODE_SIZE,
): Float32Array {
  if (sizeBy === "") {
    return new Float32Array(model.nodes.length).fill((min + max) / 3);
  }
  const values =
    sizeBy === "degree"
      ? model.nodes.map((n) => n.degree)
      : model.nodes.map((n) => readNumber(n.properties[sizeBy]));
  return scaleValues(values, min, max);
}

/** Edge widths by a numeric property, or all the thinnest. */
export function edgeWidths(model: GraphModel, widthBy: string): Float32Array {
  if (widthBy === "") {
    return new Float32Array(model.edges.length).fill(1);
  }
  return scaleValues(
    model.edges.map((e) => readNumber(e.properties[widthBy])),
    MIN_EDGE_WIDTH,
    MAX_EDGE_WIDTH,
  );
}

/** Edge times in Unix ms (NaN without one), for the time slider. */
export function edgeTimes(model: GraphModel, property: string): Float64Array {
  const out = new Float64Array(model.edges.length).fill(Number.NaN);
  if (property === "") {
    return out;
  }
  model.edges.forEach((edge, i) => {
    out[i] = readTime(edge.properties[property]) ?? Number.NaN;
  });
  return out;
}
