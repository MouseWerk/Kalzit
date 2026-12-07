import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphSet, QueryRequest, QueryResponse } from "../../api/generated/shapes";
import type { PanelGraph } from "../types";
import { graphExtras } from "./adapter";
import { type Explorer, useExplorer } from "./useExplorer";

/*
 * The explorer on a TigerGraph source: the steps go to the server as `explore` forms (the server
 * writes the GSQL from the graph's schema), and the answer's notice about edge types it could not
 * follow stays with the step's graph.
 */

const source = {
  id: "ds-tiger",
  kind: "tigergraph",
  access: { read: true, query: true, write: false, permissions: false, changeTarget: false },
};
let sources: unknown[] = [source];

vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({ isPending: false, data: sources }),
}));
vi.mock("../../org/useOrg", () => ({ useOrgPermissions: () => new Set<string>() }));
vi.mock("../../i18n/i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
const runQuery = vi.fn<(org: string, body: QueryRequest) => Promise<QueryResponse>>();
vi.mock("../../features/datasources/api", async (original) => ({
  ...(await original<typeof import("../../features/datasources/api")>()),
  runQuery: (org: string, body: QueryRequest) => runQuery(org, body),
}));

const RANGE = { from: 1_700_000_000_000, to: 1_700_003_600_000 };
const SCHEMA = { labels: [], edgeTypes: [], propertyKeys: {} };

const BASE: PanelGraph[] = [
  {
    refId: "A",
    datasourceId: "ds-tiger",
    graph: {
      nodes: [{ id: "Person:1", labels: ["Person"], properties: { name: "Ana" } }],
      edges: [],
      schema: SCHEMA,
    },
  } as unknown as PanelGraph,
];

const NOTICE = {
  severity: "info",
  code: "tigergraph.explore_no_reverse_edge",
  params: { types: "Mag" },
  text: "Mag cannot be followed against their direction",
};

const NEIGHBOURS = {
  nodes: [
    { id: "Person:1", labels: ["Person"], properties: { name: "Ana" } },
    { id: "Ort:7", labels: ["Ort"], properties: { name: "Bonn" } },
  ],
  edges: [
    { id: "Lebt:Person:1->Ort:7", type: "Lebt", from: "Person:1", to: "Ort:7", properties: {} },
  ],
  schema: SCHEMA,
  notices: [NOTICE],
} as unknown as GraphSet;

function answer(withCount: boolean): QueryResponse {
  return {
    results: {
      expand: { result: { shape: "graph", graph: NEIGHBOURS } },
      ...(withCount
        ? {
            count: {
              result: {
                shape: "frame",
                frame: { fields: [{ name: "total", type: "number", values: [3] }] },
              },
            },
          }
        : {}),
    },
  } as unknown as QueryResponse;
}

let seen: Explorer | null = null;
function Probe() {
  seen = useExplorer("org", BASE, RANGE, 25);
  return null;
}
const explorer = () => seen as Explorer;

/** The body of the `n`th request sent to the query route. */
function sent(n: number): QueryRequest {
  const body = runQuery.mock.calls[n]?.[1];
  if (body === undefined) throw new Error(`no request ${n}`);
  return body;
}

beforeEach(() => {
  sources = [source];
  runQuery.mockReset();
});

describe("the explorer on TigerGraph", () => {
  it("loads a vertex's neighbours and their count as explore forms", async () => {
    runQuery.mockResolvedValue(answer(true));
    render(<Probe />);
    expect(explorer().unavailable).toBeNull();
    expect(explorer().kind).toBe("tigergraph");
    await act(async () => explorer().expand("Person:1", "Ana"));
    expect(runQuery).toHaveBeenCalledTimes(1);
    const body = sent(0);
    expect(body.queries).toEqual([
      {
        refId: "expand",
        datasourceId: "ds-tiger",
        query: {
          explore: { op: "neighbours", node: "Person:1", direction: "both", limit: 25, skip: 0 },
        },
      },
      {
        refId: "count",
        datasourceId: "ds-tiger",
        query: { explore: { op: "count", node: "Person:1", direction: "both" } },
      },
    ]);
    expect(body.variables).toEqual({});
    const [step] = explorer().steps;
    expect(step).toMatchObject({ nodeId: "Person:1", loaded: 1, skipped: 0, total: 3 });
    // The notice naming the edge types it could not follow stays with the step's graph.
    expect(graphExtras(step?.graph as GraphSet).notices).toEqual([NOTICE]);
  });

  it("loads more with the step's settings and skip", async () => {
    runQuery.mockResolvedValue(answer(true));
    render(<Probe />);
    act(() => explorer().setSettings({ limit: 1, types: ["Lebt"], direction: "out" }));
    await act(async () => explorer().expand("Person:1", "Ana"));
    // The next settings apply to the next step, not to "load more" of this one.
    act(() => explorer().setSettings({ limit: 9, types: [], direction: "both" }));
    await act(async () => explorer().more(explorer().steps[0] as never));
    const body = sent(1);
    const step = { node: "Person:1", edgeTypes: ["Lebt"], direction: "out" };
    expect(body.queries.map((q) => q.query)).toEqual([
      { explore: { op: "neighbours", ...step, limit: 1, skip: 1 } },
      { explore: { op: "count", ...step } },
    ]);
    expect(explorer().steps.map((s) => [s.skipped, s.total])).toEqual([
      [0, 3],
      [1, 3],
    ]);
  });

  it("brings back pinned vertices by id, and asks the database for no communities", async () => {
    runQuery.mockResolvedValue(answer(false));
    render(<Probe />);
    await act(async () => explorer().restore(["Person:1", "Ort:7"]));
    expect(sent(0).queries[0]?.query).toEqual({
      explore: { op: "nodes", ids: ["Person:1", "Ort:7"] },
    });
    runQuery.mockClear();
    await expect(
      explorer().communities(["Person:1", "Ort:7"], new AbortController().signal),
    ).resolves.toBeNull();
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("stays off for a person who may not query the source", async () => {
    sources = [{ ...source, access: { ...source.access, query: false } }];
    render(<Probe />);
    expect(explorer().unavailable).toBe("right");
    await act(async () => explorer().expand("Person:1", "Ana"));
    expect(runQuery).not.toHaveBeenCalled();
  });
});
