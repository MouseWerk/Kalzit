import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, parseJsonLines } from "../../api/client";
import { GraphStream, runQueryStreamed } from "./graphStream";

const schema = { labels: ["Kunde"], edgeTypes: ["KAUFT"], propertyKeys: {} };
const node = (id: string) => ({ id, labels: ["Kunde"], properties: {} });
const edge = (id: string, from: string, to: string) => ({
  id,
  type: "KAUFT",
  from,
  to,
  properties: {},
});

function lines(items: unknown[]): Response {
  return new Response(items.map((l) => `${JSON.stringify(l)}\n`).join(""), {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamed graph queries", () => {
  it("splits complete lines and keeps the rest", () => {
    expect(parseJsonLines('{"a":1}\n\n{"b":2}\n{"c"')).toEqual({
      lines: [{ a: 1 }, { b: 2 }],
      rest: '{"c"',
    });
    expect(() => parseJsonLines("nope\n")).toThrow(ApiError);
  });

  it("puts a small graph together as POST /query answers it", () => {
    const stream = new GraphStream();
    for (const line of [
      { type: "start", refId: "A", resultId: "r_1", limits: { nodes: 100, edges: 100 } },
      { type: "progress", refId: "A", nodes: 1, edges: 0, ms: 3 },
      { type: "nodes", refId: "A", items: [node("a")] },
      { type: "nodes", refId: "A", items: [node("b")] },
      { type: "edges", refId: "A", items: [edge("e", "a", "b")] },
      { type: "notice", refId: "A", severity: "info", code: "graph.incomplete", text: "x" },
      { type: "end", refId: "A", nodes: 2, edges: 1, schema, held: false, elapsedMs: 7 },
      {
        type: "result",
        refId: "B",
        outcome: { result: { shape: "frame", frame: { fields: [] } } },
      },
      { type: "error", refId: "C", error: { code: "forbidden", message: "no" } },
      { type: "done" },
    ]) {
      stream.add(line);
    }
    const { results } = stream.response();
    expect(results.A).toEqual({
      result: {
        shape: "graph",
        graph: {
          nodes: [node("a"), node("b")],
          edges: [edge("e", "a", "b")],
          schema,
          notices: [{ severity: "info", code: "graph.incomplete", text: "x" }],
        },
      },
      elapsedMs: 7,
    });
    expect(results.B).toEqual({ result: { shape: "frame", frame: { fields: [] } } });
    expect(results.C).toEqual({ error: { code: "forbidden", message: "no" } });
    expect(stream.held).toEqual([]);
  });

  it("throws a refusal of the whole request", () => {
    const stream = new GraphStream();
    expect(() =>
      stream.add({ type: "error", error: { code: "forbidden", message: "no right" } }),
    ).toThrow(ApiError);
  });

  it("draws the best connected part of a held result and says the rest is not drawn", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/query/stream")) {
        return lines([
          { type: "start", refId: "A", resultId: "r_x_1" },
          { type: "held", refId: "A", resultId: "r_x_1", expiresInS: 900 },
          { type: "summary", refId: "A", partial: false, groups: [] },
          {
            type: "end",
            refId: "A",
            nodes: 12_000,
            edges: 3,
            schema,
            held: true,
            resultId: "r_x_1",
          },
          { type: "done" },
        ]);
      }
      expect(path).toBe("/api/orgs/o1/graph/results/r_x_1/open");
      expect(JSON.parse(String(init?.body))).toEqual({
        maxNodes: 10_000,
        maxEdges: 50_000,
        partial: true,
      });
      return lines([
        { type: "nodes", items: [node("a"), node("b")] },
        { type: "edges", items: [edge("e", "a", "b")] },
        { type: "end", nodes: 2, nodesOf: 12_000, edges: 1, edgesOf: 1, missing: 0 },
      ]);
    });
    vi.stubGlobal("fetch", fetch);
    const response = await runQueryStreamed("o1", {
      queries: [{ refId: "A", datasourceId: "s", query: { cypher: "MATCH (n) RETURN n" } }],
      timeRange: { from: 0, to: 1 },
      variables: {},
    });
    const outcome = response.results.A;
    if (outcome === undefined || !("result" in outcome) || outcome.result.shape !== "graph") {
      throw new Error("no graph");
    }
    expect(outcome.result.graph.nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(outcome.result.graph.truncated).toEqual({ limit: 2, reason: "graph.node_limit" });
    expect(outcome.result.graph.notices?.[0]?.code).toBe("graph.node_limit");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refuses an answer that broke off before its last line", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        lines([
          { type: "start", refId: "A", resultId: "r_x_1" },
          { type: "nodes", refId: "A", items: [node("a")] },
        ]),
      ),
    );
    await expect(
      runQueryStreamed("o1", {
        queries: [{ refId: "A", datasourceId: "s", query: { cypher: "MATCH (n) RETURN n" } }],
        timeRange: { from: 0, to: 1 },
        variables: {},
      }),
    ).rejects.toThrow(ApiError);
  });
});
