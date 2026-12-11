import { useSyncExternalStore } from "react";
import type { ReadProgress } from "./graphStream";

/**
 * Graph queries being read as a stream, by the view that runs them (a panel, Explore), so the
 * reading card can show the counts and stop the read while the query itself runs inside the
 * query cache (board Graph087, frames 3 and 4).
 */

export interface Reading {
  /** When the read began, `performance.now()` ms. */
  started: number;
  /** When the last line that changed the counts came; `started` before any came. */
  lastLine: number;
  progress: ReadProgress | null;
  /** Whether the person stopped it. */
  stopped: boolean;
  stop: () => void;
}

/** The reading card shows new counts at most this often. */
const SHOW_EVERY_MS = 250;

const readings = new Map<string, Reading>();
/** Which `startReading` call owns each key, so an older read never touches a newer one. */
const owners = new Map<string, object>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** A read that began: what its stream reports to, and the signal that stops it. */
export interface ReadingHandle {
  stop: AbortSignal;
  update: (progress: ReadProgress) => void;
  /** The read ended (answered, failed or cancelled): the card goes. */
  finish: () => void;
}

/** Marks the view `key` as reading; a read already there for it is replaced. */
export function startReading(
  key: string,
  now: () => number = () => performance.now(),
): ReadingHandle {
  const controller = new AbortController();
  const started = now();
  const token = {};
  const mine = () => owners.get(key) === token;
  let current: Reading = {
    started,
    lastLine: started,
    progress: null,
    stopped: false,
    stop: () => {
      if (!mine() || current.stopped) return;
      current = { ...current, stopped: true };
      readings.set(key, current);
      changed();
      controller.abort();
    },
  };
  owners.set(key, token);
  readings.set(key, current);
  changed();
  // The card changes at most four times a second (frame 3); the last counts always show.
  let shown = Number.NEGATIVE_INFINITY;
  let later: ReturnType<typeof setTimeout> | undefined;
  const show = () => {
    later = undefined;
    if (!mine()) return;
    shown = now();
    readings.set(key, current);
    changed();
  };
  return {
    stop: controller.signal,
    update: (progress) => {
      if (!mine()) return;
      current = { ...current, progress, lastLine: now() };
      if (later !== undefined) return;
      const wait = shown + SHOW_EVERY_MS - now();
      if (wait <= 0) show();
      else later = setTimeout(show, wait);
    },
    finish: () => {
      if (later !== undefined) clearTimeout(later);
      if (!mine()) return;
      owners.delete(key);
      readings.delete(key);
      changed();
    },
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The read of view `key` while it runs. */
export function readingOf(key: string): Reading | null {
  return readings.get(key) ?? null;
}

export function useReading(key: string | undefined): Reading | null {
  return useSyncExternalStore(
    subscribe,
    () => (key === undefined ? null : readingOf(key)),
    () => null,
  );
}

/**
 * Source kinds whose queries answer graphs, which Explore reads as a stream (D3): the graph
 * databases and the multi-model ones whose graph reader builds on the same graph builder.
 */
export const GRAPH_STREAM_KINDS: ReadonlySet<string> = new Set([
  "neo4j",
  "memgraph",
  "tigergraph",
  "arangodb",
  "gremlin",
]);

/** The key of Explore's read in an organization. */
export function exploreReadingKey(orgId: string): string {
  return `explore\u0000${orgId}`;
}

/** Panel types that draw graphs and read their queries as a stream. */
export const GRAPH_STREAM_PANELS: ReadonlySet<string> = new Set(["network", "hierarchy"]);
