import { describe, expect, it } from "vitest";
import type { HeldGroup, HeldSummary } from "../../../features/datasources/heldResults";
import { buildGraphModel } from "../model";
import { buildView } from "../view";
import {
  ancestry,
  betweenPairs,
  closeBelow,
  closeGroup,
  compose,
  type GroupWords,
  groupName,
  groupNodeId,
  initialHeld,
  isBelow,
  missingGroups,
  pendingDraw,
  planOpen,
  prune,
  rereadChange,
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
        group: "g:Produkt",
        data: {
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
          group: null,
          data: {
            nodes: [{ id: "k7", labels: ["Kunde"], properties: {} }],
            edges: [],
            nodesOf: 1,
            edgesOf: 0,
            missing: 0,
            fadedNodes: [],
            fadedEdges: [],
          },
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
          group: "g:Produkt",
          data: {
            nodes: [{ id: "p1", labels: ["Produkt"], properties: {} }],
            edges: [],
            nodesOf: 1,
            edgesOf: 0,
            missing: 0,
            fadedNodes: ["p1"],
            fadedEdges: [],
          },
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

  it("puts opened nodes in their group's ring and bundles the edges between open groups", () => {
    const node = (id: string, label: string) => ({ id, labels: [label], properties: {} });
    const edge = (id: string, from: string, to: string) => ({
      id,
      type: "KAUFT",
      from,
      to,
      properties: {},
    });
    const state = {
      ...initialHeld(),
      open: [
        { group: "g:Kunde", max: 10, partial: true },
        { group: "g:Produkt", max: 3, partial: false },
      ],
    };
    const part = (group: string, nodes: ReturnType<typeof node>[]) => ({
      group,
      data: {
        nodes,
        edges: [],
        nodesOf: nodes.length,
        edgesOf: 0,
        missing: 0,
        fadedNodes: [],
        fadedEdges: [],
      },
    });
    const between = (edgesOf: number) => ({
      group: null,
      between: ["g:Kunde", "g:Produkt"] as const,
      data: {
        nodes: [],
        // k9 is not drawn (the group opened in part): its edge stays out.
        edges: [edge("b1", "k1", "p1"), edge("b2", "p2", "k1"), edge("b3", "k9", "p1")],
        nodesOf: 0,
        edgesOf,
        missing: 0,
        fadedNodes: [],
        fadedEdges: [],
      },
    });
    const opened = [
      part("g:Kunde", [node("k1", "Kunde")]),
      part("g:Produkt", [node("p1", "Produkt"), node("p2", "Produkt")]),
    ];
    const many = compose(summary, [...opened, between(2_400)], state, { schema }, words);
    expect([...(many.view.members ?? new Map())]).toEqual([
      ["k1", "g:Kunde"],
      ["p1", "g:Produkt"],
      ["p2", "g:Produkt"],
    ]);
    expect(many.graph.edges.map((e) => e.id).filter((id) => id.startsWith("b"))).toEqual([
      "b1",
      "b2",
    ]);
    expect([...(many.view.arcs ?? new Map()).keys()]).toEqual(["b1", "b2"]);
    // Below 2,000 edges, or switched off in "Gruppen", they run straight.
    const few = compose(summary, [...opened, between(40)], state, { schema }, words);
    expect(few.view.arcs?.size).toBe(0);
    const off = compose(summary, [...opened, between(2_400)], state, { schema }, words, {
      on: false,
      from: 2_000,
    });
    expect(off.view.arcs?.size).toBe(0);
    // With dimming filters the server names the edges between that do not match: drawn faded.
    const base = between(2_400);
    const dimmed = { ...base, data: { ...base.data, fadedEdges: ["b2"] } };
    const faded = compose(summary, [...opened, dimmed], state, { schema }, words);
    expect([...(faded.view.faded?.edges ?? [])]).toEqual(["b2"]);

    const model = buildGraphModel([many.graph], { nodeLimit: 100, caption: "" });
    const view = buildView(model, {
      sizes: new Float32Array(model.nodes.length).fill(4),
      widths: new Float32Array(model.edges.length).fill(1),
      groups: Int32Array.from(model.nodes, (n) => n.label),
      cluster: false,
      open: new Set(),
      clusterCaption: () => "unused",
      unlabelled: "none",
      held: many.view,
    });
    const ring = view.nodes.findIndex((n) => n.held === "g:Produkt");
    expect(view.nodes[ring]?.heldOpen).toBe(true);
    const p1 = view.nodes.find((n) => n.key === "n:p1");
    expect(p1?.within).toBe(ring);
    const arcs = view.edges.filter((e) => e.arc !== undefined);
    expect(arcs).toHaveLength(2);
    const kunde = view.nodes.findIndex((n) => n.held === "g:Kunde");
    expect(arcs[0]?.arc).toEqual([kunde, ring]);
  });

  it("asks for the edges between open groups that a bundle joins, within the free edges", () => {
    const withInner: HeldSummary = {
      ...summary,
      groups: [group("g:Kunde", 900), group("g:Produkt", 3, { innerEdges: 100 })],
    };
    expect(betweenPairs(withInner, [{ group: "g:Kunde", max: 9, partial: true }], 5_000)).toEqual(
      [],
    );
    expect(
      betweenPairs(
        withInner,
        [
          { group: "g:Kunde", max: 9, partial: true },
          { group: "g:Produkt", max: 3, partial: false, edges: 1_000 },
        ],
        5_000,
      ),
    ).toEqual([{ pair: ["g:Kunde", "g:Produkt"], maxEdges: 900 }]);
    // Groups no bundle joins ask for nothing.
    const apart: HeldSummary = { ...withInner, bundles: [] };
    expect(
      betweenPairs(
        apart,
        [
          { group: "g:Kunde", max: 9, partial: true },
          { group: "g:Produkt", max: 3, partial: false },
        ],
        5_000,
      ),
    ).toEqual([]);
    expect(betweenPairs(null, [], 5_000)).toEqual([]);
  });

  it("names what a new read no longer has and says how the count changed", () => {
    const state = {
      ...initialHeld(),
      expand: ["g:Kunde", "g:Lieferant"],
      open: [
        { group: "g:Produkt", max: 3, partial: false },
        { group: "g:Rabatt", max: 3, partial: false },
      ],
    };
    const divided: HeldSummary = {
      ...summary,
      groups: [group("g:Kunde/land=DE", 9), group("g:Produkt", 3)],
    };
    expect(missingGroups(state, divided)).toEqual(["g:Rabatt", "g:Lieferant"]);
    expect(rereadChange(100_000, 100_240)).toEqual({ kind: "more", by: 240 });
    expect(rereadChange(100_240, 100_000)).toEqual({ kind: "fewer", by: 240 });
    expect(rereadChange(5, 5)).toEqual({ kind: "same", by: 0 });
  });
});
