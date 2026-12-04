import { lifetimeOf } from "../filters/evaluate";
import type { GraphModel } from "../model";
import type { GraphView, Visibility } from "../view";
import type { TimeSource } from "./model";
import { pointOf, scopeOf } from "./series";

/**
 * The difference between two dates A and B (board Graph084, frame 6, decision 6), on the loaded
 * result and with every source set up for the view, each for its own label or edge type: a point
 * in time says from when an element is there, a lifetime when it lives, a time of change
 * ("changed") only that it changed. An element without a time of its own is there as long as it
 * is anywhere: a node always, an edge while both its ends are.
 */

/** What became of an element between A and B. */
export const DIFF = {
  /** There at neither date: not drawn. */
  none: 0,
  /** There at both, unchanged. */
  same: 1,
  /** There at B, not at A. */
  added: 2,
  /** There at A, not at B. */
  removed: 3,
  /** There at both, changed in between. */
  changed: 4,
  /** There only in between: at neither date, so not drawn, but counted. */
  between: 5,
} as const;

export type DiffCode = (typeof DIFF)[keyof typeof DIFF];

export interface DiffCounts {
  added: { nodes: number; edges: number };
  removed: { nodes: number; edges: number };
  changed: { nodes: number; edges: number };
  between: { nodes: number; edges: number };
  /** Elements at neither date and never in between (later than B, for one). */
  outside: { nodes: number; edges: number };
}

export interface DiffOutcome {
  /** Per model node and edge, a `DIFF` code. */
  nodes: Uint8Array;
  edges: Uint8Array;
  counts: DiffCounts;
}

type Span = { from: number; to: number };

const ALWAYS: Span = { from: Number.NEGATIVE_INFINITY, to: Number.POSITIVE_INFINITY };

function intersect(a: Span, b: Span): Span {
  return { from: Math.max(a.from, b.from), to: Math.min(a.to, b.to) };
}

const at = (span: Span, time: number) => span.from <= time && time <= span.to;

/** When each element of the sources' targets lives; elements without a source live always. */
function spans(model: GraphModel, sources: readonly TimeSource[]) {
  const nodes: Span[] = model.nodes.map(() => ALWAYS);
  const edges: Span[] = model.edges.map(() => ALWAYS);
  // Per element the latest time of change.
  const nodeChange = new Float64Array(model.nodes.length).fill(Number.NaN);
  const edgeChange = new Float64Array(model.edges.length).fill(Number.NaN);
  for (const source of sources) {
    const list = source.target.kind === "node" ? nodes : edges;
    const change = source.target.kind === "node" ? nodeChange : edgeChange;
    for (const index of scopeOf(model, source)) {
      if (source.changed === true) {
        const when = pointOf(model, source, index);
        if (when !== null && !(when <= (change[index] as number))) change[index] = when;
        continue;
      }
      let own: Span | null = null;
      if (source.until === undefined) {
        const when = pointOf(model, source, index);
        if (when !== null) own = { from: when, to: Number.POSITIVE_INFINITY };
      } else {
        const life = lifetimeOf(
          model,
          source.target,
          index,
          source.property,
          source.until,
          source.format,
        );
        // A lifetime that ends before it begins tells nothing: the element stays as it is.
        if (life !== null && life !== "unclear") own = life;
      }
      if (own !== null) list[index] = intersect(list[index] as Span, own);
    }
  }
  // An edge lives while it and both its ends live.
  model.edges.forEach((edge, i) => {
    const ends = intersect(nodes[edge.source] ?? ALWAYS, nodes[edge.target] ?? ALWAYS);
    edges[i] = intersect(edges[i] as Span, ends);
  });
  return { nodes, edges, nodeChange, edgeChange };
}

function code(span: Span, change: number, a: number, b: number): DiffCode {
  const inA = at(span, a);
  const inB = at(span, b);
  if (inA && inB) return change > a && change <= b ? DIFF.changed : DIFF.same;
  if (inB) return DIFF.added;
  if (inA) return DIFF.removed;
  return span.from <= span.to && span.from < b && span.to > a ? DIFF.between : DIFF.none;
}

/** The difference from A to B (A after B is read the other way round). */
export function timeDiff(
  model: GraphModel,
  sources: readonly TimeSource[],
  first: number,
  second: number,
): DiffOutcome {
  const a = Math.min(first, second);
  const b = Math.max(first, second);
  const s = spans(model, sources);
  const nodes = Uint8Array.from(s.nodes, (span, i) => code(span, s.nodeChange[i] as number, a, b));
  const edges = Uint8Array.from(s.edges, (span, i) => code(span, s.edgeChange[i] as number, a, b));
  const counts: DiffCounts = {
    added: { nodes: 0, edges: 0 },
    removed: { nodes: 0, edges: 0 },
    changed: { nodes: 0, edges: 0 },
    between: { nodes: 0, edges: 0 },
    outside: { nodes: 0, edges: 0 },
  };
  const tally = (codes: Uint8Array, kind: "nodes" | "edges") => {
    for (const c of codes) {
      if (c === DIFF.added) counts.added[kind]++;
      else if (c === DIFF.removed) counts.removed[kind]++;
      else if (c === DIFF.changed) counts.changed[kind]++;
      else if (c === DIFF.between) counts.between[kind]++;
      else if (c === DIFF.none) counts.outside[kind]++;
    }
  };
  tally(nodes, "nodes");
  tally(edges, "edges");
  return { nodes, edges, counts };
}

/** Per view node and edge the code of its model element; a group takes the strongest of its members. */
export function diffInView(
  view: GraphView,
  diff: DiffOutcome,
): { nodes: Uint8Array; edges: Uint8Array } {
  const nodes = new Uint8Array(view.nodes.length);
  view.nodes.forEach((node, i) => {
    if (node.node >= 0) nodes[i] = diff.nodes[node.node] ?? DIFF.same;
  });
  // A group is there when any member is; its own mark is the members' when they agree.
  const groupCodes = new Map<number, Set<number>>();
  view.nodeOf.forEach((place, m) => {
    if (place < 0 || (view.nodes[place]?.node ?? 0) >= 0) return;
    const set = groupCodes.get(place) ?? new Set<number>();
    set.add(diff.nodes[m] ?? DIFF.same);
    groupCodes.set(place, set);
  });
  for (const [place, codes] of groupCodes) {
    const shown = [...codes].filter((c) => c !== DIFF.none && c !== DIFF.between);
    nodes[place] =
      shown.length === 0 ? DIFF.none : shown.length === 1 ? (shown[0] as number) : DIFF.same;
  }
  const edges = new Uint8Array(view.edges.length);
  view.edges.forEach((edge, i) => {
    edges[i] = edge.edge >= 0 ? (diff.edges[edge.edge] ?? DIFF.same) : DIFF.same;
  });
  return { nodes, edges };
}

/** What the difference draws: what is there at A or B (only what changed, with `onlyChanges`). */
export function diffVisibility(
  codes: { nodes: Uint8Array; edges: Uint8Array },
  view: GraphView,
  onlyChanges: boolean,
): Visibility {
  const keep = (c: number) =>
    c === DIFF.added ||
    c === DIFF.removed ||
    c === DIFF.changed ||
    (c === DIFF.same && !onlyChanges);
  const nodes = Uint8Array.from(codes.nodes, (c) => (keep(c) ? 1 : 0));
  const edges = Uint8Array.from(codes.edges, (c, i) => {
    const edge = view.edges[i];
    if (edge === undefined) return 0;
    // An edge needs both ends drawn, whatever it is itself.
    return keep(c) && nodes[edge.source] === 1 && nodes[edge.target] === 1 ? 1 : 0;
  });
  // With only the changes, the ends of a changed edge stay so the edge can be drawn.
  if (onlyChanges) {
    codes.edges.forEach((c, i) => {
      const edge = view.edges[i];
      if (edge === undefined || c === DIFF.same || !keep(c)) return;
      nodes[edge.source] = 1;
      nodes[edge.target] = 1;
      edges[i] = 1;
    });
  }
  return { nodes, edges };
}

/** What the difference draws faded: what is gone at B (drawn as an outline, frame 6). */
export function diffFaded(codes: { nodes: Uint8Array; edges: Uint8Array }): Visibility {
  return {
    nodes: Uint8Array.from(codes.nodes, (c) => (c === DIFF.removed ? 1 : 0)),
    edges: Uint8Array.from(codes.edges, (c) => (c === DIFF.removed ? 1 : 0)),
  };
}
