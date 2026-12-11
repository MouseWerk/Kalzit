import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GraphSet, QueryResponse } from "../../api/generated/shapes";
import { PANEL_DATA_KEY } from "../dashboards/usePanelResults";
import {
  fetchRows,
  fetchSummary,
  type HeldGraphSet,
  heldOf,
  openHeld,
} from "../datasources/heldResults";
import { heldViewOf, useRememberedView } from "../datasources/heldViews";
import {
  graphViewsOf,
  queryPublicPanelStreamed,
  tooLargeByGroup,
  withFrozenViews,
} from "./heldShares";

function lines(items: unknown[]): Response {
  return new Response(items.map((l) => `${JSON.stringify(l)}\n`).join(""), {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

function refusal(status: number, reason: string, params: Record<string, string> = {}): Response {
  return Response.json(
    { error: { code: status === 404 ? "not_found" : "validation", message: "no", reason, params } },
    { status },
  );
}

const summary = {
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
      innerEdges: 1,
      hasNext: false,
    },
  ],
  bundles: [{ from: "g:Kunde", to: "g:Produkt", edges: 9, types: { KAUFT: 9 } }],
  totals: { nodes: 78_402, edges: 10, groups: 2, bundles: 1, innerEdges: 1 },
  complete: true,
};

/** A snapshot's answer of a network panel: Produkt open, Kunde 3 pulled out (D19). */
function frozenAnswer(): QueryResponse {
  const graph = {
    nodes: [
      { id: "p1", labels: ["Produkt"], properties: { name: "Tee" } },
      { id: "p2", labels: ["Produkt"], properties: { name: "Kaffee" } },
      { id: "k3", labels: ["Kunde"], properties: { name: "Mia Schulz" } },
    ],
    edges: [
      { id: "e1", type: "NEBEN", from: "p1", to: "p2", properties: {} },
      { id: "e2", type: "KAUFT", from: "k3", to: "p1", properties: {} },
    ],
    schema: { labels: ["Kunde", "Produkt"], edgeTypes: ["KAUFT"], propertyKeys: {} },
    frozen: {
      levels: [],
      expand: [],
      open: [{ group: "g:Produkt", max: 20_000, partial: false }],
      pulled: [{ id: "k3", path: ["g:Kunde"] }],
      summary,
      answers: [
        {
          group: "g:Produkt",
          nodes: [2, 0, 1],
          edges: [0, 1],
          nodesOf: 3,
          edgesOf: 2,
          missing: 0,
          fadedNodes: [0],
          fadedEdges: [1],
        },
        {
          between: ["g:Kunde", "g:Produkt"],
          nodes: [],
          edges: [1],
          nodesOf: 0,
          edgesOf: 4,
          missing: 0,
        },
        { nodes: [2], edges: [], nodesOf: 1, edgesOf: 0, missing: 0 },
      ],
      complete: true,
    },
  };
  return { results: { A: { result: { shape: "graph", graph: graph as unknown as GraphSet } } } };
}

function graphOf(response: QueryResponse | undefined): GraphSet {
  const outcome = response?.results.A;
  if (outcome === undefined || !("result" in outcome) || outcome.result.shape !== "graph") {
    throw new Error("no graph");
  }
  return outcome.result.graph;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a snapshot's frozen graph", () => {
  it("stands for a held result that answers from what the snapshot stored", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const shown = withFrozenViews({ g1: frozenAnswer() }, "/dashboards/d1");
    const graph = graphOf(shown.g1);
    expect(graph.nodes).toEqual([]);
    expect("frozen" in graph).toBe(false);
    const held = heldOf(graph);
    expect(held).toMatchObject({ nodes: 78_402, edges: 10, complete: true });
    expect(held?.source?.fixedLevels).toBe(true);
    expect(held?.source?.frozen).toMatchObject({
      open: [{ group: "g:Produkt" }],
      pulled: [{ id: "k3" }],
      dashboardHref: "/dashboards/d1",
    });
    if (held === undefined) return;
    expect(await fetchSummary(held, { levels: [], expand: [] })).toEqual(summary);
    const opened = await openHeld(held, {
      levels: [],
      group: "g:Produkt",
      ids: ["k3"],
      maxNodes: 9,
    });
    expect(opened.nodes.map((n) => n.id)).toEqual(["k3", "p1", "p2"]);
    expect(opened.edges.map((e) => e.id)).toEqual(["e1", "e2"]);
    // The panel's dimming filters, as frozen.
    expect([opened.fadedNodes, opened.fadedEdges]).toEqual([["p1"], ["e2"]]);
    const pulled = await openHeld(held, { levels: [], ids: ["k3"], maxNodes: 1 });
    expect(pulled.nodes.map((n) => n.id)).toEqual(["k3"]);
    // A group that was closed is not in the snapshot.
    await expect(openHeld(held, { levels: [], group: "g:Kunde", maxNodes: 9 })).rejects.toThrow();
    // The edges between two open groups, as frozen for the pair, asked in either order.
    const between = await openHeld(held, {
      levels: [],
      between: ["g:Produkt", "g:Kunde"],
      maxNodes: 0,
      maxEdges: 9,
    });
    expect(between.nodes).toEqual([]);
    expect(between.edges.map((e) => e.id)).toEqual(["e2"]);
    expect(between.edgesOf).toBe(4);
    // A pair the snapshot did not freeze: no edges, never another answer's nodes.
    const unknown = await openHeld(held, {
      levels: [],
      between: ["g:Kunde", "g:Lieferant"],
      maxNodes: 0,
    });
    expect(unknown).toEqual({
      nodes: [],
      edges: [],
      nodesOf: 0,
      edgesOf: 0,
      missing: 0,
      fadedNodes: [],
      fadedEdges: [],
    });
    // A snapshot keeps no tables: they are not asked for.
    expect(held.source?.rows).toBeUndefined();
    await expect(fetchRows(held, { table: "groups", levels: [] })).rejects.toThrow();
    // Nothing of it asks the server.
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leaves other answers as they are", () => {
    const plain: QueryResponse = {
      results: {
        A: {
          result: {
            shape: "graph",
            graph: {
              nodes: [{ id: "a", labels: [], properties: {} }],
              edges: [],
              schema: { labels: [], edgeTypes: [], propertyKeys: {} },
            },
          },
        },
      },
    };
    expect(withFrozenViews({ g1: plain }).g1).toEqual(plain);
  });
});

describe("a public link's large graph", () => {
  it("reads as a stream and asks the link's own routes for groups", async () => {
    const paths: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input);
        paths.push(path);
        if (path.endsWith("/query/stream")) {
          return lines([
            { type: "start", refId: "A", resultId: "r_ab_1" },
            { type: "held", refId: "A", resultId: "r_ab_1", expiresInS: 900 },
            { type: "summary", refId: "A", partial: false, ...summary },
            {
              type: "end",
              refId: "A",
              nodes: 78_402,
              edges: 10,
              complete: true,
              held: true,
              resultId: "r_ab_1",
              schema: { labels: [], edgeTypes: [], propertyKeys: {} },
            },
            { type: "done" },
          ]);
        }
        return Response.json(summary);
      }),
    );
    const events = { onResultGone: vi.fn(), onLinkGone: vi.fn() };
    const response = await queryPublicPanelStreamed("tok", "g1", { from: 1, to: 2 }, events);
    expect(paths[0]).toBe("/api/public/dashboards/tok/panels/g1/query/stream");
    const held = heldOf(graphOf(response));
    expect(held?.resultId).toBe("r_ab_1");
    expect(held?.source?.fixedLevels).toBe(true);
    expect(held?.source?.frozen).toBeUndefined();
    if (held === undefined) return;
    await fetchSummary(held, { levels: [{ by: "label" }], expand: [] });
    expect(paths[1]).toBe("/api/public/dashboards/tok/graph/results/r_ab_1/summary");
    // Its tables come from the link's routes too (frame 14).
    await fetchRows(held, { table: "groups", levels: [{ by: "label" }] }).catch(() => undefined);
    expect(paths[2]).toBe("/api/public/dashboards/tok/graph/results/r_ab_1/rows");
  });

  it("reads again when the result is gone and closes the page when the link is", async () => {
    let answer = refusal(404, "graph.result_gone", { cause: "gone" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer.clone()),
    );
    const events = { onResultGone: vi.fn(), onLinkGone: vi.fn() };
    const graph: HeldGraphSet = {
      nodes: [],
      edges: [],
      schema: { labels: [], edgeTypes: [], propertyKeys: {} },
      held: { resultId: "r_ab_1", orgId: "", nodes: 1, edges: 0, complete: true },
    };
    const { publicHeldSource } = await import("./heldShares");
    const held = { ...graph.held, source: publicHeldSource("tok", "r_ab_1", events) };
    await expect(fetchSummary(held, { levels: [], expand: [] })).rejects.toThrow();
    expect(events.onResultGone).toHaveBeenCalledTimes(1);
    expect(events.onLinkGone).not.toHaveBeenCalled();
    answer = refusal(404, "sharing.unavailable");
    await expect(openHeld(held, { levels: [], group: "g:Kunde", maxNodes: 5 })).rejects.toThrow();
    expect(events.onLinkGone).toHaveBeenCalledTimes(1);
  });
});

describe("a snapshot of a dashboard with held results", () => {
  it("sends what each panel's canvas draws, without the groups left closed", () => {
    const client = new QueryClient();
    const graph: HeldGraphSet = {
      nodes: [],
      edges: [],
      schema: { labels: [], edgeTypes: [], propertyKeys: {} },
      held: { resultId: "r_ab_7", orgId: "o1", nodes: 9, edges: 0, complete: true },
    };
    client.setQueryData(
      [PANEL_DATA_KEY, "o1", "d1", "g1", "stored", "x"],
      [{ refId: "A", result: { shape: "graph", graph } }],
    );
    client.setQueryData(
      [PANEL_DATA_KEY, "o1", "d1", "t1", "stored"],
      [{ refId: "A", result: { shape: "frame" } }],
    );
    const view = {
      levels: [{ by: "label" as const }],
      expand: [],
      open: [
        { group: "g:Kunde", max: 10, partial: false },
        { group: "g:Produkt", max: 10, partial: false },
      ],
      pulled: [],
    };
    const { unmount } = renderHook(() => useRememberedView("r_ab_7", view));
    // With the result it draws, whose community levels the snapshot keeps.
    expect(graphViewsOf(client, "o1", "d1")).toEqual({ g1: { ...view, result: "r_ab_7" } });
    expect(graphViewsOf(client, "o1", "d1", { g1: ["g:Kunde"] }).g1?.open).toEqual([
      { group: "g:Produkt", max: 10, partial: false },
    ]);
    unmount();
    expect(graphViewsOf(client, "o1", "d1")).toEqual({});

    // A public snapshot keeps the label groups of a view grouped further.
    const deeper = {
      levels: [{ by: "label" as const }, { by: "property" as const, key: "land" }],
      expand: ["g:Kunde"],
      open: [
        { group: "g:Kunde/land=DE", max: 10, partial: false },
        { group: "g:Produkt", max: 10, partial: false },
      ],
      pulled: [{ id: "n1", path: ["g:Kunde", "g:Kunde/land=DE"] }],
    };
    const again = renderHook(() => useRememberedView("r_ab_7", deeper));
    expect(graphViewsOf(client, "o1", "d1").g1).toEqual({ ...deeper, result: "r_ab_7" });
    expect(graphViewsOf(client, "o1", "d1", {}, true).g1).toEqual({
      levels: [],
      expand: [],
      open: [{ group: "g:Produkt", max: 10, partial: false }],
      pulled: deeper.pulled,
    });
    again.unmount();
    // A view grouped by the levels saved with its panel stays so, as visitors see it (D18).
    const saved = renderHook(() => useRememberedView("r_ab_7", deeper, deeper.levels));
    expect(graphViewsOf(client, "o1", "d1", {}, true).g1).toEqual({ ...deeper, result: "r_ab_7" });
    saved.unmount();
  });

  it("keeps the view of each canvas of one result until that canvas goes", () => {
    const view = (group: string) => ({
      levels: [],
      expand: [],
      open: [{ group, max: 10, partial: false }],
      pulled: [],
    });
    const first = renderHook(() => useRememberedView("r_two", view("g:Kunde")));
    const second = renderHook(() => useRememberedView("r_two", view("g:Produkt")));
    expect(heldViewOf("r_two")).toEqual(view("g:Produkt"));
    second.unmount();
    // The other canvas still draws its view.
    expect(heldViewOf("r_two")).toEqual(view("g:Kunde"));
    first.unmount();
    expect(heldViewOf("r_two")).toBeUndefined();
  });

  it("reads which group makes a snapshot fit", async () => {
    const { ApiError } = await import("../../api/client");
    const error = new ApiError("validation", 422, "too large", undefined, {
      error: {
        code: "validation",
        message: "too large",
        reason: "sharing.snapshot_too_large",
        params: {
          max: "10000000",
          size: "14200000",
          panelId: "g1",
          group: "g:Produkt",
          groupCaption: "Produkt",
          groupBytes: "13100000",
        },
      },
    });
    expect(tooLargeByGroup(error)).toEqual({
      size: 14_200_000,
      max: 10_000_000,
      panelId: "g1",
      group: "g:Produkt",
      caption: "Produkt",
      groupBytes: 13_100_000,
    });
  });
});
