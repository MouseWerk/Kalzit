import { describe, expect, it } from "vitest";
import {
  detailFor,
  FrameWatch,
  lowerDetail,
  markSlowHintShown,
  nodeSizeOnScreen,
  SLOW_HINT_KEY,
  shownDetail,
  slowHintShown,
} from "./detail";

describe("detail levels by zoom", () => {
  it("draws dots below 3 px, points up to 10 px and everything from 10 px on", () => {
    expect(detailFor(2.9)).toBe("overview");
    expect(detailFor(3)).toBe("dots");
    expect(detailFor(9.9)).toBe("dots");
    expect(detailFor(10)).toBe("full");
  });

  it("gives each node no more room than the picture has for it", () => {
    // 100,000 nodes in 800 x 600: about 1.1 px each, whatever their drawn size.
    expect(nodeSizeOnScreen(12, 800 * 600, 100_000)).toBeCloseTo(Math.sqrt(4.8) / 2);
    // Few nodes keep their drawn size.
    expect(nodeSizeOnScreen(12, 800 * 600, 40)).toBe(12);
    expect(nodeSizeOnScreen(12, 800 * 600, 0)).toBe(12);
  });

  it("holds a level by hand and lowers it one step", () => {
    expect(shownDetail("full", null)).toBe("full");
    expect(shownDetail("full", "overview")).toBe("overview");
    expect(lowerDetail("full")).toBe("dots");
    expect(lowerDetail("dots")).toBe("overview");
    expect(lowerDetail("overview")).toBe("overview");
  });
});

describe("the frame-rate hint", () => {
  it("says once that drawing stayed under 20 frames a second for 3 s", () => {
    const watch = new FrameWatch();
    let told = 0;
    // 10 frames a second for 4 s.
    for (let t = 0; t <= 4_000; t += 100) if (watch.frame(t)) told++;
    expect(told).toBe(1);
    for (let t = 4_100; t <= 9_000; t += 100) if (watch.frame(t)) told++;
    expect(told).toBe(1);
  });

  it("stays quiet for fast drawing and for a picture that rests between frames", () => {
    const fast = new FrameWatch();
    let told = false;
    for (let t = 0; t <= 5_000; t += 16) told ||= fast.frame(t);
    expect(told).toBe(false);
    // One frame each second: nothing moves in between, so nothing is slow.
    const still = new FrameWatch();
    for (let t = 0; t <= 10_000; t += 1_000) told ||= still.frame(t);
    expect(told).toBe(false);
  });

  it("comes once per session", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    expect(slowHintShown(storage)).toBe(false);
    markSlowHintShown(storage);
    expect(store.get(SLOW_HINT_KEY)).toBe("1");
    expect(slowHintShown(storage)).toBe(true);
    expect(slowHintShown(null)).toBe(false);
  });
});
