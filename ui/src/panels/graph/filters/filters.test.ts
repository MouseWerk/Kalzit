import { afterEach, describe, expect, it } from "vitest";
import type { GraphSet } from "../../../api/generated/shapes";
import { setTimeZone } from "../../../lib/timeSettings";
import { buildGraphModel, edgeWidths, nodeSizes } from "../model";
import { allVisible, buildView } from "../view";
import {
  evaluateFilters,
  fadedOf,
  filterCatalog,
  histogram,
  keepMatched,
  matchedInView,
  readScalar,
  shownValues,
  valueCounts,
} from "./evaluate";
import {
  DEGREE_PROPERTY,
  EMPTY_FILTERS,
  type GraphFilter,
  type GraphFilterSet,
  LABEL_PROPERTY,
  narrows,
  newFilterId,
  readFilterSet,
  sameFilters,
  TYPE_PROPERTY,
  writeFilterSet,
} from "./model";

/**
 * A small shop: three products with prices (one without), two orders with dates, a customer;
 * ORDERED edges with a quantity, CONTAINS edges with a date.
 */
const SHOP: GraphSet = {
  nodes: [
    { id: "p1", labels: ["Product"], properties: { name: "Lamp", price: 25, region: "Nord" } },
    { id: "p2", labels: ["Product"], properties: { name: "Desk", price: 200, region: "West" } },
    { id: "p3", labels: ["Product"], properties: { name: "Pen", region: "Nord" } },
    { id: "p4", labels: ["Product"], properties: { name: "Chair", price: "n/a", region: "Süd" } },
    { id: "o1", labels: ["Order"], properties: { at: "2026-03-01" } },
    { id: "o2", labels: ["Order"], properties: { at: "2026-05-31T10:00:00Z" } },
    { id: "c1", labels: ["Customer"], properties: { name: "Mira" } },
  ],
  edges: [
    { id: "e1", type: "PLACED", from: "c1", to: "o1", properties: {} },
    { id: "e2", type: "PLACED", from: "c1", to: "o2", properties: {} },
    { id: "e3", type: "CONTAINS", from: "o1", to: "p1", properties: { qty: 1 } },
    { id: "e4", type: "CONTAINS", from: "o1", to: "p2", properties: { qty: 5 } },
    { id: "e5", type: "CONTAINS", from: "o2", to: "p3", properties: { qty: 2 } },
    { id: "e6", type: "CONTAINS", from: "o2", to: "p4", properties: {} },
  ],
  schema: { labels: [], edgeTypes: [], propertyKeys: {} },
};

function model(set: GraphSet = SHOP) {
  return buildGraphModel([set], { nodeLimit: 100, caption: "" });
}

function view(m: ReturnType<typeof model>, cluster = false) {
  return buildView(m, {
    sizes: nodeSizes(m, "degree"),
    widths: edgeWidths(m, ""),
    groups: Int32Array.from(m.nodes, (n) => n.label),
    cluster,
    open: new Set(),
    clusterCaption: (label, members) => `${label} (${members})`,
    unlabelled: "none",
  });
}

function filter(more: Partial<GraphFilter> & Pick<GraphFilter, "condition">): GraphFilter {
  return {
    id: "f1",
    target: { kind: "node", label: "Product" },
    property: "price",
    keepMissing: true,
    ...more,
  };
}

function set(...filters: GraphFilter[]): GraphFilterSet {
  return { mode: "dim", filters };
}

/** The ids of the matching nodes and edges. */
function matching(outcome: ReturnType<typeof evaluateFilters>, m = model()) {
  return {
    nodes: m.nodes.flatMap((n, i) => (outcome.nodes[i] === 1 ? [n.id] : [])),
    edges: m.edges.flatMap((e, i) => (outcome.edges[i] === 1 ? [e.id] : [])),
  };
}

describe("filter model", () => {
  it("reads back what it writes, and keeps 'not set' apart from 'none'", () => {
    const stored: GraphFilterSet = {
      mode: "hide",
      filters: [
        filter({ condition: { kind: "range", min: 25, max: 200 } }),
        filter({
          id: "f2",
          property: "region",
          keepMissing: false,
          condition: { kind: "values", values: ["Nord", "West"] },
        }),
        filter({
          id: "f3",
          target: { kind: "edge", type: "CONTAINS" },
          property: "at",
          condition: { kind: "time", from: 0, to: 86_400_000 },
        }),
      ],
    };
    const text = JSON.stringify(writeFilterSet(stored));
    expect(readFilterSet(JSON.parse(text))).toEqual(stored);
    expect(readFilterSet(undefined)).toBeNull();
    expect(readFilterSet({ filters: [] })).toEqual(EMPTY_FILTERS);
    expect(sameFilters(stored, readFilterSet(JSON.parse(text)))).toBe(true);
    expect(sameFilters(null, EMPTY_FILTERS)).toBe(false);
  });

  it("leaves out what it cannot read and turns a backwards range round", () => {
    const read = readFilterSet({
      mode: "other",
      filters: [
        {
          id: "a",
          target: { kind: "node" },
          property: "x",
          condition: { kind: "range", min: 9, max: 1 },
        },
        { id: "a", target: { kind: "node" }, property: "y", condition: { kind: "range" } },
        { id: "b c", target: { kind: "node" }, property: "x", condition: { kind: "range" } },
        { id: "d", target: { kind: "other" }, property: "x", condition: { kind: "range" } },
        { id: "e", target: { kind: "edge" }, property: "", condition: { kind: "range" } },
        { id: "f", target: { kind: "edge" }, property: "x", condition: { kind: "regex" } },
        {
          id: "g",
          target: { kind: "edge", type: "T" },
          property: "x",
          keepMissing: false,
          condition: { kind: "values", values: ["a", "a", 3, "", "b"] },
        },
      ],
    });
    expect(read).toEqual({
      mode: "dim",
      filters: [
        {
          id: "a",
          target: { kind: "node" },
          property: "x",
          keepMissing: true,
          condition: { kind: "range", min: 1, max: 9 },
        },
        {
          id: "g",
          target: { kind: "edge", type: "T" },
          property: "x",
          keepMissing: false,
          condition: { kind: "values", values: ["a", "b"] },
        },
      ],
    });
  });

  it("drops a filter whose label or type the server refuses instead of widening it to all", () => {
    const read = readFilterSet({
      filters: [
        filter({
          id: "a",
          target: { kind: "node", label: "x".repeat(201) },
          condition: { kind: "range" },
        }),
        filter({ id: "b", target: { kind: "edge", type: "a\nb" }, condition: { kind: "range" } }),
        filter({ id: "c", target: { kind: "node" }, condition: { kind: "range" } }),
      ],
    });
    expect(read?.filters.map((f) => f.id)).toEqual(["c"]);
  });

  it("cuts a set to the limits", () => {
    const many = {
      filters: Array.from({ length: 30 }, (_, i) =>
        filter({ id: `f${i}`, condition: { kind: "values", values: ["a", "b", "c"] } }),
      ),
    };
    const read = readFilterSet(many, { maxFilters: 20, maxFilterValues: 2 });
    expect(read?.filters).toHaveLength(20);
    expect(read?.filters[0]?.condition).toEqual({ kind: "values", values: ["a", "b"] });
  });

  it("names new filters and tells open ones", () => {
    expect(newFilterId(set(filter({ id: "f1", condition: { kind: "range" } })))).toBe("f2");
    expect(newFilterId(set(filter({ id: "f2", condition: { kind: "range" } })))).toBe("f3");
    expect(narrows({ kind: "range" })).toBe(false);
    expect(narrows({ kind: "range", max: 3 })).toBe(true);
    expect(narrows({ kind: "values", values: [] })).toBe(false);
    expect(narrows({ kind: "time", from: 1 })).toBe(true);
  });
});

describe("reading values", () => {
  afterEach(() => setTimeZone(null));

  it("reads a day and a time without a zone in the account's time zone", () => {
    setTimeZone("Europe/Berlin");
    // The first of March starts at 23:00 UTC the day before in Berlin (winter time).
    expect(readScalar("2026-03-01")).toEqual({ kind: "time", value: Date.UTC(2026, 1, 28, 23) });
    expect(readScalar("2026-07-01T10:00:00")).toEqual({
      kind: "time",
      value: Date.UTC(2026, 6, 1, 8),
    });
    // A time with its own zone stays that time.
    expect(readScalar("2026-03-01T10:00:00Z")).toEqual({
      kind: "time",
      value: Date.UTC(2026, 2, 1, 10),
    });
  });

  it("reads numbers, times and text", () => {
    setTimeZone("UTC");
    expect(readScalar(3)).toEqual({ kind: "number", value: 3 });
    expect(readScalar({ $type: "int64", value: "12" })).toEqual({ kind: "number", value: 12 });
    expect(readScalar("2026-03-01")).toEqual({ kind: "time", value: Date.UTC(2026, 2, 1) });
    expect(readScalar({ $type: "dateTime", value: "2026-03-01T08:00:00Z" })).toEqual({
      kind: "time",
      value: Date.UTC(2026, 2, 1, 8),
    });
    expect(readScalar("Nord")).toEqual({ kind: "text", value: "Nord" });
    expect(readScalar(true)).toEqual({ kind: "text", value: "true" });
    expect(readScalar(null)).toBeNull();
    expect(readScalar(" ")).toBeNull();
    expect(readScalar(Number.NaN)).toBeNull();
  });
});

describe("evaluating filters", () => {
  it("a range keeps nodes without the property and leaves other labels alone", () => {
    const m = model();
    const out = evaluateFilters(
      m,
      set(filter({ condition: { kind: "range", min: 20, max: 100 } })),
    );
    // p2 (200) is out; p3 has no price and stays; p4's text price counts as no value.
    expect(matching(out, m).nodes).toEqual(["p1", "p3", "p4", "o1", "o2", "c1"]);
    expect(out.active).toBe(true);
    expect(out.reports[0]).toMatchObject({
      state: "active",
      inScope: 4,
      withValue: 2,
      matched: 1,
      otherKind: 1,
    });
    // The edge to the filtered node goes with it.
    expect(matching(out, m).edges).not.toContain("e4");
    expect(out.counts).toEqual({ nodes: 6, edges: 5, totalNodes: 7, totalEdges: 6 });
  });

  it("drops elements without a value when the filter says so", () => {
    const m = model();
    const out = evaluateFilters(
      m,
      set(filter({ keepMissing: false, condition: { kind: "range", min: 20, max: 100 } })),
    );
    expect(matching(out, m).nodes).toEqual(["p1", "o1", "o2", "c1"]);
  });

  it("is 'or' inside a value list and 'and' between filters", () => {
    const m = model();
    const region = filter({
      id: "f2",
      property: "region",
      condition: { kind: "values", values: ["Nord", "Süd"] },
    });
    expect(matching(evaluateFilters(m, set(region)), m).nodes).toEqual([
      "p1",
      "p3",
      "p4",
      "o1",
      "o2",
      "c1",
    ]);
    const both = set(region, filter({ condition: { kind: "range", max: 100 } }));
    expect(matching(evaluateFilters(m, both), m).nodes).toEqual([
      "p1",
      "p3",
      "p4",
      "o1",
      "o2",
      "c1",
    ]);
    const strict = set(
      region,
      filter({ keepMissing: false, condition: { kind: "range", max: 100 } }),
    );
    expect(matching(evaluateFilters(m, strict), m).nodes).toEqual(["p1", "o1", "o2", "c1"]);
  });

  it("filters times, the end of a day included", () => {
    const m = model();
    const out = evaluateFilters(
      m,
      set(
        filter({
          target: { kind: "node", label: "Order" },
          property: "at",
          condition: {
            kind: "time",
            from: Date.UTC(2026, 4, 1),
            to: Date.UTC(2026, 4, 31, 23, 59),
          },
        }),
      ),
    );
    expect(matching(out, m).nodes).toEqual(["p1", "p2", "p3", "p4", "o2", "c1"]);
  });

  it("an edge filter dims nodes whose edges of its type all fall outside, not nodes without such edges", () => {
    const m = model();
    const out = evaluateFilters(
      m,
      set(
        filter({
          target: { kind: "edge", type: "CONTAINS" },
          property: "qty",
          condition: { kind: "range", min: 2 },
        }),
      ),
    );
    const { nodes, edges } = matching(out, m);
    // e3 (qty 1) is out, so p1, whose only CONTAINS edge it is, is out; o1 keeps e4.
    expect(edges).toEqual(["e1", "e2", "e4", "e5", "e6"]);
    expect(nodes).toEqual(["p2", "p3", "p4", "o1", "o2", "c1"]);
  });

  it("filters by label, type and degree", () => {
    const m = model();
    const byLabel = evaluateFilters(
      m,
      set(
        filter({
          target: { kind: "node" },
          property: LABEL_PROPERTY,
          condition: { kind: "values", values: ["Order", "Customer"] },
        }),
      ),
    );
    expect(matching(byLabel, m).nodes).toEqual(["o1", "o2", "c1"]);
    const byType = evaluateFilters(
      m,
      set(
        filter({
          target: { kind: "edge" },
          property: TYPE_PROPERTY,
          condition: { kind: "values", values: ["PLACED"] },
        }),
      ),
    );
    expect(matching(byType, m).edges).toEqual(["e1", "e2"]);
    const byDegree = evaluateFilters(
      m,
      set(
        filter({
          target: { kind: "node" },
          property: DEGREE_PROPERTY,
          condition: { kind: "range", min: 3 },
        }),
      ),
    );
    expect(matching(byDegree, m).nodes).toEqual(["o1", "o2"]);
  });

  it("a filter on a property the result lacks rests", () => {
    const m = model();
    const out = evaluateFilters(
      m,
      set(filter({ property: "weight", condition: { kind: "range", max: 1 } })),
    );
    expect(out.reports[0]?.state).toBe("missing");
    expect(out.active).toBe(false);
    expect(out.counts.nodes).toBe(7);
  });

  it("an open filter lets everything pass", () => {
    const m = model();
    const out = evaluateFilters(m, set(filter({ condition: { kind: "range" } })));
    expect(out.reports[0]?.state).toBe("open");
    expect(out.active).toBe(false);
    expect(out.counts).toMatchObject({ nodes: 7, edges: 6 });
  });
});

describe("filters in the view", () => {
  it("dims or hides what does not match", () => {
    const m = model();
    const v = view(m);
    const out = evaluateFilters(m, set(filter({ condition: { kind: "range", max: 100 } })));
    const matched = matchedInView(v, out);
    const p2 = v.nodeOf[m.index.get("p2") as number] as number;
    expect(matched.nodes[p2]).toBe(0);
    expect(fadedOf(matched).nodes[p2]).toBe(1);
    const kept = keepMatched(allVisible(v), matched);
    expect(kept.nodes[p2]).toBe(0);
    expect([...kept.nodes].filter((x) => x === 1)).toHaveLength(6);
  });

  it("a group matches through any member", () => {
    const m = model();
    const v = view(m, true);
    const out = evaluateFilters(m, set(filter({ condition: { kind: "range", max: 100 } })));
    const matched = matchedInView(v, out);
    const group = v.nodes.findIndex((n) => n.node < 0);
    if (group >= 0) expect(matched.nodes[group]).toBe(1);
  });
});

describe("the filter bar's lists", () => {
  it("offers each label's and type's properties with their kind", () => {
    const entries = filterCatalog(model());
    const price = entries.find((e) => e.key === "n:Product|price");
    expect(price).toMatchObject({ kind: "number", min: 25, max: 200, withValue: 2, inScope: 4 });
    expect(entries.find((e) => e.key === "n:Product|region")).toMatchObject({
      kind: "text",
      distinct: 3,
    });
    expect(entries.find((e) => e.key === "n:Order|at")?.kind).toBe("time");
    expect(entries.find((e) => e.key === "e:CONTAINS|qty")?.kind).toBe("number");
    expect(entries.map((e) => e.property)).toEqual(
      expect.arrayContaining([LABEL_PROPERTY, DEGREE_PROPERTY, TYPE_PROPERTY]),
    );
  });

  it("counts values into bars", () => {
    const bins = histogram([1, 2, 2, 3, 10]);
    expect(bins.reduce((sum, b) => sum + b.count, 0)).toBe(5);
    expect(bins[0]?.from).toBe(1);
    expect(bins.at(-1)?.to).toBe(10);
    expect(histogram([4, 4])).toEqual([{ from: 4, to: 4, count: 2 }]);
    expect(histogram([])).toEqual([]);
  });

  it("shows the chosen values first, then the most frequent, and searches all", () => {
    const counts = valueCounts(
      ["a", "b", "b", "c", "c", "c", "d"].map((value) => ({ kind: "text" as const, value })),
    );
    expect(counts.map((c) => c.value)).toEqual(["c", "b", "a", "d"]);
    expect(shownValues(counts, ["d"], "", 2).shown.map((c) => c.value)).toEqual(["d", "c"]);
    expect(shownValues(counts, [], "A", 2)).toEqual({
      shown: [{ value: "a", count: 1, usable: true }],
      total: 4,
      more: false,
    });
  });

  it("caps the hits of a search and says there are more", () => {
    const counts = valueCounts(
      Array.from({ length: 50 }, (_, i) => ({ kind: "text" as const, value: `ort ${i}` })),
    );
    const found = shownValues(counts, [], "ort", 10);
    expect(found.shown).toHaveLength(10);
    expect(found.more).toBe(true);
    expect(shownValues(counts, [], "ort 4", 10).more).toBe(true);
    expect(shownValues(counts, [], "ort 49", 10)).toMatchObject({ more: false });
  });

  it("marks values a list may not hold, and offers no key, label or type the server refuses", () => {
    const long = "x".repeat(201);
    const counts = valueCounts([
      { kind: "text", value: "ok" },
      { kind: "text", value: long },
      { kind: "text", value: "zeile\nzwei" },
    ]);
    expect(counts.map((c) => [c.value, c.usable])).toEqual([
      ["ok", true],
      [long, false],
      ["zeile\nzwei", false],
    ]);
    const entries = filterCatalog(
      model({
        nodes: [
          { id: "a", labels: [long], properties: { name: "A" } },
          { id: "b", labels: ["Ort"], properties: { [long]: 1, "x\ty": 2, name: "B" } },
        ],
        edges: [{ id: "e", type: long, from: "a", to: "b", properties: { w: 1 } }],
        schema: { labels: [], edgeTypes: [], propertyKeys: {} },
      }),
    );
    expect(entries.map((e) => e.key)).not.toEqual(
      expect.arrayContaining([expect.stringContaining(long)]),
    );
    expect(entries.some((e) => e.property === "x\ty")).toBe(false);
    expect(entries.some((e) => e.key === "n:Ort|name")).toBe(true);
  });
});
