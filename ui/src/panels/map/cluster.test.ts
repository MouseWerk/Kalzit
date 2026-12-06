import { describe, expect, it } from "vitest";
import {
  bundleDistance,
  clusterEdges,
  clusterLevel,
  clusterPoints,
  clusterRadius,
  clusterWorld,
  levelFor,
  SINGLE_POINTS,
} from "./cluster";
import type { MapTone } from "./graphStyle";
import type { MapEdge, MapPoint } from "./points";
import { project, type Size, toScreen, type View, worldPixels } from "./projection";

const SIZE: Size = { width: 800, height: 500 };

function point(id: string, lat: number, lon: number, tone: MapTone = 1, radius = 6): MapPoint {
  return {
    id,
    name: id,
    label: "",
    lat,
    lon,
    world: project(lat, lon),
    value: null,
    tone,
    radius,
  };
}

/** Places from a fixed seed: `count` of them over Europe. */
function places(count: number, seed = 11): MapPoint[] {
  let state = seed;
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  return Array.from({ length: count }, (_, i) =>
    point(`p${i}`, 36 + next() * 22, -10 + next() * 40, (i % 3) + 1),
  );
}

/**
 * The bundling the panel had before it worked in world units: in pixels of one view, with
 * string cell keys. The new one has to give the same bundles.
 */
function screenBundles(points: readonly MapPoint[], view: View, distance: number) {
  const cell = Math.max(distance, 0.5);
  const grid = new Map<string, { x: number; y: number; sx: number; sy: number; ids: string[] }[]>();
  const out: { x: number; y: number; sx: number; sy: number; ids: string[] }[] = [];
  for (const p of points) {
    const { x, y } = toScreen(p.world, view, SIZE);
    const [cx, cy] = [Math.floor(x / cell), Math.floor(y / cell)];
    let home: (typeof out)[number] | undefined;
    for (let dy = -1; dy <= 1 && home === undefined; dy++) {
      for (let dx = -1; dx <= 1 && home === undefined; dx++) {
        home = grid
          .get(`${cx + dx}:${cy + dy}`)
          ?.find((c) => Math.hypot(c.sx / c.ids.length - x, c.sy / c.ids.length - y) <= distance);
      }
    }
    if (home === undefined) {
      home = { x, y, sx: x, sy: y, ids: [p.id] };
      out.push(home);
      const key = `${cx}:${cy}`;
      grid.set(key, [...(grid.get(key) ?? []), home]);
    } else {
      home.sx += x;
      home.sy += y;
      home.ids.push(p.id);
    }
  }
  return out.map((c) => c.ids.join(","));
}

describe("bundles in world units", () => {
  it("bundles near points by the distance at the zoom and takes them apart closer in", () => {
    const berlin = point("berlin", 52.52, 13.4);
    const potsdam = point("potsdam", 52.4, 13.06);
    const paris = point("paris", 48.86, 2.35);
    expect(clusterWorld([berlin, potsdam, paris], 3, 12).map((c) => c.points.length)).toEqual([
      2, 1,
    ]);
    expect(clusterWorld([berlin, potsdam, paris], 9, 12)).toHaveLength(3);
    // Zoomed out to the world, all three lie within 40 px.
    expect(clusterWorld([berlin, potsdam, paris], 1, 40)).toHaveLength(1);
  });

  it("keeps every point alone at distance 0, except on the very same position", () => {
    const points = [point("a", 50, 8), point("b", 50, 8), point("c", 50.0001, 8)];
    expect(clusterWorld(points, 2, 0).map((c) => c.points.map((p) => p.id))).toEqual([
      ["a", "b"],
      ["c"],
    ]);
  });

  it("bundles as much as bundling in pixels did, for many points and zooms", () => {
    // The grid lies on the world now, not on the panel. The old bundles changed a little whenever
    // the map moved (their grid moved with the panel); the new ones keep still, and their number
    // lies within what the old ones gave at a few positions of the map, give or take 2 % (or
    // four bundles, where there are only a dozen).
    // Without a distance the bundles are the very same.
    const points = places(4000);
    const ids = (c: { points: MapPoint[] }) => c.points.map((p) => p.id).join(",");
    for (const zoom of [2, 3.5, 4.25, 6, 9]) {
      const views: View[] = [0, 3.3, 7.1, 11.6].map((shift) => {
        const centre = project(48, 10);
        return { center: { x: centre.x + shift / worldPixels(zoom), y: centre.y }, zoom };
      });
      expect(clusterWorld(points, zoom, 0).map(ids)).toEqual(
        screenBundles(points, views[0] as View, 0),
      );
      for (const distance of [12, 30]) {
        const now = clusterWorld(points, zoom, distance).length;
        const before = views.map((view) => screenBundles(points, view, distance).length);
        const slack = (count: number) => Math.max(4, count * 0.02);
        expect(now).toBeGreaterThanOrEqual(Math.min(...before) - slack(Math.min(...before)));
        expect(now).toBeLessThanOrEqual(Math.max(...before) + slack(Math.max(...before)));
      }
    }
  });

  it("places a bundle in the middle of its points, with the bundle's radius", () => {
    const [bundle] = clusterWorld([point("a", 50, 8), point("b", 50, 8.01)], 3, 12);
    const middle = project(50, 8.005);
    expect(bundle?.wx).toBeCloseTo(middle.x, 9);
    expect(bundle?.wy).toBeCloseTo(middle.y, 9);
    expect(bundle?.radius).toBe(clusterRadius(2));
    const [single] = clusterWorld([point("a", 50, 8, 1, 11)], 3, 12);
    expect(single?.radius).toBe(11);
  });

  it("keeps the tone its points share and drops it when they differ", () => {
    const same = clusterWorld([point("a", 50, 8, 2), point("b", 50, 8, 2)], 3, 12);
    expect(same[0]?.tone).toBe("series-2");
    const mixed = clusterWorld([point("a", 50, 8, 2), point("b", 50, 8, { heat: 3 })], 3, 12);
    expect(mixed[0]?.tone).toBe("");
    const level = clusterLevel([point("a", 50, 8, 2), point("b", 10, 8, null)], [], 3, 12);
    expect(level.tones.sort()).toEqual(["", "series-2"]);
  });

  it("lists the bundles from west to east for the keyboard", () => {
    const level = clusterLevel(places(500), [], 6, 12);
    const xs = Array.from(level.westToEast, (i) => level.clusters[i]?.wx ?? 0);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(level.westToEast).size).toBe(level.clusters.length);
  });

  it("works out the bundles once per zoom: moving the map reuses them", () => {
    const layer = { points: places(300), edges: [] as MapEdge[] };
    const first = levelFor(layer, 4, 12);
    expect(levelFor(layer, 4, 12)).toBe(first);
    const closer = levelFor(layer, 5, 12);
    expect(closer).not.toBe(first);
    expect(levelFor(layer, 4, 0)).not.toBe(first);
    // Back to a zoom it had: the same bundles again, nothing worked out.
    expect(levelFor(layer, 4, 12)).toBe(first);
    // Another result is another layer object.
    expect(levelFor({ ...layer }, 4, 12)).not.toBe(first);
  });

  it("joins the edges between two bundles into one line, whichever way they point", () => {
    const points = [point("a", 50, 8), point("b", 50, 8.001), point("c", 40, -3)];
    const edges: MapEdge[] = [
      { id: "1", from: "a", to: "c", type: "" },
      { id: "2", from: "c", to: "b", type: "" },
      { id: "3", from: "a", to: "b", type: "" },
    ];
    const level = clusterLevel(points, edges, 3, 12);
    expect(level.lines).toHaveLength(1);
    expect(level.lines[0]?.edges.map((e) => e.id)).toEqual(["1", "2"]);
    expect(clusterEdges([], level.clusters)).toEqual([]);
  });

  it("in pixels leaves out bundles beyond the margin off the panel", () => {
    const points = [point("in", 50, 8), point("out", -40, 150)];
    const view: View = { center: project(50, 8), zoom: 5 };
    expect(clusterPoints(points, view, SIZE, 12).map((c) => c.id)).toEqual(["in"]);
    const [inside] = clusterPoints(points, view, SIZE, 12);
    expect(inside?.x).toBeCloseTo(SIZE.width / 2, 6);
    expect(worldPixels(5)).toBe(8192);
  });
});

describe("the board's limit", () => {
  it("draws up to 5,000 points of a layer on their own and bundles beyond", () => {
    expect(SINGLE_POINTS).toBe(5000);
    expect(bundleDistance(5000, 0)).toBe(0);
    expect(bundleDistance(5001, 0)).toBe(12);
    expect(bundleDistance(5001, 30)).toBe(30);
    expect(bundleDistance(2600, 4)).toBe(4);
  });
});
