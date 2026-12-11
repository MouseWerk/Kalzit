import type { GraphModel } from "./model";
import { MAX_EDGE_WIDTH, MAX_NODE_SIZE, MIN_EDGE_WIDTH, MIN_NODE_SIZE, scaleValues } from "./model";
import type { NodeShape } from "./shapes";

/**
 * What a graph panel draws: the model's nodes one by one, or, for large graphs, groups of nodes
 * with the same label ("clusters") until a group is opened. Layout, renderer, keyboard and the
 * table all work on this, so a cluster behaves like one node everywhere.
 */

export interface ViewNode {
  key: string;
  /** Model node index, or -1 for a cluster. */
  node: number;
  /** Label index the cluster stands for; -1 for a single node. */
  cluster: number;
  caption: string;
  /**
   * Palette index, -1 for the neutral color, or a step of the panel's ramp (`rampGroup`) when
   * nodes are colored by a number property.
   */
  group: number;
  size: number;
  /** The shape of the node's (or the cluster's) label (shapes.ts). */
  shape: NodeShape;
  /** Nodes a cluster stands for (1 for a node). */
  members: number;
  /** The group id of a held result's group this node stands for (board Graph087). */
  held?: string;
  /** Whether that group is open: its nodes are drawn inside its ring. */
  heldOpen?: boolean;
  /** The view index of the open group (its ring) a node of a held result was opened from. */
  within?: number;
}

export interface ViewEdge {
  key: string;
  /** View node indexes. */
  source: number;
  target: number;
  width: number;
  /** Model edge index, or -1 for edges merged between clusters. */
  edge: number;
  /** Model edges this one stands for. */
  count: number;
  /** The edge's type, for its label; "" for edges merged between clusters. */
  type: string;
  /**
   * The rings (view indexes) of two open groups of a held result this edge runs between, when
   * the edges between them are drawn as bundled arcs (board Graph087, frame 11).
   */
  arc?: readonly [number, number];
}

/** The result's node id of a view key (`n:<id>`); null for the key of a group (`c:<label>`). */
export function nodeIdOfKey(key: string): string | null {
  return key.startsWith("n:") ? key.slice(2) : null;
}

export interface GraphView {
  nodes: ViewNode[];
  edges: ViewEdge[];
  /** Model node index to its view node. */
  nodeOf: Int32Array;
  /** Model edge index to its view edge, -1 when it is inside a cluster. */
  edgeOf: Int32Array;
  clustered: boolean;
}

export interface ViewInput {
  sizes: Float32Array;
  widths: Float32Array;
  /** Palette group per model node. */
  groups: Int32Array;
  /** Group nodes by label. */
  cluster: boolean;
  /** Label indexes of clusters the user opened. */
  open: ReadonlySet<number>;
  /** Caption of a cluster: its label and how many nodes it holds. */
  clusterCaption: (label: string, members: number) => string;
  /** The name of nodes without a label. */
  unlabelled: string;
  /** The palette group of a cluster, by its label index (default: the label index). */
  labelGroup?: (label: number) => number;
  /** The shape of a label, by its label index (default: a circle for every label). */
  labelShape?: (label: number) => NodeShape;
  /** The groups and bundles of a held result, drawn as clusters and merged edges. */
  held?: HeldViewInput | null;
}

/**
 * A held result's overview in the graph the panel draws (board Graph087): its groups are nodes
 * of the graph that stand for many, its bundles edges that stand for many. Drawn as clusters, so
 * layout, renderer, keyboard and table treat them as the label groups.
 */
export interface HeldViewInput {
  /** By node id: the group, the nodes it stands for, its caption and whether it is open. */
  groups: ReadonlyMap<string, { group: string; members: number; caption: string; open: boolean }>;
  /** By edge id: the edges a bundle stands for. */
  bundles: ReadonlyMap<string, number>;
  /** With dimming filters: drawn nodes and edges (by id) that do not match, drawn faded. */
  faded?: { nodes: ReadonlySet<string>; edges: ReadonlySet<string> };
  /** By node id: the open group a node was opened from (absent for pulled-out nodes). */
  members?: ReadonlyMap<string, string>;
  /** By edge id: the two open groups whose edges between them are drawn as bundled arcs. */
  arcs?: ReadonlyMap<string, readonly [string, string]>;
}

/** The group of a ramp step (0 to 4): below -1, so it is neither a palette index nor neutral. */
export function rampGroup(step: number): number {
  return -2 - step;
}

/** The ramp step of a group, or null when the group is a palette index or neutral. */
export function rampStep(group: number): number | null {
  return group <= -2 ? -2 - group : null;
}

export function buildView(model: GraphModel, input: ViewInput): GraphView {
  const nodes: ViewNode[] = [];
  const nodeOf = new Int32Array(model.nodes.length).fill(-1);
  const clusterIndex = new Map<number, number>();
  const clusterMembers: number[] = [];

  const heldMembers: number[] = [];
  // The view index of each held group, by its group id: the ring its opened nodes lie in.
  const heldAt = new Map<string, number>();
  model.nodes.forEach((node, i) => {
    const held = input.held?.groups.get(node.id);
    if (held !== undefined) {
      nodeOf[i] = nodes.length;
      heldMembers.push(nodes.length);
      heldAt.set(held.group, nodes.length);
      nodes.push({
        key: `h:${held.group}`,
        node: -1,
        cluster: node.label,
        caption: held.caption,
        group: node.label < 0 ? -1 : (input.labelGroup?.(node.label) ?? node.label),
        size: MIN_NODE_SIZE,
        shape: input.labelShape?.(node.label) ?? "circle",
        members: held.members,
        held: held.group,
        heldOpen: held.open,
      });
      return;
    }
    const grouped = input.cluster && !input.open.has(node.label);
    if (!grouped) {
      nodeOf[i] = nodes.length;
      nodes.push({
        key: `n:${node.id}`,
        node: i,
        cluster: -1,
        caption: node.caption,
        group: input.groups[i] ?? -1,
        size: input.sizes[i] ?? MIN_NODE_SIZE,
        shape: input.labelShape?.(node.label) ?? "circle",
        members: 1,
      });
      return;
    }
    let at = clusterIndex.get(node.label);
    if (at === undefined) {
      at = nodes.length;
      clusterIndex.set(node.label, at);
      clusterMembers.push(at);
      nodes.push({
        key: `c:${node.label}`,
        node: -1,
        cluster: node.label,
        caption: "",
        group: node.label < 0 ? -1 : (input.labelGroup?.(node.label) ?? node.label),
        size: MIN_NODE_SIZE,
        shape: input.labelShape?.(node.label) ?? "circle",
        members: 0,
      });
    }
    nodeOf[i] = at;
    (nodes[at] as ViewNode).members++;
  });

  // Opened nodes of a held result lie in the ring of the group they were opened from.
  const members = input.held?.members;
  if (members !== undefined && members.size > 0) {
    for (const view of nodes) {
      if (view.node < 0) continue;
      const group: string | undefined = members.get(model.nodes[view.node]?.id ?? "");
      const ring: number | undefined = group === undefined ? undefined : heldAt.get(group);
      if (ring !== undefined && nodes[ring]?.heldOpen === true) view.within = ring;
    }
  }

  if (clusterMembers.length > 0 || heldMembers.length > 0) {
    const all = [...clusterMembers, ...heldMembers];
    const sizes = scaleValues(
      all.map((at) => (nodes[at] as ViewNode).members),
      MIN_NODE_SIZE * 2,
      MAX_NODE_SIZE * 1.5,
    );
    all.forEach((at, i) => {
      const view = nodes[at] as ViewNode;
      view.size = sizes[i] ?? MAX_NODE_SIZE;
      if (view.held !== undefined) return;
      view.caption = input.clusterCaption(
        model.labels[view.cluster] ?? input.unlabelled,
        view.members,
      );
    });
  }

  const edges: ViewEdge[] = [];
  const edgeOf = new Int32Array(model.edges.length).fill(-1);
  const merged = new Map<string, number>();
  model.edges.forEach((edge, i) => {
    const source = nodeOf[edge.source] as number;
    const target = nodeOf[edge.target] as number;
    const sourceNode = nodes[source] as ViewNode;
    const targetNode = nodes[target] as ViewNode;
    if (sourceNode.node >= 0 && targetNode.node >= 0) {
      edgeOf[i] = edges.length;
      const pair = input.held?.arcs?.get(edge.id);
      const from = pair === undefined ? undefined : heldAt.get(pair[0]);
      const to = pair === undefined ? undefined : heldAt.get(pair[1]);
      edges.push({
        key: `e:${edge.id}`,
        source,
        target,
        width: input.widths[i] ?? 1,
        edge: i,
        count: 1,
        type: edge.type,
        ...(from === undefined || to === undefined ? {} : { arc: [from, to] as const }),
      });
      return;
    }
    if (source === target) {
      // Inside one cluster: nothing to draw.
      return;
    }
    const key = `m:${source}>${target}`;
    let at = merged.get(key);
    if (at === undefined) {
      at = edges.length;
      merged.set(key, at);
      edges.push({ key, source, target, width: 1, edge: -1, count: 0, type: "" });
    }
    edgeOf[i] = at;
    (edges[at] as ViewEdge).count += input.held?.bundles.get(edge.id) ?? 1;
  });
  if (merged.size > 0) {
    const ats = [...merged.values()];
    const widths = scaleValues(
      ats.map((at) => (edges[at] as ViewEdge).count),
      MIN_EDGE_WIDTH * 2,
      MAX_EDGE_WIDTH,
    );
    ats.forEach((at, i) => {
      (edges[at] as ViewEdge).width = widths[i] ?? 1;
    });
  }

  return { nodes, edges, nodeOf, edgeOf, clustered: clusterMembers.length > 0 };
}

/** Whether the network groups nodes: always, never, or above either automatic threshold. */
export function shouldCluster(
  mode: "auto" | "label" | "off",
  size: { nodes: number; edges: number },
  limits: { nodes: number; edges: number },
) {
  return (
    mode === "label" ||
    (mode === "auto" && (size.nodes > limits.nodes || size.edges > limits.edges))
  );
}

export interface Visibility {
  nodes: Uint8Array;
  edges: Uint8Array;
}

/** Everything visible: without a time slider, or with the slider at the end. */
export function allVisible(view: GraphView): Visibility {
  return {
    nodes: new Uint8Array(view.nodes.length).fill(1),
    edges: new Uint8Array(view.edges.length).fill(1),
  };
}

/**
 * The graph at time `at`: edges with a timestamp after it are hidden, and so are nodes whose
 * every timestamped edge is hidden. Edges without a timestamp always show, so do nodes without
 * timestamped edges, since nothing says when they appear.
 */
export function visibleAt(
  model: GraphModel,
  view: GraphView,
  times: Float64Array,
  at: number,
): Visibility {
  const edgeShown = new Uint8Array(view.edges.length);
  // Per model node: 0 no timed edge, 1 only later ones, 2 at least one shown.
  const nodeState = new Uint8Array(model.nodes.length);
  for (let i = 0; i < model.edges.length; i++) {
    const time = times[i] as number;
    const edge = model.edges[i] as GraphModel["edges"][number];
    const timed = !Number.isNaN(time);
    const shown = !timed || time <= at;
    const v = view.edgeOf[i] as number;
    if (shown && v >= 0) edgeShown[v] = 1;
    if (timed) {
      const mark = shown ? 2 : 1;
      if ((nodeState[edge.source] as number) < mark) nodeState[edge.source] = mark;
      if ((nodeState[edge.target] as number) < mark) nodeState[edge.target] = mark;
    }
  }
  const nodeShown = new Uint8Array(view.nodes.length);
  for (let i = 0; i < model.nodes.length; i++) {
    if (nodeState[i] !== 1) nodeShown[view.nodeOf[i] as number] = 1;
  }
  // An edge needs both ends.
  view.edges.forEach((edge, i) => {
    if (nodeShown[edge.source] === 0 || nodeShown[edge.target] === 0) edgeShown[i] = 0;
  });
  return { nodes: nodeShown, edges: edgeShown };
}

/** Sorted distinct edge times, for the slider's steps. */
export function timeSteps(times: Float64Array): number[] {
  const set = new Set<number>();
  for (const time of times) {
    if (!Number.isNaN(time)) set.add(time);
  }
  return [...set].sort((a, b) => a - b);
}

/** Labels shown at the fitted zoom; zooming in by a factor shows that factor squared more. */
export const LABEL_BUDGET = 40;

/** Rank per view node by size (then by order), the order labels appear in as one zooms in. */
export function labelRanks(view: GraphView): Int32Array {
  const order = view.nodes.map((_, i) => i);
  order.sort(
    (a, b) => (view.nodes[b] as ViewNode).size - (view.nodes[a] as ViewNode).size || a - b,
  );
  const rank = new Int32Array(view.nodes.length);
  order.forEach((node, i) => {
    rank[node] = i;
  });
  return rank;
}

/**
 * Whether a node's label may show at a camera ratio (1 is the whole graph, 0.5 twice as close):
 * the LABEL_BUDGET best connected first, more as one zooms in. Clusters always carry their label.
 */
export function labelAllowed(
  rank: number,
  cameraRatio: number,
  isCluster: boolean,
  budget: number = LABEL_BUDGET,
): boolean {
  if (isCluster) {
    return true;
  }
  const ratio = Math.max(cameraRatio, 1e-3);
  return rank < budget / (ratio * ratio);
}

/** Panel area in px² per label at the fitted zoom: a panel of 800 x 400 px carries the full budget. */
const AREA_PER_LABEL = 8_000;
/** Labels a panel shows at the fitted zoom however small it is. */
const LABEL_BUDGET_MIN = 6;

/**
 * The label budget of a panel of this size (px): LABEL_BUDGET for a large panel, fewer for a
 * small one, so a short panel does not try to fit as many names as a tall one.
 */
export function labelBudgetFor(width: number, height: number): number {
  if (!(width > 0 && height > 0)) return LABEL_BUDGET;
  const fits = Math.floor((width * height) / AREA_PER_LABEL);
  return Math.max(LABEL_BUDGET_MIN, Math.min(LABEL_BUDGET, fits));
}
