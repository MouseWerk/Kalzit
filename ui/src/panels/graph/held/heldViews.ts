import { useEffect } from "react";
import type { FrozenHeld } from "../../../features/datasources/heldResults";

/**
 * What the canvases of held results draw now, by result id: a snapshot keeps that view of each
 * graph panel (board Graph087, frame 16, D19). Only the open canvases of this page are known.
 */

const views = new Map<string, FrozenHeld>();

/** The view a canvas draws of `resultId`, if one draws it now. */
export function heldViewOf(resultId: string): FrozenHeld | undefined {
  return views.get(resultId);
}

/** Keeps the view of a canvas known while it draws `resultId`; `null` for a frozen canvas. */
export function useRememberedView(resultId: string, view: FrozenHeld | null): void {
  useEffect(() => {
    if (view === null) return;
    views.set(resultId, {
      levels: view.levels,
      expand: view.expand,
      open: view.open,
      pulled: view.pulled,
    });
    return () => {
      views.delete(resultId);
    };
  }, [resultId, view]);
}
