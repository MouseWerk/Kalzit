import { describe, expect, it } from "vitest";
import type { GraphFilter, GraphFilterSet } from "../filters/model";
import { filterSteps, heldFilters, levelSteps, unsupported } from "./heldSteps";

function filter(extra: Partial<GraphFilter>): GraphFilter {
  return {
    id: "f",
    target: { kind: "node" },
    property: "land",
    keepMissing: false,
    condition: { kind: "values", values: ["DE"] },
    ...extra,
  };
}

describe("held results' filters and steps", () => {
  it("leaves lifetimes and values read as times to the browser", () => {
    const life = filter({ id: "l", condition: { kind: "time", from: 0, until: "bis" } });
    const read = filter({ id: "r", condition: { kind: "time", from: 0, format: "unixSeconds" } });
    const plain = filter({ id: "p", condition: { kind: "time", from: 0, to: 10 } });
    expect([life, read, plain].map(unsupported)).toEqual([true, true, false]);
    const set: GraphFilterSet = { mode: "hide", filters: [life, plain, read] };
    expect(heldFilters(set)).toEqual({ set: { mode: "hide", filters: [plain] }, aside: 2 });
  });

  it("turns the first level into the merge step, after a communities step where needed", () => {
    expect(levelSteps({ by: "label" }, false, "A")).toEqual({
      steps: [{ type: "mergeNodes", frame: "A", by: "label" }],
    });
    expect(levelSteps({ by: "property", key: "land" }, false, "B")).toEqual({
      steps: [{ type: "mergeNodes", frame: "B", by: "property", property: "land" }],
    });
    expect(levelSteps({ by: "community", algorithm: "leiden" }, false, "A")).toEqual({
      steps: [
        { type: "communities", frame: "A", algorithm: "leiden", name: "community" },
        { type: "mergeNodes", frame: "A", by: "property", property: "community" },
      ],
    });
    expect(levelSteps({ by: "component" }, false, "A")).toMatchObject({
      steps: [{ type: "communities", algorithm: "weaklyConnected", name: "component" }, {}],
    });
  });

  it("says why number classes and periods are no step", () => {
    expect(levelSteps({ by: "property", key: "umsatz" }, true, "A")).toEqual({
      refused: "numberClasses",
    });
    expect(levelSteps({ by: "property", key: "seit", unit: "year" }, false, "A")).toEqual({
      refused: "timeUnit",
    });
  });

  it("adopts only the filters a step does exactly", () => {
    const labels = filter({
      id: "a",
      property: "@label",
      condition: { kind: "values", values: ["Kunde", "Produkt"] },
    });
    const range = filter({
      id: "b",
      property: "alter",
      condition: { kind: "range", min: 18, max: 65 },
    });
    const one = filter({ id: "c" });
    const keeps = filter({ id: "d", keepMissing: true });
    const scoped = filter({ id: "e", target: { kind: "node", label: "Kunde" } });
    const edge = filter({ id: "g", target: { kind: "edge" }, property: "@type" });
    const several = filter({ id: "h", condition: { kind: "values", values: ["DE", "AT"] } });
    const all = [labels, range, one, keeps, scoped, edge, several];
    // Dimming leaves the nodes on the canvas; a step would remove them, so nothing is taken.
    const dimmed = filterSteps({ mode: "dim", filters: all }, "A");
    expect(dimmed).toEqual({ steps: [], refused: all, dimmed: true });
    const made = filterSteps({ mode: "hide", filters: all }, "A");
    expect(made.dimmed).toBe(false);
    expect(made.steps).toEqual([
      { type: "filterGraph", frame: "A", labels: ["Kunde", "Produkt"] },
      { type: "filterGraph", frame: "A", property: { key: "alter", op: "gte", value: 18 } },
      { type: "filterGraph", frame: "A", property: { key: "alter", op: "lte", value: 65 } },
      { type: "filterGraph", frame: "A", property: { key: "land", op: "eq", value: "DE" } },
    ]);
    expect(made.refused.map((f) => f.id)).toEqual(["d", "e", "g", "h"]);
  });
});
