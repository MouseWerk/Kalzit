import { describe, expect, it } from "vitest";
import { foldLevel } from "./toolbarFold";

// The zone frees 45 px, the words of Refresh, Share and View 190 px.
const widths = [45, 190];

describe("the toolbar's fold", () => {
  it("keeps every word while the row fits", () => {
    expect(foldLevel({ available: 1150, used: 1000, current: 0, widths })).toBe(0);
    expect(foldLevel({ available: 1150, used: 1150.4, current: 0, widths })).toBe(0);
  });

  it("drops the zone first and the words only when that is not enough", () => {
    // German labels with two filters at 1440 px: 1186 px in a row of 1150.
    expect(foldLevel({ available: 1150, used: 1186, current: 0, widths })).toBe(1);
    expect(foldLevel({ available: 1150, used: 1250, current: 0, widths })).toBe(2);
  });

  it("takes words back only when they fit again, from what they took when shown", () => {
    // Folded to 2 at 950 px of content: the words need 950 + 190 + 45.
    expect(foldLevel({ available: 1150, used: 950, current: 2, widths })).toBe(1);
    expect(foldLevel({ available: 1200, used: 950, current: 2, widths })).toBe(0);
    expect(foldLevel({ available: 1000, used: 950, current: 2, widths })).toBe(2);
  });

  it("stays at the last level when even that does not fit (the row wraps)", () => {
    expect(foldLevel({ available: 600, used: 900, current: 2, widths })).toBe(2);
  });
});
