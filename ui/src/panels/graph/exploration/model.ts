import { isRecord } from "../../../api/client";
import type { Edge, GraphSet, Node } from "../../../api/generated/shapes";
import type { Direction } from "../adapter";
import { readSavedHeld, type SavedHeld } from "../held/saved";
import type { PanelViewState } from "../viewState";

/**
 * An exploration ("Erkundung", board Graph084, frames 11 to 13; docs/api/explorations.md): the
 * explorer's steps, the key each label's nodes are found again by, the nodes the steps and the
 * view name, and the view. It is stored in the analysis model as `exploration`.
 */
export interface Exploration {
  datasourceId: string;
  /** Per label, the property its nodes are found by; null: the internal id. */
  keys: Record<string, string | null>;
  nodes: NodeRef[];
  steps: StoredStep[];
  view: ExplorationView;
}

export type KeyValue = string | number | boolean;

export interface NodeRef {
  /** The node's id when the exploration was saved. */
  id: string;
  label: string;
  /** The key's value; absent when the label's key is the internal id. */
  value?: KeyValue;
  caption?: string;
}

export interface StoredStep {
  node: string;
  limit: number;
  skip?: number;
  types?: string[];
  direction?: Direction;
}

export interface HiddenEdge {
  from: string;
  to: string;
  type: string;
}

/** Zoom and section of the canvas (frame 11: "Zoom und Ausschnitt gehören dazu"). */
export interface ExplorationCamera {
  x: number;
  y: number;
  ratio: number;
}

export interface ExplorationView {
  positions?: { id: string; x: number; y: number }[];
  pinned?: string[];
  selected?: string[];
  hidden?: string[];
  hiddenEdges?: HiddenEdge[];
  camera?: ExplorationCamera;
  /**
   * A held result's levels, open and divided groups (their ids name labels and values) and
   * pulled-out nodes, by the ids of `nodes` (board Graph087, frame 16).
   */
  held?: SavedHeld;
}

/** A camera as the server keeps it: finite coordinates and a positive ratio; else none. */
function cameraOf(value: unknown): ExplorationCamera | undefined {
  if (!isRecord(value)) return undefined;
  const { x, y, ratio } = value;
  if (typeof x !== "number" || typeof y !== "number" || typeof ratio !== "number") return undefined;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(ratio) || ratio <= 0) {
    return undefined;
  }
  return { x, y, ratio };
}

/** The server's bounds (`crate::explorations`): longer names and more nodes are not kept. */
export const MAX_TEXT_CHARS = 512;
export const MAX_NODES = 20_000;
export const MAX_STEP_LIMIT = 200;

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && [...value].length <= MAX_TEXT_CHARS;
}

/**
 * A property value a node can be found by: text, a number, true or false, or an int64 the source
 * sent as `{"$type": "int64", "value": "..."}` (kept as that text's number when it is exact).
 */
export function keyValue(value: unknown): KeyValue | null {
  if (typeof value === "string") return [...value].length <= MAX_TEXT_CHARS ? value : null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (isRecord(value) && value.$type === "int64" && typeof value.value === "string") {
    const n = Number(value.value);
    return Number.isSafeInteger(n) ? n : value.value;
  }
  return null;
}

function sameValue(a: unknown, b: KeyValue): boolean {
  const value = keyValue(a);
  return value !== null && (value === b || String(value) === String(b));
}

/** The label a node is keyed under: its first. */
export function labelOf(node: Node): string {
  return node.labels[0] ?? "";
}

/** What the save dialog suggests for one label (frame 13, "Wiederfinden über"). */
export interface KeySuggestion {
  label: string;
  /** The suggested property, or null for the internal id. */
  key: string | null;
  /** Properties set and unique for every loaded node of the label, best first. */
  unique: string[];
  /** Loaded nodes of the label. */
  nodes: number;
}

/** Names that usually are keys, tried first. */
const KEY_NAMES = ["id", "uuid", "key", "code", "sku", "number", "nr", "email", "name"];

function keyRank(name: string): number {
  const lower = name.toLowerCase();
  const exact = KEY_NAMES.indexOf(lower);
  if (exact >= 0) return exact;
  const part = KEY_NAMES.findIndex((k) => lower.endsWith(k) || lower.startsWith(k));
  return part >= 0 ? KEY_NAMES.length + part : KEY_NAMES.length * 2;
}

/**
 * Per label of `nodes`, the properties set and unique for every loaded node, and the one to
 * suggest. Kalzit sees no uniqueness constraints in the schema here, so the loaded nodes decide;
 * a label without such a property is found by the internal id, which the dialog warns about.
 */
export function suggestKeys(
  nodes: readonly Node[],
  chosen: Readonly<Record<string, string | null>> = {},
): KeySuggestion[] {
  const byLabel = new Map<string, Node[]>();
  for (const node of nodes) {
    const label = labelOf(node);
    if (!text(label)) continue;
    const list = byLabel.get(label) ?? [];
    list.push(node);
    byLabel.set(label, list);
  }
  const out: KeySuggestion[] = [];
  for (const [label, list] of [...byLabel].sort(([a], [b]) => a.localeCompare(b))) {
    const names = new Set<string>();
    for (const node of list) for (const name of Object.keys(node.properties)) names.add(name);
    const unique = [...names]
      .filter((name) => {
        if (!text(name)) return false;
        const seen = new Set<string>();
        for (const node of list) {
          const value = keyValue(node.properties[name]);
          if (value === null) return false;
          const id = `${typeof value}:${String(value)}`;
          if (seen.has(id)) return false;
          seen.add(id);
        }
        return true;
      })
      .sort((a, b) => keyRank(a) - keyRank(b) || a.localeCompare(b));
    const wanted = chosen[label];
    const key =
      wanted === null
        ? null
        : wanted !== undefined && unique.includes(wanted)
          ? wanted
          : (unique[0] ?? null);
    out.push({ label, key, unique, nodes: list.length });
  }
  return out;
}

/** One loaded step of the explorer, as much as is stored of it. */
export interface CapturedStep {
  nodeId: string;
  limit: number;
  skip: number;
  types: readonly string[];
  direction: Direction;
}

/**
 * The exploration of what is on screen: the steps, and the view by the ids of the nodes in it.
 * Nodes not loaded (a pin of a step taken back) cannot be keyed and are left out, with what names
 * them. `caption` gives a node's caption for the warning when it is missing later.
 */
export function captureExploration(input: {
  datasourceId: string;
  keys: Readonly<Record<string, string | null>>;
  steps: readonly CapturedStep[];
  view: PanelViewState;
  /** Where the canvas's camera is; null before the first draw. */
  camera?: { x: number; y: number; ratio: number } | null;
  node: (id: string) => Node | undefined;
  edge: (id: string) => Edge | undefined;
  caption: (node: Node) => string;
}): Exploration {
  const refs = new Map<string, NodeRef>();
  const keys: Record<string, string | null> = {};
  function ref(id: string): boolean {
    if (refs.has(id)) return true;
    if (refs.size >= MAX_NODES || !text(id)) return false;
    const node = input.node(id);
    if (node === undefined) return false;
    const label = labelOf(node);
    if (!text(label)) return false;
    const key = input.keys[label] ?? null;
    const entry: NodeRef = { id, label };
    if (key !== null) {
      const value = keyValue(node.properties[key]);
      // A node without the label's key cannot be found again: left out.
      if (value === null) return false;
      entry.value = value;
    }
    const caption = input.caption(node);
    if (text(caption)) entry.caption = caption;
    keys[label] = key;
    refs.set(id, entry);
    return true;
  }
  const steps: StoredStep[] = input.steps
    .filter((step) => ref(step.nodeId))
    .map((step) => ({
      node: step.nodeId,
      limit: Math.max(1, Math.min(MAX_STEP_LIMIT, step.limit)),
      ...(step.skip > 0 ? { skip: step.skip } : {}),
      ...(step.types.length > 0 ? { types: [...step.types] } : {}),
      direction: step.direction,
    }));
  const keepIds = (list: readonly string[]) => [...new Set(list)].filter(ref);
  const view: ExplorationView = {};
  const positions = input.view.positions.filter((p) => ref(p.id));
  if (positions.length > 0) view.positions = positions.map(({ id, x, y }) => ({ id, x, y }));
  const pinned = keepIds(input.view.pinned);
  if (pinned.length > 0) view.pinned = pinned;
  const selected = keepIds(input.view.selected);
  if (selected.length > 0) view.selected = selected;
  const hidden = keepIds(input.view.hidden);
  if (hidden.length > 0) view.hidden = hidden;
  const seenEdges = new Set<string>();
  const hiddenEdges = input.view.hiddenEdges.flatMap((id) => {
    const edge = input.edge(id);
    if (edge === undefined || !text(edge.type) || !ref(edge.from) || !ref(edge.to)) return [];
    const name = JSON.stringify([edge.from, edge.to, edge.type]);
    if (seenEdges.has(name)) return [];
    seenEdges.add(name);
    return [{ from: edge.from, to: edge.to, type: edge.type }];
  });
  if (hiddenEdges.length > 0) view.hiddenEdges = hiddenEdges;
  const camera = cameraOf(input.camera);
  if (camera !== undefined) view.camera = camera;
  const held = input.view.held;
  if (held !== null && held !== undefined) {
    // Pulled-out nodes go by their key values like every other node; one without is left out.
    const kept: SavedHeld = { ...held, pulled: keepIds(held.pulled) };
    if (kept.levels.length + kept.open.length + kept.expand.length + kept.pulled.length > 0) {
      view.held = kept;
    }
  }
  return { datasourceId: input.datasourceId, keys, nodes: [...refs.values()], steps, view };
}

/** An exploration from the analysis model, or null when it is not one this UI can read. */
export function readExploration(value: unknown): Exploration | null {
  if (!isRecord(value) || typeof value.datasourceId !== "string") return null;
  if (!isRecord(value.keys) || !Array.isArray(value.nodes) || !Array.isArray(value.steps)) {
    return null;
  }
  const keys: Record<string, string | null> = {};
  for (const [label, key] of Object.entries(value.keys)) {
    if (key === null || typeof key === "string") keys[label] = key;
  }
  const nodes = value.nodes.flatMap((entry): NodeRef[] => {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.label !== "string") {
      return [];
    }
    const out: NodeRef = { id: entry.id, label: entry.label };
    const v = keyValue(entry.value);
    if (v !== null) out.value = v;
    if (typeof entry.caption === "string") out.caption = entry.caption;
    return [out];
  });
  const steps = value.steps.flatMap((entry): StoredStep[] => {
    if (!isRecord(entry) || typeof entry.node !== "string" || typeof entry.limit !== "number") {
      return [];
    }
    const direction =
      entry.direction === "in" || entry.direction === "out" ? entry.direction : "both";
    return [
      {
        node: entry.node,
        limit: entry.limit,
        skip: typeof entry.skip === "number" ? entry.skip : 0,
        types: Array.isArray(entry.types)
          ? entry.types.filter((t): t is string => typeof t === "string")
          : [],
        direction,
      },
    ];
  });
  const view = isRecord(value.view) ? value.view : {};
  const idList = (list: unknown) =>
    Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : undefined;
  const positions = Array.isArray(view.positions)
    ? view.positions.flatMap((p) =>
        isRecord(p) &&
        typeof p.id === "string" &&
        typeof p.x === "number" &&
        typeof p.y === "number"
          ? [{ id: p.id, x: p.x, y: p.y }]
          : [],
      )
    : undefined;
  const hiddenEdges = Array.isArray(view.hiddenEdges)
    ? view.hiddenEdges.flatMap((e) =>
        isRecord(e) &&
        typeof e.from === "string" &&
        typeof e.to === "string" &&
        typeof e.type === "string"
          ? [{ from: e.from, to: e.to, type: e.type }]
          : [],
      )
    : undefined;
  const out: ExplorationView = {};
  if (positions !== undefined) out.positions = positions;
  const pinned = idList(view.pinned);
  if (pinned !== undefined) out.pinned = pinned;
  const selected = idList(view.selected);
  if (selected !== undefined) out.selected = selected;
  const hidden = idList(view.hidden);
  if (hidden !== undefined) out.hidden = hidden;
  if (hiddenEdges !== undefined) out.hiddenEdges = hiddenEdges;
  const camera = cameraOf(view.camera);
  if (camera !== undefined) out.camera = camera;
  const held = readSavedHeld(view.held);
  if (held !== null) out.held = held;
  return { datasourceId: value.datasourceId, keys, nodes, steps, view: out };
}

/** Whether `node` is the one `ref` names, by the label's key (or the internal id). */
export function matches(
  ref: NodeRef,
  keys: Readonly<Record<string, string | null>>,
  node: Node,
): boolean {
  if (!node.labels.includes(ref.label)) return false;
  const key = keys[ref.label] ?? null;
  if (key === null) return node.id === ref.id;
  return ref.value !== undefined && sameValue(node.properties[key], ref.value);
}

/** The nodes of an exploration found again in what is loaded now. */
export interface Resolution {
  /** Saved id to the id the node has now. */
  ids: Map<string, string>;
  /** Saved nodes no loaded node matches. */
  missing: NodeRef[];
  /** Saved nodes several loaded nodes match: none is taken. */
  ambiguous: NodeRef[];
}

export function resolveNodes(exploration: Exploration, loaded: Iterable<Node>): Resolution {
  const all = [...loaded];
  const ids = new Map<string, string>();
  const missing: NodeRef[] = [];
  const ambiguous: NodeRef[] = [];
  for (const ref of exploration.nodes) {
    const found = new Set(
      all.filter((node) => matches(ref, exploration.keys, node)).map((n) => n.id),
    );
    if (found.size === 1) ids.set(ref.id, [...found][0] as string);
    else if (found.size === 0) missing.push(ref);
    else ambiguous.push(ref);
  }
  return { ids, missing, ambiguous };
}

/** The node a replayed step loaded the neighbours of, in its answer. */
export function stepNode(
  ref: NodeRef,
  keys: Readonly<Record<string, string | null>>,
  graph: GraphSet,
): Node | undefined {
  return graph.nodes.find((node) => matches(ref, keys, node));
}

/**
 * The stored view by the ids of the graph on screen, as the panel's view state takes it; what was
 * not found again is left out. `edges` finds a hidden edge by its ends and type.
 */
export function viewStateOf(
  exploration: Exploration,
  ids: ReadonlyMap<string, string>,
  edges: readonly Edge[],
): PanelViewState {
  const now = (list: readonly string[] | undefined) =>
    (list ?? []).flatMap((id) => {
      const current = ids.get(id);
      return current === undefined ? [] : [current];
    });
  const view = exploration.view;
  const hiddenEdges = (view.hiddenEdges ?? []).flatMap((hidden) => {
    const from = ids.get(hidden.from);
    const to = ids.get(hidden.to);
    if (from === undefined || to === undefined) return [];
    return edges
      .filter((e) => e.from === from && e.to === to && e.type === hidden.type)
      .map((e) => e.id);
  });
  return {
    pinned: now(view.pinned),
    selected: now(view.selected),
    positions: (view.positions ?? []).flatMap((p) => {
      const id = ids.get(p.id);
      return id === undefined ? [] : [{ id, x: p.x, y: p.y }];
    }),
    hidden: now(view.hidden),
    hiddenEdges,
    released: [],
    filters: null,
    timeBar: null,
    // A held result's pulled-out nodes are found by their keys (`heldKeys`), not in the graph.
    held: null,
  };
}

/**
 * A held result's stored state (frame 16) and the key values its pulled-out nodes are found again
 * by in the held result; null when the exploration keeps none.
 */
export function heldOfExploration(
  exploration: Exploration,
): { saved: SavedHeld; keys: { label: string; key: string; value: unknown }[] } | null {
  const held = exploration.view.held;
  if (held === undefined) return null;
  const keys = held.pulled.flatMap((id) => {
    const ref = exploration.nodes.find((node) => node.id === id);
    const key = ref === undefined ? null : (exploration.keys[ref.label] ?? null);
    return ref === undefined || key === null || ref.value === undefined
      ? []
      : [{ label: ref.label, key, value: ref.value }];
  });
  return { saved: { ...held, pulled: [] }, keys };
}

/** How many edges, steps and notes go missing with the nodes that are (frame 13's warning). */
export function missingCounts(
  exploration: Exploration,
  missing: readonly NodeRef[],
  notes: readonly { node: { label: string; value: unknown } }[],
): { steps: number; edges: number; notes: number } {
  const gone = new Set(missing.map((ref) => ref.id));
  const goneRefs = missing;
  return {
    steps: exploration.steps.filter((step) => gone.has(step.node)).length,
    edges: (exploration.view.hiddenEdges ?? []).filter((e) => gone.has(e.from) || gone.has(e.to))
      .length,
    notes: notes.filter((note) =>
      goneRefs.some(
        (ref) =>
          ref.label === note.node.label &&
          (ref.value === undefined
            ? note.node.value === ref.id
            : sameValue(note.node.value, ref.value)),
      ),
    ).length,
  };
}

/**
 * Whether `node` is the one a note names: by the key the note was written with (its label's key
 * then), or by the internal id when it was written without one.
 */
export function noteMatches(
  note: { label: string; key?: string | undefined; value: unknown },
  node: Pick<Node, "id" | "labels" | "properties">,
): boolean {
  if (!node.labels.includes(note.label)) return false;
  if (note.key === undefined) return node.id === String(note.value);
  const value = keyValue(note.value);
  return value !== null && sameValue(node.properties[note.key], value);
}

/** The node a note is written on, by the label's key in the exploration (or the internal id). */
export function noteNodeOf(
  exploration: Pick<Exploration, "keys"> | null,
  node: Pick<Node, "id" | "labels" | "properties"> & { caption: string },
): { label: string; key?: string; value: KeyValue; caption: string } {
  const label = node.labels[0] ?? "";
  const key = exploration?.keys[label] ?? null;
  const value = key === null ? null : keyValue(node.properties[key]);
  if (key !== null && value !== null) {
    return { label, key, value, caption: node.caption };
  }
  return { label, value: node.id, caption: node.caption };
}
