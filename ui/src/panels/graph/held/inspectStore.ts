import { useSyncExternalStore } from "react";

/**
 * What a held result's view shows, for "Inspect" (board Graph087, frame 17): how it is grouped
 * and what is drawn. The panel says it as it draws; Inspect reads it by the result's id. Only
 * words of the view, never ids or values of the result.
 */
export interface HeldInspectView {
  grouped: string;
  drawn: string;
}

/** The views of the results shown last, by result id; a few at most. */
const MAX_VIEWS = 16;
const views = new Map<string, HeldInspectView>();
const listeners = new Set<() => void>();

export function publishHeldInspect(resultId: string, view: HeldInspectView): void {
  const before = views.get(resultId);
  if (before !== undefined && before.grouped === view.grouped && before.drawn === view.drawn)
    return;
  views.delete(resultId);
  views.set(resultId, view);
  while (views.size > MAX_VIEWS) {
    const oldest = views.keys().next().value;
    if (oldest === undefined) break;
    views.delete(oldest);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The view of a held result as its panel draws it; undefined before it drew. */
export function useHeldInspect(resultId: string): HeldInspectView | undefined {
  return useSyncExternalStore(subscribe, () => views.get(resultId));
}
