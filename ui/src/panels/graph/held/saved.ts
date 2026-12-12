import { isRecord } from "../../../api/client";
import type { GroupLevel } from "../../../features/datasources/heldResults";

/*
 * The stored form of what a person opened in a held result, shared by the panel's options, the
 * viewer's own view state, explorations and links. It loads with every page (the options parse
 * it), so it holds no code of the canvas.
 */

/** Ids per list, as the server keeps them (`MAX_IDS`). */
export const MAX_VIEW_IDS = 200;
/** Longest node id the server keeps (`MAX_ID_CHARS`); longer ones are not kept. */
export const MAX_ID_CHARS = 512;
/** Ids as the server keeps them: text of 1 to MAX_ID_CHARS characters, each once, at most MAX_VIEW_IDS. */
export function keepable(list: readonly unknown[]): string[] {
  return [
    ...new Set(
      list.filter(
        (v): v is string => typeof v === "string" && v.length > 0 && [...v].length <= MAX_ID_CHARS,
      ),
    ),
  ].slice(0, MAX_VIEW_IDS);
}

export function ids(value: unknown): string[] {
  return Array.isArray(value) ? keepable(value) : [];
}

/**
 * What a person opened in a held result (board Graph087, frame 15): the levels, the groups whose
 * nodes are drawn, the groups divided by their next level and the pulled-out nodes, by id.
 */
export interface SavedHeld {
  levels: GroupLevel[];
  open: string[];
  expand: string[];
  pulled: string[];
}

/** At most this many levels (the server's `MAX_LEVELS`). */
const MAX_SAVED_LEVELS = 3;

/** Longest property key or label a level may name (the server's `MAX_GRAPH_TEXT_CHARS`). */
export const MAX_LEVEL_TEXT = 100;

/** A level the server refuses to save: its property key or label is longer than MAX_LEVEL_TEXT. */
export function levelTooLong(level: GroupLevel): boolean {
  if (level.by !== "property") return false;
  const long = (text: string | undefined) =>
    text !== undefined && [...text].length > MAX_LEVEL_TEXT;
  return long(level.key) || long(level.label);
}

/** A control character (Unicode Cc, as the server's `char::is_control`): U+0000-001F, U+007F-009F. */
export function hasControl(text: string): boolean {
  return [...text].some((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });
}

/** Group ids as the server keeps them: `g:`, no control characters. */
function groupIds(value: unknown): string[] {
  return ids(value).filter((id) => id.startsWith("g:") && !hasControl(id));
}

/** Pulled-out node ids as the server keeps them: no control characters. */
function nodeIds(value: readonly unknown[]): string[] {
  return keepable(value.filter((id) => typeof id !== "string" || !hasControl(id)));
}

function readLevel(value: unknown): GroupLevel | null {
  if (!isRecord(value)) return null;
  if (value.by === "label") return { by: "label" };
  if (value.by !== "property" || typeof value.key !== "string" || value.key === "") return null;
  const unit = value.unit;
  const level: GroupLevel = {
    by: "property",
    key: value.key,
    ...(typeof value.label === "string" && value.label !== "" ? { label: value.label } : {}),
    ...(unit === "year" || unit === "quarter" || unit === "month" ? { unit } : {}),
  };
  // A key or label the server would refuse (a crafted link's, say) makes the levels unusable,
  // so only they are lost and not the rest of what is kept.
  if (levelTooLong(level) || hasControl(level.key) || hasControl(level.label ?? "")) return null;
  return level;
}

/** Levels of a saved state or a panel's options; empty when they are not usable. */
export function readLevels(value: unknown): GroupLevel[] {
  if (!Array.isArray(value) || value.length > MAX_SAVED_LEVELS) return [];
  const levels: GroupLevel[] = [];
  for (const entry of value) {
    const level = readLevel(entry);
    if (level === null) return [];
    levels.push(level);
  }
  // The first level divides all nodes: by label, or by a property of all nodes.
  const first = levels[0];
  if (first?.by === "property" && first.label !== undefined) return [];
  return levels;
}

export function readSavedHeld(value: unknown): SavedHeld | null {
  if (!isRecord(value)) return null;
  return {
    levels: readLevels(value.levels),
    open: groupIds(value.open),
    expand: groupIds(value.expand),
    pulled: Array.isArray(value.pulled) ? nodeIds(value.pulled) : [],
  };
}

export function writeSavedHeld(held: SavedHeld): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const levels = readLevels(held.levels);
  if (levels.length > 0) body.levels = levels;
  for (const name of ["open", "expand"] as const) {
    const list = groupIds(held[name]);
    if (list.length > 0) body[name] = list;
  }
  const pulled = nodeIds(held.pulled);
  if (pulled.length > 0) body.pulled = pulled;
  return body;
}
