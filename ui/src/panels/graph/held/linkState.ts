import { readSavedHeld, type SavedHeld } from "./saved";

/**
 * What a person opened in held results, carried in a dashboard's address like its time range and
 * variables (board Graph087, frame 16, "Link in der Organisation"): one parameter per graph panel,
 * `graph-<panelId>`, holding the levels, open and divided groups and pulled-out nodes. Whoever
 * opens the link reads their own result with their own rights; the state only says what to open.
 */

export const HELD_PARAM = "graph-";

/** The states the panels on screen show now, by dashboard and panel. */
const shown = new Map<string, Map<string, SavedHeld>>();

/** Keeps what a panel shows (null: nothing of its own) for the next link copied. */
export function showHeld(dashboardId: string, panelId: string, held: SavedHeld | null): void {
  let panels = shown.get(dashboardId);
  if (held === null) {
    panels?.delete(panelId);
    if (panels?.size === 0) shown.delete(dashboardId);
    return;
  }
  if (panels === undefined) {
    panels = new Map();
    shown.set(dashboardId, panels);
  }
  panels.set(panelId, held);
}

/** Adds the held states the dashboard's panels show to a link (only panels in `only`, if given). */
export function addHeldParams(url: URL, dashboardId: string, only?: string): void {
  for (const [panelId, held] of shown.get(dashboardId) ?? []) {
    if (only !== undefined && panelId !== only) continue;
    url.searchParams.set(`${HELD_PARAM}${panelId}`, JSON.stringify(compact(held)));
  }
}

function compact(held: SavedHeld): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (held.levels.length > 0) out.levels = held.levels;
  if (held.open.length > 0) out.open = held.open;
  if (held.expand.length > 0) out.expand = held.expand;
  if (held.pulled.length > 0) out.pulled = held.pulled;
  return out;
}

/** The state a link carries for a panel, if it carries one that can be read. */
export function heldFromLink(search: string, panelId: string): SavedHeld | null {
  const text = new URLSearchParams(search).get(`${HELD_PARAM}${panelId}`);
  if (text === null) return null;
  try {
    return readSavedHeld(JSON.parse(text));
  } catch {
    return null;
  }
}
