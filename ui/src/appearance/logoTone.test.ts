import { describe, expect, it } from "vitest";
import { toneOf } from "./logoTone";

type Rgba = [number, number, number, number];

/** `count` pixels in `mark`, the rest in `ground`. */
function pixels(total: number, count: number, mark: Rgba, ground: Rgba): Uint8ClampedArray {
  const data = new Uint8ClampedArray(total * 4);
  for (let i = 0; i < total; i += 1) {
    data.set(i < count ? mark : ground, i * 4);
  }
  return data;
}

const CLEAR: Rgba = [0, 0, 0, 0];

describe("the tone of a logo", () => {
  it("finds a near-black mark on a see-through ground, which vanishes on a dark tile", () => {
    expect(toneOf(pixels(100, 40, [10, 10, 12, 255], CLEAR))).toBe("dark");
    expect(toneOf(pixels(100, 40, [0, 0, 0, 255], [255, 255, 255, 0]))).toBe("dark");
  });

  it("finds a near-white mark on a see-through ground, which vanishes on a light tile", () => {
    expect(toneOf(pixels(100, 40, [250, 250, 250, 255], CLEAR))).toBe("light");
  });

  it("leaves a coloured mark that reads on both", () => {
    expect(toneOf(pixels(100, 40, [30, 90, 200, 255], CLEAR))).toBe("mixed");
    expect(toneOf(pixels(100, 40, [200, 60, 30, 255], CLEAR))).toBe("mixed");
  });

  it("weighs soft edges by how opaque they are", () => {
    // A dark disc whose edge fades out: still a dark mark.
    const data = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 100; i += 1) {
      data.set([20, 20, 20, Math.max(0, 255 - i * 4)], i * 4);
    }
    expect(toneOf(data)).toBe("dark");
  });

  it("knows a logo that brings its own ground", () => {
    expect(toneOf(pixels(100, 40, [0, 0, 0, 255], [0, 0, 0, 255]))).toBe("opaque");
    expect(toneOf(pixels(100, 40, [30, 90, 200, 255], [255, 255, 255, 255]))).toBe("opaque");
  });

  it("says nothing about an empty or fully see-through image", () => {
    expect(toneOf(new Uint8ClampedArray(0))).toBe("mixed");
    expect(toneOf(pixels(100, 0, CLEAR, CLEAR))).toBe("mixed");
  });
});
