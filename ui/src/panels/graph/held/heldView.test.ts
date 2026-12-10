import { describe, expect, it } from "vitest";
import type { HeldGroup, HeldSummary } from "../../../features/datasources/heldResults";
import { buildGraphModel } from "../model";
import { buildView } from "../view";
import {
  ancestry,
  closeBelow,
  closeGroup,
  compose,
  type GroupWords,
  groupName,
  groupNodeId,
  initialHeld,
  isBelow,
  pendingDraw,
  planOpen,
  prune,
  rootLabel,
} from "./heldView";

const words: GroupWords = {
  other: (n) => `${n} more`,
  rest: () => "More",
  none: (key) => (key === undefined ? "No label" : `without ${key}`),
  range: (min, max) => `${min} to ${max}`,
  caption: (name, nodes, { open, pulled, matched }) =>
    open
      ? `${name} (${nodes}, open)`
      : matched !== undefined
        ? `${name} (${matched} of ${nodes})`
        : pulled > 0
          ? `${name} (${nodes - pulled}+${pulled})`
          : `${name} (${nodes})`,
  community: (n) => `Community ${n}`,
  component: (n) => `Part ${n}`,
};

function group(id: string, nodes: number, extra: Partial<HeldGroup> = {}): HeldGroup {
  return {
    id,
    depth: id.split("/").length - 1,
    kind: "label",
    caption: rootLabel(id) ?? "",
    nodes,
    innerEdges: 0,
    hasNext: false,
    ...extra,
  };
}

const schema = { labels: ["Kunde", "Produkt"], edgeTypes: ["KAUFT"], propertyKeys: {} };

const summary: HeldSummary = {
  levels: [{ by: "label" }],
  groups: [group("g:Kunde", 78_400, { hasNext: true }), group("g:Produkt", 3)],
  bundles: [{ from: "g:Kunde", to: "g:Produkt", edges: 431_600, types: { KAUFT: 431_600 } }],
  totals: { nodes: 78_403, edges: 431_600, groups: 2, bundles: 1, innerEdges: 0 },
  complete: true,
};

describe("a held result's groups on the canvas", () => {
  it("reads group ids as paths", () => {
    expect(rootLabel("g:Kunde/land=DE")).toBe("Kunde");
    expect(rootLabel("g:Gro%C3%9Fkunde")).toBe("Großkunde");
    expect(rootLabel("g:~none")).toBeNull();
    expect(ancestry("g:Kunde/land=DE/c=1")).toEqual([
      "g:Kunde",
      "g:Kunde/land=DE",
      "g:Kunde/land=DE/c=1",
    ]);
    expect(isBelow("g:Kunde/land=DE", "g:Kunde")).toBe(true);
    expect(isBelow("g:Kunde", "g:Kunde")).toBe(false);
    expect(isBelow("g:Kunden", "g:Kunde")).toBe(false);
  });

  it("names the groups of the rest, without a value and of number ranges", () => {
    expect(groupName(group("g:~other", 9, { kind: "other", caption: "", values: 14 }), words)).toBe(
      "14 more",
    );
    expect(
      groupName(group("g:Kunde/land=~none", 9, { kind: "none", caption: "", key: "land" }), words),
    ).toBe("without land");
    expect(groupName(group("g:~none", 9, { kind: "none", caption: "" }), words)).toBe("No label");
    expect(
      groupName(group("g:K/a=3..9", 9, { kind: "range", caption: "3..9", min: 3, max: 9 }), words),
    ).toBe("3 to 9");
  });

  it("opens a group that fits, divides one that has a next level, and asks otherwise", () => {
    // Its own disc frees a place.
    expect(planOpen(group("g:Produkt", 3), 10, 8)).toEqual({ kind: "open", max: 3 });
    expect(planOpen(group("g:Kunde", 78_400, { hasNext: true }), 20_000, 4)).toEqual({
      kind: "divide",
    });
    expect(planOpen(group("g:Kunde", 78_400), 20_000, 5)).toEqual({
      kind: "tooLarge",
      free: 19_996,
    });
    expect(planOpen(group("g:C1", 6_210), 20_000, 20_000)).toEqual({ kind: "full", free: 1 });
  });

  it("draws groups as clusters with their counts and bundles as one edge each", () => {
    const opened = [
      {
        nodes: [
          { id: "p1", labels: ["Produkt"], properties: {} },
          { id: "p2", labels: ["Produkt"], properties: {} },
        ],
        edges: [{ id: "e1", type: "KAUFT", from: "p1", to: "p2", properties: {} }],
        nodesOf: 2,
        edgesOf: 1,
        missing: 0,
        fadedNodes: [],
        fadedEdges: [],
      },
    ];
    const state = { ...initialHeld(), open: [{ group: "g:Produkt", max: 3, partial: false }] };
    const composed = compose(summary, opened, state, { schema }, words);
    expect(composed.nodes).toBe(2);
    expect(composed.graph.nodes.map((n) => n.id)).toEqual([
      groupNodeId("g:Kunde"),
      groupNodeId("g:Produkt"),
      "p1",
      "p2",
    ]);
    expect(composed.view.groups.get(groupNodeId("g:Produkt"))).toEqual({
      group: "g:Produkt",
      members: 3,
      caption: "Produkt (3, open)",
      open: true,
    });

    const model = buildGraphModel([composed.graph], { nodeLimit: 100, caption: "" });
    const view = buildView(model, {
      sizes: new Float32Array(model.nodes.length).fill(4),
      widths: new Float32Array(model.edges.length).fill(1),
      groups: Int32Array.from(model.nodes, (n) => n.label),
      cluster: false,
      open: new Set(),
      clusterCaption: () => "unused",
      unlabelled: "none",
      held: composed.view,
    });
    const kunde = view.nodes.find((n) => n.held === "g:Kunde");
    expect(kunde).toMatchObject({ node: -1, members: 78_400, caption: "Kunde (78400)" });
    expect(kunde?.cluster).toBe(model.labels.indexOf("Kunde"));
    expect(view.nodes.filter((n) => n.node >= 0)).toHaveLength(2);
    const bundle = view.edges.find((e) => e.count === 431_600);
    expect(bundle).toBeDefined();
    expect(view.clustered).toBe(false);
  });

  it("puts pulled-out nodes next to their closed group and counts them", () => {
    const state = { ...initialHeld(), pulled: [{ id: "k7", path: ["g:Kunde"] }] };
    const composed = compose(
      summary,
      [
        {
          nodes: [{ id: "k7", labels: ["Kunde"], properties: {} }],
          edges: [],
          nodesOf: 1,
          edgesOf: 0,
          missing: 0,
          fadedNodes: [],
          fadedEdges: [],
        },
      ],
      state,
      { schema },
      words,
    );
    expect(composed.view.groups.get(groupNodeId("g:Kunde"))?.caption).toBe("Kunde (78399+1)");
    expect(composed.nodes).toBe(1);
  });

  it("names communities and components by their place and says what matches", () => {
    expect(groupName({ ...group("g:c=3", 9), kind: "community", caption: "3" }, words)).toBe(
      "Community 3",
    );
    expect(groupName({ ...group("g:k=1", 9), kind: "component", caption: "1" }, words)).toBe(
      "Part 1",
    );
    const dimmed = {
      ...summary,
      groups: summary.groups.map((g) => (g.id === "g:Kunde" ? { ...g, matched: 31_360 } : g)),
    };
    const composed = compose(
      dimmed,
      [
        {
          nodes: [{ id: "p1", labels: ["Produkt"], properties: {} }],
          edges: [],
          nodesOf: 1,
          edgesOf: 0,
          missing: 0,
          fadedNodes: ["p1"],
          fadedEdges: [],
        },
      ],
      initialHeld(),
      { schema },
      words,
    );
    expect(composed.view.groups.get(groupNodeId("g:Kunde"))?.caption).toBe(
      "Kunde (31360 of 78400)",
    );
    expect([...(composed.view.faded?.nodes ?? [])]).toEqual(["p1"]);
  });

  it("closes along the path and lets go of groups the overview lost", () => {
    const state = {
      ...initialHeld(),
      expand: ["g:Kunde", "g:Kunde/land=DE"],
      open: [
        { group: "g:Kunde/land=DE/c=1", max: 10, partial: false },
        { group: "g:Produkt", max: 3, partial: false },
      ],
      pulled: [{ id: "k7", path: ["g:Kunde"] }],
      trail: "g:Kunde/land=DE/c=1",
    };
    const toKunde = closeBelow(state, "g:Kunde");
    expect(toKunde.expand).toEqual(["g:Kunde"]);
    expect(toKunde.open.map((o) => o.group)).toEqual(["g:Produkt"]);
    expect(toKunde.pulled).toHaveLength(1);
    const all = closeBelow(state, null);
    expect(all).toMatchObject({ expand: [], open: [], pulled: [], trail: null });
    const closed = closeGroup(state, "g:Kunde/land=DE");
    expect(closed.expand).toEqual(["g:Kunde"]);
    expect(closed.trail).toBeNull();
    expect(prune(state, summary).open.map((o) => o.group)).toEqual(["g:Produkt"]);
  });

  it("counts opens still on their way against the draw limit, nodes and edges", () => {
    const withEdges: HeldSummary = {
      ...summary,
      groups: [group("g:Kunde", 900, { innerEdges: 4_000 }), group("g:Produkt", 3)],
    };
    const open = [
      { group: "g:Kunde", max: 500, partial: true, edges: 1_000 },
      { group: "g:Produkt", max: 10, partial: false },
    ];
    // Neither has come yet: the best 500 customers with at most 1,000 edges, the 3 products,
    // and 2 pulled-out nodes on their way.
    expect(pendingDraw(withEdges, open, [false, false], 2)).toEqual({ nodes: 505, edges: 1_000 });
    // Once a group's nodes are there, the canvas counts them instead.
    expect(pendingDraw(withEdges, open, [true, false], 0)).toEqual({ nodes: 3, edges: 0 });
  });
});
