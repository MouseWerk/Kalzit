/**
 * How far the canvas tools fold into "More" in the panel's one toolbar row (owner decision
 * 2026-11-30): as little as the row allows. `full` shows every tool, `narrow` moves rectangle,
 * lasso, redo and zoom into "More", `tight` the search too.
 */
export type FoldLevel = "full" | "narrow" | "tight";

const ORDER: readonly FoldLevel[] = ["full", "narrow", "tight"];

/** Px a level must spare before the row unfolds into it again, so it does not flicker. */
export const FOLD_SLACK_PX = 8;

export interface RowWidths {
  /** The row's width. 0 while it is not laid out (or in a test without layout). */
  available: number;
  /** Everything in the row but the canvas tools, gaps included. */
  rest: number;
  /** The divider before the tools, with its margins. */
  rule: number;
  /** The tools' own width at each level. */
  full: number;
  narrow: number;
  tight: number;
}

/**
 * The first level that fits, from `full` down. A level less folded than `current` must fit with
 * FOLD_SLACK_PX to spare. `wrap`: even the tight tools do not fit, so the row may wrap as the
 * last resort.
 */
export function foldLevel(
  widths: RowWidths,
  current: FoldLevel,
): { level: FoldLevel; wrap: boolean } {
  if (widths.available <= 0) return { level: "full", wrap: false };
  const room = (level: FoldLevel) =>
    widths.available -
    widths.rest -
    widths.rule -
    widths[level] -
    (ORDER.indexOf(level) < ORDER.indexOf(current) ? FOLD_SLACK_PX : 0);
  for (const level of ORDER) {
    if (level === "tight") break;
    if (room(level) >= 0) return { level, wrap: false };
  }
  return { level: "tight", wrap: room("tight") < 0 };
}
