import { getTimeZone, weekStartDay } from "../../../lib/timeSettings";
import { fromWall, normalizeWall, type Wall, wallOf, weekdayOf } from "../../../lib/zonedTime";

/**
 * Calendar steps of the time bar (board Graph084, frame 2): days, weeks, months, quarters and
 * years on the wall clock of the account's time zone, so a bar "March" holds what happened in
 * March where the person reads it, and the filter chip names the same days as the bar.
 */

export type TimeUnit = "day" | "week" | "month" | "quarter" | "year";

export const TIME_UNITS: readonly TimeUnit[] = ["day", "week", "month", "quarter", "year"];

const DAY_MS = 86_400_000;

/** About how long a step is, for choosing one; the bars themselves follow the calendar. */
export const UNIT_MS: Record<TimeUnit, number> = {
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30.44 * DAY_MS,
  quarter: 91.31 * DAY_MS,
  year: 365.25 * DAY_MS,
};

/** Automatic steps give between so many bars (frame 2). */
export const AUTO_MIN_BINS = 12;
export const AUTO_MAX_BINS = 60;

function midnight(w: Wall): Wall {
  return { ...w, hour: 0, minute: 0, second: 0, millisecond: 0 };
}

/** The start of the step that holds `ms`: its day, week (the account's first day), month, ... */
export function floorTo(ms: number, unit: TimeUnit, zone = getTimeZone()): number {
  const w = midnight(wallOf(ms, zone));
  switch (unit) {
    case "day":
      return fromWall(w, zone);
    case "week": {
      const back = (weekdayOf(w) - weekStartDay() + 7) % 7;
      return fromWall(normalizeWall({ ...w, day: w.day - back }), zone);
    }
    case "month":
      return fromWall({ ...w, day: 1 }, zone);
    case "quarter":
      return fromWall({ ...w, day: 1, month: Math.floor((w.month - 1) / 3) * 3 + 1 }, zone);
    case "year":
      return fromWall({ ...w, day: 1, month: 1 }, zone);
  }
}

/** `n` steps after the step that starts at `start` (a value of `floorTo`). */
export function addUnits(start: number, unit: TimeUnit, n: number, zone = getTimeZone()): number {
  const w = midnight(wallOf(start, zone));
  const next =
    unit === "day"
      ? { ...w, day: w.day + n }
      : unit === "week"
        ? { ...w, day: w.day + 7 * n }
        : unit === "month"
          ? { ...w, month: w.month + n }
          : unit === "quarter"
            ? { ...w, month: w.month + 3 * n }
            : { ...w, year: w.year + n };
  return fromWall(normalizeWall(next), zone);
}

/** The first and the last millisecond of the day that holds `ms`. */
export function dayStart(ms: number, zone = getTimeZone()): number {
  return floorTo(ms, "day", zone);
}

export function dayEnd(ms: number, zone = getTimeZone()): number {
  return addUnits(floorTo(ms, "day", zone), "day", 1, zone) - 1;
}

/** "2026-03-01": the day of `ms` for a date field. */
export function dayInput(ms: number, zone = getTimeZone()): string {
  const w = wallOf(ms, zone);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

/** The day a date field holds, as its first and last millisecond; null for no day. */
export function dayOfInput(
  text: string,
  zone = getTimeZone(),
): { start: number; end: number } | null {
  const found = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(text);
  if (found === null) return null;
  const start = fromWall(
    {
      year: Number(found[1]),
      month: Number(found[2]),
      day: Number(found[3]),
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
    },
    zone,
  );
  return Number.isFinite(start) ? { start, end: dayEnd(start, zone) } : null;
}

/** How many steps of `unit` lie between `from` and `to`, about. */
export function binCount(from: number, to: number, unit: TimeUnit): number {
  return Math.max(1, Math.ceil((to - from) / UNIT_MS[unit]));
}

/**
 * The step for a span: the finest that gives at most 60 bars (so at least 12 where the span is
 * long enough), and never more than `maxBins`.
 */
export function autoUnit(from: number, to: number, maxBins = AUTO_MAX_BINS): TimeUnit {
  const most = Math.min(AUTO_MAX_BINS, maxBins);
  for (const unit of TIME_UNITS) {
    if (binCount(from, to, unit) <= most) return unit;
  }
  return "year";
}

/**
 * The step a choice gives for a span: the chosen one, or a coarser one where the chosen would
 * draw more than `maxBins` bars (an admin's limit, frame 23).
 */
export function unitFor(
  choice: TimeUnit | "auto",
  from: number,
  to: number,
  maxBins: number,
): TimeUnit {
  if (choice === "auto") return autoUnit(from, to, maxBins);
  const at = TIME_UNITS.indexOf(choice);
  for (const unit of TIME_UNITS.slice(at)) {
    if (binCount(from, to, unit) <= maxBins) return unit;
  }
  return "year";
}

/** The starts of the steps from the one that holds `from` to the one that holds `to`. */
export function binStarts(
  from: number,
  to: number,
  unit: TimeUnit,
  zone = getTimeZone(),
  limit = 10_000,
): number[] {
  const out: number[] = [];
  let at = floorTo(from, unit, zone);
  while (at <= to && out.length < limit) {
    out.push(at);
    at = addUnits(at, unit, 1, zone);
  }
  return out;
}
