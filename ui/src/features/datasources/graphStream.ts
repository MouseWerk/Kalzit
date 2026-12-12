import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { ApiError, errorFromResponse, isRecord, request, requestLines } from "../../api/client";
import type {
  Edge,
  ErrorBody,
  GraphSchema,
  GraphSet,
  Node,
  Notice,
  PanelQueryRequest,
  QueryOutcome,
  QueryRequest,
  QueryResponse,
} from "../../api/generated/shapes";
import { BUSY_RETRY } from "../../api/retry";
import { READ_STOPPED } from "../dashboards/ui/errors";
import { orgPath, send } from "./api";
import type { HeldGraphSet, HeldRef, HeldSummary } from "./heldResults";
import { startReading } from "./reading";
import { errorReason } from "./reasons";

/**
 * Graph queries as a stream (docs/api/datasources.md, "Streamed graph queries"; board Graph087,
 * frames 3, 4 and 18): the server writes one JSON line after another while it reads. A small
 * graph comes whole and is put together as `POST /query` answers it; a large one stays held on
 * the server and comes as a graph without nodes that names the held result (`HeldRef`), which the
 * canvas draws as groups.
 *
 * Explore and the network and hierarchy panels read graph queries this way. `stop` ends the read
 * without failing it: what the server kept of it (free queries without steps, D6) comes back
 * marked incomplete, the rest as stopped (`READ_STOPPED`).
 */

/** An answer that broke off before its last line: never taken for a whole one. */
function cutShort(): ApiError {
  return new ApiError("network", 200, "the answer ended before its last line");
}

/** What the canvas shows while a stream reads (board Graph087, frame 3). */
export interface ReadProgress {
  nodes: number;
  edges: number;
  /** Milliseconds the server has read for. */
  ms: number;
  /** The label groups read so far, largest first (`summary` lines while reading). */
  groups: ReadGroup[];
  /** The bundles between them so far: how many edges join two groups (board Graph087, frame 14). */
  bundles?: { from: string; to: string; edges: number }[];
}

/** A label group while it grows: its id, name, nodes and the edges inside it. */
export interface ReadGroup {
  id?: string;
  caption: string;
  nodes: number;
  inner?: number;
}

export interface StreamOptions {
  signal?: AbortSignal | undefined;
  /**
   * Stops the read and keeps what the server kept of it: the answer then resolves instead of
   * failing, with the graphs read so far marked incomplete (D6).
   */
  stop?: AbortSignal | undefined;
  /** Told about every line that changes the counts, at most four times a second. */
  onProgress?: ((progress: ReadProgress) => void) | undefined;
  /** An earlier held result of the same view, released before the new read starts. */
  replaces?: string | undefined;
  /** Whether the server keeps what a stopped read read (a free query without steps). */
  keeps?: boolean | undefined;
  /**
   * A panel's run of its dashboard on this page (`?share=`): panels with the same stored queries
   * and values share one read and one held result within it (board Graph087, frame 15).
   */
  share?: string | undefined;
}

interface Building {
  nodes: Node[];
  edges: Edge[];
  notices: Notice[];
  graph: Partial<GraphSet>;
  outcome?: QueryOutcome;
  extra: Omit<Extract<QueryOutcome, { result: unknown }>, "result">;
  /** The id a large answer is held under, from `start`. */
  resultId?: string;
  held?: { nodes: number; edges: number; complete: boolean };
  /** The stream's last, complete overview of a held answer (by label). */
  summary?: HeldSummary;
  ended: boolean;
}

const STATUS: Record<string, number> = {
  forbidden: 403,
  not_found: 404,
  busy: 503,
  validation: 422,
  conflict: 409,
  unauthorized: 401,
};

function failure(error: unknown) {
  const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
  return errorFromResponse(STATUS[code] ?? 500, { error });
}

const EMPTY_SCHEMA: GraphSchema = { labels: [], edgeTypes: [], propertyKeys: {} };

/** Puts the lines of one streamed request together into the answer `POST /query` gives. */
export class GraphStream {
  private readonly parts = new Map<string, Building>();
  /** Whether the `done` line came: without it the answer broke off. */
  done = false;
  private readonly counts = new Map<string, { nodes: number; edges: number; ms: number }>();
  private groups: ReadProgress["groups"] = [];
  private bundles: NonNullable<ReadProgress["bundles"]> = [];

  constructor(private readonly orgId = "") {}

  private part(refId: string): Building {
    let part = this.parts.get(refId);
    if (part === undefined) {
      part = { nodes: [], edges: [], notices: [], graph: {}, extra: {}, ended: false };
      this.parts.set(refId, part);
    }
    return part;
  }

  /** The counts of all queries read so far. */
  progress(): ReadProgress {
    let nodes = 0;
    let edges = 0;
    let ms = 0;
    for (const count of this.counts.values()) {
      nodes += count.nodes;
      edges += count.edges;
      ms = Math.max(ms, count.ms);
    }
    return { nodes, edges, ms, groups: this.groups, bundles: this.bundles };
  }

  /**
   * Takes one line; a refusal of the whole request throws it as an ApiError. Returns whether
   * the line changed what `progress` says.
   */
  add(line: unknown): boolean {
    if (!isRecord(line) || typeof line.type !== "string") {
      return false;
    }
    const refId = typeof line.refId === "string" ? line.refId : undefined;
    if (refId === undefined) {
      if (line.type === "error") {
        throw failure(line.error);
      }
      if (line.type === "done") {
        this.done = true;
      }
      return false;
    }
    const part = this.part(refId);
    switch (line.type) {
      case "start":
        if (typeof line.resultId === "string") part.resultId = line.resultId;
        return false;
      case "progress": {
        if (typeof line.nodes !== "number") return false;
        this.counts.set(refId, {
          nodes: line.nodes,
          edges: Number(line.edges) || 0,
          ms: Number(line.ms) || 0,
        });
        return true;
      }
      case "summary":
        // The last one of a held answer is its overview by label, as `/summary` would answer.
        if (line.partial === false && Array.isArray(line.groups) && Array.isArray(line.levels)) {
          const { type: _type, refId: _ref, partial: _partial, ...summary } = line;
          part.summary = summary as unknown as HeldSummary;
        }
        if (Array.isArray(line.groups)) {
          this.groups = line.groups.filter(isRecord).map((g) => ({
            id: String(g.id ?? g.caption ?? ""),
            caption: String(g.caption ?? ""),
            nodes: Number(g.nodes) || 0,
            inner: Number(g.innerEdges) || 0,
          }));
          this.bundles = Array.isArray(line.bundles)
            ? line.bundles.filter(isRecord).map((b) => ({
                from: String(b.from ?? ""),
                to: String(b.to ?? ""),
                edges: Number(b.edges) || 0,
              }))
            : [];
          return true;
        }
        return false;
      case "nodes":
        part.nodes.push(...(line.items as Node[]));
        return false;
      case "edges":
        part.edges.push(...(line.items as Edge[]));
        return false;
      case "paths":
        part.graph.paths = line.items as NonNullable<GraphSet["paths"]>;
        return false;
      case "suggested":
        part.graph.suggested = line.items as Edge[];
        return false;
      case "notice": {
        const { type: _type, refId: _ref, ...notice } = line;
        part.notices.push(notice as unknown as Notice);
        return false;
      }
      case "error":
        part.outcome = { error: line.error as ErrorBody };
        part.ended = true;
        return false;
      case "result":
        part.outcome = line.outcome as QueryOutcome;
        part.ended = true;
        return false;
      case "end": {
        part.ended = true;
        part.graph.schema = line.schema as GraphSchema;
        if (isRecord(line.truncated)) {
          part.graph.truncated = line.truncated as NonNullable<GraphSet["truncated"]>;
        }
        if (Array.isArray(line.steps))
          part.extra.steps = line.steps as NonNullable<typeof part.extra.steps>;
        if (isRecord(line.cache))
          part.extra.cache = line.cache as NonNullable<typeof part.extra.cache>;
        if (typeof line.elapsedMs === "number") part.extra.elapsedMs = line.elapsedMs;
        if (line.held === true && typeof line.resultId === "string") {
          part.resultId = line.resultId;
          part.held = {
            nodes: Number(line.nodes),
            edges: Number(line.edges),
            complete: line.complete !== false,
          };
        }
        if (typeof line.nodes === "number") {
          this.counts.set(refId, {
            nodes: line.nodes,
            edges: Number(line.edges) || 0,
            ms: Number(line.ms) || 0,
          });
          return true;
        }
        return false;
      }
      default:
        return false;
    }
  }

  /** Whether no query of the answer has begun yet. */
  get empty(): boolean {
    return this.parts.size === 0;
  }

  /** The held results of the answer, by refId. */
  heldIds(): string[] {
    return [...this.parts.values()].flatMap((part) =>
      part.held !== undefined && part.resultId !== undefined ? [part.resultId] : [],
    );
  }

  /**
   * The ids the server may hold for an answer nobody takes: every query that had not ended
   * (`start` announced it) and every held one.
   */
  openIds(): string[] {
    return [...this.parts.values()].flatMap((part) =>
      (!part.ended || part.held !== undefined) && part.resultId !== undefined
        ? [part.resultId]
        : [],
    );
  }

  /**
   * After a stop: what the server kept of each query that had not ended (D6). A free query
   * without steps keeps what it read under the id its `start` named, marked incomplete; any
   * other query keeps nothing and answers as stopped (`READ_STOPPED`).
   */
  async salvage(signal: AbortSignal | undefined, keeps: boolean): Promise<void> {
    for (const part of this.parts.values()) {
      if (part.ended) continue;
      // Where the server keeps nothing (a panel's queries, queries with steps) there is nothing
      // to ask for. The part counts as open until the answer is known, so a failed question
      // still releases it.
      const kept =
        !keeps || part.resultId === undefined
          ? null
          : await keptResult(this.orgId, part.resultId, signal);
      part.ended = true;
      if (kept === null) {
        part.outcome = { error: cancelled() };
        continue;
      }
      part.graph.schema = kept.schema;
      part.held = { nodes: kept.nodes, edges: kept.edges, complete: false };
      part.nodes = [];
      part.edges = [];
      if (!part.notices.some((n) => n.code === "graph.incomplete")) {
        part.notices.push({
          severity: "warning",
          code: "graph.incomplete",
          text: "the read ended early",
        });
      }
    }
    this.done = true;
  }

  response(): QueryResponse {
    const results: QueryResponse["results"] = {};
    for (const [refId, part] of this.parts) {
      if (part.outcome !== undefined) {
        results[refId] = part.outcome;
        continue;
      }
      const graph: GraphSet = {
        nodes: part.nodes,
        edges: part.edges,
        schema: part.graph.schema ?? EMPTY_SCHEMA,
        ...(part.graph.paths === undefined ? {} : { paths: part.graph.paths }),
        ...(part.graph.suggested === undefined ? {} : { suggested: part.graph.suggested }),
        ...(part.graph.truncated === undefined ? {} : { truncated: part.graph.truncated }),
        ...(part.notices.length === 0 ? {} : { notices: part.notices }),
      };
      if (part.held !== undefined && part.resultId !== undefined) {
        const held: HeldRef = {
          resultId: part.resultId,
          orgId: this.orgId,
          ...part.held,
          ...(part.summary === undefined ? {} : { summary: part.summary }),
        };
        (graph as HeldGraphSet).held = held;
      }
      results[refId] = { result: { shape: "graph", graph }, ...part.extra };
    }
    return { results };
  }
}

/** The error a stopped query answers when nothing of it was kept. */
function cancelled(): ErrorBody {
  return { code: "query_rejected", message: READ_STOPPED };
}

/** Tries of the state of a stopped read: the server holds it only once it saw the close. */
const KEPT_TRIES = 5;
const KEPT_WAIT_MS = 200;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * What the server kept of a stopped read, or null when it kept nothing. The server holds what
 * was read only after it saw the request close, so a `404` right after the stop is asked again a
 * few times within about a second before it counts.
 */
async function keptResult(
  orgId: string,
  resultId: string,
  signal: AbortSignal | undefined,
): Promise<{ nodes: number; edges: number; schema: GraphSchema } | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      const state = await send(
        "GET",
        orgPath(orgId, "graph", "results", resultId),
        undefined,
        signal,
      );
      if (!isRecord(state) || typeof state.nodes !== "number") return null;
      return {
        nodes: state.nodes,
        edges: Number(state.edges) || 0,
        schema: isRecord(state.schema) ? (state.schema as GraphSchema) : EMPTY_SCHEMA,
      };
    } catch (error) {
      if (!(error instanceof ApiError && error.code === "not_found")) throw error;
      if (attempt >= KEPT_TRIES) return null;
      await wait(KEPT_WAIT_MS);
    }
  }
}

/** Releasing an id the server may still be about to hold: a few more tries within about 1 s. */
const RELEASE_TRIES = 4;
const RELEASE_WAIT_MS = 300;

/**
 * Releases held results (`DELETE`), also while the page goes away (`keepalive`). An id the server
 * does not hold yet (a read whose close it has not seen) is tried again a few times.
 */
export function releaseHeld(orgId: string, ids: readonly string[], tries = RELEASE_TRIES): void {
  for (const id of ids) {
    void releaseOne(orgId, id, tries);
  }
}

async function releaseOne(orgId: string, id: string, tries: number): Promise<void> {
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      await request("DELETE", orgPath(orgId, "graph", "results", id), undefined, {
        keepalive: true,
      });
      return;
    } catch (error) {
      // Only an id the server does not hold (yet) is tried again; anything else is let go.
      if (!(error instanceof ApiError && error.code === "not_found")) return;
    }
    if (attempt < tries) await wait(RELEASE_WAIT_MS);
  }
}

async function streamed(
  orgId: string,
  path: string,
  body: unknown,
  options: StreamOptions,
): Promise<QueryResponse> {
  const stream = new GraphStream(orgId);
  const { signal, stop, onProgress, replaces, keeps = false, share } = options;
  // Stopping closes the request like cancelling does, but the answer resolves with what was kept.
  const reading = new AbortController();
  const forward = () => reading.abort(signal?.reason);
  const halt = () => reading.abort();
  signal?.addEventListener("abort", forward, { once: true });
  stop?.addEventListener("abort", halt, { once: true });
  if (signal?.aborted) forward();
  const params = new URLSearchParams();
  if (replaces !== undefined) params.set("replaces", replaces);
  if (share !== undefined) params.set("share", share);
  const query = params.size === 0 ? "" : `?${params.toString()}`;
  // What the server may hold of an answer nobody takes: a free query without steps keeps what
  // it read; any query keeps what already ended held. A result another view shows (one panel
  // shares it with another) stays.
  const unclaimed = () =>
    (keeps ? stream.openIds() : stream.heldIds()).filter((id) => !claimed(id));
  try {
    await requestLines(
      `${path}${query}`,
      body,
      (line) => {
        if (stream.add(line)) onProgress?.(stream.progress());
      },
      { signal: reading.signal },
    );
  } catch (error) {
    if (stop?.aborted !== true || signal?.aborted === true) {
      // Cancelled or failed while reading: what the server holds of an answer nobody will look
      // at is released at once (board frame 17).
      releaseHeld(orgId, unclaimed());
      throw error;
    }
  } finally {
    signal?.removeEventListener("abort", forward);
    stop?.removeEventListener("abort", halt);
  }
  if (stop?.aborted === true && !stream.done) {
    // Stopped before any query began: the whole read answers as stopped.
    if (stream.empty) {
      throw new ApiError("query_rejected", 422, READ_STOPPED, undefined, {
        error: cancelled(),
      });
    }
    try {
      await stream.salvage(signal, keeps);
    } catch (error) {
      releaseHeld(orgId, unclaimed());
      throw error;
    }
  }
  if (!stream.done) {
    releaseHeld(orgId, unclaimed());
    throw cutShort();
  }
  return stream.response();
}

/** `POST /query` for graph sources, read as a stream to its end. */
export function runQueryStreamed(
  orgId: string,
  body: QueryRequest,
  options: StreamOptions = {},
): Promise<QueryResponse> {
  // A free query without steps keeps what it read when it ends early; one with steps keeps
  // nothing (docs/api/datasources.md, "Streamed graph queries").
  const keeps = body.queries.every((q) => q.steps === undefined || q.steps.length === 0);
  return streamed(orgId, orgPath(orgId, "query", "stream"), body, { ...options, keeps });
}

/** A panel's stored graph queries, read as a stream to its end; a stopped one keeps nothing. */
export function runPanelQueryStreamed(
  orgId: string,
  dashboardId: string,
  panelId: string,
  body: PanelQueryRequest,
  options: StreamOptions = {},
): Promise<QueryResponse> {
  const path = orgPath(orgId, "dashboards", dashboardId, "panels", panelId, "query", "stream");
  return streamed(orgId, path, body, { ...options, keeps: false });
}

/**
 * Retries of a streamed read: a busy server once more as for other queries, but never a full
 * memory for held results (`graph.hold_busy`, board frame 9): that waits for the person.
 */
export const STREAM_RETRY = {
  retry: (failureCount: number, error: Error) =>
    errorReason(error)?.reason !== "graph.hold_busy" && BUSY_RETRY.retry(failureCount, error),
  retryDelay: BUSY_RETRY.retryDelay,
};

/**
 * The held results each cached answer stands for, by the hash of its query cache entry (one
 * panel instance's key with its variables, one Explore run). They live as long as the entry: a
 * refetch of the entry replaces them (`replaces`: the server releases the old one once the new
 * read holds a result or ends well, and keeps it when the read fails; a stopped read's answer
 * takes its place and it is released here), the entry's
 * removal from the cache releases them, and so does leaving the page. Every view that shows the
 * entry (the grid panel and its View panel, a page left and come back to within the cache time)
 * works on the same result.
 */
const lastHeld = new Map<string, { orgId: string; ids: string[] }>();

/** Entries gone from the cache whose results a view still shows (as a placeholder). */
const waiting = new Set<string>();

/** Whether an entry other than `except` holds `id` (panels sharing one held result). */
function claimed(id: string, except?: string): boolean {
  for (const [owner, held] of lastHeld) {
    if (owner !== except && held.ids.includes(id)) return true;
  }
  return false;
}

/** The query client of each entry that holds results, while the entry is in its cache. */
const clientOf = new Map<string, QueryClient>();

/** Releases what an entry holds (the entry left the cache), unless another entry holds it too. */
export function releaseOwner(owner: string): void {
  const held = lastHeld.get(owner);
  if (held === undefined) return;
  lastHeld.delete(owner);
  const free = held.ids.filter((id) => !claimed(id));
  if (free.length > 0) releaseHeld(held.orgId, free, 1);
}

/** Whether some view of `client` shows one of `ids` (its own answer or a placeholder). */
function shown(client: QueryClient, ids: readonly string[]): boolean {
  return client
    .getQueryCache()
    .getAll()
    .some((query) =>
      query.observers.some((observer) => {
        const data = observer.getCurrentResult().data;
        return Array.isArray(data) && data.some((outcome) => outcomeHolds(outcome, ids));
      }),
    );
}

function outcomeHolds(outcome: unknown, ids: readonly string[]): boolean {
  if (!isRecord(outcome) || !isRecord(outcome.result) || outcome.result.shape !== "graph") {
    return false;
  }
  const held = (outcome.result.graph as Partial<HeldGraphSet>).held;
  return held !== undefined && ids.includes(held.resultId);
}

/**
 * Releases an entry's results once no view shows them any more: a panel whose variables
 * changed shows the old answer as a placeholder until the new one comes.
 */
function releaseWhenUnseen(client: QueryClient, owner: string): void {
  const held = lastHeld.get(owner);
  if (held === undefined) {
    waiting.delete(owner);
    return;
  }
  if (shown(client, held.ids)) {
    waiting.add(owner);
    return;
  }
  waiting.delete(owner);
  releaseOwner(owner);
}

/**
 * A client's binding, kept on the client itself under a global symbol: a module loaded again
 * (hot reload) replaces the binding of the one before instead of adding a second.
 */
const BINDING = Symbol.for("kalzit.heldResults.binding");
type Binding = { module: object; unsubscribe: () => void };
type Bindable = QueryClient & { [BINDING]?: Binding };

/** This module's instance, to tell its bindings from those of an earlier load. */
const thisModule = {};

/**
 * Ties held results to the cache entries that hold them: an entry the cache drops releases its
 * results. Leaving the page releases them all and marks the entries, so a page restored from
 * the browser's back-forward cache reads them again instead of opening released results.
 */
export function bindHeldResults(client: QueryClient): void {
  const bindable = client as Bindable;
  const before = bindable[BINDING];
  if (before?.module === thisModule) return;
  before?.unsubscribe();
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type === "removed") {
      const owner = event.query.queryHash;
      clientOf.delete(owner);
      releaseWhenUnseen(client, owner);
    }
    // A view that showed a waiting result has its own answer or an error now, or went.
    else if (waiting.size > 0 && (event.type === "observerRemoved" || event.type === "updated")) {
      for (const owner of [...waiting]) releaseWhenUnseen(client, owner);
    }
  });
  bindable[BINDING] = { module: thisModule, unsubscribe };
  listenToPage();
}

/** The entries each client released when the page was left, to read again if it comes back. */
const releasedOnLeave = new Map<QueryClient, Set<string>>();

function leavePage(): void {
  for (const owner of [...lastHeld.keys()]) {
    const client = clientOf.get(owner);
    if (client !== undefined) {
      const released = releasedOnLeave.get(client) ?? new Set<string>();
      released.add(owner);
      releasedOnLeave.set(client, released);
    }
    releaseOwner(owner);
  }
  waiting.clear();
}

function showPage(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  for (const [client, released] of [...releasedOnLeave]) {
    releasedOnLeave.delete(client);
    void client.invalidateQueries({ predicate: (query) => released.has(query.queryHash) });
  }
}

/** The page listeners, once for all clients; a module loaded again replaces the earlier ones. */
const PAGE = Symbol.for("kalzit.heldResults.page");
type PageHolder = { [PAGE]?: { module: object; remove: () => void } };

function listenToPage(): void {
  if (typeof window === "undefined") return;
  const holder = globalThis as PageHolder;
  const before = holder[PAGE];
  if (before?.module === thisModule) return;
  before?.remove();
  window.addEventListener("pagehide", leavePage);
  window.addEventListener("pageshow", showPage);
  holder[PAGE] = {
    module: thisModule,
    remove: () => {
      window.removeEventListener("pagehide", leavePage);
      window.removeEventListener("pageshow", showPage);
    },
  };
}

/** The owner of a read's held results: the hash of its cache entry, in a bound cache. */
export function heldOwnerOf(client: QueryClient, queryKey: QueryKey): string {
  bindHeldResults(client);
  const owner = hashKey(queryKey);
  clientOf.set(owner, client);
  return owner;
}

/**
 * Reads a view's graph queries as a stream with its reading card: the counts go to the card
 * (`key`), the card's Abbrechen stops the read, and the results its cache entry (`owner`, the
 * entry's hash) held before go with the new read: the first as `replaces` (the server releases
 * it once the new read holds a result or ends well), any other released once the new answer is
 * there. A read that fails keeps them: the entry still shows them. A stopped read answers with
 * what it kept (or nothing held), which the entry shows from then on: the first is released here
 * too, since the server keeps it after a stop. An answer that comes after its read was cancelled
 * or its entry left the cache belongs to nobody: released.
 */
export async function readGraphs(
  key: string,
  owner: string,
  orgId: string,
  run: (options: StreamOptions) => Promise<QueryResponse>,
  signal: AbortSignal | undefined,
): Promise<QueryResponse> {
  const reading = startReading(key);
  const before = lastHeld.get(owner);
  const client = clientOf.get(owner);
  // Results another entry shows too (a panel sharing them) are neither replaced nor released.
  const own = (before?.ids ?? []).filter((id) => !claimed(id, owner));
  const shared = (before?.ids ?? []).filter((id) => !own.includes(id));
  const [replaces, ...others] = own;
  try {
    const response = await run({
      signal,
      stop: reading.stop,
      onProgress: reading.update,
      replaces,
    });
    const held = heldIdsOf(response);
    // A read that ended released the first on the server. A stopped one did not: the server keeps
    // it beside what the stop kept (a free query) or answers without anything held (a panel), so
    // it goes here, since the new answer is what the view shows now. The others go in any case,
    // unless the new answer is the same result again.
    const stopped = reading.stop.aborted && replaces !== undefined && !held.includes(replaces);
    const gone = (stopped ? [replaces, ...others] : others).filter((id) => !held.includes(id));
    if (before !== undefined && gone.length > 0) releaseHeld(before.orgId, gone, 1);
    const unowned =
      signal?.aborted === true ||
      (client !== undefined && client.getQueryCache().get(owner) === undefined);
    // Whether this entry's state is still the one the read started from (`releaseOwner` may
    // have taken it meanwhile, and released what it held).
    const ours = lastHeld.get(owner) === before;
    if (unowned) {
      // Results another panel shows too stay held for it.
      const free = held.filter((id) => !claimed(id, owner));
      if (free.length > 0) releaseHeld(orgId, free, 1);
      if (ours) lastHeld.delete(owner);
    } else if (held.length > 0) lastHeld.set(owner, { orgId, ids: held });
    else lastHeld.delete(owner);
    // A result this entry shared with another one was neither replaced nor released above. When
    // panels sharing it read again together, each saw the other still holding it; the last one
    // to finish finds nobody holding it any more and releases it. An answer nobody owns any more
    // never releases a shared id: the server's expiry takes it instead.
    if (before !== undefined && ours && !unowned) {
      const left = shared.filter((id) => !held.includes(id) && !claimed(id));
      if (left.length > 0) releaseHeld(before.orgId, left, 1);
    }
    return response;
  } finally {
    reading.finish();
  }
}

/** The held result ids a response's graphs stand for, one per query, in refId order. */
export function heldIdsOf(response: QueryResponse): string[] {
  return Object.values(response.results).flatMap((outcome) =>
    outcome !== undefined &&
    "result" in outcome &&
    outcome.result.shape === "graph" &&
    (outcome.result.graph as Partial<HeldGraphSet>).held !== undefined
      ? [(outcome.result.graph as HeldGraphSet).held.resultId]
      : [],
  );
}
