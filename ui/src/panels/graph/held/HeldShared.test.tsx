import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GraphSet } from "../../../api/generated/shapes";
import type {
  HeldGraphSet,
  HeldSource,
  HeldSummary,
} from "../../../features/datasources/heldResults";
import { heldViewOf } from "../../../features/datasources/heldViews";
import type { PanelGraph } from "../../types";
import { HeldGraphPanel, PHONE_NODES } from "./HeldGraphPanel";
import { groupNodeId, type HeldCanvas } from "./heldView";

/*
 * A held result on shared pages (board Graph087, D18 and D19): visitors of a public link keep
 * the panel's levels; a snapshot opens as it was frozen and nothing closed opens.
 */

vi.mock("../../../i18n/i18n", () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params === undefined ? key : `${key} ${JSON.stringify(params)}`,
    language: "en",
  }),
}));

const summary: HeldSummary = {
  levels: [{ by: "label" }],
  groups: [
    {
      id: "g:Kunde",
      depth: 0,
      kind: "label",
      caption: "Kunde",
      nodes: 78_400,
      innerEdges: 0,
      hasNext: false,
    },
    {
      id: "g:Produkt",
      depth: 0,
      kind: "label",
      caption: "Produkt",
      nodes: 2,
      innerEdges: 0,
      hasNext: false,
    },
  ],
  bundles: [],
  totals: { nodes: 78_402, edges: 0, groups: 2, bundles: 0, innerEdges: 0 },
  complete: true,
};

function source(frozen?: HeldSource["frozen"]): HeldSource {
  return {
    summary: vi.fn(async () => summary),
    open: vi.fn(async () => ({
      nodes: [
        { id: "p1", labels: ["Produkt"], properties: {} },
        { id: "p2", labels: ["Produkt"], properties: {} },
      ],
      edges: [],
      nodesOf: 2,
      edgesOf: 0,
      missing: 0,
      fadedNodes: [],
      fadedEdges: [],
    })),
    search: vi.fn(async () => ({ hits: [], total: 0 })),
    fixedLevels: true,
    frozen,
  };
}

function heldGraph(resultId: string, from: HeldSource): PanelGraph {
  const graph: HeldGraphSet = {
    nodes: [],
    edges: [],
    schema: { labels: ["Kunde", "Produkt"], edgeTypes: [], propertyKeys: {} },
    held: { resultId, orgId: "", nodes: 78_402, edges: 0, complete: true, source: from },
  };
  return { refId: "A", datasourceId: "", graph: graph as GraphSet } as PanelGraph;
}

let canvas: HeldCanvas | null = null;
let drawn: readonly PanelGraph[] = [];
const ids = () => drawn[0]?.graph.nodes.map((n) => n.id) ?? [];

function show(graph: PanelGraph) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <HeldGraphPanel graphs={[graph]} heldAt={0} nodeLimit={20_000} caption="">
        {(g, held) => {
          drawn = g;
          canvas = held;
          return <p>canvas</p>;
        }}
      </HeldGraphPanel>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  canvas = null;
  drawn = [];
});

describe("a held result on a public link", () => {
  it("keeps the panel's levels but opens and searches", async () => {
    const from = source();
    show(heldGraph("r_pub_1", from));
    await waitFor(() => expect(ids()).toContain(groupNodeId("g:Produkt")));
    expect(screen.queryByText("graphCanvas.held.groups")).toBeNull();
    expect(screen.getByRole("searchbox")).toBeTruthy();
    act(() => canvas?.open("g:Produkt"));
    await waitFor(() => expect(ids()).toContain("p1"));
    expect(from.open).toHaveBeenCalledWith(
      expect.objectContaining({ group: "g:Produkt" }),
      expect.anything(),
    );
    // A visitor's view is known to the page, as a member's is (a snapshot never takes it).
    expect(heldViewOf("r_pub_1")?.open).toEqual([
      { group: "g:Produkt", max: expect.any(Number), edges: expect.any(Number), partial: false },
    ]);
  });
});

describe("a held result in a snapshot", () => {
  it("opens as it was frozen, read-only, and says that closed groups stay closed", async () => {
    const from = source({
      levels: [{ by: "label" }],
      expand: [],
      open: [{ group: "g:Produkt", max: 20_000, partial: false }],
      pulled: [],
      dashboardHref: "/dashboards/d1",
    });
    show(heldGraph("frozen:1:g1:A", from));
    await waitFor(() => expect(ids()).toEqual(expect.arrayContaining(["p1", "p2"])));
    expect(ids()).toContain(groupNodeId("g:Kunde"));
    expect(screen.queryByText("graphCanvas.held.groups")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(heldViewOf("frozen:1:g1:A")).toBeUndefined();

    act(() => canvas?.open("g:Kunde"));
    const note = await screen.findByText(/graphCanvas.held.frozenClosed/);
    expect(note.textContent).toContain('"name":"Kunde"');
    expect(
      screen.getByRole("link", { name: "graphCanvas.held.toDashboard" }).getAttribute("href"),
    ).toBe("/dashboards/d1");
    // Nothing closes and nothing new is asked for.
    act(() => canvas?.close("g:Produkt"));
    expect(ids()).toContain("p1");
    expect(from.open).toHaveBeenCalledTimes(1);
  });

  it("keeps what it froze on a phone, more than a phone's places", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })),
    );
    const from = source({
      levels: [{ by: "label" }],
      expand: [],
      open: [{ group: "g:Kunde", max: 20_000, partial: false }],
      pulled: [],
    });
    const many = Array.from({ length: PHONE_NODES + 10 }, (_, i) => ({
      id: `k${String(i)}`,
      labels: ["Kunde"],
      properties: {},
    }));
    from.open = vi.fn(async () => ({
      nodes: many,
      edges: [],
      nodesOf: many.length,
      edgesOf: 0,
      missing: 0,
      fadedNodes: [],
      fadedEdges: [],
    }));
    show(heldGraph("frozen:2:g1:A", from));
    await waitFor(() => expect(ids()).toContain("k0"));
    // Nothing closed itself: a snapshot could not open it again.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ids()).toContain(`k${String(PHONE_NODES + 9)}`);
    expect(screen.queryByText(/graphCanvas.held.narrowed/)).toBeNull();
    vi.unstubAllGlobals();
  });
});
