import { isRecord } from "../../api/client";
import { clipChars } from "../../lib/chars";

// The stored form of a panel's interplay and its parser, apart from the rest of the model: the
// dashboard model reads every panel with it, so it loads with the first page, while the
// selections, cuts and marks load with the panels that use them.

/** Per node label of a graph panel: the property that carries a key. */
export interface InterplayKey {
  label: string;
  property: string;
  key: string;
}

/** A field of a panel's result that carries a key. */
export interface InterplayField {
  field: string;
  key: string;
}

/** A panel's part in the interplay, as stored (`PanelInterplay` in dashboards/model.rs). */
export interface PanelInterplay {
  give: boolean;
  take: boolean;
  keys: InterplayKey[];
  fields: InterplayField[];
}

/** Keys and fields per panel, and the longest name (the server's limits). */
export const MAX_INTERPLAY_ENTRIES = 20;
export const MAX_INTERPLAY_TEXT = 100;
/** Values per key a selection passes on; more are counted, not passed ("die ersten 1.000"). */
export const MAX_SELECTION_VALUES = 1_000;

export const NO_INTERPLAY: PanelInterplay = { give: false, take: false, keys: [], fields: [] };

/** A stored name: control characters out, the ends trimmed, cut to the limit. */
function name(value: unknown): string {
  return typeof value === "string"
    ? clipChars(value.replace(/\p{Cc}/gu, "").trim(), MAX_INTERPLAY_TEXT)
    : "";
}

/** A panel's interplay as stored; undefined when there is none, odd entries left out. */
export function parseInterplay(value: unknown): PanelInterplay | undefined {
  if (!isRecord(value)) return undefined;
  const keys: InterplayKey[] = [];
  for (const entry of Array.isArray(value.keys) ? value.keys : []) {
    if (!isRecord(entry) || keys.length >= MAX_INTERPLAY_ENTRIES) continue;
    const key = { label: name(entry.label), property: name(entry.property), key: name(entry.key) };
    if (key.label === "" || key.property === "" || key.key === "") continue;
    if (keys.some((k) => k.label === key.label && k.key === key.key)) continue;
    keys.push(key);
  }
  const fields: InterplayField[] = [];
  for (const entry of Array.isArray(value.fields) ? value.fields : []) {
    if (!isRecord(entry) || fields.length >= MAX_INTERPLAY_ENTRIES) continue;
    const field = { field: name(entry.field), key: name(entry.key) };
    if (field.field === "" || field.key === "") continue;
    if (fields.some((f) => f.field === field.field && f.key === field.key)) continue;
    fields.push(field);
  }
  return { give: value.give === true, take: value.take === true, keys, fields };
}
