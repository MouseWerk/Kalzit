import { isRecord } from "../../../api/client";
import { fromWall } from "../../../lib/zonedTime";
import { propertyText } from "../adapter";
import type { GraphModel } from "../model";
import type { GraphView, Visibility } from "../view";
import {
  DEGREE_PROPERTY,
  type FilterCondition,
  type FilterTarget,
  filterKey,
  type GraphFilter,
  type GraphFilterSet,
  keepableText,
  LABEL_PROPERTY,
  narrows,
  TYPE_PROPERTY,
  timeFormatOf,
  untilOf,
} from "./model";
import { readTimeAs } from "./timeFormat";

/**
 * The filter bar's logic on the loaded result, as pure functions (board Graph084, frames 8 to 10,
 * decisions 2, 3 and 8): "and" between filters, "or" inside a value list; a filter is about the
 * nodes of one label or the edges of one type and leaves everything else alone; elements of its
 * target without a value stay unless the filter says otherwise; an edge matches when it matches
 * itself and both its ends do; a node whose edges of an edge filter's type all fall outside it
 * does not match, while a node without such edges stays. Nothing here asks a data source.
 */

export type ValueKind = "number" | "text" | "time";

/** Text that reads as a date or a point in time (`2026-03-01`, `2026-03-01T08:00:00Z`). */
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}(?:$|[T ])/;
/** The `$type`s of typed values that carry a point in time. */
const TIME_TYPES = new Set(["date", "dateTime", "localDateTime"]);
/** The `$type`s of typed values that carry a number. */
const NUMBER_TYPES = new Set(["int64", "decimal", "float"]);

/** A date and time without a zone of its own: `2026-03-01`, `2026-03-01T08:00`, `... 08:00:00.5`. */
const WALL_TEXT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?$/;

/**
 * A date or a point in time as text, in Unix ms. A date, or a time without a zone, is read on the
 * wall clock of the account's time zone, so a purchase "on 1 March" is on 1 March wherever the
 * bar and the chips show it; a time with a zone (`Z`, `+01:00`) is that instant.
 */
export function parseTimeText(text: string): number {
  const wall = WALL_TEXT.exec(text);
  if (wall === null) return Date.parse(text);
  const [, y, mo, d, h, mi, sec, frac] = wall;
  return fromWall({
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: Number(h ?? 0),
    minute: Number(mi ?? 0),
    second: Number(sec ?? 0),
    millisecond: frac === undefined ? 0 : Math.floor(Number(`0.${frac}`) * 1000),
  });
}

/** One scalar value of a property, read as what it is; null for what no filter reads. */
export type ReadValue =
  | { kind: "number"; value: number }
  | { kind: "time"; value: number }
  | { kind: "text"; value: string };

/** A scalar read as a number, a time or text: numbers are numbers, date text is time. */
export function readScalar(value: unknown): ReadValue | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? { kind: "number", value } : null;
  if (typeof value === "bigint") return { kind: "number", value: Number(value) };
  if (typeof value === "boolean") return { kind: "text", value: String(value) };
  if (typeof value === "string") {
    if (value.trim() === "") return null;
    if (DATE_TEXT.test(value)) {
      const at = parseTimeText(value);
      if (Number.isFinite(at)) return { kind: "time", value: at };
    }
    return { kind: "text", value };
  }
  if (isRecord(value) && typeof value.$type === "string" && "value" in value) {
    const inner = value.value;
    if (NUMBER_TYPES.has(value.$type)) {
      const n = typeof inner === "number" ? inner : Number(inner);
      return Number.isFinite(n) ? { kind: "number", value: n } : null;
    }
    if (TIME_TYPES.has(value.$type) && typeof inner === "string") {
      const at = parseTimeText(inner);
      return Number.isFinite(at) ? { kind: "time", value: at } : null;
    }
    const text = propertyText(value);
    return text === "" ? null : { kind: "text", value: text };
  }
  return null;
}

/**
 * A scalar read as a time with a format ("Als Zeit lesen"): what the format reads is a time,
 * the rest is read as usual (a date already typed as one stays a time).
 */
function readScalarAs(value: unknown, format: string | undefined): ReadValue | null {
  const read = readScalar(value);
  if (format === undefined || read === null || read.kind === "time") return read;
  const at = readTimeAs(value, format);
  return at === null ? read : { kind: "time", value: at };
}

/** The values of a property: each element of a list, or the one value. */
function readValues(value: unknown, format?: string): ReadValue[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const read = Array.isArray(item) ? null : readScalarAs(item, format);
      return read === null ? [] : [read];
    });
  }
  const read = readScalarAs(value, format);
  return read === null ? [] : [read];
}

/** The nodes (model indexes) a node target is about. */
export function nodeInScope(model: GraphModel, target: FilterTarget, node: number): boolean {
  if (target.kind !== "node") return false;
  return target.label === undefined || (model.nodes[node]?.labels.includes(target.label) ?? false);
}

export function edgeInScope(model: GraphModel, target: FilterTarget, edge: number): boolean {
  if (target.kind !== "edge") return false;
  return target.type === undefined || model.edges[edge]?.type === target.type;
}

/**
 * What a node or an edge holds for a filter's property, special ones included; with a format,
 * numbers and text it reads count as times.
 */
export function valuesOf(
  model: GraphModel,
  target: FilterTarget,
  index: number,
  property: string,
  format?: string,
) {
  if (target.kind === "node") {
    const node = model.nodes[index];
    if (node === undefined) return [];
    if (property === LABEL_PROPERTY) {
      return node.labels.map((label) => ({ kind: "text" as const, value: label }));
    }
    if (property === DEGREE_PROPERTY) return [{ kind: "number" as const, value: node.degree }];
    return readValues(node.properties[property], format);
  }
  const edge = model.edges[index];
  if (edge === undefined) return [];
  if (property === TYPE_PROPERTY) {
    return edge.type === "" ? [] : [{ kind: "text" as const, value: edge.type }];
  }
  return readValues(edge.properties[property], format);
}

/** The kind of values a condition reads. */
export function conditionKind(condition: FilterCondition): ValueKind {
  return condition.kind === "range" ? "number" : condition.kind === "values" ? "text" : "time";
}

function passes(condition: FilterCondition, value: ReadValue): boolean {
  switch (condition.kind) {
    case "range":
      return (
        value.kind === "number" &&
        (condition.min === undefined || value.value >= condition.min) &&
        (condition.max === undefined || value.value <= condition.max)
      );
    case "time":
      return (
        value.kind === "time" &&
        (condition.from === undefined || value.value >= condition.from) &&
        (condition.to === undefined || value.value <= condition.to)
      );
    case "values":
      return value.kind === "text" && chosenOf(condition).has(value.value);
  }
}

/** The chosen values of a list as a set, made once per condition (lists hold up to 10,000). */
const chosenSets = new WeakMap<FilterCondition, ReadonlySet<string>>();

function chosenOf(condition: Extract<FilterCondition, { kind: "values" }>): ReadonlySet<string> {
  let set = chosenSets.get(condition);
  if (set === undefined) {
    set = new Set(condition.values);
    chosenSets.set(condition, set);
  }
  return set;
}

/**
 * One element against one filter: "in" (has a value and passes), "out", "missing", or for a
 * lifetime "unclear" (it ends before it begins: counted, and treated like a missing value).
 */
type Verdict = "in" | "out" | "missing" | "unclear";

/**
 * When an element lives: from its earliest start to its latest end, open where it has none (no
 * start: from the beginning; no end: on and on). Null without either; "unclear" when it ends
 * before it begins (board Graph084, frame 5).
 */
export function lifetimeOf(
  model: GraphModel,
  target: FilterTarget,
  index: number,
  start: string,
  end: string,
  format?: string,
): { from: number; to: number } | "unclear" | null {
  const starts = valuesOf(model, target, index, start, format).filter((v) => v.kind === "time");
  const ends = valuesOf(model, target, index, end, format).filter((v) => v.kind === "time");
  if (starts.length === 0 && ends.length === 0) return null;
  const from =
    starts.length === 0
      ? Number.NEGATIVE_INFINITY
      : Math.min(...starts.map((v) => v.value as number));
  const to =
    ends.length === 0 ? Number.POSITIVE_INFINITY : Math.max(...ends.map((v) => v.value as number));
  return to < from ? "unclear" : { from, to };
}

function verdict(model: GraphModel, filter: GraphFilter, index: number): Verdict {
  const until = untilOf(filter);
  const format = timeFormatOf(filter);
  if (until !== undefined && filter.condition.kind === "time") {
    const life = lifetimeOf(model, filter.target, index, filter.property, until, format);
    if (life === null) return "missing";
    if (life === "unclear") return "unclear";
    const { from, to } = filter.condition;
    // It matches when its lifetime overlaps the range, both ends included.
    return (to === undefined || life.from <= to) && (from === undefined || life.to >= from)
      ? "in"
      : "out";
  }
  const kind = conditionKind(filter.condition);
  // Values of another kind count as none (the board's "mixed types").
  const own = valuesOf(model, filter.target, index, filter.property, format).filter(
    (v) => v.kind === kind,
  );
  if (own.length === 0) return "missing";
  return own.some((v) => passes(filter.condition, v)) ? "in" : "out";
}

/** How a filter stands on the loaded result. */
export type FilterState =
  /** It narrows the result. */
  | "active"
  /** Its range is open or its list empty: everything passes. */
  | "open"
  /** No element of its target has the property (any more): it rests, kept for when it comes back. */
  | "missing";

export interface FilterReport {
  id: string;
  state: FilterState;
  /** Elements of the filter's label or type. */
  inScope: number;
  /** Of them, those with a value of the filter's kind. */
  withValue: number;
  /** Of them, those whose value passes. */
  matched: number;
  /** Elements of the target whose value is of another kind (text where numbers are filtered). */
  otherKind: number;
  /** Lifetimes that end before they begin ("Zeit unklar"); they count as without a value. */
  unclear: number;
}

export interface FilterOutcome {
  /** Per model node and edge: 1 where it matches every filter. */
  nodes: Uint8Array;
  edges: Uint8Array;
  /** Per filter, in the set's order. */
  reports: FilterReport[];
  /** Whether any filter narrows the result. */
  active: boolean;
  counts: { nodes: number; edges: number; totalNodes: number; totalEdges: number };
}

/** Whether a property occurs on any element of a target in the result. */
function present(model: GraphModel, filter: GraphFilter): boolean {
  const { target, property } = filter;
  const until = untilOf(filter);
  if (until !== undefined) {
    const has = (item: { properties: Record<string, unknown> }) =>
      item.properties[property] !== undefined || item.properties[until] !== undefined;
    return target.kind === "node"
      ? model.nodes.some((node, i) => nodeInScope(model, target, i) && has(node))
      : model.edges.some((edge, i) => edgeInScope(model, target, i) && has(edge));
  }
  if (property === LABEL_PROPERTY || property === DEGREE_PROPERTY) {
    return target.kind === "node" && model.nodes.some((_, i) => nodeInScope(model, target, i));
  }
  if (property === TYPE_PROPERTY) return target.kind === "edge" && model.edges.length > 0;
  if (target.kind === "node") {
    return model.nodes.some(
      (node, i) => nodeInScope(model, target, i) && node.properties[property] !== undefined,
    );
  }
  return model.edges.some(
    (edge, i) => edgeInScope(model, target, i) && edge.properties[property] !== undefined,
  );
}

/** Which nodes and edges match a set of filters, with a report per filter. */
export function evaluateFilters(model: GraphModel, set: GraphFilterSet): FilterOutcome {
  const nodeCount = model.nodes.length;
  const edgeCount = model.edges.length;
  const nodes = new Uint8Array(nodeCount).fill(1);
  const edgeOwn = new Uint8Array(edgeCount).fill(1);
  const reports: FilterReport[] = [];
  let active = false;
  for (const filter of set.filters) {
    const report: FilterReport = {
      id: filter.id,
      state: "active",
      inScope: 0,
      withValue: 0,
      matched: 0,
      otherKind: 0,
      unclear: 0,
    };
    reports.push(report);
    /** The verdict, with an unclear lifetime counted and read as a missing value. */
    const judge = (index: number): Exclude<Verdict, "unclear"> => {
      const v = verdict(model, filter, index);
      if (v !== "unclear") return v;
      report.unclear++;
      return "missing";
    };
    const missingInResult = !present(model, filter);
    const opens = !narrows(filter.condition);
    const kind = conditionKind(filter.condition);
    const keep = filter.keepMissing;
    if (filter.target.kind === "node") {
      for (let i = 0; i < nodeCount; i++) {
        if (!nodeInScope(model, filter.target, i)) continue;
        report.inScope++;
        const v = opens ? "in" : judge(i);
        if (v !== "missing") report.withValue++;
        else if (
          valuesOf(model, filter.target, i, filter.property, timeFormatOf(filter)).some(
            (x) => x.kind !== kind,
          )
        ) {
          report.otherKind++;
        }
        if (v === "in") report.matched++;
        if (!missingInResult && !opens && (v === "out" || (v === "missing" && !keep))) {
          nodes[i] = 0;
        }
      }
    } else {
      // Per node: whether it has an edge this filter reads, and whether one of those passes.
      const reads = new Uint8Array(nodeCount);
      const kept = new Uint8Array(nodeCount);
      for (let i = 0; i < edgeCount; i++) {
        if (!edgeInScope(model, filter.target, i)) continue;
        report.inScope++;
        const v = opens ? "in" : judge(i);
        if (v !== "missing") report.withValue++;
        else if (
          valuesOf(model, filter.target, i, filter.property, timeFormatOf(filter)).some(
            (x) => x.kind !== kind,
          )
        ) {
          report.otherKind++;
        }
        if (v === "in") report.matched++;
        const ok = v === "in" || (v === "missing" && keep);
        if (!ok) edgeOwn[i] = 0;
        // An edge without a value that stays tells nothing about its ends.
        if (v === "missing" && keep) continue;
        const edge = model.edges[i];
        if (edge === undefined) continue;
        for (const end of [edge.source, edge.target]) {
          reads[end] = 1;
          if (ok) kept[end] = 1;
        }
      }
      if (!missingInResult && !opens) {
        for (let n = 0; n < nodeCount; n++) {
          if (reads[n] === 1 && kept[n] === 0) nodes[n] = 0;
        }
      } else {
        // A resting filter changes nothing about the edges either.
        for (let i = 0; i < edgeCount; i++) {
          if (edgeInScope(model, filter.target, i)) edgeOwn[i] = 1;
        }
      }
    }
    if (missingInResult) report.state = "missing";
    else if (opens) report.state = "open";
    else active = true;
  }
  const edges = new Uint8Array(edgeCount);
  let matchedNodes = 0;
  let matchedEdges = 0;
  for (let n = 0; n < nodeCount; n++) matchedNodes += nodes[n] as number;
  for (let i = 0; i < edgeCount; i++) {
    const edge = model.edges[i];
    const ok =
      edge !== undefined &&
      edgeOwn[i] === 1 &&
      nodes[edge.source] === 1 &&
      nodes[edge.target] === 1;
    edges[i] = ok ? 1 : 0;
    if (ok) matchedEdges++;
  }
  return {
    nodes,
    edges,
    reports,
    active,
    counts: {
      nodes: matchedNodes,
      edges: matchedEdges,
      totalNodes: nodeCount,
      totalEdges: edgeCount,
    },
  };
}

/**
 * The outcome by view index: a node of the view matches when its model node does; a group of the
 * view (a cluster) when one of its members does; an edge when its model edge does, and an edge
 * merged between groups when both ends do.
 */
export function matchedInView(view: GraphView, outcome: FilterOutcome): Visibility {
  const nodes = new Uint8Array(view.nodes.length);
  view.nodes.forEach((node, i) => {
    if (node.node >= 0) nodes[i] = outcome.nodes[node.node] ?? 0;
  });
  // A group matches through any member.
  view.nodeOf.forEach((at, m) => {
    if (at >= 0 && (view.nodes[at]?.node ?? 0) < 0 && outcome.nodes[m] === 1) nodes[at] = 1;
  });
  const edges = new Uint8Array(view.edges.length);
  view.edges.forEach((edge, i) => {
    const own = edge.edge >= 0 ? outcome.edges[edge.edge] === 1 : true;
    edges[i] = own && nodes[edge.source] === 1 && nodes[edge.target] === 1 ? 1 : 0;
  });
  return { nodes, edges };
}

/** The visibility with what does not match taken out (the mode "hide"). */
export function keepMatched(visibility: Visibility, matched: Visibility): Visibility {
  const nodes = visibility.nodes.slice();
  const edges = visibility.edges.slice();
  for (let i = 0; i < nodes.length; i++) if (matched.nodes[i] === 0) nodes[i] = 0;
  for (let i = 0; i < edges.length; i++) if (matched.edges[i] === 0) edges[i] = 0;
  return { nodes, edges };
}

/** What does not match, for drawing it dimmed (the mode "dim"): 1 where it is faded. */
export function fadedOf(matched: Visibility): Visibility {
  return {
    nodes: matched.nodes.map((v) => 1 - v),
    edges: matched.edges.map((v) => 1 - v),
  };
}

/** One filterable property of the result, as the "+ Filter" list and a filter's card show it. */
export interface CatalogEntry {
  key: string;
  target: FilterTarget;
  property: string;
  /** The kind most of its values have; the card follows it. */
  kind: ValueKind;
  /** Elements of the target, and of them those with a value of `kind`. */
  inScope: number;
  withValue: number;
  /** Numbers and times: the smallest and largest value. */
  min: number | null;
  max: number | null;
  /** Text: the distinct values. */
  distinct: number;
}

function kindOf(counts: Record<ValueKind, number>): ValueKind | null {
  const best = (["number", "time", "text"] as const).reduce<ValueKind | null>(
    (pick, kind) =>
      counts[kind] > 0 && (pick === null || counts[kind] > counts[pick]) ? kind : pick,
    null,
  );
  return best;
}

/** The value kind and range of one property of one target. */
function entry(
  model: GraphModel,
  target: FilterTarget,
  property: string,
  indexes: readonly number[],
): CatalogEntry | null {
  const counts: Record<ValueKind, number> = { number: 0, text: 0, time: 0 };
  const all = indexes.map((i) => valuesOf(model, target, i, property));
  for (const values of all) {
    const kinds = new Set(values.map((v) => v.kind));
    for (const kind of kinds) counts[kind]++;
  }
  const kind = kindOf(counts);
  if (kind === null) return null;
  let min: number | null = null;
  let max: number | null = null;
  const distinct = new Set<string>();
  for (const values of all) {
    for (const v of values) {
      if (v.kind !== kind) continue;
      if (v.kind === "text") distinct.add(v.value);
      else {
        min = min === null ? v.value : Math.min(min, v.value);
        max = max === null ? v.value : Math.max(max, v.value);
      }
    }
  }
  return {
    key: filterKey({ target, property }),
    target,
    property,
    kind,
    inScope: indexes.length,
    withValue: counts[kind],
    min,
    max,
    distinct: distinct.size,
  };
}

/** Keys of the properties of some nodes or edges, in order of first appearance. */
function keysOf(items: readonly { properties: Record<string, unknown> }[]): string[] {
  const keys = new Set<string>();
  for (const item of items) for (const key of Object.keys(item.properties)) keys.add(key);
  // A key the server would refuse in a filter (too long, control characters) is not offered.
  return [...keys].filter(keepableText);
}

/**
 * Every property the filter bar offers on this result: per node label its properties, per edge
 * type its own, then the label, degree and type of all nodes and edges. Lists and maps, which no
 * card reads, are left out.
 */
export function filterCatalog(model: GraphModel): CatalogEntry[] {
  const out: CatalogEntry[] = [];
  // Labels and types the server would refuse in a filter's target are not offered either.
  for (const label of model.labels.filter(keepableText)) {
    const indexes = model.nodes.flatMap((node, i) => (node.labels.includes(label) ? [i] : []));
    const target: FilterTarget = { kind: "node", label };
    const items = indexes.map((i) => model.nodes[i] as GraphModel["nodes"][number]);
    for (const key of keysOf(items)) {
      const found = entry(model, target, key, indexes);
      if (found !== null) out.push(found);
    }
  }
  for (const type of model.edgeTypes.filter(keepableText)) {
    const indexes = model.edges.flatMap((edge, i) => (edge.type === type ? [i] : []));
    const target: FilterTarget = { kind: "edge", type };
    const items = indexes.map((i) => model.edges[i] as GraphModel["edges"][number]);
    for (const key of keysOf(items)) {
      const found = entry(model, target, key, indexes);
      if (found !== null) out.push(found);
    }
  }
  const allNodes = model.nodes.map((_, i) => i);
  const allEdges = model.edges.map((_, i) => i);
  for (const [target, property, indexes] of [
    [{ kind: "node" }, LABEL_PROPERTY, allNodes],
    [{ kind: "node" }, DEGREE_PROPERTY, allNodes],
    [{ kind: "edge" }, TYPE_PROPERTY, allEdges],
  ] as const) {
    const found = entry(model, target, property, indexes);
    if (found !== null) out.push(found);
  }
  return out;
}

/** One bar of a histogram: from `from` up to `to` (the last bar includes its end). */
export interface Bin {
  from: number;
  to: number;
  count: number;
}

/** Bars of a histogram: up to this many, fewer for few values. */
export const MAX_BINS = 24;

/** The numbers or times of a target's property, as the card counts them. */
export function filterValues(
  model: GraphModel,
  filter: Pick<GraphFilter, "target" | "property">,
  kind: ValueKind,
) {
  const indexes =
    filter.target.kind === "node"
      ? model.nodes.flatMap((_, i) => (nodeInScope(model, filter.target, i) ? [i] : []))
      : model.edges.flatMap((_, i) => (edgeInScope(model, filter.target, i) ? [i] : []));
  return indexes
    .flatMap((i) => valuesOf(model, filter.target, i, filter.property))
    .filter((v) => v.kind === kind);
}

/** A histogram of numbers: equal steps between the smallest and the largest. */
export function histogram(values: readonly number[], bins = MAX_BINS): Bin[] {
  if (values.length === 0) return [];
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (min === max) return [{ from: min, to: max, count: values.length }];
  const count = Math.max(1, Math.min(bins, Math.ceil(Math.sqrt(values.length)) * 2));
  const step = (max - min) / count;
  const out: Bin[] = Array.from({ length: count }, (_, i) => ({
    from: min + i * step,
    to: i === count - 1 ? max : min + (i + 1) * step,
    count: 0,
  }));
  for (const v of values) {
    const at = Math.min(count - 1, Math.floor((v - min) / step));
    (out[at] as Bin).count++;
  }
  return out;
}

/** One value of a value list, with how many elements carry it. */
export interface ValueCount {
  value: string;
  count: number;
  /** Whether a list may hold it: the server refuses longer texts and control characters. */
  usable: boolean;
}

/** The text values of a target's property, the most frequent first (then by name). */
export function valueCounts(values: readonly ReadValue[]): ValueCount[] {
  const counts = new Map<string, number>();
  for (const v of values) {
    if (v.kind === "text") counts.set(v.value, (counts.get(v.value) ?? 0) + 1);
  }
  return [...counts]
    .map(([value, count]) => ({ value, count, usable: keepableText(value) }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * What a value list shows: the chosen values first, then the most frequent up to `limit`; with a
 * search, the values that contain it (case does not matter), also up to `limit`, and `more` when
 * the search finds more than that. `total` counts all values.
 */
export function shownValues(
  counts: readonly ValueCount[],
  chosen: readonly string[],
  search: string,
  limit: number,
): { shown: ValueCount[]; total: number; more: boolean } {
  const needle = search.trim().toLocaleLowerCase();
  const picked = new Set(chosen);
  const known = new Map(counts.map((c) => [c.value, c]));
  const first = chosen.map((value) => known.get(value) ?? { value, count: 0, usable: true });
  const rest = counts.filter((c) => !picked.has(c.value));
  if (needle !== "") {
    const hits: ValueCount[] = [];
    let more = false;
    for (const c of [...first, ...rest]) {
      if (!c.value.toLocaleLowerCase().includes(needle)) continue;
      if (hits.length >= limit) {
        more = true;
        break;
      }
      hits.push(c);
    }
    return { shown: hits, total: counts.length, more };
  }
  return {
    shown: [...first, ...rest.slice(0, Math.max(0, limit - first.length))],
    total: counts.length,
    more: false,
  };
}
