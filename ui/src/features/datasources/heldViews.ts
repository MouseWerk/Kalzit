import { useEffect, useId } from "react";
import type { FrozenHeld } from "./heldResults";

/**
 * What the canvases of held results draw now, by result id and canvas: a snapshot keeps that
 * view of each graph panel (board Graph087, frame 16, D19). Only the open canvases of this page
 * are known; two canvases of one result each keep their own view.
 */

const views = new Map<string, Map<string, FrozenHeld>>();

/** The view a canvas draws of `resultId`, if one draws it now: the one changed last. */
export function heldViewOf(resultId: string): FrozenHeld | undefined {
  const canvases = views.get(resultId);
  if (canvases === undefined) return undefined;
  let last: FrozenHeld | undefined;
  for (const view of canvases.values()) last = view;
  return last;
}

/** Keeps the view of a canvas known while it draws `resultId`; `null` for a frozen canvas. */
export function useRememberedView(resultId: string, view: FrozenHeld | null): void {
  const canvas = useId();
  useEffect(() => {
    if (view === null) return;
    let canvases = views.get(resultId);
    if (canvases === undefined) {
      canvases = new Map();
      views.set(resultId, canvases);
    }
    // Last in the map: the view changed last.
    canvases.delete(canvas);
    canvases.set(canvas, {
      levels: view.levels,
      expand: view.expand,
      open: view.open,
      pulled: view.pulled,
      ...(view.pulledEdges === undefined ? {} : { pulledEdges: view.pulledEdges }),
    });
    return () => {
      const now = views.get(resultId);
      if (now === undefined) return;
      now.delete(canvas);
      if (now.size === 0) views.delete(resultId);
    };
  }, [resultId, view, canvas]);
}
