import { describe, expect, it, vi } from "vitest";
import type { Frame } from "../../api/generated/shapes";
import { chooseRows } from "../table/index";
import {
  cutFrames,
  dashboardKeys,
  interplayIncomplete,
  MAX_SELECTION_VALUES,
  markedNodes,
  nodeKeyPairs,
  type PanelInterplay,
  parseInterplay,
  rowPairs,
  type Selection,
  selectionValues,
  storedInterplay,
} from "./model";
import { createInterplayStore } from "./store";

const ON: PanelInterplay = { give: true, take: true, keys: [], fields: [] };

const ORDERS: Frame = {
  fields: [
    { name: "order", type: "string", values: ["A-1", "A-2", "A-3", "A-4"] },
    { name: "kundennr", type: "string", values: ["42", "43", "42", null] },
    { name: "customer_no", type: "number", values: [42, 43, 42, 44] },
  ],
};

function selection(values: Record<string, string[]>, source = "graph"): Selection {
  return { source, title: "Kunden", count: 1, what: "nodes", values, capped: 0 };
}

describe("the interplay as stored", () => {
  it("reads what the server keeps and leaves out entries that are not complete", () => {
    expect(parseInterplay(null)).toBeUndefined();
    expect(
      parseInterplay({
        give: true,
        take: "yes",
        keys: [
          { label: "Kunde", property: "kundennr", key: "kundennr" },
          { label: "Kunde", property: "nr", key: "kundennr" },
          { label: "", property: "x", key: "y" },
          "odd",
        ],
        fields: [{ field: " customer_no ", key: "kundennr" }, { field: "a" }],
      }),
    ).toEqual({
      give: true,
      take: false,
      keys: [{ label: "Kunde", property: "kundennr", key: "kundennr" }],
      fields: [{ field: "customer_no", key: "kundennr" }],
    });
  });

  it("stores nothing for a panel that takes no part", () => {
    expect(storedInterplay({ give: false, take: false, keys: [], fields: [] })).toBeUndefined();
    expect(storedInterplay({ ...ON, take: false })).toEqual({ ...ON, take: false });
  });

  it("says when an entry is still being typed or given twice", () => {
    expect(interplayIncomplete(ON)).toBe(false);
    expect(interplayIncomplete({ ...ON, keys: [{ label: "Kunde", property: "", key: "k" }] })).toBe(
      true,
    );
    expect(interplayIncomplete({ ...ON, fields: [{ field: "a ", key: "k" }] })).toBe(true);
    expect(
      interplayIncomplete({
        ...ON,
        fields: [
          { field: "a", key: "k" },
          { field: "a", key: "k" },
        ],
      }),
    ).toBe(true);
  });

  it("knows the keys the dashboard's panels name, only of panels that take part", () => {
    expect(
      [
        ...dashboardKeys([
          { interplay: { ...ON, keys: [{ label: "Kunde", property: "nr", key: "kundennr" }] } },
          { interplay: { ...ON, give: false, take: false, fields: [{ field: "x", key: "off" }] } },
          { interplay: { ...ON, fields: [{ field: "region_id", key: "region" }] } },
          {},
        ]),
      ].sort(),
    ).toEqual(["kundennr", "region"]);
  });
});

describe("a selection's values", () => {
  it("keeps each value once and counts what goes over the cap", () => {
    const pairs: [string, string][] = [
      ["k", "1"],
      ["k", "1"],
      ["k", ""],
    ];
    for (let i = 0; i < MAX_SELECTION_VALUES + 5; i++) pairs.push(["n", String(i)]);
    const { values, capped } = selectionValues(pairs);
    expect(values.k).toEqual(["1"]);
    expect(values.n).toHaveLength(MAX_SELECTION_VALUES);
    expect(capped).toBe(5);
  });

  it("counts a value left out once, and the key that leaves out the most", () => {
    const pairs: [string, string][] = [];
    for (let i = 0; i < MAX_SELECTION_VALUES + 3; i++) pairs.push(["a", String(i)]);
    // The same values again: nothing new is left out.
    for (let i = 0; i < MAX_SELECTION_VALUES + 3; i++) pairs.push(["a", String(i)]);
    for (let i = 0; i < MAX_SELECTION_VALUES + 2; i++) pairs.push(["b", String(i)]);
    expect(selectionValues(pairs).capped).toBe(3);
  });

  it("reads rows by fields of the key's name and by mappings", () => {
    const known = new Set(["kundennr"]);
    expect(rowPairs(ORDERS, [0, 3], ON, known)).toEqual([["kundennr", "42"]]);
    const mapped = { ...ON, fields: [{ field: "customer_no", key: "kundennr" }] };
    expect(rowPairs(ORDERS, [3], mapped, known)).toEqual([["kundennr", "44"]]);
  });
});

describe("a panel that takes the selection", () => {
  it("keeps the rows with a selected value and counts them", () => {
    const cut = cutFrames([ORDERS], selection({ kundennr: ["42"] }), ON);
    expect(cut?.shown).toBe(2);
    expect(cut?.total).toBe(4);
    expect(cut?.frames[0]?.fields[0]?.values).toEqual(["A-1", "A-3"]);
  });

  it("matches numbers as their text, through a mapping, and either key", () => {
    const mapped = { ...ON, fields: [{ field: "customer_no", key: "nr" }] };
    const cut = cutFrames([ORDERS], selection({ nr: ["44"], kundennr: ["43"] }), mapped);
    expect(cut?.frames[0]?.fields[0]?.values).toEqual(["A-2", "A-4"]);
  });

  it("draws as before when no field carries a selected key", () => {
    expect(cutFrames([ORDERS], selection({ region: ["eu"] }), ON)).toBeNull();
  });
});

describe("a graph and the selection", () => {
  const nodes = [
    { labels: ["Kunde"], properties: { nr: "42", name: "Ada" } },
    { labels: ["Kunde"], properties: { nr: 43, name: "Grace" } },
    { labels: ["Produkt"], properties: { nr: "42", name: "Lampe" } },
    { labels: ["Kunde"], properties: { kundennr: "45" } },
  ];
  const graph = { ...ON, keys: [{ label: "Kunde", property: "nr", key: "kundennr" }] };

  it("reads a node's keys by its label, then by properties named like a key", () => {
    const known = new Set(["kundennr"]);
    expect(nodeKeyPairs(nodes[0] as (typeof nodes)[number], graph, known)).toEqual([
      ["kundennr", "42"],
    ]);
    // A product carries nr for something else: no entry for its label, no key.
    expect(nodeKeyPairs(nodes[2] as (typeof nodes)[number], graph, known)).toEqual([]);
    // No entry for this node's property, but it is named like the key.
    expect(nodeKeyPairs(nodes[3] as (typeof nodes)[number], ON, known)).toEqual([
      ["kundennr", "45"],
    ]);
  });

  it("marks the nodes with a selected value and counts values without a node", () => {
    expect(markedNodes(nodes, selection({ kundennr: ["42", "43", "99"] }), graph)).toEqual({
      nodes: [0, 1],
      missing: 1,
    });
    // A key this graph carries nowhere is not missing here.
    expect(markedNodes(nodes, selection({ region: ["eu"] }), graph)).toEqual({
      nodes: [],
      missing: 0,
    });
  });
});

describe("the dashboard's shared selection", () => {
  it("holds the latest selection, takes back only its own and counts lifts per source", () => {
    const store = createInterplayStore(new Set(["kundennr"]));
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.give("a", selection({ kundennr: ["1"] }, "a"));
    store.give("b", selection({ kundennr: ["2"] }, "b"));
    expect(store.get()?.source).toBe("b");
    // A panel taking back its selection never lifts another's.
    store.give("a", null);
    expect(store.get()?.source).toBe("b");
    store.clear();
    expect(store.get()).toBeNull();
    expect(store.cleared("b")).toBe(1);
    expect(store.cleared("a")).toBe(0);
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    store.give("a", selection({}, "a"));
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe("choosing rows of a table", () => {
  // The table's sort order: row indexes by position.
  const order = [3, 1, 0, 2];

  it("chooses one row, toggles with Ctrl and a block with Shift", () => {
    let chosen = chooseRows(new Set(), order, 1, null, "only");
    expect([...chosen]).toEqual([1]);
    chosen = chooseRows(chosen, order, 3, 1, "toggle");
    expect([...chosen].sort()).toEqual([1, 2]);
    chosen = chooseRows(chosen, order, 3, 1, "toggle");
    expect([...chosen]).toEqual([1]);
    // A block runs in the shown order, from the anchor.
    expect([...chooseRows(chosen, order, 3, 1, "block")].sort()).toEqual([0, 1, 2]);
    // A click on the one chosen row lets it go.
    expect(chooseRows(new Set([1]), order, 1, 1, "only").size).toBe(0);
  });
});
