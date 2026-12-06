import { toneClass } from "./graphStyle";
import { CLUSTER_DISTANCE } from "./options";
import type { MapEdge, MapPoint } from "./points";
import { type Size, toScreen, type View, worldPixels } from "./projection";

/**
 * Bundles points that lie closer than a distance on the panel into one circle with their number,
 * and the edges between two bundles into one line that grows with how many it stands for. The
 * bundles depend on the zoom: zooming in takes them apart. They are worked out in world units for
 * the whole layer at once, so moving the map keeps them and only a new zoom works them out again
 * (`levelFor` keeps the last few zooms per layer).
 */

export interface Cluster {
  /** The id of its first point; stable while the same points lead. */
  id: string;
  /** Pixels on the panel (`clusterPoints`); the world position is `wx`, `wy`. */
  x: number;
  y: number;
  points: MapPoint[];
}

/** A bundle in world units: where it lies at every pan of its zoom. */
export interface WorldCluster {
  id: string;
  wx: number;
  wy: number;
  points: MapPoint[];
  /** Radius of its circle in pixels: the point's own, or the bundle's. */
  radius: number;
  /** The tone class its points share, or "" when they differ. */
  tone: string;
}

export interface ClusterEdge<C extends { id: string } = Cluster> {
  id: string;
  from: C;
  to: C;
  /** The edges it stands for. */
  edges: MapEdge[];
}

/** The bundles of one layer at one zoom, west to east for the keyboard. */
export interface ClusterLevel {
  zoom: number;
  distance: number;
  /** In the order they are drawn: the first point of each leads. */
  clusters: WorldCluster[];
  lines: ClusterEdge<WorldCluster>[];
  /** Indexes into `clusters`, west to east (as the keyboard reads them). */
  westToEast: Int32Array;
  /** Every tone class its bundles use, once. */
  tones: string[];
}

/**
 * Board XYMapTrend ("bis 5.000 Punkte einzeln, darüber gebündelt"): a layer with more points
 * bundles near points at least by the default distance, whatever its own setting.
 */
export const SINGLE_POINTS = 5_000;

/** The bundle distance a layer of `count` points uses when its setting is `distance`. */
export function bundleDistance(count: number, distance: number): number {
  return count > SINGLE_POINTS ? Math.max(distance, CLUSTER_DISTANCE.default) : distance;
}

/** Grid cells per side never exceed this, so a cell key stays an exact number. */
const MAX_CELLS = 2 ** 26;

/**
 * Groups `points` in world units so that every point joins the first bundle whose middle lies
 * within `distance` pixels at `zoom`. `distance` 0 keeps every point alone, except points on the
 * very same pixel position.
 */
export function clusterWorld(
  points: readonly MapPoint[],
  zoom: number,
  distance: number,
): WorldCluster[] {
  const scale = worldPixels(zoom);
  // A cell at least as wide as the distance: a bundle within reach lies in the 3x3 cells around.
  const cellPx = Math.max(distance, 0.5, scale / MAX_CELLS);
  const cell = cellPx / scale;
  const side = Math.ceil(1 / cell) + 4;
  const reach = distance / scale;
  const reach2 = reach * reach;
  const grid = new Map<number, number[]>();
  const clusters: WorldCluster[] = [];
  const sumX: number[] = [];
  const sumY: number[] = [];
  for (const point of points) {
    const { x, y } = point.world;
    const cx = Math.floor(x / cell) + 2;
    const cy = Math.floor(y / cell) + 2;
    let home = -1;
    for (let dy = -1; dy <= 1 && home < 0; dy++) {
      for (let dx = -1; dx <= 1 && home < 0; dx++) {
        const inCell = grid.get((cx + dx) * side + cy + dy);
        if (inCell === undefined) continue;
        for (const index of inCell) {
          const cluster = clusters[index] as WorldCluster;
          const ddx = cluster.wx - x;
          const ddy = cluster.wy - y;
          if (ddx * ddx + ddy * ddy <= reach2) {
            home = index;
            break;
          }
        }
      }
    }
    if (home < 0) {
      const index = clusters.length;
      clusters.push({
        id: point.id,
        wx: x,
        wy: y,
        points: [point],
        radius: point.radius,
        tone: toneClass(point.tone),
      });
      sumX.push(x);
      sumY.push(y);
      const key = cx * side + cy;
      const inCell = grid.get(key);
      if (inCell === undefined) {
        grid.set(key, [index]);
      } else {
        inCell.push(index);
      }
    } else {
      const cluster = clusters[home] as WorldCluster;
      cluster.points.push(point);
      sumX[home] = (sumX[home] as number) + x;
      sumY[home] = (sumY[home] as number) + y;
      cluster.wx = (sumX[home] as number) / cluster.points.length;
      cluster.wy = (sumY[home] as number) / cluster.points.length;
    }
  }
  for (const cluster of clusters) {
    if (cluster.points.length > 1) {
      cluster.radius = clusterRadius(cluster.points.length);
      const { tone } = cluster;
      if (cluster.points.some((p) => toneClass(p.tone) !== tone)) {
        cluster.tone = "";
      }
    }
  }
  return clusters;
}

/**
 * Groups `points` as they lie on the panel in `view`: the bundles of `clusterWorld` at the view's
 * zoom, in pixels, without those beyond `margin` off the panel.
 */
export function clusterPoints(
  points: readonly MapPoint[],
  view: View,
  size: Size,
  distance: number,
  margin = 40,
): Cluster[] {
  const out: Cluster[] = [];
  for (const cluster of clusterWorld(points, view.zoom, distance)) {
    const { x, y } = toScreen({ x: cluster.wx, y: cluster.wy }, view, size);
    if (x < -margin || y < -margin || x > size.width + margin || y > size.height + margin) {
      continue;
    }
    out.push({ id: cluster.id, x, y, points: cluster.points });
  }
  return out;
}

/** The edges between bundles: one line per pair, whichever way its edges point. */
export function clusterEdges<C extends { id: string; points: MapPoint[] }>(
  edges: readonly MapEdge[],
  clusters: readonly C[],
): ClusterEdge<C>[] {
  if (edges.length === 0) return [];
  const home = new Map<string, C>();
  for (const cluster of clusters) {
    for (const point of cluster.points) {
      home.set(point.id, cluster);
    }
  }
  const lines = new Map<string, ClusterEdge<C>>();
  for (const edge of edges) {
    const [from, to] = [home.get(edge.from), home.get(edge.to)];
    if (from === undefined || to === undefined || from === to) {
      continue;
    }
    const key = from.id < to.id ? `${from.id}\u0000${to.id}` : `${to.id}\u0000${from.id}`;
    const line = lines.get(key);
    if (line === undefined) {
      lines.set(key, { id: key, from, to, edges: [edge] });
    } else {
      line.edges.push(edge);
    }
  }
  return [...lines.values()];
}

/** The bundles of a layer at a zoom, with their lines and their order from west to east. */
export function clusterLevel(
  points: readonly MapPoint[],
  edges: readonly MapEdge[],
  zoom: number,
  distance: number,
): ClusterLevel {
  const clusters = clusterWorld(points, zoom, distance);
  const westToEast = Int32Array.from(clusters.keys());
  westToEast.sort((a, b) => (clusters[a] as WorldCluster).wx - (clusters[b] as WorldCluster).wx);
  const tones = [...new Set(clusters.map((c) => c.tone))];
  return { zoom, distance, clusters, lines: clusterEdges(edges, clusters), westToEast, tones };
}

/** Zooms a layer keeps its bundles for: going back and forth between them works nothing out. */
const KEPT_LEVELS = 8;
const levels = new WeakMap<object, ClusterLevel[]>();

/**
 * The bundles of `layer` at `zoom`, worked out once per layer, zoom and distance: moving the map
 * reuses them. `layer` is the key (a new result is a new object).
 */
export function levelFor(
  layer: { points: readonly MapPoint[]; edges: readonly MapEdge[] },
  zoom: number,
  distance: number,
): ClusterLevel {
  let kept = levels.get(layer);
  if (kept === undefined) {
    kept = [];
    levels.set(layer, kept);
  }
  const found = kept.find((level) => level.zoom === zoom && level.distance === distance);
  if (found !== undefined) {
    return found;
  }
  const level = clusterLevel(layer.points, layer.edges, zoom, distance);
  kept.unshift(level);
  if (kept.length > KEPT_LEVELS) {
    kept.pop();
  }
  return level;
}

/** Radius of a bundle's circle: grows slowly with the number of points it holds. */
export function clusterRadius(count: number): number {
  return Math.min(26, 9 + 3 * Math.log2(count));
}

/** Width of a line that stands for `count` edges of `width`. */
export function bundledWidth(width: number, count: number): number {
  return Math.min(8, width * (1 + Math.log2(count)));
}
