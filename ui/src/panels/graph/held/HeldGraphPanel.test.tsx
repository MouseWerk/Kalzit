import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GraphSet } from "../../../api/generated/shapes";
import { HELD_STATUS_KEY, type HeldGraphSet } from "../../../features/datasources/heldResults";
import { chooseOption, optionValues, waitForOption } from "../../../test/select";
import type { PanelGraph } from "../../types";
import type { GraphFilterSet } from "../filters/model";
import { HeldGraphPanel } from "./HeldGraphPanel";
import { groupNodeId, type HeldCanvas } from "./heldView";

vi.mock("../../../i18n/i18n", () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params === undefined ? key : `${key} ${JSON.stringify(params)}`,
    language: "en",
    dateLocale: "en",
  }),
  hasMessage: () => false,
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

function screenOf(graphs: PanelGraph[], nodeLimit = 20_000, filters?: GraphFilterSet) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (
    <QueryClientProvider client={client}>
      <HeldGraphPanel graphs={graphs} heldAt={0} nodeLimit={nodeLimit} caption="" filters={filters}>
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

describe("a held result's levels", () => {
  /** The panel with its state saying `mayWorkOut`, its query client and the summaries it asks for. */
  function withRights(mayWorkOut: boolean) {
    const summaries: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if ((init?.method ?? "GET") === "GET") {
          return Response.json({ id: "r_1", nodes: 78_403, bytes: 1, mayWorkOut });
        }
        const body = JSON.parse(String(init?.body));
        if (path.endsWith("/summary")) summaries.push(body);
        return Response.json(summary([group("g:Kunde", 78_400), group("g:Produkt", 3)]));
      }),
    );
    const { client } = screenOf([heldGraph()]);
    return { summaries, client };
  }

  it("offers communities and components only to those who may run the step", async () => {
    const { client } = withRights(false);
    fireEvent.click(await screen.findByRole("button", { name: "graphCanvas.held.groups" }));
    const by = screen.getByRole("combobox", { name: /graphCanvas.held.levels.by/ });
    // The status has landed, not only been asked for: the card renders with it before the checks.
    await waitFor(() =>
      expect(client.getQueryData([HELD_STATUS_KEY, "o1", "r_1"])).toMatchObject({
        mayWorkOut: false,
      }),
    );
    await act(async () => {});
    expect(optionValues(by)).not.toContain("c:louvain");
    expect(optionValues(by)).not.toContain("k");
  });

  it("asks before working out communities, and applies components at once", async () => {
    const { summaries } = withRights(true);
    fireEvent.click(await screen.findByRole("button", { name: "graphCanvas.held.groups" }));
    const by = screen.getByRole("combobox", { name: /graphCanvas.held.levels.by/ });
    // The status with `mayWorkOut` arrives after the card opens; the list stays open meanwhile.
    await waitForOption(by, "graphCanvas.held.level.louvain");
    const before = summaries.length;
    chooseOption(by, "c:louvain");
    expect(screen.getByText("graphCanvas.held.levels.ask")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "graphCanvas.held.levels.askCancel" }));
    expect(summaries.length).toBe(before);
    chooseOption(by, "c:louvain");
    fireEvent.click(screen.getByRole("button", { name: "graphCanvas.held.levels.askConfirm" }));
    await waitFor(() =>
      expect(summaries.at(-1)?.levels).toEqual([{ by: "community", algorithm: "louvain" }]),
    );
    chooseOption(screen.getByRole("combobox", { name: /graphCanvas.held.levels.by/ }), "k");
    expect(screen.queryByText("graphCanvas.held.levels.ask")).toBeNull();
    await waitFor(() => expect(summaries.at(-1)?.levels).toEqual([{ by: "component" }]));
  });
});

describe("a held result on the canvas", () => {
  it("sends the panel's filters the server reads and says what matches", async () => {
    const bodies: { path: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const body = JSON.parse(String(init?.body));
        bodies.push({ path, body });
        const answer = summary([group("g:Kunde", 78_400), group("g:Produkt", 3)]);
        return Response.json({
          ...answer,
          totals: { ...answer.totals, matchedNodes: 31_363, allNodes: 78_403 },
        });
      }),
    );
    const land = {
      id: "f1",
      target: { kind: "node" as const, label: "Kunde" },
      property: "land",
      keepMissing: false,
      condition: { kind: "values" as const, values: ["DE"] },
    };
    const life = {
      id: "f2",
      target: { kind: "node" as const },
      property: "seit",
      keepMissing: true,
      condition: { kind: "time" as const, from: 0, until: "bis" },
    };
    screenOf([heldGraph()], 20_000, { mode: "dim", filters: [land, life] });
    await waitFor(() => expect(screen.getByText(/graphCanvas.held.matched/)).toBeTruthy());
    expect(bodies[0]?.body.filters).toEqual({ mode: "dim", filters: [land] });
    expect(screen.getByText(/graphCanvas.held.filters.aside/)).toBeTruthy();
    // Without the page's data export there is no file to offer.
    expect(screen.queryByRole("button", { name: "graphCanvas.held.export.open" })).toBeNull();
    expect(screen.getByRole("button", { name: /graphCanvas.held.filters.openCount/ })).toBeTruthy();
  });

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
        maxNodes: 19_999,
        // No edges are drawn yet: all of the canvas's edges are free.
        maxEdges: 100_000,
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

  it("records opening and closing a group as steps Ctrl+Z takes back", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/summary")) {
          return Response.json(summary([group("g:Kunde", 78_400, true), group("g:Produkt", 3)]));
        }
        return lines([
          { type: "nodes", items: [{ id: "p1", labels: ["Produkt"], properties: {} }] },
          { type: "end", nodesOf: 1, edgesOf: 0, missing: 0 },
        ]);
      }),
    );
    screenOf([heldGraph()]);
    await waitFor(() => expect(ids()).toHaveLength(2));
    const steps: { label: string; undo: () => void; redo: () => void }[] = [];
    act(() => canvas?.setRecorder((label, undo, redo) => steps.push({ label, undo, redo })));
    act(() => canvas?.open("g:Produkt"));
    await waitFor(() => expect(ids()).toContain("p1"));
    expect(steps.map((s) => s.label)).toEqual([expect.stringMatching(/graphCanvas.step.opened/)]);
    act(() => steps[0]?.undo());
    await waitFor(() => expect(ids()).not.toContain("p1"));
    expect(canvas?.view.groups.get(groupNodeId("g:Produkt"))?.open).toBe(false);
    act(() => steps[0]?.redo());
    await waitFor(() => expect(ids()).toContain("p1"));
    act(() => canvas?.close("g:Produkt"));
    await waitFor(() => expect(ids()).not.toContain("p1"));
    expect(steps.at(-1)?.label).toMatch(/graphCanvas.step.closedOne/);
    act(() => steps.at(-1)?.undo());
    await waitFor(() => expect(ids()).toContain("p1"));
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
    act(() => canvas?.pullBack("k7", "Kunde 7"));
    await waitFor(() => expect(ids()).not.toContain("k7"));
  });

  it("counts the pulled request's edges again when a group opens beside the pulled nodes", async () => {
    const pulls: { ids: string[]; maxEdges: number }[] = [];
    const node = (id: string, label: string) => ({ id, labels: [label], properties: {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const body = JSON.parse(String(init?.body));
        if (path.endsWith("/summary")) {
          return Response.json(summary([group("g:Kunde", 78_400, true), group("g:Produkt", 2)]));
        }
        if (path.endsWith("/search")) {
          return Response.json({
            hits: [{ node: node("k7", "Kunde"), path: ["g:Kunde"] }],
            total: 1,
          });
        }
        if (body.group === "g:Produkt") {
          return lines([
            { type: "nodes", items: [node("p1", "Produkt"), node("p2", "Produkt")] },
            {
              type: "edges",
              items: [{ id: "e1", type: "KAUFT", from: "p1", to: "p2", properties: {} }],
            },
            { type: "end", nodesOf: 2, edgesOf: 1, missing: 0 },
          ]);
        }
        pulls.push({ ids: body.ids, maxEdges: body.maxEdges });
        return lines([
          { type: "nodes", items: body.ids.map((id: string) => node(id, "Kunde")) },
          { type: "end", nodesOf: body.ids.length, edgesOf: 0, missing: 0 },
        ]);
      }),
    );
    screenOf([heldGraph()]);
    await waitFor(() => expect(ids()).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("graphCanvas.held.search.label"), {
      target: { value: "k7" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "graphCanvas.held.search.show" }));
    await waitFor(() => expect(ids()).toContain("k7"));
    expect(pulls.at(-1)).toEqual({ ids: ["k7"], maxEdges: 100_000 });
    // The group's edge is drawn now: the pulled request may read only what is still free.
    act(() => canvas?.open("g:Produkt"));
    await waitFor(() =>
      expect(pulls.at(-1)).toEqual({ ids: ["k7", "p1", "p2"], maxEdges: 99_999 }),
    );
    await waitFor(() => expect(ids()).toEqual(expect.arrayContaining(["k7", "p1", "p2"])));
  });

  it("says a lost right plainly and does not read again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "not_found",
              message: "gone",
              reason: "graph.result_gone",
              params: { cause: "rights" },
            },
          },
          { status: 404 },
        ),
      ),
    );
    const { client } = screenOf([heldGraph("r_rights")]);
    const reread = vi.spyOn(client, "invalidateQueries");
    await waitFor(() => expect(screen.getAllByText("graphCanvas.held.rights")).toHaveLength(2));
    expect(reread).not.toHaveBeenCalled();
  });

  it("takes the overview the stream ended with instead of asking for it", async () => {
    const fetch = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    const graph = heldGraph();
    const held = (graph.graph as HeldGraphSet).held;
    held.summary = summary([group("g:Kunde", 78_400, true)]) as NonNullable<typeof held.summary>;
    screenOf([graph]);
    await waitFor(() => expect(ids()).toEqual([groupNodeId("g:Kunde")]));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("puts a group back and asks when the server finds it too large for the free places", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/summary")) {
          return Response.json(summary([group("g:Kunde", 400), group("g:Produkt", 3)]));
        }
        return Response.json(
          {
            error: {
              code: "conflict",
              message: "too many",
              reason: "graph.draw_budget",
              params: { nodes: "400", max: "120", next: "false" },
            },
          },
          { status: 409 },
        );
      }),
    );
    screenOf([heldGraph()]);
    await waitFor(() => expect(ids()).toHaveLength(2));
    act(() => canvas?.open("g:Kunde"));
    await waitFor(() => expect(screen.getAllByText(/graphCanvas.held.tooLarge/)).toHaveLength(1));
    expect(canvas?.view.groups.get(groupNodeId("g:Kunde"))?.open).toBe(false);
  });

  it("draws less on a phone and counts opens on their way against it", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })),
    );
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/summary")) {
          return Response.json(summary([group("g:Kunde", 3_000), group("g:Produkt", 2_500)]));
        }
        bodies.push(JSON.parse(String(init?.body)));
        // Never answers: the open stays on its way.
        return new Promise<Response>(() => {});
      }),
    );
    screenOf([heldGraph()]);
    await waitFor(() => expect(ids()).toHaveLength(2));
    expect(screen.getByText(/graphCanvas.held.places/).textContent).toContain('"limit":"5,000"');
    act(() => canvas?.open("g:Kunde"));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ maxNodes: 4_999, maxEdges: 25_000 });
    // The first group's 3,000 nodes count before they come: the second no longer fits.
    act(() => canvas?.open("g:Produkt"));
    expect(screen.getAllByText(/graphCanvas.held.tooLarge/)).toHaveLength(2);
    expect(bodies).toHaveLength(1);
  });

  it("reads again once when a search finds the result gone", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/summary")) {
          return Response.json(summary([group("g:Kunde", 78_400, true)]));
        }
        return Response.json(
          {
            error: {
              code: "not_found",
              message: "gone",
              reason: "graph.result_gone",
              params: { cause: "gone" },
            },
          },
          { status: 404 },
        );
      }),
    );
    const { client } = screenOf([heldGraph("r_search_gone")]);
    const reread = vi.spyOn(client, "invalidateQueries");
    await waitFor(() => expect(ids()).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("graphCanvas.held.search.label"), {
      target: { value: "mia" },
    });
    await waitFor(() => expect(reread).toHaveBeenCalledTimes(1));
  });

  it("closes open groups that no longer fit when the window narrows to a phone's", async () => {
    let phone = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        get matches() {
          return phone;
        },
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      })),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/summary")) {
          return Response.json(summary([group("g:Kunde", 6_000), group("g:Produkt", 3)]));
        }
        const nodes = Array.from({ length: 6_000 }, (_, i) => ({
          id: `k${String(i)}`,
          labels: ["Kunde"],
          properties: {},
        }));
        return lines([
          { type: "nodes", items: nodes },
          { type: "end", nodesOf: 6_000, edgesOf: 0, missing: 0 },
        ]);
      }),
    );
    screenOf([heldGraph()]);
    await waitFor(() => expect(ids()).toHaveLength(2));
    act(() => canvas?.open("g:Kunde"));
    await waitFor(() => expect(ids()).toHaveLength(6_002));
    // Narrowed to a phone: 6,000 nodes no longer fit into 5,000 places.
    phone = true;
    act(() => {
      for (const listener of listeners) listener();
    });
    await waitFor(() => expect(canvas?.view.groups.get(groupNodeId("g:Kunde"))?.open).toBe(false));
    expect(screen.getAllByText(/graphCanvas.held.narrowed/).length).toBeGreaterThan(0);
    // The bar never says more places are taken than there are.
    expect(screen.getByText(/graphCanvas.held.places/).textContent).toContain('"taken":"2"');
  });
});
