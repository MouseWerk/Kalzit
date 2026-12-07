import { describe, expect, it } from "vitest";
import { worldPixels } from "./projection";
import { CircleIndex } from "./spatialIndex";

const ZOOM = 4;
const SCALE = worldPixels(ZOOM);
/** A circle `radius` px wide at pixel position (x, y) of the world at ZOOM. */
const circle = (x: number, y: number, radius: number) => ({
  wx: x / SCALE,
  wy: y / SCALE,
  radius,
});

describe("circle index", () => {
  it("finds the circle under a point and nothing beside it", () => {
    const index = new CircleIndex([circle(100, 100, 6), circle(300, 200, 10)], SCALE);
    expect(index.hit(100 / SCALE, 100 / SCALE)).toBe(0);
    expect(index.hit(105.9 / SCALE, 100 / SCALE)).toBe(0);
    expect(index.hit(106.1 / SCALE, 100 / SCALE)).toBe(-1);
    expect(index.hit(307 / SCALE, 207 / SCALE)).toBe(1);
    expect(index.hit(200 / SCALE, 150 / SCALE)).toBe(-1);
  });

  it("counts the outline as part of the circle", () => {
    const index = new CircleIndex([circle(100, 100, 6)], SCALE, 1);
    expect(index.hit(106.9 / SCALE, 100 / SCALE)).toBe(0);
    expect(index.hit(107.1 / SCALE, 100 / SCALE)).toBe(-1);
  });

  it("of overlapping circles finds the one drawn last, which lies on top", () => {
    const index = new CircleIndex(
      [circle(100, 100, 20), circle(110, 100, 8), circle(400, 400, 4)],
      SCALE,
    );
    expect(index.hit(112 / SCALE, 100 / SCALE)).toBe(1);
    // Only the large one reaches here.
    expect(index.hit(85 / SCALE, 100 / SCALE)).toBe(0);
  });

  it("finds circles that reach over a cell border and at the edges of the world", () => {
    // 32 px cells: this circle's middle lies in one cell, its edge in the next.
    const index = new CircleIndex([circle(62, 62, 12), circle(0, 0, 8)], SCALE);
    expect(index.hit(70 / SCALE, 70 / SCALE)).toBe(0);
    expect(index.hit(-3 / SCALE, -3 / SCALE)).toBe(1);
    expect(index.hit(3 / SCALE, 3 / SCALE)).toBe(1);
  });

  it("agrees with looking at every circle, for many circles", () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const circles = Array.from({ length: 3000 }, () =>
      circle(next() * 2000, next() * 2000, 2 + next() * 24),
    );
    const index = new CircleIndex(circles, SCALE, 1);
    const slow = (x: number, y: number) => {
      let found = -1;
      circles.forEach((c, i) => {
        if (Math.hypot(c.wx * SCALE - x, c.wy * SCALE - y) <= c.radius + 1) found = i;
      });
      return found;
    };
    for (let i = 0; i < 2000; i++) {
      const [x, y] = [next() * 2000, next() * 2000];
      expect(index.hit(x / SCALE, y / SCALE)).toBe(slow(x, y));
    }
  });

  it("works at the closest zoom the map allows", () => {
    const scale = worldPixels(20);
    const index = new CircleIndex([{ wx: 0.5, wy: 0.5, radius: 6 }], scale);
    expect(index.hit(0.5 + 5 / scale, 0.5)).toBe(0);
    expect(index.hit(0.5 + 7 / scale, 0.5)).toBe(-1);
  });
});
