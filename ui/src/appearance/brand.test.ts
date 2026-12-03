import { describe, expect, it } from "vitest";
import { FAVICON_SIZE, squareFit } from "./brand";

describe("the tab icon made from a logo", () => {
  it("keeps a wide or tall logo's aspect ratio, centred in the square", () => {
    expect(squareFit(1200, 200, FAVICON_SIZE)).toEqual({ x: 0, y: 27, width: 64, height: 11 });
    expect(squareFit(200, 1200, FAVICON_SIZE)).toEqual({ x: 27, y: 0, width: 11, height: 64 });
  });

  it("scales a tiny or a huge logo to the square", () => {
    expect(squareFit(16, 16, FAVICON_SIZE)).toEqual({ x: 0, y: 0, width: 64, height: 64 });
    expect(squareFit(4000, 4000, FAVICON_SIZE)).toEqual({ x: 0, y: 0, width: 64, height: 64 });
  });

  it("never draws a side of zero", () => {
    expect(squareFit(5000, 1, FAVICON_SIZE).height).toBe(1);
    expect(squareFit(0, 0, FAVICON_SIZE).width).toBeGreaterThan(0);
  });
});
