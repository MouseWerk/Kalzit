import { type RefObject, useLayoutEffect } from "react";

/**
 * What the dashboard's toolbar row drops, in order, when its filters and tools do not fit in one
 * row with their words: first the time range's zone, then the words of Refresh, Share and View
 * (their names stay as labels and tooltips). Level n hides the first n of these.
 */
export const TOOLBAR_FOLDS = [".time-picker__zone-tag", ".dash-toolbar__text"] as const;

export interface FoldMeasure {
  /** The row's inner width. */
  available: number;
  /** The width the row's content takes at the current level, in one row. */
  used: number;
  /** The level the row is at now. */
  current: number;
  /** The width each fold frees; for the hidden ones as measured when they were last shown. */
  widths: readonly number[];
}

/** Laid out widths are fractional; a row this much too wide still reads as one. */
const SLACK_PX = 0.5;

/** The lowest level at which the row fits; the highest when none does (the row then wraps). */
export function foldLevel({ available, used, current, widths }: FoldMeasure): number {
  for (let level = 0; level <= widths.length; level += 1) {
    let needed = used;
    for (let fold = level; fold < current; fold += 1) needed += widths[fold] ?? 0;
    for (let fold = current; fold < level; fold += 1) needed -= widths[fold] ?? 0;
    if (needed <= available + SLACK_PX) {
      return level;
    }
  }
  return widths.length;
}

const widthOf = (element: Element) => element.getBoundingClientRect().width;
const gapOf = (element: Element) => Number.parseFloat(getComputedStyle(element).columnGap) || 0;

/** The width of the visible boxes in a flex row, with the gaps between them. */
function rowWidth(row: Element): number {
  const widths = Array.from(row.children)
    .map(widthOf)
    .filter((width) => width > 0);
  return (
    widths.reduce((sum, width) => sum + width, 0) + gapOf(row) * Math.max(0, widths.length - 1)
  );
}

/** What a fold frees while shown: its boxes and the gap each leaves in its control. */
function shownWidth(toolbar: Element, selector: string): number {
  let sum = 0;
  for (const element of toolbar.querySelectorAll(selector)) {
    const width = widthOf(element);
    if (width === 0) continue;
    const parent = element.parentElement;
    const shared = parent !== null && parent.children.length > 1;
    sum += width + (shared ? gapOf(parent) : 0);
  }
  return sum;
}

/**
 * Keeps the toolbar in one row where it can: on a change of its size or of any control in it, it
 * drops only as much of the words (TOOLBAR_FOLDS) as the row needs, and takes them back when there
 * is room. The level is the row's `data-fold`. On a phone the row has rows of its own and stays as
 * it is.
 */
export function useToolbarFold(toolbarRef: RefObject<HTMLElement | null>): void {
  // Laid out before the first paint, so the row never shows wrapped on load.
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (toolbar === null || typeof ResizeObserver === "undefined") {
      return;
    }
    const start = toolbar.querySelector(":scope > .dash-toolbar__start");
    const tools = toolbar.querySelector(":scope > .dash-toolbar__tools");
    if (tools === null) {
      return;
    }
    const known: number[] = TOOLBAR_FOLDS.map(() => 0);
    let frame = 0;
    const show = (level: number) => {
      if (level === 0) delete toolbar.dataset.fold;
      else toolbar.dataset.fold = String(level);
    };
    const layOut = () => {
      if (getComputedStyle(tools).display === "contents") {
        show(0);
        return;
      }
      const current = Number(toolbar.dataset.fold ?? 0);
      TOOLBAR_FOLDS.forEach((selector, fold) => {
        if (fold >= current) {
          const width = shownWidth(toolbar, selector);
          // Hidden by the narrow layout as well: keep what was measured when it showed.
          if (width > 0) known[fold] = width;
        }
      });
      const startWidth = start === null ? 0 : widthOf(start);
      const style = getComputedStyle(toolbar);
      const level = foldLevel({
        available:
          widthOf(toolbar) -
          (Number.parseFloat(style.paddingInlineStart) || 0) -
          (Number.parseFloat(style.paddingInlineEnd) || 0),
        used: startWidth + (startWidth > 0 ? gapOf(toolbar) : 0) + rowWidth(tools),
        current,
        widths: known,
      });
      show(level);
    };
    // Sizes are reported while the page lays out; a level changed then would change the sizes of
    // the row and its controls in the same frame, which the browser reports as a loop (to every
    // observer of them, the row's height variable too). The row lays out in the next frame.
    const sizes = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        layOut();
      });
    });
    const watch = () => {
      sizes.disconnect();
      sizes.observe(toolbar);
      if (start !== null) sizes.observe(start);
      for (const child of Array.from(tools.children)) sizes.observe(child);
    };
    watch();
    layOut();
    // Controls added or removed (filters that load later, an error under the time range): laid
    // out at once, before the row is drawn again.
    const children = new MutationObserver(() => {
      watch();
      layOut();
    });
    children.observe(tools, { childList: true, subtree: true });
    if (start !== null) children.observe(start, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      children.disconnect();
      delete toolbar.dataset.fold;
    };
  }, [toolbarRef]);
}
