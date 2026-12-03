import { isRecord } from "../../api/client";
import type { Frame } from "../../api/generated/shapes";
import { clipChars } from "../../lib/chars";

/**
 * A value as the text keys compare: texts, numbers and yes/no as written, a typed value
 * (`{$type, value}`) by its value; null for what has no plain text (as `variableText`).
 */
export function keyText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (isRecord(value) && typeof value.$type === "string" && value.$type !== "document") {
    const inner = value.value;
    if (typeof inner === "string" || typeof inner === "number" || typeof inner === "boolean") {
      return String(inner);
    }
  }
  return null;
}

const variableText = keyText;

/**
 * The interplay of a dashboard's panels ("Zusammenspiel", Graph084 board, frames 18 to 20): a
 * panel that gives passes the values of its selection under shared keys (`kundennr`), a panel
 * that takes filters its loaded rows by them or marks its nodes. Everything runs in the browser
 * on what is loaded; no query runs for it. Off until switched on per panel.
 */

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

/**
 * The interplay as the server keeps it: entries that are not complete yet (a key still being
 * typed in the editor) are left out, and nothing at all when the panel takes no part.
 */
export function storedInterplay(value: PanelInterplay): PanelInterplay | undefined {
  const parsed = parseInterplay(value) ?? NO_INTERPLAY;
  if (!parsed.give && !parsed.take && parsed.keys.length === 0 && parsed.fields.length === 0) {
    return undefined;
  }
  return parsed;
}

/**
 * Whether an entry is still being typed (an empty name, spaces at the ends) or given twice: the
 * server would refuse the save, so the panel editor waits until it is complete.
 */
export function interplayIncomplete(value: PanelInterplay): boolean {
  const bad = (text: string) => text.trim() === "" || text !== text.trim();
  const keys = value.keys.map((k) => `${k.label}\n${k.key}`);
  const fields = value.fields.map((f) => `${f.field}\n${f.key}`);
  return (
    value.keys.some((k) => bad(k.label) || bad(k.property) || bad(k.key)) ||
    value.fields.some((f) => bad(f.field) || bad(f.key)) ||
    new Set(keys).size !== keys.length ||
    new Set(fields).size !== fields.length
  );
}

/** Whether the panel gives or takes at all. */
export function isActive(interplay: PanelInterplay | undefined): interplay is PanelInterplay {
  return interplay !== undefined && (interplay.give || interplay.take);
}

/**
 * A selection passed on: per key the values (as text) of what is selected. `count` and `what`
 * say what was selected for the chip ("2 Knoten"); `source` is the panel it comes from.
 */
export interface Selection {
  source: string;
  title: string;
  count: number;
  what: "nodes" | "rows" | "bars" | "slices";
  values: Readonly<Record<string, readonly string[]>>;
  /**
   * Values left out above MAX_SELECTION_VALUES: each value once, for the key that leaves out the
   * most (each key keeps its first MAX_SELECTION_VALUES).
   */
  capped: number;
}

/** Builds the values of a selection from (key, value) pairs: each value once, at most the cap. */
export function selectionValues(pairs: Iterable<readonly [string, string]>): {
  values: Record<string, string[]>;
  capped: number;
} {
  const sets = new Map<string, Set<string>>();
  // The values left out per key, each once.
  const out = new Map<string, Set<string>>();
  for (const [key, value] of pairs) {
    if (value === "") continue;
    let set = sets.get(key);
    if (set === undefined) {
      set = new Set();
      sets.set(key, set);
    }
    if (set.has(value)) continue;
    if (set.size >= MAX_SELECTION_VALUES) {
      let left = out.get(key);
      if (left === undefined) {
        left = new Set();
        out.set(key, left);
      }
      left.add(value);
      continue;
    }
    set.add(value);
  }
  let capped = 0;
  for (const left of out.values()) capped = Math.max(capped, left.size);
  return { values: Object.fromEntries([...sets].map(([k, s]) => [k, [...s]])), capped };
}

/**
 * The keys a field of a frame carries: those its panel maps it to, and the key of its own name
 * when that key is one the dashboard knows.
 */
export function fieldKeys(
  field: string,
  interplay: PanelInterplay,
  known: ReadonlySet<string>,
): string[] {
  const mapped = interplay.fields.filter((f) => f.field === field).map((f) => f.key);
  return known.has(field) && !mapped.includes(field) ? [...mapped, field] : mapped;
}

/** The (key, value) pairs of some rows of a frame, for a selection of those rows. */
export function rowPairs(
  frame: Frame,
  rows: Iterable<number>,
  interplay: PanelInterplay,
  known: ReadonlySet<string>,
): [string, string][] {
  const carriers = frame.fields.flatMap((field) =>
    fieldKeys(field.name, interplay, known).map((key) => ({ field, key })),
  );
  const out: [string, string][] = [];
  for (const row of rows) {
    for (const { field, key } of carriers) {
      const text = variableText(field.values[row]);
      if (text !== null && text !== "") out.push([key, text]);
    }
  }
  return out;
}

/** What a frame panel shows of a selection: its rows that carry one of the selected values. */
export interface FrameCut {
  frames: Frame[];
  /** Rows shown and rows loaded, over the frames that take part. */
  shown: number;
  total: number;
}

/**
 * Keeps the rows of each frame that carry one of the selection's values under one of its keys
 * ("oder" between keys and values). A frame without a field for any of the keys stays as it is
 * and does not count. Null when no frame takes part: the panel draws as without a selection.
 */
export function cutFrames(
  frames: readonly Frame[],
  selection: Selection,
  interplay: PanelInterplay,
): FrameCut | null {
  const known = new Set(Object.keys(selection.values));
  let shown = 0;
  let total = 0;
  let any = false;
  const out = frames.map((frame) => {
    const carriers = frame.fields.flatMap((field) =>
      fieldKeys(field.name, interplay, known).flatMap((key) => {
        const values = selection.values[key];
        return values === undefined ? [] : [{ field, values: new Set(values) }];
      }),
    );
    if (carriers.length === 0) return frame;
    any = true;
    const length = Math.max(0, ...frame.fields.map((f) => f.values.length));
    const keep: number[] = [];
    for (let row = 0; row < length; row++) {
      if (
        carriers.some(({ field, values }) => {
          const text = variableText(field.values[row]);
          return text !== null && values.has(text);
        })
      ) {
        keep.push(row);
      }
    }
    shown += keep.length;
    total += length;
    return {
      ...frame,
      fields: frame.fields.map((field) => ({
        ...field,
        values: keep.map((row) => field.values[row] ?? null),
      })),
    };
  });
  return any ? { frames: out, shown, total } : null;
}

/** Why a frame panel cannot take a key, for the editor: the fields it would need. */
export function frameTakes(
  frames: readonly Frame[],
  interplay: PanelInterplay,
  keys: ReadonlySet<string>,
): { key: string; field: string | null }[] {
  return [...keys].sort().map((key) => {
    for (const frame of frames) {
      for (const field of frame.fields) {
        if (fieldKeys(field.name, interplay, keys).includes(key)) {
          return { key, field: field.name };
        }
      }
    }
    return { key, field: null };
  });
}

/** The keys a dashboard's panels name, for fields named like them. */
export function dashboardKeys(
  panels: readonly { interplay?: PanelInterplay | undefined }[],
): Set<string> {
  const keys = new Set<string>();
  for (const panel of panels) {
    if (!isActive(panel.interplay)) continue;
    for (const k of panel.interplay.keys) keys.add(k.key);
    for (const f of panel.interplay.fields) keys.add(f.key);
  }
  return keys;
}

/** The key values of one node: per key the property's text, by the panel's keys per label. */
export function nodeKeyPairs(
  node: { labels: readonly string[]; properties: Readonly<Record<string, unknown>> },
  interplay: PanelInterplay,
  known: ReadonlySet<string>,
): [string, string][] {
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const k of interplay.keys) {
    if (!node.labels.includes(k.label) || !Object.hasOwn(node.properties, k.property)) continue;
    const text = variableText(node.properties[k.property]);
    if (text !== null && text !== "") {
      out.push([k.key, text]);
      seen.add(k.key);
    }
  }
  // A property named like a key the dashboard knows carries it, where no entry says otherwise.
  for (const key of known) {
    if (seen.has(key) || !Object.hasOwn(node.properties, key)) continue;
    if (interplay.keys.some((k) => k.key === key && node.labels.includes(k.label))) continue;
    const text = variableText(node.properties[key]);
    if (text !== null && text !== "") out.push([key, text]);
  }
  return out;
}

/**
 * The nodes a selection marks (indexes into `nodes`): those with a key value among the selected
 * ones, and how many selected values found no node.
 */
export function markedNodes(
  nodes: readonly { labels: readonly string[]; properties: Readonly<Record<string, unknown>> }[],
  selection: Selection,
  interplay: PanelInterplay,
): { nodes: number[]; missing: number } {
  const known = new Set(Object.keys(selection.values));
  const wanted = new Map(Object.entries(selection.values).map(([k, v]) => [k, new Set(v)]));
  const found = new Map<string, Set<string>>();
  const marked: number[] = [];
  nodes.forEach((node, index) => {
    let hit = false;
    for (const [key, value] of nodeKeyPairs(node, interplay, known)) {
      if (wanted.get(key)?.has(value) === true) {
        hit = true;
        let set = found.get(key);
        if (set === undefined) {
          set = new Set();
          found.set(key, set);
        }
        set.add(value);
      }
    }
    if (hit) marked.push(index);
  });
  // Values of keys this panel carries at all that no loaded node has.
  const carried = new Set([
    ...interplay.keys.map((k) => k.key),
    ...[...known].filter((key) => nodes.some((n) => Object.hasOwn(n.properties, key))),
  ]);
  let missing = 0;
  for (const [key, values] of wanted) {
    if (!carried.has(key)) continue;
    const hits = found.get(key);
    for (const value of values) if (hits?.has(value) !== true) missing += 1;
  }
  return { nodes: marked, missing };
}
