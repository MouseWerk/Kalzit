import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GraphSet } from "../../../api/generated/shapes";
import type { HeldGraphSet } from "../../../features/datasources/heldResults";
import type { PanelGraph } from "../../types";
import { HeldGraphPanel } from "./HeldGraphPanel";
import { groupNodeId, type HeldCanvas } from "./heldView";

vi.mock("../../../i18n/i18n", () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params === undefined ? key : `${key} ${JSON.stringify(params)}`,
    language: "en",
  }),
}));

const schema = {
  labels: ["Kunde", "Produkt"],
  edgeTypes: ["KAUFT"],
  propertyKeys: { Kunde: ["land"] },
};

function heldGraph(resultId = "r_1"): PanelGraph {
  const graph: HeldGraphSet = {
    nodes: [],
    edges: [],
    schema,
    held: { resultId, orgId: "o1", nodes: 78_403, edges: 431_600, complete: true },
  };
  return { refId: "A", datasourceId: "ds", graph: graph as GraphSet } as PanelGraph;
}

const group = (id: string, nodes: number, hasNext = false) => ({
  id,
  depth: id.split("/").length - 1,
  kind: "label",
  caption: id.slice(2),
  nodes,
  innerEdges: 0,
  hasNext,
});

function summary(groups: ReturnType<typeof group>[]) {
  return {
    levels: [{ by: "label" }],
    groups,
    bundles: [],
    totals: { nodes: 78_403, edges: 431_600, groups: groups.length, bundles: 0, innerEdges: 0 },
    complete: true,
  };
}

function lines(items: unknown[]): Response {
  return new Response(items.map((l) => `${JSON.stringify(l)}\n`).join(""), {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

let canvas: HeldCanvas | null = null;
let drawn: readonly PanelGraph[] = [];

function screenOf(graphs: PanelGraph[], nodeLimit = 20_000) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (
    <QueryClientProvider client={client}>
      <HeldGraphPanel graphs={graphs} heldAt={0} nodeLimit={nodeLimit} caption="">
        {(g, held) => {
          drawn = g;
          canvas = held;
          return <p>canvas</p>;
        }}
      </HeldGraphPanel>
    </QueryClientProvider>
  );
  return { client, ...render(view) };
}

const ids = () => drawn[0]?.graph.nodes.map((n) => n.id) ?? [];

afterEach(() => {
  vi.unstubAllGlobals();
  canvas = null;
  drawn = [];
});

describe("a held result on the canvas", () => {
  it("draws its groups, opens one that fits and divides one that does not", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const body = JSON.parse(String(init?.body));
        bodies.push({ path, body });
        if (path.endsWith("/summary")) {
          return Response.json(
            body.expand.includes("g:Kunde")
              ? summary([
                  group("g:Kunde/land=DE", 40_000),
                  group("g:Kunde/land=AT", 38_400),
                  group("g:Produkt", 3),
                ])
              : summary([group("g:Kunde", 78_400, true), group("g:Produkt", 3)]),
          );
        }
        expect(path).toBe("/api/orgs/o1/graph/results/r_1/open");
        return lines([
          { type: "nodes", items: [{ id: "p1", labels: ["Produkt"], properties: {} }] },
          { type: "end", nodesOf: 1, edgesOf: 0, missing: 0 },
        ]);
      }),
    );
    screenOf([heldGraph()]);
    await waitFor(() => expect(ids()).toEqual([groupNodeId("g:Kunde"), groupNodeId("g:Produkt")]));
    expect(screen.getByText(/graphCanvas.held.drawn/)).toBeTruthy();

    act(() => canvas?.open("g:Produkt"));
    await waitFor(() => expect(ids()).toContain("p1"));
    expect(bodies).toContainEqual({
      path: "/api/orgs/o1/graph/results/r_1/open",
      body: {
        levels: [{ by: "label" }],
        group: "g:Produkt",
        ids: [],
        maxNodes: 19_999,
        partial: false,
      },
    });
    expect(canvas?.view.groups.get(groupNodeId("g:Produkt"))?.open).toBe(true);

    act(() => canvas?.open("g:Kunde"));
    await waitFor(() => expect(ids()).toContain(groupNodeId("g:Kunde/land=DE")));
    // The path above the canvas leads back.
    expect(screen.getByRole("navigation", { name: "graphCanvas.held.path" })).toBeTruthy();
  });

  it("asks what to do with a group too large and without a next level", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/summary")) {
          return Response.json(summary([group("g:Kunde", 78_400), group("g:Produkt", 3)]));
        }
        expect(JSON.parse(String(init?.body))).toMatchObject({
          group: "g:Kunde",
          maxNodes: 500,
          partial: true,
        });
        return lines([{ type: "end", nodesOf: 78_400, edgesOf: 0, missing: 0 }]);
      }),
    );
    screenOf([heldGraph()]);
    await waitFor(() => expect(ids()).toHaveLength(2));
    act(() => canvas?.open("g:Kunde"));
    expect(screen.getAllByText(/graphCanvas.held.tooLarge/)).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /graphCanvas.held.showBest/ }));
    await waitFor(() => expect(canvas?.view.groups.get(groupNodeId("g:Kunde"))?.open).toBe(true));
  });

  it("says plainly when the result expired and reads it again once", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "not_found",
              message: "gone",
              reason: "graph.result_gone",
              params: { cause: "gone" },
            },
          },
          { status: 404 },
        ),
      ),
    );
    const { client } = screenOf([heldGraph("r_gone")]);
    const reread = vi.spyOn(client, "invalidateQueries");
    await waitFor(() => expect(screen.getAllByText("graphCanvas.held.expired")).toHaveLength(2));
    expect(reread).toHaveBeenCalledTimes(1);
  });

  it("searches the whole result and pulls a hit out of its closed group", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path.endsWith("/summary"))
          return Response.json(summary([group("g:Kunde", 78_400, true)]));
        if (path.endsWith("/search")) {
          expect(JSON.parse(String(init?.body))).toMatchObject({ text: "mia", limit: 50 });
          return Response.json({
            hits: [
              {
                node: { id: "k7", labels: ["Kunde"], properties: { name: "Mia Schulz" } },
                path: ["g:Kunde"],
              },
            ],
            total: 1,
          });
        }
        expect(JSON.parse(String(init?.body))).toMatchObject({ ids: ["k7"], maxNodes: 1 });
        return lines([
          {
            type: "nodes",
            items: [{ id: "k7", labels: ["Kunde"], properties: { name: "Mia Schulz" } }],
          },
          { type: "end", nodesOf: 1, edgesOf: 0, missing: 0 },
        ]);
      }),
    );
    screenOf([heldGraph()]);
    await waitFor(() => expect(ids()).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("graphCanvas.held.search.label"), {
      target: { value: "mia" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "graphCanvas.held.search.show" }));
    await waitFor(() => expect(ids()).toContain("k7"));
    expect(canvas?.isPulled("k7")).toBe(true);
    expect(canvas?.view.groups.get(groupNodeId("g:Kunde"))?.caption).toMatch(/captionPulled/);
    act(() => canvas?.pullBack("k7"));
    await waitFor(() => expect(ids()).not.toContain("k7"));
  });
});
