import { describe, expect, it } from "vitest";
import { grownAgainst, listCounts } from "./mainBase";

describe("comparing a baseline or a known list with main's", () => {
  it("counts a list in all and per rule", () => {
    expect(listCounts([])).toEqual({ total: 0 });
    expect(
      listCounts([{ rule: "tap-target" }, { rule: "field-zoom" }, { rule: "tap-target" }]),
    ).toEqual({ total: 3, "tap-target": 2, "field-zoom": 1 });
  });

  it("names every key that grew, a new key included", () => {
    expect(
      grownAgainst({ total: 4, "tap-target": 3, "tabs-cut": 1 }, { total: 3, "tap-target": 3 }),
    ).toEqual(["total: 4 (main 3)", "tabs-cut: 1 (main 0)"]);
  });

  it("passes the same counts and a list that only shrank", () => {
    const main = listCounts([
      { rule: "tap-target" },
      { rule: "tap-target" },
      { rule: "field-zoom" },
    ]);
    expect(grownAgainst(main, main)).toEqual([]);
    expect(grownAgainst(listCounts([{ rule: "tap-target" }]), main)).toEqual([]);
    expect(grownAgainst({}, main)).toEqual([]);
  });
});
