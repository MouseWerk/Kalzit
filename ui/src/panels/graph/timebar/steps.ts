import { addUnits, floorTo, type TimeUnit } from "./calendar";
import type { Playback, TimeMode } from "./model";

/**
 * Moving the bar's range by whole steps (board Graph084, frames 3 and 4): the keys, the buttons
 * "back" and "forward", and the playback. A range runs from the first millisecond of its first
 * step to the last millisecond of its last, so it covers whole bars.
 */

export interface Range {
  from: number;
  to: number;
}

/** The range snapped to whole steps: from the start of its first to the end of its last. */
export function snap(range: Range, unit: TimeUnit): Range {
  const from = floorTo(range.from, unit);
  const to = addUnits(floorTo(range.to, unit), unit, 1) - 1;
  return { from, to };
}

/** How many steps a snapped range covers. */
export function widthOf(range: Range, unit: TimeUnit): number {
  let n = 1;
  let at = floorTo(range.from, unit);
  while (addUnits(at, unit, 1) - 1 < range.to && n < 100_000) {
    at = addUnits(at, unit, 1);
    n++;
  }
  return n;
}

/** The range `n` steps later (earlier with a negative `n`), both ends. */
export function shift(range: Range, unit: TimeUnit, n: number): Range {
  return {
    from: addUnits(floorTo(range.from, unit), unit, n),
    to: addUnits(floorTo(range.to, unit), unit, n + 1) - 1,
  };
}

/** The range with one end moved by `n` steps; the ends never cross. */
export function moveEnd(range: Range, unit: TimeUnit, end: "from" | "to", n: number): Range {
  if (end === "from") {
    const from = addUnits(floorTo(range.from, unit), unit, n);
    return { from: Math.min(from, floorTo(range.to, unit)), to: range.to };
  }
  const to = addUnits(floorTo(range.to, unit), unit, n + 1) - 1;
  const least = addUnits(floorTo(range.from, unit), unit, 1) - 1;
  return { from: range.from, to: Math.max(to, least) };
}

/** The first range of a playback over `domain`: as wide as `range`, at the domain's start. */
export function firstOf(
  range: Range,
  unit: TimeUnit,
  domain: Range,
  kind: Playback["kind"],
): Range {
  const start = floorTo(domain.from, unit);
  const width = kind === "grow" ? 1 : widthOf(range, unit);
  return { from: start, to: addUnits(start, unit, width) - 1 };
}

/**
 * The next state of a playback, or null at the end where it stops. A moving window keeps its
 * width, a growing one its start; a single date moves its day. After the end it starts again
 * from the first state with "loop".
 */
export function playStep(
  range: Range,
  unit: TimeUnit,
  domain: Range,
  play: Playback,
  mode: TimeMode,
): Range | null {
  const lastStart = floorTo(domain.to, unit);
  if (mode === "date") {
    // A single date is its `to`: the end of the step it falls in moves on by one step.
    if (floorTo(range.to, unit) >= lastStart) {
      if (play.end === "stop") return null;
      const first = addUnits(floorTo(domain.from, unit), unit, 1) - 1;
      return { from: first, to: first };
    }
    const next = addUnits(floorTo(range.to, unit), unit, 2) - 1;
    return { from: next, to: next };
  }
  if (floorTo(range.to, unit) >= lastStart) {
    return play.end === "stop" ? null : firstOf(range, unit, domain, play.kind);
  }
  return play.kind === "grow" ? moveEnd(range, unit, "to", 1) : shift(range, unit, 1);
}

/** How long a step of the playback lasts at a speed: 1x is a second, never below `fastest`. */
export function stepMs(speed: number, fastest: number): number {
  return Math.max(1000 / speed, fastest);
}

/** How many states a playback goes through from `range` to the end of the domain. */
export function playLength(range: Range, unit: TimeUnit, domain: Range, play: Playback): number {
  const first = firstOf(range, unit, domain, play.kind);
  return Math.max(1, widthOf({ from: first.to, to: domain.to }, unit));
}

/**
 * Where a playback stands (frame 4, "läuft · Schritt 3 von 12"): the state `range` is, counted
 * from the first, and how many there are. A window keeps its width, so its states are counted by
 * its end; a single date by its day.
 */
export function playPosition(
  range: Range,
  unit: TimeUnit,
  domain: Range,
  play: Playback,
  mode: TimeMode,
): { step: number; of: number } {
  const firstEnd =
    mode === "date"
      ? addUnits(floorTo(domain.from, unit), unit, 1) - 1
      : firstOf(range, unit, domain, play.kind).to;
  const of =
    mode === "date"
      ? Math.max(1, widthOf({ from: firstEnd, to: domain.to }, unit))
      : playLength(range, unit, domain, play);
  const step = range.to < firstEnd ? 1 : widthOf({ from: firstEnd, to: range.to }, unit);
  return { step: Math.min(of, Math.max(1, step)), of };
}
