import { describe, expect, it } from "vitest";
import type { Edge, Node } from "../../../api/generated/shapes";
import { EMPTY_VIEW_STATE } from "../viewState";
import {
  captureExploration,
  type Exploration,
  keyValue,
  missingCounts,
  noteMatches,
  readExploration,
  resolveNodes,
  suggestKeys,
  viewStateOf,
} from "./model";

const node = (id: string, label: string, properties: Record<string, unknown> = {}): Node => ({
  id,
  labels: [label],
  properties,
});

const ADA = node("4:1", "Person", { email: "ada@example.org", name: "Ada" });
const BOB = node("4:2", "Person", { email: "bob@example.org", name: "Ada" });
const ACME = node("4:3", "Company", { founded: 1990 });
const WORKS: Edge = { id: "5:1", type: "WORKS_AT", from: "4:1", to: "4:3", properties: {} };

function capture(keys: Record<string, string | null>) {
  const nodes = new Map([ADA, BOB, ACME].map((n) => [n.id, n]));
  return captureExploration({
    datasourceId: "ds",
    keys,
    steps: [
      { nodeId: "4:1", limit: 500, skip: 0, types: [], direction: "both" },
      { nodeId: "4:9", limit: 10, skip: 0, types: [], direction: "out" },
    ],
    view: {
      ...EMPTY_VIEW_STATE,
      pinned: ["4:1", "4:1", "4:9"],
      selected: ["4:3"],
      positions: [{ id: "4:2", x: 1, y: 2 }],
      hiddenEdges: ["5:1", "5:1"],
    },
    node: (id) => nodes.get(id),
    edge: (id) => (id === WORKS.id ? WORKS : undefined),
    caption: (n) => String(n.properties.name ?? n.id),
  });
}

describe("keys a label's nodes are found by", () => {
  it("suggests a property that is set and unique for every loaded node, known names first", () => {
    const [company, person] = suggestKeys([ADA, BOB, ACME]);
    expect(person).toEqual({ label: "Person", key: "email", unique: ["email"], nodes: 2 });
    // A label without such a property falls back to the internal id.
    expect(company?.key).toBe("founded");
    expect(suggestKeys([node("1", "X"), node("2", "X")])[0]?.key).toBeNull();
  });

  it("keeps a chosen key while it stays unique, and the internal id when asked for", () => {
    expect(suggestKeys([ADA, BOB], { Person: null })[0]?.key).toBeNull();
    expect(suggestKeys([ADA, BOB], { Person: "name" })[0]?.key).toBe("email");
  });

  it("reads int64 values the way the source sends them", () => {
    expect(keyValue({ $type: "int64", value: "42" })).toBe(42);
    expect(keyValue({ $type: "int64", value: "9007199254740993" })).toBe("9007199254740993");
    expect(keyValue({ nested: true })).toBeNull();
    expect(keyValue(Number.NaN)).toBeNull();
  });
});

describe("saving what is on screen", () => {
  it("keeps the steps and the view of loaded nodes only, each once", () => {
    const saved = capture({ Person: "email", Company: null });
    expect(saved.steps).toEqual([{ node: "4:1", limit: 200, direction: "both" }]);
    expect(saved.view).toEqual({
      positions: [{ id: "4:2", x: 1, y: 2 }],
      pinned: ["4:1"],
      selected: ["4:3"],
      hiddenEdges: [{ from: "4:1", to: "4:3", type: "WORKS_AT" }],
    });
    expect(saved.nodes).toContainEqual({
      id: "4:1",
      label: "Person",
      value: "ada@example.org",
      caption: "Ada",
    });
    expect(saved.nodes).toContainEqual({ id: "4:3", label: "Company", caption: "4:3" });
    expect(saved.keys).toEqual({ Person: "email", Company: null });
  });

  it("leaves out nodes without their label's key", () => {
    const saved = capture({ Person: "phone", Company: null });
    expect(saved.steps).toEqual([]);
    expect(saved.nodes.map((n) => n.id)).toEqual(["4:3"]);
  });

  it("keeps zoom and section, and no camera it cannot put back", () => {
    const nodes = new Map([[ADA.id, ADA]]);
    const base = {
      datasourceId: "ds",
      keys: { Person: "email" },
      steps: [],
      view: EMPTY_VIEW_STATE,
      node: (id: string) => nodes.get(id),
      edge: () => undefined,
      caption: () => "",
    };
    const kept = captureExploration({ ...base, camera: { x: 0.25, y: 0.75, ratio: 0.5 } });
    expect(kept.view.camera).toEqual({ x: 0.25, y: 0.75, ratio: 0.5 });
    expect(readExploration(JSON.parse(JSON.stringify(kept)))?.view.camera).toEqual({
      x: 0.25,
      y: 0.75,
      ratio: 0.5,
    });
    expect(captureExploration({ ...base, camera: null }).view.camera).toBeUndefined();
    expect(
      captureExploration({ ...base, camera: { x: 0, y: 0, ratio: 0 } }).view.camera,
    ).toBeUndefined();
  });

  it("reads back what it wrote, and nothing it cannot read", () => {
    const saved = capture({ Person: "email", Company: null });
    const read = readExploration(JSON.parse(JSON.stringify(saved)));
    expect(read?.nodes).toEqual(saved.nodes);
    expect(read?.steps).toEqual([
      { node: "4:1", limit: 200, skip: 0, types: [], direction: "both" },
    ]);
    expect(read?.view).toEqual(saved.view);
    expect(readExploration({ datasourceId: "ds" })).toBeNull();
    expect(readExploration("exploration")).toBeNull();
  });
});

describe("opening an exploration", () => {
  const saved: Exploration = {
    datasourceId: "ds",
    keys: { Person: "email", Company: null },
    nodes: [
      { id: "4:1", label: "Person", value: "ada@example.org" },
      { id: "4:2", label: "Person", value: "bob@example.org" },
      { id: "4:3", label: "Company" },
    ],
    steps: [{ node: "4:1", limit: 25 }],
    view: {
      pinned: ["4:1", "4:2"],
      hiddenEdges: [
        { from: "4:1", to: "4:3", type: "WORKS_AT" },
        { from: "4:2", to: "4:3", type: "WORKS_AT" },
      ],
    },
  };

  it("finds nodes again by their key under new ids, and lists what it cannot", () => {
    const now = [
      node("9:1", "Person", { email: "ada@example.org" }),
      node("9:2", "Person", { email: "bob@example.org" }),
      node("9:3", "Person", { email: "bob@example.org" }),
    ];
    const found = resolveNodes(saved, now);
    expect([...found.ids]).toEqual([["4:1", "9:1"]]);
    expect(found.ambiguous.map((r) => r.id)).toEqual(["4:2"]);
    // The internal id changed: the company is missing, never guessed.
    expect(found.missing.map((r) => r.id)).toEqual(["4:3"]);
  });

  it("puts the view back by the ids on screen now", () => {
    const ids = new Map([
      ["4:1", "9:1"],
      ["4:3", "9:3"],
    ]);
    const edges: Edge[] = [{ id: "e", type: "WORKS_AT", from: "9:1", to: "9:3", properties: {} }];
    const view = viewStateOf(saved, ids, edges);
    expect(view.pinned).toEqual(["9:1"]);
    expect(view.hiddenEdges).toEqual(["e"]);
  });

  it("counts what goes missing with the nodes that are", () => {
    const missing = saved.nodes.filter((n) => n.id !== "4:3");
    const counts = missingCounts(saved, missing, [
      { node: { label: "Person", value: "ada@example.org" } },
      { node: { label: "Company", value: "4:3" } },
    ]);
    expect(counts).toEqual({ steps: 1, edges: 2, notes: 1 });
  });
});

describe("notes on nodes", () => {
  it("find their node by the key they were written with, or by the internal id", () => {
    expect(noteMatches({ label: "Person", key: "email", value: "ada@example.org" }, ADA)).toBe(
      true,
    );
    expect(noteMatches({ label: "Person", key: "email", value: "ada@example.org" }, BOB)).toBe(
      false,
    );
    expect(noteMatches({ label: "Company", value: "4:3" }, ACME)).toBe(true);
    expect(noteMatches({ label: "Person", value: "4:3" }, ACME)).toBe(false);
  });
});
