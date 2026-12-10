import { describe, expect, it } from "vitest";
import type { GraphView, ViewNode } from "../view";
import {
  arcCurvature,
  discPlace,
  placeRings,
  RING_MIN_PX,
  RING_PAD_PX,
  ringRadiusPx,
} from "./rings";

function viewOf(nodes: Partial<ViewNode>[]): GraphView {
  return {
    nodes: nodes.map((node, i) => ({
      key: `n:${i}`,
      node: i,
      cluster: -1,
      group: 0,
      size: 4,
      caption: String(i),
      ...node,
    })) as ViewNode[],
    edges: [],
  } as unknown as GraphView;
}

describe("open groups drawn as rings", () => {
  it("stands each ring in the middle of its opened nodes and measures how far they reach", () => {
    // 0 is the ring of the open group, 1 to 3 lie in it, 4 lies elsewhere.
    const view = viewOf([
      { node: -1, heldOpen: true, held: "g:A" },
      { within: 0, size: 6 },
      { within: 0 },
      { within: 0 },
      {},
    ]);
    const positions = Float32Array.from([99, 99, 0, 0, 10, 0, 5, 30, 400, 400]);
    const rings = placeRings(view, positions);
    expect(positions[0]).toBeCloseTo(5);
    expect(positions[1]).toBeCloseTo(10);
    const ring = rings.get(0);
    expect(ring?.size).toBe(6);
    expect(ring?.reach).toBeCloseTo(20);
    expect(rings.size).toBe(1);
    // Hidden nodes do not count.
    const some = placeRings(
      view,
      Float32Array.from([0, 0, 0, 0, 10, 0, 5, 30, 400, 400]),
      (i) => i !== 3,
    );
    expect(some.get(0)?.x).toBeCloseTo(5);
    expect(some.get(0)?.y).toBeCloseTo(0);
  });

  it("sizes a ring on screen to clear its nodes, never smaller than its minimum", () => {
    const ring = { x: 0, y: 0, reach: 20, size: 6 };
    expect(ringRadiusPx(ring, 2)).toBe(40 + 6 + RING_PAD_PX);
    expect(ringRadiusPx({ ...ring, reach: 0, size: 1 }, 2)).toBe(RING_MIN_PX);
  });

  it("starts an opened group's nodes on a spiral, the first in the middle", () => {
    const first = Math.hypot(...discPlace(0, 10));
    const tenth = Math.hypot(...discPlace(9, 10));
    expect(first).toBeLessThan(tenth);
    expect(first).toBeCloseTo(10 * Math.sqrt(0.5));
  });

  it("bends an edge between two groups through their common waist", () => {
    // A horizontal edge with the waist straight above its middle: half a length up.
    expect(arcCurvature({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 })).toBeCloseTo(0.5);
    expect(arcCurvature({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: -5 })).toBeCloseTo(-0.5);
    // On the edge itself: straight; far away: bent no more than its length.
    expect(arcCurvature({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 3, y: 0 })).toBeCloseTo(0);
    expect(arcCurvature({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 500 })).toBe(1);
    expect(arcCurvature({ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 5, y: 5 })).toBe(0);
  });
});
