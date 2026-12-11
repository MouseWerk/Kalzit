import type { ReactNode } from "react";
import type { Edge, GraphSet, Node, Notice } from "../../../api/generated/shapes";
import type {
  GroupLevel,
  HeldBundle,
  HeldGroup,
  HeldKeyMatch,
  HeldOpened,
  HeldSummary,
} from "../../../features/datasources/heldResults";
import type { HeldViewInput } from "../view";
import type { SavedHeld } from "../viewState";

/**
 * What the canvas draws of a held result (board Graph087, frames 1, 6, 7 and 12), worked out
 * from the server's answers: its groups as one node each, the bundles between them as one edge
 * each, and the nodes of the open groups and the pulled-out nodes one by one. Grouping is a view:
 * the result does not change, and the graph built here never leaves the panel.
 */

/** Node ids of groups: a prefix no node id of a source starts with (a control character). */
const GROUP_NODE = "\u0001group:";
/** Edge ids of bundles. */
const BUNDLE_EDGE = "\u0001bundle:";

/** What the person opened in a held result's overview. */
export interface HeldState {
  levels: GroupLevel[];
  /** Groups shown divided by their next level (they do not fit the free places). */
  expand: string[];
  /** Groups whose nodes are drawn: within `max` places; `partial` takes the best connected. */
  open: OpenGroup[];
  /** Nodes pulled out of closed groups, with the group path the search named. */
  pulled: PulledNode[];
  /** The edges still free when the last node was pulled out (the pulled request's budget). */
  pulledEdges?: number;
  /** The group opened or divided last, which the path above the canvas leads to. */
  trail: string | null;
}

export interface OpenGroup {
  group: string;
  max: number;
  partial: boolean;
  /** The edges still free when it was opened; the server leaves out what is beyond. */
  edges?: number;
}

export interface PulledNode {
  id: string;
  path: string[];
}

export const DEFAULT_LEVELS: GroupLevel[] = [{ by: "label" }];

export function initialHeld(levels: GroupLevel[] = DEFAULT_LEVELS): HeldState {
  return { levels, expand: [], open: [], pulled: [], trail: null };
}

/** The handles the canvas calls for a held result's groups and pulled-out nodes. */
export interface HeldCanvas {
  view: HeldViewInput;
  open: (group: string) => void;
  close: (group: string) => void;
  /** Puts a pulled-out node back into its group; `name` is its caption, for the history. */
  pullBack: (nodeId: string, name: string) => void;
  isPulled: (nodeId: string) => boolean;
  /** What the person opened, to keep in their view state; null: as the panel opens it. */
  saved: SavedHeld | null;
  /**
   * Puts a kept state back (null: the panel's own), with pulled-out nodes found by key values
   * (an exploration's) besides those kept by id.
   */
  restore: (saved: SavedHeld | null, keys?: readonly HeldKeyMatch[]) => void;
  /**
   * The tables of the held result (frame 14), drawn in place of the graph's own tables; null
   * where they cannot be read (a snapshot keeps only what was drawn).
   */
  table: (() => ReactNode) | null;
  /** G: opens "Gruppen" (frame 25). */
  openLevels: () => void;
  /**
   * The canvas hands over how it records a step of its history, so Ctrl+Z takes back opening,
   * closing and pulling out like every step on the canvas (frames 6 and 25); null when it goes.
   */
  setRecorder: (record: StepRecorder | null) => void;
}

/** Records a step of the canvas's history: its words, how to take it back and to apply it again. */
export type StepRecorder = (label: string, undo: () => void, redo: () => void) => void;

export function groupNodeId(group: string): string {
  return `${GROUP_NODE}${group}`;
}

/** The id of a top-level group by label, as the server names it (`g:` and the label). */
export function labelGroupId(label: string): string {
  let out = "g:";
  for (const c of label) {
    const code = c.codePointAt(0) ?? 0;
    if (c === "%" || c === "/" || c === "=" || c === "~" || code < 0x20 || code === 0x7f) {
      out += [...new TextEncoder().encode(c)]
        .map((b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`)
        .join("");
    } else out += c;
  }
  return out;
}

/** The label a group stands under: the first step of its id (`g:Kunde/land=DE`), decoded. */
export function rootLabel(group: string): string | null {
  const first = group.slice(2).split("/")[0] ?? "";
  if (first === "" || first.startsWith("~")) return null;
  try {
    return decodeURIComponent(first);
  } catch {
    return first;
  }
}

/** The groups a group lies in, top first, and itself: `g:A`, `g:A/x=1`, `g:A/x=1/y=2`. */
export function ancestry(group: string): string[] {
  const steps = group.split("/");
  return steps.map((_, i) => steps.slice(0, i + 1).join("/"));
}

/** Whether `group` lies inside `parent` (not itself). */
export function isBelow(group: string, parent: string): boolean {
  return group.startsWith(`${parent}/`);
}

/** Words for a group's name, in the UI's language. */
export interface GroupWords {
  /** "14 weitere" */
  other: (values: number) => string;
  /** "Weitere": the group of the rest where its count is not known (a search hit's path). */
  rest: () => string;
  /** "ohne land", or "Ohne Label" for the label level (`key` undefined). */
  none: (key: string | undefined) => string;
  /** "3 bis 9" */
  range: (min: number, max: number) => string;
  /** "Kunde (78.400)", with what is open or pulled out of it, or "31.360 von 78.400" match. */
  caption: (
    name: string,
    nodes: number,
    state: { open: boolean; pulled: number; matched?: number | undefined },
  ) => string;
  /** "Community 3": a community by its place in size. */
  community: (place: string) => string;
  /** "Komponente 3": what hangs together, by its place in size. */
  component: (place: string) => string;
}

/** The name of a group as its disc and the path show it. */
export function groupName(group: HeldGroup, words: GroupWords): string {
  switch (group.kind) {
    case "other":
      return words.other(group.values ?? 0);
    case "none":
      return words.none(group.key);
    case "range":
      return group.min === undefined || group.max === undefined
        ? group.caption
        : words.range(group.min, group.max);
    case "community":
      return words.community(group.caption);
    case "component":
      return words.component(group.caption);
    default:
      return group.caption;
  }
}

/** Places taken on the canvas: one per drawn group, one per drawn node. */
export function placesTaken(summary: HeldSummary | null, nodes: number): number {
  return (summary?.groups.length ?? 0) + nodes;
}

/**
 * What opens still on their way take (the whole draw limit, D13): a group's nodes within its
 * places and its inner edges within its edges, and the pulled-out nodes, counted before they
 * arrive so a quick second open cannot pass the limit.
 */
export function pendingDraw(
  summary: HeldSummary | null,
  open: readonly OpenGroup[],
  loaded: readonly boolean[],
  pulled: number,
): { nodes: number; edges: number } {
  let nodes = pulled;
  let edges = 0;
  open.forEach((o, i) => {
    if (loaded[i] === true) return;
    const group = summary?.groups.find((g) => g.id === o.group);
    nodes += Math.min(group?.nodes ?? o.max, o.max);
    edges += Math.min(group?.innerEdges ?? 0, o.edges ?? Number.POSITIVE_INFINITY);
  });
  return { nodes, edges };
}

/** What opening a group does with the free places (frames 6, 7 and 9). */
export type OpenPlan =
  | { kind: "open"; max: number }
  | { kind: "divide" }
  | { kind: "tooLarge"; free: number }
  | { kind: "full"; free: number };

/**
 * Opening a group: its nodes when they fit the free places (its own disc frees one); its next
 * level when they do not and it has one; else the question what to do (frame 9).
 */
export function planOpen(group: HeldGroup, limit: number, taken: number): OpenPlan {
  const free = Math.max(0, limit - taken + 1);
  if (group.nodes <= free) return { kind: "open", max: free };
  if (group.hasNext) return { kind: "divide" };
  return free <= 1 ? { kind: "full", free } : { kind: "tooLarge", free };
}

/** The drawn graph of a held result: groups, bundles and the opened and pulled-out nodes. */
export interface Composed {
  graph: GraphSet;
  view: HeldViewInput;
  /** Real nodes drawn, each once. */
  nodes: number;
}

/**
 * One answer drawn on the canvas: the nodes of an open group (`group`), the pulled-out nodes
 * (`group` null), or the edges between two open groups (`between`).
 */
export interface OpenedPart {
  group: string | null;
  between?: readonly [string, string] | undefined;
  data: HeldOpened;
}

/** Edges between two open groups are drawn as bundled arcs from this many on (D15, frame 20). */
export const ARC_FROM = 2_000;

/** How the edges between open groups are drawn: bundled from `from` on, or never (`on` false). */
export interface ArcRule {
  on: boolean;
  from: number;
}

export const DEFAULT_ARCS: ArcRule = { on: true, from: ARC_FROM };

/**
 * Builds the graph the canvas draws from the server's summary and the opened nodes. Groups and
 * bundles get ids no source uses; their labels are the label they stand under, so a group takes
 * the colour and shape of its label. An opened node belongs to the ring of the group it was
 * opened from; edges between two open groups join only nodes that are drawn, and run as bundled
 * arcs when there are at least `arcs.from` of them (frame 11).
 */
export function compose(
  summary: HeldSummary,
  opened: readonly OpenedPart[],
  state: HeldState,
  base: { schema: GraphSet["schema"]; notices?: Notice[] | undefined },
  words: GroupWords,
  arcs: ArcRule = DEFAULT_ARCS,
): Composed {
  const open = new Set(state.open.map((o) => o.group));
  const pulledIn = new Map<string, number>();
  for (const pulled of state.pulled) {
    for (const group of pulled.path) pulledIn.set(group, (pulledIn.get(group) ?? 0) + 1);
  }
  const groups = new Map<
    string,
    { group: string; members: number; caption: string; open: boolean }
  >();
  const nodes: Node[] = [];
  for (const group of summary.groups) {
    const id = groupNodeId(group.id);
    const label = rootLabel(group.id);
    const isOpen = open.has(group.id);
    const pulled = isOpen ? 0 : (pulledIn.get(group.id) ?? 0);
    groups.set(id, {
      group: group.id,
      members: group.nodes,
      caption: words.caption(groupName(group, words), group.nodes, {
        open: isOpen,
        pulled,
        matched: group.matched,
      }),
      open: isOpen,
    });
    nodes.push({ id, labels: label === null ? [] : [label], properties: {} });
  }
  const bundles = new Map<string, number>();
  const edges: Edge[] = [];
  for (const bundle of summary.bundles) {
    const id = `${BUNDLE_EDGE}${bundle.from}>${bundle.to}`;
    bundles.set(id, bundle.edges);
    edges.push({
      id,
      type: bundleTypes(bundle),
      from: groupNodeId(bundle.from),
      to: groupNodeId(bundle.to),
      properties: {},
    });
  }
  const seen = new Set<string>();
  const seenEdges = new Set<string>();
  // With dimming filters: what does not match is drawn faded (board Graph084, decision 9).
  const fadedNodes = new Set<string>();
  const fadedEdges = new Set<string>();
  const members = new Map<string, string>();
  for (const part of opened) {
    for (const id of part.data.fadedNodes) fadedNodes.add(id);
    for (const id of part.data.fadedEdges) fadedEdges.add(id);
    if (part.between !== undefined) continue;
    for (const node of part.data.nodes) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      nodes.push(node);
      if (part.group !== null && open.has(part.group)) members.set(node.id, part.group);
    }
    for (const edge of part.data.edges) {
      if (seenEdges.has(edge.id)) continue;
      seenEdges.add(edge.id);
      edges.push(edge);
    }
  }
  const arcEdges = new Map<string, readonly [string, string]>();
  for (const part of opened) {
    const pair = part.between;
    if (pair === undefined || !open.has(pair[0]) || !open.has(pair[1])) continue;
    const bundled = arcs.on && part.data.edgesOf >= arcs.from;
    for (const edge of part.data.edges) {
      // Only between nodes that are drawn: a group opened in part leaves some out.
      if (seenEdges.has(edge.id) || !seen.has(edge.from) || !seen.has(edge.to)) continue;
      seenEdges.add(edge.id);
      edges.push(edge);
      if (bundled) arcEdges.set(edge.id, pair);
    }
  }
  const graph: GraphSet = {
    nodes,
    edges,
    schema: base.schema,
    ...(base.notices === undefined || base.notices.length === 0 ? {} : { notices: base.notices }),
  };
  const faded =
    fadedNodes.size === 0 && fadedEdges.size === 0
      ? {}
      : { faded: { nodes: fadedNodes, edges: fadedEdges } };
  return {
    graph,
    view: { groups, bundles, members, arcs: arcEdges, ...faded },
    nodes: seen.size,
  };
}

/**
 * The pairs of open groups whose edges between them are asked for, each with the edges it may
 * bring: the edges free when the later of the two was opened, less that group's own, shared
 * among the groups open before it that it is joined to. Worked out from the state alone, so a
 * request stays the same while answers arrive.
 */
export function betweenPairs(
  summary: HeldSummary | null,
  open: readonly OpenGroup[],
  edgeLimit: number,
): { pair: readonly [string, string]; maxEdges: number }[] {
  if (summary === null || open.length < 2) return [];
  const joined = new Set<string>();
  for (const bundle of summary.bundles) {
    joined.add(`${bundle.from}>${bundle.to}`);
    joined.add(`${bundle.to}>${bundle.from}`);
  }
  const out: { pair: readonly [string, string]; maxEdges: number }[] = [];
  open.forEach((later, i) => {
    const earlier = open.slice(0, i).filter((o) => joined.has(`${o.group}>${later.group}`));
    if (earlier.length === 0) return;
    const free = later.edges ?? edgeLimit;
    const inner = summary.groups.find((g) => g.id === later.group)?.innerEdges ?? 0;
    const share = Math.floor(Math.max(0, free - Math.min(inner, free)) / earlier.length);
    for (const o of earlier) out.push({ pair: [o.group, later.group], maxEdges: share });
  });
  return out;
}

/** The edge types of a bundle, the most frequent first. */
function bundleTypes(bundle: HeldBundle): string {
  return Object.entries(bundle.types)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([type]) => type)
    .join(", ");
}

/** The open or divided groups a new overview no longer has (frame 15: a line says what is gone). */
export function missingGroups(state: HeldState, summary: HeldSummary): string[] {
  const drawn = new Set(summary.groups.map((g) => g.id));
  // A divided group is not drawn itself: its parts are, below it.
  const divided = (id: string) => summary.groups.some((g) => isBelow(g.id, id));
  return [
    ...state.open.map((o) => o.group).filter((id) => !drawn.has(id)),
    ...state.expand.filter((id) => !drawn.has(id) && !divided(id)),
  ];
}

/** How a result read again compares with the one before (frame 17, "Neu gelesen"). */
export function rereadChange(
  before: number,
  after: number,
): { kind: "more" | "fewer" | "same"; by: number } {
  if (after > before) return { kind: "more", by: after - before };
  if (after < before) return { kind: "fewer", by: before - after };
  return { kind: "same", by: 0 };
}

/** The state after a summary of other levels or another read: what is gone is let go. */
export function prune(state: HeldState, summary: HeldSummary): HeldState {
  const drawn = new Set(summary.groups.map((g) => g.id));
  const open = state.open.filter((o) => drawn.has(o.group));
  return open.length === state.open.length ? state : { ...state, open };
}

/** Closes everything below `group` (the path's crumb), or everything with `null` ("Alle"). */
export function closeBelow(state: HeldState, group: string | null): HeldState {
  const keep = (id: string) => group !== null && !isBelow(id, group);
  return {
    ...state,
    expand: state.expand.filter(keep),
    open: state.open.filter((o) => keep(o.group)),
    pulled: group === null ? [] : state.pulled,
    trail: group,
  };
}

/** Closes one open group, or one divided group with everything below it. */
export function closeGroup(state: HeldState, group: string): HeldState {
  const gone = (id: string) => id === group || isBelow(id, group);
  return {
    ...state,
    expand: state.expand.filter((id) => !gone(id)),
    open: state.open.filter((o) => !gone(o.group)),
    trail: state.trail !== null && gone(state.trail) ? null : state.trail,
  };
}
