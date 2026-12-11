import type Sigma from "sigma";
import type { NodeDisplayData } from "sigma/types";
import { type Box, blockedLabels, type DrawnNode, Grid, type WantedLabel } from "./labelCollisions";
import type { NodeShape } from "./shapes";

/**
 * Keeps every drawn node label clear of other nodes, of labels placed before it and of the
 * panel's edges, on every frame the renderer draws.
 *
 * Sigma 4.0.3 decides per frame which node labels it draws (its label renderer's
 * `computeDisplayedNodeLabels`, right before the labels and their backgrounds are drawn, with the
 * camera of that frame). The check runs there, on the labels it chose and with its own label
 * boxes, and takes the colliding ones out of the set. So a label never shows over a node for a
 * frame, whether the camera, the layout, the panel size or the selection changed, and nothing has
 * to wait for the drawing to settle (the check used to run 120 ms after the last change, and the
 * labels drawn in between covered their neighbours).
 *
 * The label renderer is private to Sigma; it is wrapped once per renderer, here, the way
 * labelPicking.ts wraps its programs. To be checked on every Sigma upgrade (the test in
 * sigmaCanvas.test.tsx fails when the hook no longer runs).
 */

interface LabelRendererLike {
  displayedNodeLabels: Set<string>;
  computeDisplayedNodeLabels: () => void;
  nodeLabelBox: (data: NodeDisplayData, radius: number) => Box | null;
}

function isLabelRenderer(value: unknown): value is LabelRendererLike {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<LabelRendererLike>;
  return (
    v.displayedNodeLabels instanceof Set &&
    typeof v.computeDisplayedNodeLabels === "function" &&
    typeof v.nodeLabelBox === "function"
  );
}

/** Says so in development when Sigma no longer looks as this hook expects (an upgrade). */
function notice(what: string): void {
  if (import.meta.env.DEV && import.meta.env.MODE !== "test") {
    // biome-ignore lint/suspicious/noConsole: a note for developers only, never in a build
    console.warn(`labelRoom: ${what}; labels may cover nodes, check it against this Sigma`);
  }
}

export interface LabelRoomSource {
  /** The order labels are placed in: lower first (the node's label rank). */
  rank: (node: number) => number;
  /** The shape a node is drawn with. */
  shape: (node: number) => NodeShape;
}

/** At most this many labels are checked per frame, the best ranked first; the rest wait. */
export const MAX_CHECKED_LABELS = 400;

/**
 * Reads the renderer's display data of nodes without copying it. `getNodeDisplayData` returns a
 * copy of every field (some 25 per node), which for checks over every node of a large graph on
 * each frame cost more than the check itself; the data is only read here, never changed. Falls
 * back to the copy when Sigma no longer keeps its cache where this expects (an upgrade).
 */
export function displayDataOf(renderer: Sigma): (key: string) => NodeDisplayData | undefined {
  const cache = (
    renderer as unknown as { internals?: { nodeDataCache?: Record<string, NodeDisplayData> } }
  ).internals?.nodeDataCache;
  if (cache === undefined || cache === null || typeof cache !== "object") {
    return (key) => renderer.getNodeDisplayData(key);
  }
  return (key) => cache[key];
}

/** A box in the renderer's viewport around a drawn label, from Sigma's own label box. */
function viewportBox(x: number, y: number, box: Box): Box {
  return { minX: x + box.minX, maxX: x + box.maxX, minY: y + box.minY, maxY: y + box.maxY };
}

/**
 * The labels of the frame that would collide, from the renderer's display data: `displayed` in
 * the renderer's keys (view indexes as strings). Only nodes whose shape reaches a cell of the
 * grid around the wanted labels are taken in, so a large graph costs one projection per visible
 * node and nothing more. Exported for the tests.
 */
export function collidingLabels(
  renderer: Sigma,
  displayed: ReadonlySet<string>,
  labelBox: LabelRendererLike["nodeLabelBox"],
  source: LabelRoomSource,
): number[] {
  const { width, height } = renderer.getDimensions();
  const displayData = displayDataOf(renderer);
  // The wanted labels first, best ranked first; beyond MAX_CHECKED_LABELS they wait.
  const wanted: (WantedLabel & { rank: number })[] = [];
  for (const key of displayed) {
    const index = Number(key);
    const data = displayData(key);
    if (data === undefined) continue;
    const point = renderer.framedGraphToViewport(data);
    const box = labelBox(data, renderer.scaleSize(data.size));
    if (box === null) continue;
    wanted.push({
      index,
      box: viewportBox(point.x, point.y, box),
      forced: data.labelVisibility === "visible",
      rank: source.rank(index),
    });
  }
  wanted.sort((a, b) => Number(b.forced) - Number(a.forced) || a.rank - b.rank);
  const over = wanted.slice(MAX_CHECKED_LABELS).filter((l) => !l.forced);
  const labels = wanted.filter((l, i) => i < MAX_CHECKED_LABELS || l.forced);
  const near = new Grid<true>();
  for (const label of labels) near.add(label.box, true);
  const nodes: DrawnNode[] = [];
  for (const key of renderer.getGraph().nodes()) {
    const data = displayData(key);
    if (data === undefined || data.visibility === "hidden") continue;
    const point = renderer.framedGraphToViewport(data);
    const radius = renderer.scaleSize(data.size);
    if (
      point.x + radius < 0 ||
      point.y + radius < 0 ||
      point.x - radius > width ||
      point.y - radius > height ||
      !near.reaches(point.x - radius, point.y - radius, point.x + radius, point.y + radius)
    ) {
      continue;
    }
    const index = Number(key);
    nodes.push({ index, x: point.x, y: point.y, radius, shape: source.shape(index) });
  }
  const blocked = blockedLabels(nodes, labels, { minX: 0, minY: 0, maxX: width, maxY: height });
  return [...blocked, ...over.map((l) => l.index)];
}

/** What a frame drew: the nodes and the labels Sigma displays, in viewport px. */
export interface LabelFrame {
  nodes: DrawnNode[];
  labels: { index: number; box: Box }[];
}

/**
 * What the renderer's last frame drew, read from Sigma itself: the labels it displays (after the
 * check) with its own label boxes, and every visible node in the panel (and `margin` px around
 * it) with the shape it is drawn with. No edges: the end-to-end tests' hook, the picture export
 * and the difference marks' room check read it. Null when Sigma no longer looks as expected.
 */
export function drawnFrame(renderer: Sigma, margin = 0): LabelFrame | null {
  const labels = (renderer as unknown as { labelRenderer?: unknown }).labelRenderer;
  if (!isLabelRenderer(labels)) return null;
  const { width, height } = renderer.getDimensions();
  const nodes: DrawnNode[] = [];
  for (const key of renderer.getGraph().nodes()) {
    const data = renderer.getNodeDisplayData(key);
    if (data === undefined || data.visibility === "hidden") continue;
    const point = renderer.framedGraphToViewport(data);
    const radius = renderer.scaleSize(data.size);
    const reach = radius + margin;
    if (
      point.x < -reach ||
      point.y < -reach ||
      point.x > width + reach ||
      point.y > height + reach
    ) {
      continue;
    }
    const shape = data.shape === "square" || data.shape === "diamond" ? data.shape : "circle";
    nodes.push({ index: Number(key), x: point.x, y: point.y, radius, shape });
  }
  const shown: LabelFrame["labels"] = [];
  // While the camera moves the renderer draws no labels.
  if (renderer.getSetting("hideLabelsOnMove") && moving(renderer)) return { nodes, labels: shown };
  for (const key of labels.displayedNodeLabels) {
    const data = renderer.getNodeDisplayData(key);
    if (data === undefined) continue;
    const point = renderer.framedGraphToViewport(data);
    const box = labels.nodeLabelBox(data, renderer.scaleSize(data.size));
    if (box !== null) shown.push({ index: Number(key), box: viewportBox(point.x, point.y, box) });
  }
  return { nodes, labels: shown };
}

/**
 * Which labels the renderer shows, as a short text that changes when they change. Null when Sigma
 * no longer has the label renderer this expects.
 */
export function shownLabelsStamp(renderer: Sigma): string | null {
  const labels = (renderer as unknown as { labelRenderer?: unknown }).labelRenderer;
  if (!isLabelRenderer(labels)) return null;
  // While the camera moves none are drawn (drawnFrame).
  if (renderer.getSetting("hideLabelsOnMove") && moving(renderer)) return "moving";
  return keysStamp(labels.displayedNodeLabels);
}

/**
 * A set of node keys (view indexes as strings) as a short text, the same in any order: the count,
 * the sum of the keys, and the sum and XOR of a mixed hash per key. Plain sums alone collide (1
 * and 4 against 2 and 3), and so does a sum of keys times one constant; the mix is not linear, so
 * two different sets give the same text only by rare chance. Exported for the tests.
 */
export function keysStamp(keys: Iterable<string>): string {
  let count = 0;
  let sum = 0;
  let mixedSum = 0;
  let mixedXor = 0;
  for (const key of keys) {
    const k = Number(key) + 1;
    const h = mix32(k);
    count += 1;
    sum += k;
    mixedSum = (mixedSum + h) | 0;
    mixedXor ^= h;
  }
  return `${count}:${sum}:${mixedSum}:${mixedXor}`;
}

/** The 32-bit finaliser of MurmurHash3: spreads every bit of `k` over the whole word. */
function mix32(k: number): number {
  let h = k | 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h;
}

/** Whether the renderer is moving the camera or following a gesture (its own test). */
function moving(renderer: Sigma): boolean {
  const captor = renderer.getMouseCaptor() as unknown as {
    isMoving?: boolean;
    draggedEvents?: number;
    currentWheelDirection?: number;
  };
  return (
    renderer.getCamera().isAnimating() ||
    captor.isMoving === true ||
    (captor.draggedEvents ?? 0) > 0 ||
    (captor.currentWheelDirection ?? 0) !== 0
  );
}

/**
 * Hooks the label check into one renderer. Returns whether it is in place (false when Sigma no
 * longer has the label renderer this expects).
 */
export function installLabelRoom(renderer: Sigma, source: LabelRoomSource): boolean {
  const labels = (renderer as unknown as { labelRenderer?: unknown }).labelRenderer;
  if (!isLabelRenderer(labels)) {
    notice("Sigma has no label renderer with computeDisplayedNodeLabels");
    return false;
  }
  const original = labels.computeDisplayedNodeLabels.bind(labels);
  const box = labels.nodeLabelBox.bind(labels);
  labels.computeDisplayedNodeLabels = () => {
    original();
    const displayed = labels.displayedNodeLabels;
    // While the camera moves the renderer draws no labels (hideLabelsOnMove): nothing to check.
    if (displayed.size === 0) return;
    if (renderer.getSetting("hideLabelsOnMove") && moving(renderer)) return;
    for (const index of collidingLabels(renderer, displayed, box, source)) {
      displayed.delete(String(index));
    }
  };
  return true;
}
