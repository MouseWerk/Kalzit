import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, parseJsonLines } from "../../api/client";
import {
  GraphStream,
  heldIdsOf,
  heldOwnerOf,
  readGraphs,
  releaseOwner,
  runPanelQueryStreamed,
  runQueryStreamed,
  STREAM_RETRY,
} from "./graphStream";
import { heldOf } from "./heldResults";
import { readingOf, startReading } from "./reading";
import { errorReason } from "./reasons";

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
      error: { code: "query_rejected", message: "the read was stopped" },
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

/** A stream that sends `head` and then waits until the request is closed. */
function openStream(head: unknown[], init?: RequestInit): Response {
  const signal = init?.signal ?? undefined;
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(head.map((l) => `${JSON.stringify(l)}\n`).join("")),
        );
        signal?.addEventListener("abort", () =>
          controller.error(new DOMException("stopped", "AbortError")),
        );
      },
    }),
    { status: 200, headers: { "Content-Type": "application/x-ndjson" } },
  );
}

const gone = () =>
  Response.json(
    { error: { code: "not_found", message: "gone", reason: "graph.result_gone" } },
    { status: 404 },
  );

/** A held answer of one query per refId, each under its own id. */
function heldLines(ids: Record<string, string>): Response {
  return lines([
    ...Object.entries(ids).flatMap(([refId, resultId]) => [
      { type: "start", refId, resultId },
      { type: "held", refId, resultId, expiresInS: 900 },
      {
        type: "end",
        refId,
        nodes: 6_000,
        edges: 9_000,
        complete: true,
        schema,
        held: true,
        resultId,
      },
    ]),
    { type: "done" },
  ]);
}

const flush = () => new Promise((done) => setTimeout(done, 0));

describe("held results of stopped, cancelled and repeated reads", () => {
  it("asks again for what a stop kept while the server has not seen the close yet", async () => {
    const stop = new AbortController();
    let asked = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/query/stream")) {
          return openStream(
            [
              { type: "start", refId: "A", resultId: "r_race" },
              { type: "progress", refId: "A", nodes: 1, edges: 0, ms: 1 },
            ],
            init,
          );
        }
        asked += 1;
        // The first look comes before the server held it.
        return asked === 1 ? gone() : Response.json({ nodes: 7_000, edges: 9, schema });
      }),
    );
    const response = await runQueryStreamed("o1", body, {
      stop: stop.signal,
      onProgress: () => stop.abort(),
    });
    expect(asked).toBe(2);
    const outcome = response.results.A;
    if (outcome === undefined || !("result" in outcome) || outcome.result.shape !== "graph") {
      throw new Error("no graph");
    }
    expect(heldOf(outcome.result.graph)?.nodes).toBe(7_000);
  });

  it("answers a read stopped before any query began as stopped", async () => {
    const stop = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => openStream([], init)),
    );
    const read = runQueryStreamed("o1", body, { stop: stop.signal });
    await flush();
    stop.abort();
    await expect(read).rejects.toMatchObject({ code: "query_rejected" });
    await read.catch((error: unknown) => {
      expect(errorReason(error)).toBeUndefined();
    });
  });

  it("asks nothing after a stopped panel read: the server keeps none of it", async () => {
    const stop = new AbortController();
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      openStream(
        [
          { type: "start", refId: "A", resultId: "r_panel" },
          { type: "progress", refId: "A", nodes: 1, edges: 0, ms: 1 },
        ],
        init,
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const response = await runPanelQueryStreamed(
      "o1",
      "d1",
      "p1",
      { timeRange: { from: 0, to: 1 }, variables: {}, cursors: {} },
      { stop: stop.signal, onProgress: () => stop.abort() },
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(response.results.A).toMatchObject({ error: { message: "the read was stopped" } });
  });

  it("releases what a cancelled free read may hold, while the page may go away", async () => {
    const cancel = new AbortController();
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/query/stream")) {
        return openStream([{ type: "start", refId: "A", resultId: "r_left" }], init);
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetch);
    const read = runQueryStreamed("o1", body, { signal: cancel.signal });
    await flush();
    cancel.abort();
    await expect(read).rejects.toThrow();
    await flush();
    const release = fetch.mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(String(release?.[0])).toBe("/api/orgs/o1/graph/results/r_left");
    expect(release?.[1]?.keepalive).toBe(true);
  });

  it("replaces only an owner's own results, the first by the next read, the others released", async () => {
    const requests: { path: string; method: string }[] = [];
    let answer: Record<string, string> = { A: "r_a1", B: "r_b1" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ path: String(input), method: init?.method ?? "GET" });
        if (init?.method === "DELETE") return new Response(null, { status: 204 });
        return heldLines(answer);
      }),
    );
    const run = (options: Parameters<typeof runQueryStreamed>[2]) =>
      runQueryStreamed("o1", body, options);
    const first = await readGraphs("card-1", "copy-1", "o1", run, undefined);
    expect(heldIdsOf(first)).toEqual(["r_a1", "r_b1"]);
    // A repeated copy of the same panel reads its own result and leaves the first copy's alone.
    answer = { A: "r_a2" };
    await readGraphs("card-2", "copy-2", "o1", run, undefined);
    expect(requests.at(-1)?.path).toBe("/api/orgs/o1/query/stream");
    // The first copy's next read replaces its first result and releases its second.
    answer = { A: "r_a3" };
    await readGraphs("card-1", "copy-1", "o1", run, undefined);
    await flush();
    expect(requests.map((r) => `${r.method} ${r.path}`)).toContain(
      "POST /api/orgs/o1/query/stream?replaces=r_a1",
    );
    expect(requests.map((r) => `${r.method} ${r.path}`)).toContain(
      "DELETE /api/orgs/o1/graph/results/r_b1",
    );
    // Leaving the view releases what it holds; the other copy keeps its own.
    releaseOwner("copy-1");
    await flush();
    const deleted = requests.filter((r) => r.method === "DELETE").map((r) => r.path);
    expect(deleted).toEqual(["/api/orgs/o1/graph/results/r_b1", "/api/orgs/o1/graph/results/r_a3"]);
  });

  it("shares a result between panels: sent with the run, released only when no panel holds it", async () => {
    const requests: { path: string; method: string }[] = [];
    let answer: Record<string, string> = { A: "r_shared" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ path: String(input), method: init?.method ?? "GET" });
        if (init?.method === "DELETE") return new Response(null, { status: 204 });
        return heldLines(answer);
      }),
    );
    const panel = (id: string) => (options: Parameters<typeof runPanelQueryStreamed>[4]) =>
      runPanelQueryStreamed(
        "o1",
        "d1",
        id,
        { timeRange: body.timeRange, variables: {}, cursors: {} },
        {
          ...options,
          share: "page:3",
        },
      );
    await readGraphs("card-1", "panel-1", "o1", panel("p1"), undefined);
    await readGraphs("card-2", "panel-2", "o1", panel("p2"), undefined);
    expect(requests[0]?.path).toBe(
      "/api/orgs/o1/dashboards/d1/panels/p1/query/stream?share=page%3A3",
    );
    // The first panel's next run neither replaces nor releases what the second still shows.
    answer = { A: "r_next" };
    await readGraphs("card-1", "panel-1", "o1", panel("p1"), undefined);
    expect(requests.at(-1)?.path).toBe(
      "/api/orgs/o1/dashboards/d1/panels/p1/query/stream?share=page%3A3",
    );
    releaseOwner("panel-1");
    await flush();
    expect(requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual([
      "/api/orgs/o1/graph/results/r_next",
    ]);
    // The last panel to let go releases it.
    releaseOwner("panel-2");
    await flush();
    expect(requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual([
      "/api/orgs/o1/graph/results/r_next",
      "/api/orgs/o1/graph/results/r_shared",
    ]);
  });

  it("releases a shared result once when the panels sharing it read again together", async () => {
    const requests: { path: string; method: string }[] = [];
    let answer: Record<string, string> = { A: "r_shared" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ path: String(input), method: init?.method ?? "GET" });
        if (init?.method === "DELETE") return new Response(null, { status: 204 });
        return heldLines(answer);
      }),
    );
    const panel = (id: string) => (options: Parameters<typeof runPanelQueryStreamed>[4]) =>
      runPanelQueryStreamed(
        "o1",
        "d1",
        id,
        { timeRange: body.timeRange, variables: {}, cursors: {} },
        { ...options, share: "page:4" },
      );
    await readGraphs("card-1", "both-1", "o1", panel("p1"), undefined);
    await readGraphs("card-2", "both-2", "o1", panel("p2"), undefined);
    // A refresh: both read again at once, each seeing the other still holding the old result.
    answer = { A: "r_again" };
    const reads = [
      readGraphs("card-1", "both-1", "o1", panel("p1"), undefined),
      readGraphs("card-2", "both-2", "o1", panel("p2"), undefined),
    ];
    await Promise.all(reads);
    await flush();
    const posts = requests.filter((r) => r.method === "POST").map((r) => r.path);
    expect(posts.some((path) => path.includes("replaces="))).toBe(false);
    // The old result is released once, by the last one to finish; the new one stays held.
    expect(requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual([
      "/api/orgs/o1/graph/results/r_shared",
    ]);
    releaseOwner("both-1");
    releaseOwner("both-2");
    await flush();
    expect(requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual([
      "/api/orgs/o1/graph/results/r_shared",
      "/api/orgs/o1/graph/results/r_again",
    ]);
  });

  it("releases the replaced result after a stop, since what the stop kept takes its place", async () => {
    const requests: string[] = [];
    let next: "held" | "open" = "held";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        requests.push(`${init?.method ?? "GET"} ${path}`);
        if (init?.method === "DELETE") return new Response(null, { status: 204 });
        if (path.includes("/graph/results/")) {
          // The server kept what the stopped read had read, beside the result it was to replace.
          return Response.json({ nodes: 7_000, edges: 9, schema, complete: false });
        }
        if (next === "held") return heldLines({ A: "r_old" });
        return openStream(
          [
            { type: "start", refId: "A", resultId: "r_partial" },
            { type: "progress", refId: "A", nodes: 7_000, edges: 9, ms: 1 },
          ],
          init,
        );
      }),
    );
    const run = (options: Parameters<typeof runQueryStreamed>[2]) =>
      runQueryStreamed("o1", body, options);
    await readGraphs("card-stop", "entry-stop", "o1", run, undefined);
    // The rerun is stopped with the card's Abbrechen once it read something.
    next = "open";
    const rerun = readGraphs("card-stop", "entry-stop", "o1", run, undefined);
    await vi.waitFor(() => expect(readingOf("card-stop")?.progress).not.toBeNull());
    readingOf("card-stop")?.stop();
    const response = await rerun;
    await flush();
    expect(heldIdsOf(response)).toEqual(["r_partial"]);
    expect(requests).toContain("POST /api/orgs/o1/query/stream?replaces=r_old");
    expect(requests).toContain("DELETE /api/orgs/o1/graph/results/r_old");
    expect(requests).not.toContain("DELETE /api/orgs/o1/graph/results/r_partial");
    // The next read stands in for what the stop kept.
    next = "held";
    await readGraphs("card-stop", "entry-stop", "o1", run, undefined);
    expect(requests).toContain("POST /api/orgs/o1/query/stream?replaces=r_partial");
  });

  it("releases the replaced result after a stopped panel read, which keeps nothing", async () => {
    const requests: string[] = [];
    let next: "held" | "open" = "held";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(`${init?.method ?? "GET"} ${String(input)}`);
        if (init?.method === "DELETE") return new Response(null, { status: 204 });
        if (next === "held") return heldLines({ A: "r_panel_old" });
        return openStream(
          [
            { type: "start", refId: "A", resultId: "r_panel_new" },
            { type: "progress", refId: "A", nodes: 7_000, edges: 9, ms: 1 },
          ],
          init,
        );
      }),
    );
    const request = { timeRange: { from: 0, to: 1 }, variables: {}, cursors: {} };
    const run = (options: Parameters<typeof runPanelQueryStreamed>[4]) =>
      runPanelQueryStreamed("o1", "d1", "p1", request, options);
    await readGraphs("card-panel", "entry-panel", "o1", run, undefined);
    next = "open";
    const rerun = readGraphs("card-panel", "entry-panel", "o1", run, undefined);
    await vi.waitFor(() => expect(readingOf("card-panel")?.progress).not.toBeNull());
    readingOf("card-panel")?.stop();
    const response = await rerun;
    await flush();
    expect(response.results.A).toMatchObject({ error: { message: "the read was stopped" } });
    expect(requests).toContain("DELETE /api/orgs/o1/graph/results/r_panel_old");
    // Nothing is held for the entry now: the next read replaces nothing.
    next = "held";
    await readGraphs("card-panel", "entry-panel", "o1", run, undefined);
    expect(requests.at(-1)).toBe("POST /api/orgs/o1/dashboards/d1/panels/p1/query/stream");
  });

  it("keeps the overview a held answer ended with, so the canvas need not ask again", () => {
    const stream = new GraphStream("o1");
    const overview = {
      levels: [{ by: "label" }],
      groups: [{ id: "g:Kunde", caption: "Kunde", nodes: 6_000 }],
      bundles: [],
      totals: { nodes: 6_000, edges: 9_000, groups: 1, bundles: 0, innerEdges: 0 },
      complete: true,
    };
    for (const line of [
      { type: "start", refId: "A", resultId: "r_s" },
      { type: "summary", refId: "A", partial: true, groups: [] },
      { type: "summary", refId: "A", partial: false, ...overview },
      { type: "held", refId: "A", resultId: "r_s", expiresInS: 900 },
      {
        type: "end",
        refId: "A",
        nodes: 6_000,
        edges: 9_000,
        schema,
        held: true,
        complete: true,
        resultId: "r_s",
      },
      { type: "done" },
    ]) {
      stream.add(line);
    }
    const outcome = stream.response().results.A;
    if (outcome === undefined || !("result" in outcome) || outcome.result.shape !== "graph") {
      throw new Error("no graph");
    }
    expect(heldOf(outcome.result.graph)?.summary).toEqual(overview);
  });
});

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("held results live as long as their cache entry", () => {
  /** A client whose entries go 30 ms after their last view; reads answer `ids` held. */
  function setup(ids: () => Record<string, string>) {
    const deleted: string[] = [];
    const reads: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted.push(String(input).split("/").at(-1) ?? "");
          return new Response(null, { status: 204 });
        }
        reads.push(String(input));
        return heldLines(ids());
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: 30, retry: false } } });
    const options = (key: string) => ({
      queryKey: ["panel", key],
      staleTime: Number.POSITIVE_INFINITY,
      // The outcomes as panels and Explore keep them (`outcomesOf`).
      queryFn: ({ signal, queryKey }: { signal: AbortSignal; queryKey: readonly unknown[] }) =>
        readGraphs(
          `card-${key}`,
          heldOwnerOf(client, queryKey),
          "o1",
          (o) => runQueryStreamed("o1", body, o),
          signal,
        ).then((response) => Object.values(response.results)),
    });
    const view = (key: string, placeholder = false) => {
      const observer = new QueryObserver(client, {
        ...options(key),
        ...(placeholder ? { placeholderData: (previous: unknown) => previous } : {}),
      } as never);
      const stop = observer.subscribe(() => {});
      return { observer, stop };
    };
    return { client, deleted, reads, view, options };
  }

  it("keeps the result for the View panel and Back, and releases it when the entry goes", async () => {
    const { deleted, reads, view } = setup(() => ({ A: "r_view" }));
    // The panel in the grid reads it.
    const grid = view("p1");
    await vi.waitFor(() => expect(grid.observer.getCurrentResult().isSuccess).toBe(true));
    // The View panel mounts on the same entry, the grid's copy unmounts: nothing is read or
    // released.
    const alone = view("p1");
    grid.stop();
    await pause(80);
    expect(alone.observer.getCurrentResult().data).toBeDefined();
    expect(reads).toHaveLength(1);
    expect(deleted).toEqual([]);
    // Back to the dashboard within the cache time: the same.
    alone.stop();
    await pause(10);
    const back = view("p1");
    await pause(80);
    expect(reads).toHaveLength(1);
    expect(deleted).toEqual([]);
    // Once nobody shows the entry for the cache time, it goes, and its result with it.
    back.stop();
    await vi.waitFor(() => expect(deleted).toEqual(["r_view"]));
  });

  it("waits while a view still shows the result as a placeholder for its next read", async () => {
    let n = 0;
    let answer: (response: Response) => void = () => {};
    const { deleted, view, options } = setup(() => {
      n += 1;
      return { A: `r_v${n}` };
    });
    const first = view("vars-1", true);
    await vi.waitFor(() => expect(first.observer.getCurrentResult().isSuccess).toBe(true));
    // New variables: the next read takes long, the old answer stays as the placeholder.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted.push("late");
          return new Response(null, { status: 204 });
        }
        return new Promise<Response>((done) => {
          answer = done;
        });
      }),
    );
    first.observer.setOptions({
      ...options("vars-2"),
      placeholderData: (previous: unknown) => previous,
    } as never);
    await pause(80);
    expect(first.observer.getCurrentResult().isPlaceholderData).toBe(true);
    // The old entry went from the cache, but its result is still on screen: kept.
    expect(deleted).toEqual([]);
    answer(heldLines({ A: "r_v2" }));
    await vi.waitFor(() => expect(first.observer.getCurrentResult().isPlaceholderData).toBe(false));
    // Its own answer is there: the old result goes now.
    await vi.waitFor(() => expect(deleted).toEqual(["late"]));
    first.stop();
    // And the new one once its entry goes.
    await vi.waitFor(() => expect(deleted).toEqual(["late", "late"]));
  });

  it("keeps the old results when a refetch fails, and replaces them on the next one", async () => {
    const requests: string[] = [];
    let fail = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(`${init?.method ?? "GET"} ${String(input)}`);
        if (init?.method === "DELETE") return new Response(null, { status: 204 });
        if (fail)
          return Response.json({ error: { code: "internal", message: "x" } }, { status: 500 });
        return heldLines({ A: "r_keep" });
      }),
    );
    const run = (o: Parameters<typeof runQueryStreamed>[2]) => runQueryStreamed("o1", body, o);
    await readGraphs("card", "entry", "o1", run, undefined);
    fail = true;
    await expect(readGraphs("card", "entry", "o1", run, undefined)).rejects.toThrow();
    fail = false;
    await readGraphs("card", "entry", "o1", run, undefined);
    expect(requests.filter((r) => r.includes("replaces=r_keep"))).toHaveLength(2);
  });

  it("keeps the shown result on the server through a refetch that fails or is cancelled", async () => {
    // The server as it treats `replaces`: released once the new read ends well, kept otherwise.
    const live = new Set<string>();
    const posts: string[] = [];
    let n = 0;
    let mode: "ok" | "fail" | "open" = "ok";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "DELETE") {
          live.delete(url.split("/").at(-1) ?? "");
          return new Response(null, { status: 204 });
        }
        posts.push(url);
        if (mode === "fail") {
          return Response.json({ error: { code: "internal", message: "x" } }, { status: 500 });
        }
        if (mode === "open")
          return openStream([{ type: "start", refId: "A", resultId: "r_open" }], init);
        n += 1;
        live.add(`r_${n}`);
        const replaces = new URL(url, "http://kalzit.test").searchParams.get("replaces");
        if (replaces !== null) live.delete(replaces);
        return heldLines({ A: `r_${n}` });
      }),
    );
    const run = (o: Parameters<typeof runQueryStreamed>[2]) => runQueryStreamed("o1", body, o);
    const shown = heldIdsOf(await readGraphs("card", "entry-live", "o1", run, undefined));
    expect(shown).toEqual(["r_1"]);
    // A refetch that fails: the entry still shows r_1, and the server still holds it.
    mode = "fail";
    await expect(readGraphs("card", "entry-live", "o1", run, undefined)).rejects.toThrow();
    expect(live.has("r_1")).toBe(true);
    // A refetch that is cancelled: a step on the canvas meanwhile finds r_1, and so after.
    mode = "open";
    const cancel = new AbortController();
    const reading = readGraphs("card", "entry-live", "o1", run, cancel.signal);
    await flush();
    expect(posts.at(-1)).toBe("/api/orgs/o1/query/stream?replaces=r_1");
    expect(live.has("r_1")).toBe(true);
    cancel.abort();
    await expect(reading).rejects.toThrow();
    await flush();
    expect(live.has("r_1")).toBe(true);
    // The next read that ends well takes its place.
    mode = "ok";
    expect(heldIdsOf(await readGraphs("card", "entry-live", "o1", run, undefined))).toEqual([
      "r_2",
    ]);
    expect([...live]).toEqual(["r_2"]);
    releaseOwner("entry-live");
    await flush();
    expect(live.size).toBe(0);
  });

  it("releases an answer that comes after its entry left the cache or its read was cancelled", async () => {
    const deleted: string[] = [];
    const answers: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted.push(String(input).split("/").at(-1) ?? "");
          return new Response(null, { status: 204 });
        }
        return new Promise<Response>((done) => answers.push(done));
      }),
    );
    const client = new QueryClient();
    const queryKey = ["panel", "late"];
    client.getQueryCache().build(client, { queryKey });
    const owner = heldOwnerOf(client, queryKey);
    // The answer arrives on its own, whatever the view's signal says.
    const run = (o: Parameters<typeof runQueryStreamed>[2]) =>
      runQueryStreamed("o1", body, { ...o, signal: undefined });
    const late = readGraphs("card", owner, "o1", run, undefined);
    await flush();
    client.removeQueries({ queryKey });
    answers[0]?.(heldLines({ A: "r_after_removal" }));
    await late;
    await flush();
    expect(deleted).toEqual(["r_after_removal"]);
    // Nothing of it stays with the entry.
    releaseOwner(owner);
    await flush();
    expect(deleted).toEqual(["r_after_removal"]);

    const cancel = new AbortController();
    const cancelled = readGraphs("card", "entry-cancelled", "o1", run, cancel.signal);
    await flush();
    cancel.abort();
    answers[1]?.(heldLines({ A: "r_after_cancel" }));
    await cancelled;
    await flush();
    expect(deleted).toEqual(["r_after_removal", "r_after_cancel"]);
  });

  it("releases a waiting result once the next read fails", async () => {
    let answer: (response: Response) => void = () => {};
    const { deleted, view, options } = setup(() => ({ A: "r_before" }));
    const first = view("err-1", true);
    await vi.waitFor(() => expect(first.observer.getCurrentResult().isSuccess).toBe(true));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted.push(String(input).split("/").at(-1) ?? "");
          return new Response(null, { status: 204 });
        }
        return new Promise<Response>((done) => {
          answer = done;
        });
      }),
    );
    first.observer.setOptions({
      ...options("err-2"),
      placeholderData: (previous: unknown) => previous,
    } as never);
    await pause(80);
    expect(first.observer.getCurrentResult().isPlaceholderData).toBe(true);
    expect(deleted).toEqual([]);
    answer(Response.json({ error: { code: "internal", message: "x" } }, { status: 500 }));
    await vi.waitFor(() => expect(first.observer.getCurrentResult().isError).toBe(true));
    // The error replaced the placeholder: the old result is on no screen any more.
    await vi.waitFor(() => expect(deleted).toEqual(["r_before"]));
    first.stop();
  });

  it("releases what already ended held when a panel read is cancelled", async () => {
    const cancel = new AbortController();
    const deleted: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted.push(String(input));
          return new Response(null, { status: 204 });
        }
        return openStream(
          [
            { type: "start", refId: "A", resultId: "r_done" },
            { type: "held", refId: "A", resultId: "r_done", expiresInS: 900 },
            {
              type: "end",
              refId: "A",
              nodes: 6_000,
              edges: 1,
              schema,
              held: true,
              resultId: "r_done",
            },
            { type: "start", refId: "B", resultId: "r_open" },
          ],
          init,
        );
      }),
    );
    const read = runPanelQueryStreamed(
      "o1",
      "d1",
      "p1",
      { timeRange: { from: 0, to: 1 }, variables: {}, cursors: {} },
      { signal: cancel.signal },
    );
    await flush();
    cancel.abort();
    await expect(read).rejects.toThrow();
    await flush();
    // The panel's unfinished query keeps nothing; the one that ended held is released.
    expect(deleted).toEqual(["/api/orgs/o1/graph/results/r_done"]);
  });

  it("still releases a stopped read when asking what was kept fails", async () => {
    const stop = new AbortController();
    const deleted: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/query/stream")) {
          return openStream(
            [
              { type: "start", refId: "A", resultId: "r_failed" },
              { type: "progress", refId: "A", nodes: 1, edges: 0, ms: 1 },
            ],
            init,
          );
        }
        if (init?.method === "DELETE") {
          deleted.push(String(input));
          return new Response(null, { status: 204 });
        }
        return Response.json({ error: { code: "internal", message: "x" } }, { status: 500 });
      }),
    );
    await expect(
      runQueryStreamed("o1", body, { stop: stop.signal, onProgress: () => stop.abort() }),
    ).rejects.toThrow();
    await flush();
    expect(deleted).toEqual(["/api/orgs/o1/graph/results/r_failed"]);
  });

  it("releases everything when the page is left and reads each client's own entries again", async () => {
    const { client, deleted, reads, view } = setup(() => ({ A: `r_${reads.length}` }));
    const other = new QueryClient({ defaultOptions: { queries: { gcTime: 30, retry: false } } });
    const shown = view("leave-1");
    await vi.waitFor(() => expect(shown.observer.getCurrentResult().isSuccess).toBe(true));
    const otherObserver = new QueryObserver(other, {
      queryKey: ["panel", "leave-2"],
      staleTime: Number.POSITIVE_INFINITY,
      queryFn: ({ signal, queryKey }) =>
        readGraphs(
          "card-other",
          heldOwnerOf(other, queryKey),
          "o1",
          (o) => runQueryStreamed("o1", body, o),
          signal,
        ).then((response) => Object.values(response.results)),
    });
    const otherStop = otherObserver.subscribe(() => {});
    await vi.waitFor(() => expect(otherObserver.getCurrentResult().isSuccess).toBe(true));
    expect(reads).toHaveLength(2);

    window.dispatchEvent(new Event("pagehide"));
    await flush();
    expect(deleted).toEqual(expect.arrayContaining(["r_1", "r_2"]));

    // Restored from the back-forward cache: each client reads only the entries it released.
    const invalidated = vi.spyOn(client, "invalidateQueries");
    const otherInvalidated = vi.spyOn(other, "invalidateQueries");
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await vi.waitFor(() => expect(reads).toHaveLength(4));
    expect(invalidated).toHaveBeenCalledTimes(1);
    expect(otherInvalidated).toHaveBeenCalledTimes(1);
    // A second restore has nothing left to read again.
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await flush();
    expect(invalidated).toHaveBeenCalledTimes(1);
    shown.stop();
    otherStop();
  });

  it("replaces the binding of an earlier module load instead of adding a second", async () => {
    const client = new QueryClient();
    const cache = client.getQueryCache() as unknown as { listeners: Set<unknown> };
    heldOwnerOf(client, ["panel", "hmr"]);
    const bound = cache.listeners.size;
    // The same module binds once.
    heldOwnerOf(client, ["panel", "hmr-2"]);
    expect(cache.listeners.size).toBe(bound);
    // A module loaded again (hot reload) takes over the cache and the page listeners.
    const removed = vi.spyOn(window, "removeEventListener");
    vi.resetModules();
    const fresh = await import("./graphStream");
    fresh.bindHeldResults(client);
    expect(cache.listeners.size).toBe(bound);
    expect(removed).toHaveBeenCalledWith("pagehide", expect.any(Function));
    expect(removed).toHaveBeenCalledWith("pageshow", expect.any(Function));
    removed.mockRestore();
  });
});
