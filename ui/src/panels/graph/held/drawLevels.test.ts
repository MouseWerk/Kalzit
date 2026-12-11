import { describe, expect, it } from "vitest";
import type { GraphSet } from "../../../api/generated/shapes";
import type { GraphPalette } from "../colors";
import { DEFAULT_STYLE, edgeDisplay, nodeDisplay, ringDisplay } from "../drawing";
import { buildGraphModel, edgeWidths, nodeSizes } from "../model";
import { BORDER_ATTRIBUTE, BORDER_COLOR_ATTRIBUTE } from "../style/attributes";
import { allVisible, buildView, labelRanks } from "../view";
import { DOT_PX } from "./detail";

const palette: GraphPalette = {
  series: ["#102030", "#222222"],
  dimmed: ["#eeeeee", "#dddddd"],
  neutral: "#333333",
  neutralDimmed: "#cccccc",
  edge: "#444444",
  edgeDimmed: "#bbbbbb",
  text: "#000000",
  background: "#ffffff",
  font: "sans-serif",
  boldWeight: "600",
  selection: "#f0f0f0",
  ramps: { blues: ["#b1", "#b2", "#b3", "#b4", "#b5"], gyr: [], grays: [] },
  dimmedRamps: { blues: ["#d1", "#d2", "#d3", "#d4", "#d5"], gyr: [], grays: [] },
};

const SET: GraphSet = {
  nodes: [
    { id: "a", labels: ["Person"], properties: { name: "Ada" } },
    { id: "b", labels: ["Person"], properties: { name: "Bob" } },
    { id: "c", labels: ["City"], properties: { title: "Graz" } },
  ],
  edges: [
    { id: "ab", type: "KNOWS", from: "a", to: "b", properties: {} },
    { id: "bc", type: "LIVES_IN", from: "b", to: "c", properties: {} },
  ],
  schema: { labels: ["Person", "City"], edgeTypes: [], propertyKeys: {} },
};

function state(detail: "overview" | "dots" | "full" | null, selected: number[] = []) {
  const m = buildGraphModel([SET], { nodeLimit: 100, caption: "" });
  const v = buildView(m, {
    sizes: nodeSizes(m, "degree"),
    widths: edgeWidths(m, ""),
    groups: Int32Array.from(m.nodes, (n) => n.label),
    cluster: false,
    open: new Set(),
    clusterCaption: () => "unused",
    unlabelled: "none",
  });
  return {
    view: v,
    palette,
    visibility: allVisible(v),
    ranks: labelRanks(v),
    selected: new Set(selected),
    neighbours: new Set<number>(),
    drawStyle: { ...DEFAULT_STYLE, arrows: "always" as const, edgeLabels: "always" as const },
    detail,
  };
}

const base = { x: 0, y: 0, size: 5, label: "x" } as never;
const edge = { size: 1 } as never;

describe("a held result's detail levels", () => {
  it("draws far-away nodes as nameless dots in their label's colour, edges resting", () => {
    const p = state("overview");
    const dot = nodeDisplay(0, base, p, 1);
    expect(dot.size).toBe(DOT_PX);
    expect(dot.color).toBe("#102030");
    expect(dot.label).toBeNull();
    expect(dot.labelVisibility).toBe("hidden");
    expect(edgeDisplay(0, edge, p).visibility).toBe("hidden");
  });

  it("keeps size and colour at middle distance, lines without arrows or names", () => {
    const p = state("dots");
    const node = nodeDisplay(0, base, p, 1);
    expect(node.size).not.toBe(DOT_PX);
    const line = edgeDisplay(0, edge, p);
    expect(line.visibility).not.toBe("hidden");
    expect(line.head).toBeUndefined();
    expect(line.label).toBeNull();
    // Without a level everything is drawn, as for a graph the browser holds whole.
    expect(edgeDisplay(0, edge, state(null)).head).toBe("arrow");
  });

  it("keeps everything for what is selected and the edges at it", () => {
    const p = state("overview", [0]);
    expect(nodeDisplay(0, base, p, 1).size).not.toBe(DOT_PX);
    const touching = p.view.edges.findIndex((e) => e.source === 0 || e.target === 0);
    expect(edgeDisplay(touching, edge, p).visibility).not.toBe("hidden");
  });

  it("bends an edge between open groups unless it is selected", () => {
    const p = state("full");
    expect(edgeDisplay(0, edge, p, 0.4)).toMatchObject({ path: "curved", curvature: 0.4 });
    expect(edgeDisplay(0, edge, p).path).toBeUndefined();
  });
});

describe("an open group's ring", () => {
  it("is its label's colour at 15 % with a thin edge and its name in the text colour", () => {
    const ring = ringDisplay(base, 0, false, true, { palette, drawStyle: DEFAULT_STYLE }, 40);
    expect(ring.color).toBe("rgba(16, 32, 48, 0.15)");
    expect(ring[BORDER_COLOR_ATTRIBUTE as never]).toBe("#102030");
    expect(ring[BORDER_ATTRIBUTE as never]).toBeGreaterThan(0);
    expect(ring.size).toBe(40);
    expect(ring.labelColor).toBe("#000000");
    expect(ring.zIndex).toBe(0);
    // Selected reads in weight and the neutral tint, never an accent.
    const chosen = ringDisplay(base, 0, true, true, { palette, drawStyle: DEFAULT_STYLE }, 40);
    expect(chosen.labelFont).toBe("600 sans-serif");
    expect(chosen.labelBackgroundColor).toBe("#f0f0f0");
  });

  it("drops the tint with forced colours", () => {
    const forced = { palette: { ...palette, forced: true }, drawStyle: DEFAULT_STYLE };
    const ring = ringDisplay(base, 0, false, true, forced, 40);
    expect(ring.color).toBe("rgba(0, 0, 0, 0)");
    expect(ring[BORDER_COLOR_ATTRIBUTE as never]).toBe("#000000");
  });
});
