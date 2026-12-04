import {
  edgeInScope,
  lifetimeOf,
  nodeInScope,
  type ReadValue,
  valuesOf,
} from "../filters/evaluate";
import type { GraphModel } from "../model";
import { addUnits, binStarts, type TimeUnit } from "./calendar";
import type { TimeSource } from "./model";

/**
 * What the time bar counts on the loaded result for its source (board Graph084, frames 2, 5 and
 * 7): per element of the source's label or type its point in time (the earliest, where a property
 * holds several) or its lifetime, and the bars of the histogram over calendar steps. Pure, and
 * nothing here asks a data source.
 */

export interface TimeSeries {
  /** Elements of the source's label or type. */
  inScope: number;
  /** Points in time (Unix ms), one per element that has one. */
  points: number[];
  /** Lifetimes, one per element that has a start or an end; open ends are infinite. */
  lives: { from: number; to: number }[];
  /** Elements whose value is no time (text where a date was expected), and one example. */
  unreadable: number;
  example: string | null;
  /** Lifetimes that end before they begin. */
  unclear: number;
  /** The earliest and latest finite time, null without any. */
  min: number | null;
  max: number | null;
}

function times(values: readonly ReadValue[]): number[] {
  return values.flatMap((v) => (v.kind === "time" ? [v.value] : []));
}

/** The elements of a source's target, as model indexes. */
export function scopeOf(model: GraphModel, source: Pick<TimeSource, "target">): number[] {
  const { target } = source;
  return target.kind === "node"
    ? model.nodes.flatMap((_, i) => (nodeInScope(model, target, i) ? [i] : []))
    : model.edges.flatMap((_, i) => (edgeInScope(model, target, i) ? [i] : []));
}

/** The earliest point in time of an element for a point source; null without one. */
export function pointOf(
  model: GraphModel,
  source: Pick<TimeSource, "target" | "property" | "format">,
  index: number,
): number | null {
  const found = times(valuesOf(model, source.target, index, source.property, source.format));
  return found.length === 0 ? null : Math.min(...found);
}

export function timeSeries(model: GraphModel, source: TimeSource): TimeSeries {
  const scope = scopeOf(model, source);
  const out: TimeSeries = {
    inScope: scope.length,
    points: [],
    lives: [],
    unreadable: 0,
    example: null,
    unclear: 0,
    min: null,
    max: null,
  };
  const see = (at: number) => {
    if (!Number.isFinite(at)) return;
    out.min = out.min === null ? at : Math.min(out.min, at);
    out.max = out.max === null ? at : Math.max(out.max, at);
  };
  const noteUnreadable = (index: number, property: string) => {
    const raw = valuesOf(model, source.target, index, property, source.format);
    const text = raw.find((v) => v.kind !== "time");
    if (text === undefined) return false;
    out.unreadable++;
    out.example ??= String(text.value);
    return true;
  };
  for (const index of scope) {
    if (source.until === undefined) {
      const at = pointOf(model, source, index);
      if (at === null) {
        noteUnreadable(index, source.property);
        continue;
      }
      out.points.push(at);
      see(at);
      continue;
    }
    const life = lifetimeOf(
      model,
      source.target,
      index,
      source.property,
      source.until,
      source.format,
    );
    if (life === null) {
      if (!noteUnreadable(index, source.property)) noteUnreadable(index, source.until);
      continue;
    }
    if (life === "unclear") {
      out.unclear++;
      continue;
    }
    out.lives.push(life);
    see(life.from);
    see(life.to);
  }
  return out;
}

/** One bar of the histogram: the step from `from` up to `to` (exclusive), and its count. */
export interface TimeBin {
  from: number;
  to: number;
  count: number;
}

/**
 * The bars over the calendar steps between `from` and `to`: for points how many fall in each
 * step, for lifetimes how many live at some time in it.
 */
export function timeBins(
  series: Pick<TimeSeries, "points" | "lives">,
  from: number,
  to: number,
  unit: TimeUnit,
  limit = 10_000,
): TimeBin[] {
  const starts = binStarts(from, to, unit, undefined, limit);
  const bins: TimeBin[] = starts.map((start, i) => ({
    from: start,
    to: starts[i + 1] ?? addUnits(start, unit, 1),
    count: 0,
  }));
  if (bins.length === 0) return bins;
  const locate = (at: number) => {
    // The last bar whose start is at or before `at`.
    let low = 0;
    let high = bins.length - 1;
    if (at < (bins[0] as TimeBin).from || at >= (bins[high] as TimeBin).to) return -1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((bins[mid] as TimeBin).from <= at) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  for (const at of series.points) {
    const i = locate(at);
    if (i >= 0) (bins[i] as TimeBin).count++;
  }
  for (const life of series.lives) {
    for (const bin of bins) {
      if (life.from < bin.to && life.to >= bin.from) bin.count++;
    }
  }
  return bins;
}
