import { describe, expect, it } from "vitest";
import { FOLD_SLACK_PX, foldLevel, type RowWidths } from "./rowFold";

const tools = { rule: 9, full: 330, narrow: 150, tight: 115 };
const row = (available: number, rest: number): RowWidths => ({ available, rest, ...tools });

describe("how far the canvas tools fold", () => {
  it("keeps every tool when the row has room, also in a narrow panel with little on the left", () => {
    expect(foldLevel(row(1200, 600), "full")).toEqual({ level: "full", wrap: false });
    expect(foldLevel(row(560, 200), "full")).toEqual({ level: "full", wrap: false });
  });

  it("folds only as far as needed", () => {
    expect(foldLevel(row(800, 600), "full")).toEqual({ level: "narrow", wrap: false });
    expect(foldLevel(row(730, 600), "full")).toEqual({ level: "tight", wrap: false });
  });

  it("wraps only when even the tight tools do not fit", () => {
    expect(foldLevel(row(700, 600), "tight")).toEqual({ level: "tight", wrap: true });
  });

  it("unfolds again only with some room to spare", () => {
    const exact = 600 + tools.rule + tools.full;
    expect(foldLevel(row(exact, 600), "full").level).toBe("full");
    expect(foldLevel(row(exact, 600), "narrow").level).toBe("narrow");
    expect(foldLevel(row(exact + FOLD_SLACK_PX, 600), "narrow").level).toBe("full");
  });

  it("shows every tool before the row is laid out", () => {
    expect(foldLevel(row(0, 0), "tight")).toEqual({ level: "full", wrap: false });
  });
});
