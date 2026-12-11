import type { GraphView } from "../view";

/**
 * Open groups of a held result drawn as rings (board Graph087, frames 6, 7 and 11): the group
 * stays one element of the drawing, as large as the disc its opened nodes lie in, with its name
 * and its label's colour as a quiet tint and a thin edge. Bundles to closed groups end at the
 * ring. Pure functions, so they are tested without WebGL; SigmaCanvas.tsx applies them.
 */

/** Room between the outermost opened node and the ring, in px on screen. */
export const RING_PAD_PX = 10;
/** A ring is never smaller than this on screen, in px, so an open group with few nodes reads. */
export const RING_MIN_PX = 24;
/** The tint of a ring: its label's colour at 15 % (frame 24). */
export const RING_TINT = 0.15;

/** Where an open group's ring stands and how far its opened nodes reach, in graph units. */
export interface Ring {
  x: number;
  y: number;
  /** The farthest opened node's distance from the middle. */
  reach: number;
  /** The largest opened node's size in px, so the ring clears it. */
  size: number;
}

/**
 * The rings of the open groups, worked out from where their opened nodes stand: each ring's
 * middle is the middle of its nodes, and the group's own node is moved there, so the ring and
 * the bundles ending at it stay with the nodes while the layout settles. `positions` is changed
 * in place (x, y per view node); `visible` leaves out what is hidden.
 */
export function placeRings(
  view: GraphView,
  positions: Float32Array,
  visible?: (node: number) => boolean,
): Map<number, Ring> {
  const sums = new Map<number, { x: number; y: number; n: number; size: number }>();
  view.nodes.forEach((node, i) => {
    if (node.within === undefined || (visible !== undefined && !visible(i))) return;
    const sum = sums.get(node.within) ?? { x: 0, y: 0, n: 0, size: 0 };
    sum.x += positions[2 * i] as number;
    sum.y += positions[2 * i + 1] as number;
    sum.n += 1;
    sum.size = Math.max(sum.size, node.size);
    sums.set(node.within, sum);
  });
  const rings = new Map<number, Ring>();
  for (const [ring, sum] of sums) {
    const x = sum.x / sum.n;
    const y = sum.y / sum.n;
    positions[2 * ring] = x;
    positions[2 * ring + 1] = y;
    rings.set(ring, { x, y, reach: 0, size: sum.size });
  }
  view.nodes.forEach((node, i) => {
    const ring = node.within === undefined ? undefined : rings.get(node.within);
    if (ring === undefined || (visible !== undefined && !visible(i))) return;
    const dx = (positions[2 * i] as number) - ring.x;
    const dy = (positions[2 * i + 1] as number) - ring.y;
    ring.reach = Math.max(ring.reach, Math.hypot(dx, dy));
  });
  return rings;
}

/**
 * A ring's radius in px on screen: its reach in graph units at the camera's scale (`pxPerUnit`),
 * with room for the largest node and a margin, never below RING_MIN_PX.
 */
export function ringRadiusPx(ring: Ring, pxPerUnit: number): number {
  return Math.max(RING_MIN_PX, ring.reach * pxPerUnit + ring.size + RING_PAD_PX);
}

/** The golden angle, for start places that fill a disc evenly. */
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/**
 * The start place of the `at`-th node of an opened group around its group's place (D16): on a
 * sunflower spiral, so the first, best connected nodes stand in the middle and the rest fill the
 * disc outwards; `spacing` is the distance between neighbours.
 */
export function discPlace(at: number, spacing: number): [number, number] {
  const r = spacing * Math.sqrt(at + 0.5);
  const angle = at * GOLDEN;
  return [r * Math.cos(angle), r * Math.sin(angle)];
}

/**
 * The curvature (sigma's curved edge path: the control point lies on the perpendicular through
 * the edge's middle, `curvature` times its length away) that bends an edge from `s` to `t`
 * through the waist `w`, as far as a single bend can: the control point is `w` projected onto
 * that perpendicular. Edges between the same two open groups so meet in a common waist (frame
 * 11). A degenerate edge stays straight.
 */
export function arcCurvature(
  s: { x: number; y: number },
  t: { x: number; y: number },
  w: { x: number; y: number },
): number {
  const dx = t.x - s.x;
  const dy = t.y - s.y;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return 0;
  // The unit perpendicular, as sigma's path takes it: (-dy, dx) / length.
  const px = -dy / length;
  const py = dx / length;
  const mx = (s.x + t.x) / 2;
  const my = (s.y + t.y) / 2;
  const offset = (w.x - mx) * px + (w.y - my) * py;
  // A bend of more than the edge's own length helps no one read it.
  return Math.max(-1, Math.min(1, offset / length));
}
