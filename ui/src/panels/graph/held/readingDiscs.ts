import type { ReadProgress } from "../../../features/datasources/graphStream";

/**
 * The label groups growing while a stream still reads (board Graph087, frame 14): each group is
 * a disc at a fixed place, given in the order the groups first appear, so a disc grows where it
 * stands and never jumps; the bundles between them are lines as thick as their edges. Pure, so
 * places and sizes are tested without drawing.
 */

/** The drawing's box, in its own units (an SVG viewBox). */
export const DISC_BOX = { width: 320, height: 180 } as const;
/** At most this many discs; the rest count in the card's list. */
export const MAX_DISCS = 12;
const MIN_R = 6;
const MAX_R = 34;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** The distance between neighbouring places. */
const SPACING = 44;

/** The places in order of first appearance: known ids keep theirs, new ones come after. */
export function discOrder(
  before: readonly string[],
  groups: ReadProgress["groups"],
): readonly string[] {
  const added = groups
    .map((group) => group.id ?? group.caption)
    .filter((id) => !before.includes(id));
  // A place once given stays given, also for a group that drops out of the summary.
  return added.length === 0 ? before : [...before, ...added];
}

/** A disc's radius for its node count: log-scaled, so a large group does not hide the others. */
export function discRadius(nodes: number, largest: number): number {
  if (largest <= 0) return MIN_R;
  const share = Math.log10(nodes + 1) / Math.log10(largest + 1);
  return MIN_R + (MAX_R - MIN_R) * Math.max(0, Math.min(1, share));
}

/** The width of a bundle line for its edges: log-scaled from 1.5 to 10 (frame 11). */
export function bundleWidth(edges: number, largest: number): number {
  if (largest <= 0 || edges <= 0) return 1.5;
  const share = Math.log10(edges + 1) / Math.log10(largest + 1);
  return 1.5 + 8.5 * Math.max(0, Math.min(1, share));
}

/** The `at`-th place: on a sunflower spiral around the middle of the box. */
export function discPlace(at: number): { x: number; y: number } {
  if (at === 0) return { x: DISC_BOX.width / 2, y: DISC_BOX.height / 2 };
  const r = SPACING * Math.sqrt(at);
  const angle = at * GOLDEN;
  return {
    x: DISC_BOX.width / 2 + r * Math.cos(angle) * 1.4,
    y: DISC_BOX.height / 2 + r * Math.sin(angle) * 0.8,
  };
}

export interface Disc {
  id: string;
  caption: string;
  nodes: number;
  inner: number;
  /** Its place in order of first appearance, also its colour (`--chart-N`, cycling). */
  slot: number;
  x: number;
  y: number;
  r: number;
}

export interface DiscLine {
  key: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  edges: number;
}

/** The discs and lines of the groups read so far, on their fixed places. */
export function readingDiscs(
  order: readonly string[],
  progress: Pick<ReadProgress, "groups" | "bundles">,
): { discs: Disc[]; lines: DiscLine[] } {
  const groups = progress.groups;
  const largest = Math.max(0, ...groups.map((group) => group.nodes));
  const discs: Disc[] = [];
  for (const group of groups) {
    const id = group.id ?? group.caption;
    const slot = order.indexOf(id);
    if (slot < 0 || slot >= MAX_DISCS) continue;
    const at = discPlace(slot);
    discs.push({
      id,
      caption: group.caption,
      nodes: group.nodes,
      inner: group.inner ?? 0,
      slot,
      ...at,
      r: discRadius(group.nodes, largest),
    });
  }
  discs.sort((a, b) => a.slot - b.slot);
  const byId = new Map(discs.map((disc) => [disc.id, disc]));
  const bundles = progress.bundles ?? [];
  const most = Math.max(0, ...bundles.map((bundle) => bundle.edges));
  const lines: DiscLine[] = [];
  for (const bundle of bundles) {
    const a = byId.get(bundle.from);
    const b = byId.get(bundle.to);
    if (a === undefined || b === undefined || a === b) continue;
    lines.push({
      key: `${bundle.from}>${bundle.to}`,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      width: bundleWidth(bundle.edges, most),
      edges: bundle.edges,
    });
  }
  return { discs, lines };
}
