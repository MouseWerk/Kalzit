import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, parseJsonLines } from "../../api/client";
import { GraphStream, heldIdsOf, runQueryStreamed, STREAM_RETRY } from "./graphStream";
import { heldOf } from "./heldResults";
import { readingOf, startReading } from "./reading";

const schema = { labels: ["Kunde"], edgeTypes: ["KAUFT"], propertyKeys: {} };
const node = (id: string) => ({ id, labels: ["Kunde"], properties: {} });
const edge = (id: string, from: string, to: string) => ({
  id,
  type: "KAUFT",
  from,
  to,
  properties: {},
});

const body = {
  queries: [{ refId: "A", datasourceId: "s", query: { cypher: "MATCH (n) RETURN n" } }],
  timeRange: { from: 0, to: 1 },
  variables: {},
};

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
    expect(stream.heldIds()).toEqual([]);
  });

  it("throws a refusal of the whole request", () => {
    const stream = new GraphStream();
    expect(() =>
      stream.add({ type: "error", error: { code: "forbidden", message: "no right" } }),
    ).toThrow(ApiError);
  });

  it("hands a held result over as a graph without nodes that names it", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("/api/orgs/o1/query/stream?replaces=r_old");
      return lines([
        { type: "start", refId: "A", resultId: "r_x_1" },
        { type: "progress", refId: "A", nodes: 6_000, edges: 2, ms: 40 },
        { type: "held", refId: "A", resultId: "r_x_1", expiresInS: 900 },
        { type: "summary", refId: "A", partial: false, groups: [{ caption: "Kunde", nodes: 12 }] },
        { type: "end", refId: "A", nodes: 12_000, edges: 3, schema, held: true, resultId: "r_x_1" },
        { type: "done" },
      ]);
    });
    vi.stubGlobal("fetch", fetch);
    const seen: number[] = [];
    const response = await runQueryStreamed("o1", body, {
      replaces: "r_old",
      onProgress: (progress) => seen.push(progress.nodes),
    });
    const outcome = response.results.A;
    if (outcome === undefined || !("result" in outcome) || outcome.result.shape !== "graph") {
      throw new Error("no graph");
    }
    expect(outcome.result.graph.nodes).toEqual([]);
    expect(heldOf(outcome.result.graph)).toEqual({
      resultId: "r_x_1",
      orgId: "o1",
      nodes: 12_000,
      edges: 3,
      complete: true,
    });
    expect(heldIdsOf(response)).toEqual(["r_x_1"]);
    expect(seen).toEqual([6_000, 6_000, 12_000]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps what the server kept of a stopped free query, marked incomplete", async () => {
    const stop = new AbortController();
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/query/stream")) {
        const head = [
          { type: "start", refId: "A", resultId: "r_k" },
          { type: "progress", refId: "A", nodes: 1, edges: 0, ms: 1 },
        ]
          .map((l) => `${JSON.stringify(l)}\n`)
          .join("");
        const signal = init?.signal ?? undefined;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(head));
              signal?.addEventListener("abort", () =>
                controller.error(new DOMException("stopped", "AbortError")),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "application/x-ndjson" } },
        );
      }
      expect(path).toBe("/api/orgs/o1/graph/results/r_k");
      expect(init?.method).toBe("GET");
      return Response.json({ nodes: 38_200, edges: 171_400, schema, complete: false });
    });
    vi.stubGlobal("fetch", fetch);
    const response = await runQueryStreamed("o1", body, {
      stop: stop.signal,
      // Stopped once the first counts came, as the card's Abbrechen would.
      onProgress: () => stop.abort(),
    });
    const outcome = response.results.A;
    if (outcome === undefined || !("result" in outcome) || outcome.result.shape !== "graph") {
      throw new Error("no graph");
    }
    expect(heldOf(outcome.result.graph)).toEqual({
      resultId: "r_k",
      orgId: "o1",
      nodes: 38_200,
      edges: 171_400,
      complete: false,
    });
    expect(outcome.result.graph.notices?.map((n) => n.code)).toEqual(["graph.incomplete"]);
  });

  it("answers a stopped query the server kept nothing of as cancelled", async () => {
    const stop = new AbortController();
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/query/stream")) {
        const signal = init?.signal ?? undefined;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  [
                    { type: "start", refId: "A", resultId: "r_p" },
                    { type: "progress", refId: "A", nodes: 1, edges: 0, ms: 1 },
                  ]
                    .map((l) => `${JSON.stringify(l)}\n`)
                    .join(""),
                ),
              );
              signal?.addEventListener("abort", () =>
                controller.error(new DOMException("stopped", "AbortError")),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "application/x-ndjson" } },
        );
      }
      return Response.json(
        { error: { code: "not_found", message: "gone", reason: "graph.result_gone" } },
        { status: 404 },
      );
    });
    vi.stubGlobal("fetch", fetch);
    const response = await runQueryStreamed("o1", body, {
      stop: stop.signal,
      // Stopped once the first counts came, as the card's Abbrechen would.
      onProgress: () => stop.abort(),
    });
    expect(response.results.A).toEqual({
      error: { code: "query_rejected", message: "the read was stopped", reason: "graph.cancelled" },
    });
  });

  it("never retries a full memory for held results, but a busy server once more", () => {
    const full = new ApiError("busy", 503, "full", undefined, {
      error: { code: "busy", message: "full", reason: "graph.hold_busy" },
    });
    const busy = new ApiError("busy", 503, "busy", undefined, {
      error: { code: "busy", message: "busy" },
    });
    expect(STREAM_RETRY.retry(0, full)).toBe(false);
    expect(STREAM_RETRY.retry(0, busy)).toBe(true);
  });

  it("shows the reading of a view with its counts and lets it stop", () => {
    vi.useFakeTimers();
    let clock = 0;
    const reading = startReading("view", () => clock);
    expect(readingOf("view")).toMatchObject({ progress: null, stopped: false });
    const progress = { nodes: 5, edges: 1, ms: 3, groups: [] };
    reading.update(progress);
    expect(readingOf("view")?.progress).toEqual(progress);
    clock = 100;
    reading.update({ ...progress, nodes: 9 });
    // At most four changes a second: the newer counts come with the next quarter.
    expect(readingOf("view")?.progress?.nodes).toBe(5);
    clock = 250;
    vi.advanceTimersByTime(150);
    expect(readingOf("view")?.progress?.nodes).toBe(9);
    readingOf("view")?.stop();
    expect(reading.stop.aborted).toBe(true);
    expect(readingOf("view")?.stopped).toBe(true);
    // A newer read of the same view is not ended by the older one.
    const next = startReading("view", () => clock);
    reading.finish();
    expect(readingOf("view")?.stopped).toBe(false);
    next.finish();
    expect(readingOf("view")).toBeNull();
    vi.useRealTimers();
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
