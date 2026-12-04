import { isRecord } from "../../../api/client";
import type { CatalogEntry } from "../filters/evaluate";
import {
  type FilterCondition,
  type FilterTarget,
  type GraphFilter,
  type GraphFilterSet,
  keepableText,
  newFilterId,
} from "../filters/model";
import { validTimeFormat } from "../filters/timeFormat";
import type { TimeUnit } from "./calendar";

/**
 * The time bar of a graph view (board Graph084, frames 2 to 7, decisions 3 to 7 and 10).
 *
 * Its range is not its own: it is the `time` filter of the filter set on the bar's source ("one
 * filter, two views", frame 9), so the chip in the filter bar and the bar show and change the
 * same thing, and "Remove all" takes the range too. What the bar keeps itself is plain,
 * serialisable data, kept where the filters are (the panel's options as `options.timeBar`, a
 * viewer's view state, the visualization of a saved analysis); the server checks the same shape
 * (`server/src/dashboards/graph_timebar.rs`):
 *
 * ```ts
 * interface TimeBarSettings {
 *   sources: TimeSource[];      // the time properties set up for this view, at most 20
 *   source: number;             // the one the histogram, range and playback read
 *   step: "auto" | "day" | "week" | "month" | "quarter" | "year";
 *   mode: "range" | "date" | "difference";
 *   a?: number; b?: number;     // the two dates of the difference, Unix ms
 *   play: { kind: "window" | "grow"; speed: 0.5 | 1 | 2 | 4; end: "stop" | "loop" };
 *   followDashboard: boolean;   // the range is the dashboard's time range, read only
 * }
 * interface TimeSource {
 *   target: { kind: "node"; label?: string } | { kind: "edge"; type?: string };
 *   property: string;           // when an element begins (or was changed, with `changed`)
 *   until?: string;             // a lifetime: where it ends
 *   changed?: boolean;          // a time of change: only the difference reads it
 *   format?: string;            // "Als Zeit lesen": numbers or text read as times
 * }
 * ```
 */

export type TimeStepChoice = "auto" | TimeUnit;
export type TimeMode = "range" | "date" | "difference";
export type PlaySpeed = 0.5 | 1 | 2 | 4;

export interface TimeSource {
  target: FilterTarget;
  property: string;
  until?: string;
  changed?: boolean;
  /** How numbers or text are read as times ("unixSeconds", "DD.MM.YYYY"; filters/timeFormat.ts). */
  format?: string;
}

export interface Playback {
  kind: "window" | "grow";
  speed: PlaySpeed;
  end: "stop" | "loop";
}

export interface TimeBarSettings {
  sources: TimeSource[];
  source: number;
  step: TimeStepChoice;
  mode: TimeMode;
  a?: number;
  b?: number;
  play: Playback;
  followDashboard: boolean;
}

export const STEP_CHOICES: readonly TimeStepChoice[] = [
  "auto",
  "day",
  "week",
  "month",
  "quarter",
  "year",
];
export const SPEEDS: readonly PlaySpeed[] = [0.5, 1, 2, 4];
/** Time sources one view sets up (`MAX_TIME_SOURCES` on the server). */
export const MAX_TIME_SOURCES = 20;
/** The admin's defaults (`graph.max_time_bins`, `graph.min_play_step_ms`; decision 4, frame 23). */
export const DEFAULT_MAX_TIME_BINS = 400;
export const DEFAULT_MIN_PLAY_STEP_MS = 250;

export const DEFAULT_PLAYBACK: Playback = { kind: "window", speed: 1, end: "stop" };

export const EMPTY_TIME_BAR: TimeBarSettings = {
  sources: [],
  source: 0,
  step: "auto",
  mode: "range",
  play: DEFAULT_PLAYBACK,
  followDashboard: false,
};

function readTarget(value: unknown): FilterTarget | null {
  if (!isRecord(value)) return null;
  if (value.kind === "node") {
    if (value.label === undefined || value.label === null) return { kind: "node" };
    return keepableText(value.label) ? { kind: "node", label: value.label } : null;
  }
  if (value.kind === "edge") {
    if (value.type === undefined || value.type === null) return { kind: "edge" };
    return keepableText(value.type) ? { kind: "edge", type: value.type } : null;
  }
  return null;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A source's place in a key: the same property of the same target, in the same role. */
export function sourceKey(source: TimeSource): string {
  const scope =
    source.target.kind === "node"
      ? `n:${source.target.label ?? ""}`
      : `e:${source.target.type ?? ""}`;
  return `${scope}|${source.property}|${source.until ?? ""}|${source.changed === true ? "c" : ""}|${source.format ?? ""}`;
}

function readSource(value: unknown): TimeSource | null {
  if (!isRecord(value) || !keepableText(value.property)) return null;
  const target = readTarget(value.target);
  if (target === null) return null;
  const until = value.until;
  if (until !== undefined && until !== null && !keepableText(until)) return null;
  const changed = value.changed === true;
  // A lifetime that is also a time of change is not a source the server keeps.
  if (typeof until === "string" && changed) return null;
  const format = value.format;
  if (format !== undefined && format !== null && !validTimeFormat(format)) return null;
  return {
    target,
    property: value.property,
    ...(typeof until === "string" ? { until } : {}),
    ...(changed ? { changed: true } : {}),
    ...(typeof format === "string" ? { format } : {}),
  };
}

/** A stored bar (anything), as far as it can be read; null where nothing was stored. */
export function readTimeBar(stored: unknown): TimeBarSettings | null {
  if (!isRecord(stored)) return null;
  const sources: TimeSource[] = [];
  const keys = new Set<string>();
  for (const raw of Array.isArray(stored.sources) ? stored.sources : []) {
    if (sources.length >= MAX_TIME_SOURCES) break;
    const source = readSource(raw);
    if (source === null || keys.has(sourceKey(source))) continue;
    keys.add(sourceKey(source));
    sources.push(source);
  }
  const index =
    typeof stored.source === "number" && Number.isInteger(stored.source) ? stored.source : 0;
  const step = STEP_CHOICES.includes(stored.step as TimeStepChoice)
    ? (stored.step as TimeStepChoice)
    : "auto";
  const mode: TimeMode =
    stored.mode === "date" || stored.mode === "difference" ? stored.mode : "range";
  const play = isRecord(stored.play) ? stored.play : {};
  const a = finite(stored.a);
  const b = finite(stored.b);
  return {
    sources,
    source: index >= 0 && index < sources.length ? index : 0,
    step,
    mode,
    ...(a === undefined ? {} : { a }),
    ...(b === undefined ? {} : { b }),
    play: {
      kind: play.kind === "grow" ? "grow" : "window",
      speed: SPEEDS.includes(play.speed as PlaySpeed) ? (play.speed as PlaySpeed) : 1,
      end: play.end === "loop" ? "loop" : "stop",
    },
    followDashboard: stored.followDashboard === true,
  };
}

/** The bar as it is stored and sent: what `readTimeBar` reads back unchanged. */
export function writeTimeBar(bar: TimeBarSettings): TimeBarSettings {
  return {
    sources: bar.sources.map((s) => ({
      target: s.target,
      property: s.property,
      ...(s.until === undefined ? {} : { until: s.until }),
      ...(s.changed === true ? { changed: true } : {}),
      ...(s.format === undefined ? {} : { format: s.format }),
    })),
    source: bar.source,
    step: bar.step,
    mode: bar.mode,
    ...(bar.a === undefined ? {} : { a: bar.a }),
    ...(bar.b === undefined ? {} : { b: bar.b }),
    play: { ...bar.play },
    followDashboard: bar.followDashboard,
  };
}

/** Whether two bars are the same, as stored. */
export function sameTimeBar(a: TimeBarSettings | null, b: TimeBarSettings | null): boolean {
  if (a === null || b === null) return a === b;
  return JSON.stringify(writeTimeBar(a)) === JSON.stringify(writeTimeBar(b));
}

/** The source the bar reads; undefined while none is set up. */
export function activeSource(bar: TimeBarSettings): TimeSource | undefined {
  return bar.sources[bar.source];
}

function sameTarget(a: FilterTarget, b: FilterTarget): boolean {
  return a.kind === "node" && b.kind === "node"
    ? a.label === b.label
    : a.kind === "edge" && b.kind === "edge" && a.type === b.type;
}

/** Whether a filter is the bar's range on `source`: a time filter on its property and end. */
export function isBarFilter(filter: GraphFilter, source: TimeSource): boolean {
  return (
    filter.condition.kind === "time" &&
    filter.property === source.property &&
    filter.condition.until === source.until &&
    filter.condition.format === source.format &&
    sameTarget(filter.target, source.target)
  );
}

/** The filter that holds the bar's range, if the set has one. */
export function barFilterOf(set: GraphFilterSet, source: TimeSource | undefined) {
  if (source === undefined) return undefined;
  return set.filters.find((f) => isBarFilter(f, source));
}

/** The bar's range: the ends of its filter, open where absent. */
export function barRange(
  set: GraphFilterSet,
  source: TimeSource | undefined,
): { from?: number; to?: number } {
  const filter = barFilterOf(set, source);
  if (filter === undefined || filter.condition.kind !== "time") return {};
  const { from, to } = filter.condition;
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

/**
 * The set with the bar's range on `source` set to `range` (a new filter where it had none), or
 * taken out with null.
 */
export function withBarRange(
  set: GraphFilterSet,
  source: TimeSource,
  range: { from?: number; to?: number } | null,
): GraphFilterSet {
  const known = barFilterOf(set, source);
  if (range === null) {
    return known === undefined ? set : { ...set, filters: set.filters.filter((f) => f !== known) };
  }
  const condition: FilterCondition = {
    kind: "time",
    ...(range.from === undefined ? {} : { from: range.from }),
    ...(range.to === undefined ? {} : { to: range.to }),
    ...(source.until === undefined ? {} : { until: source.until }),
    ...(source.format === undefined ? {} : { format: source.format }),
  };
  if (known !== undefined) {
    return {
      ...set,
      filters: set.filters.map((f) => (f === known ? { ...f, condition } : f)),
    };
  }
  const filter: GraphFilter = {
    id: newFilterId(set),
    target: source.target,
    property: source.property,
    keepMissing: true,
    condition,
  };
  return { ...set, filters: [...set.filters, filter] };
}

/** Property names that say a time of change rather than a start ("geändert_am", "updated"). */
const CHANGE_NAME = /(change|update|modif|edit|geändert|aktualisiert|bearbeitet)/i;

/** Whether a time property reads as a time of change by its name. */
export function looksChanged(property: string): boolean {
  return CHANGE_NAME.test(property);
}

/** Start and end names of a lifetime: "gültig_ab" and "gültig_bis", "valid_from" and "valid_to". */
const START_NAME = /(^|[_\-\s.])(ab|von|seit|from|start|begin|since)$|(start|begin)/i;
const END_NAME = /(^|[_\-\s.])(bis|to|until|end|ende)$|(end|until)/i;

/** The common stem of two names with the start and end words taken off, or null. */
function stem(name: string, pattern: RegExp): string {
  return name.replace(pattern, "").toLocaleLowerCase();
}

/** Pairs of time properties of one target that read as a lifetime: same stem, a start and an end. */
export function lifetimePairs(properties: readonly string[]): [string, string][] {
  const out: [string, string][] = [];
  for (const start of properties) {
    if (!START_NAME.test(start)) continue;
    for (const end of properties) {
      if (end === start || !END_NAME.test(end)) continue;
      if (stem(start, START_NAME) === stem(end, END_NAME)) out.push([start, end]);
    }
  }
  return out;
}

/** The time properties of the result per label and edge type, from the filter bar's catalog. */
export function timeEntries(catalog: readonly CatalogEntry[]): CatalogEntry[] {
  return catalog.filter((e) => e.kind === "time" && !e.property.startsWith("@"));
}

/** The lifetimes the result suggests: per label or type, a start and an end that belong together. */
export function suggestedLifetimes(catalog: readonly CatalogEntry[]): TimeSource[] {
  const byTarget = new Map<string, CatalogEntry[]>();
  for (const entry of timeEntries(catalog)) {
    const key = entry.key.slice(0, entry.key.lastIndexOf("|"));
    byTarget.set(key, [...(byTarget.get(key) ?? []), entry]);
  }
  const out: TimeSource[] = [];
  for (const entries of byTarget.values()) {
    const target = (entries[0] as CatalogEntry).target;
    for (const [start, end] of lifetimePairs(entries.map((e) => e.property))) {
      out.push({ target, property: start, until: end });
    }
  }
  return out;
}

/**
 * The source a bar without any set up starts with: a time on edges first (decision 3: nodes
 * follow their edges), then a suggested lifetime, then a time on nodes; times of change last.
 */
export function defaultSource(catalog: readonly CatalogEntry[]): TimeSource | undefined {
  const times = timeEntries(catalog).filter((e) => !looksChanged(e.property));
  const edge = times.find((e) => e.target.kind === "edge");
  if (edge !== undefined) return { target: edge.target, property: edge.property };
  const life = suggestedLifetimes(catalog)[0];
  if (life !== undefined) return life;
  const node = times[0] ?? timeEntries(catalog)[0];
  return node === undefined ? undefined : { target: node.target, property: node.property };
}

/** The bar as the view uses it: with a source picked from the result while none is set up. */
export function withDefaultSource(
  bar: TimeBarSettings,
  catalog: readonly CatalogEntry[],
): TimeBarSettings {
  if (bar.sources.length > 0) return bar;
  const source = defaultSource(catalog);
  return source === undefined ? bar : { ...bar, sources: [source], source: 0 };
}
