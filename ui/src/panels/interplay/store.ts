import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { PanelInterplay, Selection } from "./model";

/**
 * The selection a dashboard's panels share (Graph084 board, frames 18 and 19): one at a time,
 * the latest given. It lives in the page only: not in the address, not stored.
 */
export interface InterplayStore {
  get: () => Selection | null;
  /** Keys any panel of the dashboard names; fields named like them carry them. */
  keys: ReadonlySet<string>;
  /** Passes a selection on; null takes back what `source` gave (and nothing else). */
  give: (source: string, selection: Selection | null) => void;
  /** Lifts the selection (the chip's cross, Escape): its panel clears its own selection too. */
  clear: () => void;
  /** Counts the lifts, per source, so the giving panel follows. */
  cleared: (source: string) => number;
  subscribe: (listener: () => void) => () => void;
}

export function createInterplayStore(keys: ReadonlySet<string>): InterplayStore {
  let current: Selection | null = null;
  const lifts = new Map<string, number>();
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    get: () => current,
    keys,
    give(source, selection) {
      if (selection === null) {
        if (current?.source !== source) return;
        current = null;
      } else {
        current = selection;
      }
      emit();
    },
    clear() {
      if (current === null) return;
      lifts.set(current.source, (lifts.get(current.source) ?? 0) + 1);
      current = null;
      emit();
    },
    cleared: (source) => lifts.get(source) ?? 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const InterplayContext = createContext<InterplayStore | null>(null);

/**
 * One panel's part in the interplay: its settings, the name it gives its selection under, and
 * its title for the chip. Absent outside a dashboard and for panels that take no part. A context
 * of its own, not the page's host, so the panel cards never read the host and a change of it
 * draws no panel again.
 */
export interface PanelPart {
  settings: PanelInterplay;
  source: string;
  title: string;
}

export const PanelPartContext = createContext<PanelPart | null>(null);

const subscribeNothing = () => () => undefined;
const getNothing = () => null;

/** The dashboard's shared selection, or null (none, or no dashboard around the panel). */
export function useSharedSelection(): Selection | null {
  const store = useContext(InterplayContext);
  return useSyncExternalStore(
    store === null ? subscribeNothing : store.subscribe,
    store === null ? getNothing : store.get,
    getNothing,
  );
}

export function useInterplayStore(): InterplayStore | null {
  return useContext(InterplayContext);
}

/**
 * Calls `onCleared` when the selection this panel (`source`) gave is lifted elsewhere (the
 * chip's cross), so the panel clears its own selection with it.
 */
export function useClearedFromOutside(source: string, onCleared: () => void): void {
  const store = useContext(InterplayContext);
  const count = useSyncExternalStore(
    store === null ? subscribeNothing : store.subscribe,
    () => store?.cleared(source) ?? 0,
    () => 0,
  );
  const seen = useRef(count);
  const callback = useRef(onCleared);
  useEffect(() => {
    callback.current = onCleared;
  });
  useEffect(() => {
    if (count !== seen.current) {
      seen.current = count;
      callback.current();
    }
  }, [count]);
}
