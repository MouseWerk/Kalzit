import { isRecord } from "../../../api/client";
import { validTimeFormat } from "./timeFormat";

/**
 * The filter bar of a graph view (board Graph084, frames 8 to 10, decisions 2, 8, 9 and 10).
 *
 * A filter set is plain, serialisable data: the panel keeps it in its options
 * (`options.filters`, for everyone), a viewer in their own view state of a dashboard panel, Explore
 * with the visualization of a saved analysis, and a saved exploration can store the same object.
 * The server checks the same shape (`server/src/dashboards/graph_filters.rs`):
 *
 * ```ts
 * interface GraphFilterSet {
 *   mode: "dim" | "hide";              // one choice for the whole bar; dim by default
 *   filters: GraphFilter[];            // "and" between filters
 * }
 * interface GraphFilter {
 *   id: string;                        // 1 to 64 of A-Z a-z 0-9 - _, once per set
 *   target: { kind: "node"; label?: string } | { kind: "edge"; type?: string };
 *   property: string;                  // a property key, or "@label", "@type", "@degree"
 *   keepMissing: boolean;              // elements of the target without a value stay
 *   condition:
 *     | { kind: "range"; min?: number; max?: number }   // numbers, both ends included
 *     | { kind: "values"; values: string[] }            // text, "or" between the values
 *     | { kind: "time"; from?: number; to?: number; until?: string; format?: string };
 *       // Unix ms, both ends included; with `until` a lifetime: `property` is where it begins,
 *       // `until` where it ends, and it matches when the lifetime overlaps the range; with
 *       // `format` numbers or text are read as times ("unixSeconds", "DD.MM.YYYY", timeFormat.ts)
 * }
 * ```
 *
 * Everything else (which card is open, the bar itself) is not part of the set.
 */

export type FilterMode = "dim" | "hide";

export type FilterTarget = { kind: "node"; label?: string } | { kind: "edge"; type?: string };

export type FilterCondition =
  | { kind: "range"; min?: number; max?: number }
  | { kind: "values"; values: string[] }
  | { kind: "time"; from?: number; to?: number; until?: string; format?: string };

export interface GraphFilter {
  id: string;
  target: FilterTarget;
  property: string;
  keepMissing: boolean;
  condition: FilterCondition;
}

export interface GraphFilterSet {
  mode: FilterMode;
  filters: GraphFilter[];
}

/** The node's label, the edge's type and the node's degree, filterable like properties. */
export const LABEL_PROPERTY = "@label";
export const TYPE_PROPERTY = "@type";
export const DEGREE_PROPERTY = "@degree";

/** Filters per view and values per list unless an admin set others (`graph.max_filters`, ...). */
export const DEFAULT_MAX_FILTERS = 20;
export const DEFAULT_MAX_VALUES = 200;
/** The bounds every stored set keeps (the settings' largest values on the server). */
export const MAX_FILTERS_CEILING = 100;
export const MAX_VALUES_CEILING = 10_000;
/** A property key, a label, a type or one value, in characters (`MAX_TEXT_CHARS`). */
export const MAX_FILTER_TEXT = 200;
const MAX_ID_CHARS = 64;
const ID = /^[A-Za-z0-9_-]+$/;

export interface FilterLimits {
  maxFilters: number;
  maxFilterValues: number;
}

export const DEFAULT_LIMITS: FilterLimits = {
  maxFilters: DEFAULT_MAX_FILTERS,
  maxFilterValues: DEFAULT_MAX_VALUES,
};

export const EMPTY_FILTERS: GraphFilterSet = { mode: "dim", filters: [] };

/** A text the server keeps: 1 to MAX_FILTER_TEXT characters, not blank, no control characters. */
export function keepableText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    [...value].length <= MAX_FILTER_TEXT &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  );
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Both ends when present, in order: a range typed backwards is turned round. */
function ends(
  low: number | undefined,
  high: number | undefined,
): [number | undefined, number | undefined] {
  if (low !== undefined && high !== undefined && low > high) return [high, low];
  return [low, high];
}

function readTarget(value: unknown): FilterTarget | null {
  if (!isRecord(value)) return null;
  // A label or type the server would refuse drops the filter: read as "all", it would widen.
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

function readCondition(value: unknown, maxValues: number): FilterCondition | null {
  if (!isRecord(value)) return null;
  if (value.kind === "range" || value.kind === "time") {
    const [low, high] = ends(
      finite(value.kind === "range" ? value.min : value.from),
      finite(value.kind === "range" ? value.max : value.to),
    );
    if (value.kind === "range") {
      return {
        kind: "range",
        ...(low === undefined ? {} : { min: low }),
        ...(high === undefined ? {} : { max: high }),
      };
    }
    // An end of a lifetime the server would refuse drops the filter: read as a point, it would
    // read another property.
    if (value.until !== undefined && value.until !== null && !keepableText(value.until))
      return null;
    // So does a format the server would refuse: read without it, the values would be no times.
    if (value.format !== undefined && value.format !== null && !validTimeFormat(value.format))
      return null;
    return {
      kind: "time",
      ...(low === undefined ? {} : { from: low }),
      ...(high === undefined ? {} : { to: high }),
      ...(typeof value.until === "string" ? { until: value.until } : {}),
      ...(typeof value.format === "string" ? { format: value.format } : {}),
    };
  }
  if (value.kind === "values" && Array.isArray(value.values)) {
    const values = [...new Set(value.values.filter(keepableText))].slice(0, maxValues);
    return { kind: "values", values };
  }
  return null;
}

/**
 * A stored set (anything), as far as it can be read: unreadable filters are left out, lists cut
 * to the bounds, each id once. Null where nothing was stored, so "not set" and "set to none" stay
 * apart (a viewer who removed the panel's filters keeps an empty set).
 */
export function readFilterSet(
  stored: unknown,
  limits: FilterLimits = { maxFilters: MAX_FILTERS_CEILING, maxFilterValues: MAX_VALUES_CEILING },
): GraphFilterSet | null {
  if (!isRecord(stored)) return null;
  const mode: FilterMode = stored.mode === "hide" ? "hide" : "dim";
  const filters: GraphFilter[] = [];
  const ids = new Set<string>();
  for (const raw of Array.isArray(stored.filters) ? stored.filters : []) {
    if (filters.length >= limits.maxFilters) break;
    if (!isRecord(raw)) continue;
    const { id, property } = raw;
    if (typeof id !== "string" || !ID.test(id) || id.length > MAX_ID_CHARS || ids.has(id)) {
      continue;
    }
    if (!keepableText(property)) continue;
    const target = readTarget(raw.target);
    const condition = readCondition(raw.condition, limits.maxFilterValues);
    if (target === null || condition === null) continue;
    ids.add(id);
    filters.push({ id, target, property, keepMissing: raw.keepMissing !== false, condition });
  }
  return { mode, filters };
}

/** The set as it is stored and sent: what `readFilterSet` reads back unchanged. */
export function writeFilterSet(set: GraphFilterSet): GraphFilterSet {
  return {
    mode: set.mode,
    filters: set.filters.map((filter) => ({
      id: filter.id,
      target: filter.target,
      property: filter.property,
      keepMissing: filter.keepMissing,
      condition:
        filter.condition.kind === "values"
          ? { kind: "values", values: [...filter.condition.values] }
          : { ...filter.condition },
    })),
  };
}

/** Whether two sets are the same, as stored. */
export function sameFilters(a: GraphFilterSet | null, b: GraphFilterSet | null): boolean {
  if (a === null || b === null) return a === b;
  return JSON.stringify(writeFilterSet(a)) === JSON.stringify(writeFilterSet(b));
}

/** A new id for a filter, unused in `set`. */
export function newFilterId(set: GraphFilterSet): string {
  const used = new Set(set.filters.map((f) => f.id));
  for (let n = set.filters.length + 1; ; n++) {
    const id = `f${n}`;
    if (!used.has(id)) return id;
  }
}

/** Whether a filter narrows anything: an open range or an empty value list lets all pass. */
export function narrows(condition: FilterCondition): boolean {
  if (condition.kind === "values") return condition.values.length > 0;
  if (condition.kind === "range") return condition.min !== undefined || condition.max !== undefined;
  return condition.from !== undefined || condition.to !== undefined;
}

/** The filter's place in a key: the same property of the same label or type is one filter. */
export function filterKey(filter: Pick<GraphFilter, "target" | "property">): string {
  const scope =
    filter.target.kind === "node"
      ? `n:${filter.target.label ?? ""}`
      : `e:${filter.target.type ?? ""}`;
  return `${scope}|${filter.property}`;
}

/** The format a time filter reads its values with ("Als Zeit lesen"); undefined otherwise. */
export function timeFormatOf(filter: Pick<GraphFilter, "condition">): string | undefined {
  return filter.condition.kind === "time" ? filter.condition.format : undefined;
}

/** The end property of a lifetime filter; undefined for every other filter. */
export function untilOf(filter: Pick<GraphFilter, "condition">): string | undefined {
  return filter.condition.kind === "time" ? filter.condition.until : undefined;
}
