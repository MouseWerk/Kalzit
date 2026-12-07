/**
 * Layout relation rules: how the elements of a kit component stand to each other, which the
 * checks of one box at a time (overflow, overlap with anything) cannot see. The kit components
 * mark themselves with `data-layout` (and their parts with `data-layout-part`); the page is
 * measured once (`measureLayout`, runs in the page) and the rules judge the measurements here, so
 * they are plain functions that unit tests can feed with boxes (layout-rules.test.ts).
 *
 * The marks:
 * - `data-layout="header"`: a title with actions beside it (Page, the admin Section, the settings
 *   section). Parts: `data-layout-part="title"` (the heading block, its first h1/h2 is the title
 *   line) and `data-layout-part="actions"`.
 * - `data-layout="row"`: controls side by side (page and section actions, dialog footers, a list
 *   row's actions).
 * - `data-layout="one-line"`: a control whose label stays on one line inside it (Button).
 * - `data-layout="popup"`: something drawn over the page (Menu, the Select popup, Dialog).
 *
 * How to add a rule: measure what it needs in `measureLayout`, judge it in `judge`, give the
 * rule a name in RULES and a unit test with boxes that break it and boxes that keep it.
 */

export const RULES = [
  "header-actions-wrapped",
  "row-unequal-height",
  "row-overlap",
  "one-line-wraps",
  "text-overflow",
  "popup-outside-viewport",
  "popup-away-from-trigger",
] as const;
export type Rule = (typeof RULES)[number];

/** The widths the rules run at: a phone, a tablet, a laptop and a large monitor. */
export const WIDTHS = [360, 768, 1280, 2560] as const;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The share of the header row that compact actions take at most: with the title's basis of
 * `--size-header-heading` (min(20rem, 60%), tokens.css) they always fit beside it, so finding
 * them under the title is a layout bug, not a narrow screen.
 */
export const COMPACT_ACTIONS_SHARE = 0.4;
/** Boxes that touch within this many CSS pixels count as touching (subpixel layout). */
export const TOLERANCE_PX = 1;
/** The largest gap between a popup and the control that opened it. */
export const POPUP_TRIGGER_GAP_PX = 24;

export interface MeasuredHeader {
  kind: "header";
  element: string;
  /** The row's content box. */
  row: Box;
  /** The row's column gap, in pixels. */
  gap: number;
  /** The first heading line of the title part. */
  heading: Box | null;
  actions: Box | null;
}

export interface MeasuredRow {
  kind: "row";
  element: string;
  items: {
    element: string;
    box: Box /** The kit button's size, null for other items. */;
    button: string | null;
  }[];
}

export interface MeasuredOneLine {
  kind: "one-line";
  element: string;
  /** The content box (inside padding and border). */
  content: Box;
  /** The union of the text's line boxes; null without text. */
  text: Box | null;
  /** Distinct lines the text stands on. */
  lines: number;
  /** Cut with an ellipsis and whole in its title: a cut that is accounted for. */
  cutWithTitle: boolean;
}

export interface MeasuredPopup {
  kind: "popup";
  element: string;
  box: Box;
  viewport: { width: number; height: number };
  trigger: Box | null;
}

export type Measured = MeasuredHeader | MeasuredRow | MeasuredOneLine | MeasuredPopup;

export interface Violation {
  rule: Rule;
  /** The element, as `parent > tag.class`, stable across runs, languages and themes. */
  element: string;
  /** What is wrong, with the measured values. */
  detail: string;
}

const right = (box: Box) => box.x + box.width;
const bottom = (box: Box) => box.y + box.height;
const px = (value: number) => `${Math.round(value)} px`;

/** The overlap of two boxes, as width and height (zero or less: none). */
function overlap(a: Box, b: Box): { width: number; height: number } {
  return {
    width: Math.min(right(a), right(b)) - Math.max(a.x, b.x),
    height: Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y),
  };
}

/** The distance between two boxes (0 when they touch or overlap). */
function distance(a: Box, b: Box): number {
  const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(right(a), right(b)));
  const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(bottom(a), bottom(b)));
  return Math.hypot(dx, dy);
}

export function judgeHeader(header: MeasuredHeader): Violation[] {
  const { heading, actions, row } = header;
  if (heading === null || actions === null || actions.width === 0) {
    return [];
  }
  // Below the title line: the actions start where the heading line ends, or further down.
  const wrapped = actions.y >= bottom(heading) - TOLERANCE_PX;
  const compact = actions.width + header.gap <= row.width * COMPACT_ACTIONS_SHARE;
  if (!wrapped || !compact) {
    return [];
  }
  return [
    {
      rule: "header-actions-wrapped",
      element: header.element,
      detail:
        `actions ${px(actions.width)} wide stand under the title in a ${px(row.width)} row ` +
        `(they fit beside it up to ${px(row.width * COMPACT_ACTIONS_SHARE - header.gap)})`,
    },
  ];
}

export function judgeRow(row: MeasuredRow): Violation[] {
  const found: Violation[] = [];
  const bySize = new Map<string, MeasuredRow["items"]>();
  for (const item of row.items) {
    if (item.button !== null) {
      bySize.set(item.button, [...(bySize.get(item.button) ?? []), item]);
    }
  }
  for (const [size, buttons] of bySize) {
    const heights = buttons.map((button) => button.box.height);
    const spread = Math.max(...heights) - Math.min(...heights);
    if (buttons.length > 1 && spread > TOLERANCE_PX) {
      found.push({
        rule: "row-unequal-height",
        element: row.element,
        detail: `${size} buttons of ${heights.map(px).join(", ")} in one row`,
      });
    }
  }
  for (let i = 0; i < row.items.length; i += 1) {
    for (let j = i + 1; j < row.items.length; j += 1) {
      const a = row.items[i];
      const b = row.items[j];
      if (a === undefined || b === undefined) {
        continue;
      }
      const shared = overlap(a.box, b.box);
      if (shared.width > TOLERANCE_PX && shared.height > TOLERANCE_PX) {
        found.push({
          rule: "row-overlap",
          element: row.element,
          detail: `${a.element} and ${b.element} overlap by ${px(shared.width)} x ${px(shared.height)}`,
        });
      }
    }
  }
  return found;
}

export function judgeOneLine(control: MeasuredOneLine): Violation[] {
  const found: Violation[] = [];
  if (control.lines > 1) {
    found.push({
      rule: "one-line-wraps",
      element: control.element,
      detail: `the label stands on ${control.lines} lines`,
    });
  }
  const { text, content } = control;
  if (text !== null && !control.cutWithTitle) {
    const out = Math.max(content.x - text.x, right(text) - right(content));
    if (out > TOLERANCE_PX) {
      found.push({
        rule: "text-overflow",
        element: control.element,
        detail: `the label runs ${px(out)} past its box`,
      });
    }
  }
  return found;
}

export function judgePopup(popup: MeasuredPopup): Violation[] {
  const found: Violation[] = [];
  const { box, viewport } = popup;
  const out = Math.max(-box.x, -box.y, right(box) - viewport.width, bottom(box) - viewport.height);
  if (out > TOLERANCE_PX) {
    found.push({
      rule: "popup-outside-viewport",
      element: popup.element,
      detail: `${px(out)} outside the ${viewport.width} x ${viewport.height} viewport`,
    });
  }
  if (popup.trigger !== null) {
    const gap = distance(box, popup.trigger);
    if (gap > POPUP_TRIGGER_GAP_PX) {
      found.push({
        rule: "popup-away-from-trigger",
        element: popup.element,
        detail: `${px(gap)} away from the control that opened it`,
      });
    }
  }
  return found;
}

export function judge(measured: readonly Measured[]): Violation[] {
  const found: Violation[] = [];
  for (const one of measured) {
    switch (one.kind) {
      case "header":
        found.push(...judgeHeader(one));
        break;
      case "row":
        found.push(...judgeRow(one));
        break;
      case "one-line":
        found.push(...judgeOneLine(one));
        break;
      case "popup":
        found.push(...judgePopup(one));
        break;
    }
  }
  return found;
}

/**
 * Runs in the page (Playwright sends it as text, so everything it needs is inside): measures
 * every visible element with a `data-layout` mark.
 */
export function measureLayout(): Measured[] {
  const own = (element: Element) => {
    const classes = [...element.classList]
      // State classes change with the state, not with the element.
      .filter((name) => !/^(is|has)-|--(active|open|current|selected|busy)$/.test(name))
      .slice(0, 2)
      .map((name) => `.${name}`)
      .join("");
    return `${element.tagName.toLowerCase()}${classes}`;
  };
  const nameOf = (element: Element) =>
    element.parentElement === null
      ? own(element)
      : `${own(element.parentElement)} > ${own(element)}`;
  const boxOf = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  };
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      element.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })
    );
  };
  const contentBox = (element: Element) => {
    const style = getComputedStyle(element);
    const box = boxOf(element);
    const left = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.borderLeftWidth);
    const top = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.borderTopWidth);
    const width =
      box.width -
      left -
      Number.parseFloat(style.paddingRight) -
      Number.parseFloat(style.borderRightWidth);
    const height =
      box.height -
      top -
      Number.parseFloat(style.paddingBottom) -
      Number.parseFloat(style.borderBottomWidth);
    return { x: box.x + left, y: box.y + top, width, height };
  };

  const measured: Measured[] = [];
  for (const element of document.querySelectorAll("[data-layout]")) {
    if (!visible(element)) {
      continue;
    }
    const kind = element.getAttribute("data-layout");
    const name = nameOf(element);
    if (kind === "header") {
      const title = element.querySelector(':scope > [data-layout-part="title"]');
      const heading = title?.querySelector("h1, h2, h3") ?? title;
      const actions = element.querySelector(':scope > [data-layout-part="actions"]');
      const gap = Number.parseFloat(getComputedStyle(element).columnGap);
      measured.push({
        kind: "header",
        element: name,
        row: contentBox(element),
        gap: Number.isFinite(gap) ? gap : 0,
        heading:
          heading !== null && heading !== undefined && visible(heading) ? boxOf(heading) : null,
        actions: actions !== null && visible(actions) ? boxOf(actions) : null,
      });
    } else if (kind === "row") {
      const items = [...element.children].filter(visible).map((item) => ({
        element: nameOf(item),
        box: boxOf(item),
        button: item.classList.contains("button")
          ? item.classList.contains("button--small")
            ? "small"
            : "medium"
          : null,
      }));
      measured.push({ kind: "row", element: name, items });
    } else if (kind === "one-line") {
      const range = document.createRange();
      range.selectNodeContents(element);
      // The text's own line boxes, without the icons beside it.
      const tops = new Set<number>();
      let lineHeight = Number.POSITIVE_INFINITY;
      let text: { x: number; y: number; width: number; height: number } | null = null;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if ((node.textContent ?? "").trim() === "") {
          continue;
        }
        const parent = node.parentElement;
        if (parent !== null && !visible(parent)) {
          continue;
        }
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) {
          if (line.width === 0) {
            continue;
          }
          tops.add(Math.round(line.top));
          lineHeight = Math.min(lineHeight, line.height);
          text =
            text === null
              ? { x: line.x, y: line.y, width: line.width, height: line.height }
              : {
                  x: Math.min(text.x, line.x),
                  y: Math.min(text.y, line.y),
                  width: Math.max(text.x + text.width, line.right) - Math.min(text.x, line.x),
                  height: Math.max(text.y + text.height, line.bottom) - Math.min(text.y, line.y),
                };
        }
      }
      // Lines whose tops lie within half a line of each other are one line (a smaller font
      // beside a bigger one).
      const sorted = [...tops].sort((a, b) => a - b);
      const lines = sorted.filter(
        (top, i) => i === 0 || top - (sorted[i - 1] ?? top) > lineHeight / 2,
      ).length;
      const cut = [element, ...element.querySelectorAll("*")].some(
        (part) => getComputedStyle(part).textOverflow === "ellipsis",
      );
      const titled =
        (element.getAttribute("title") ?? "") !== "" || element.querySelector("[title]") !== null;
      measured.push({
        kind: "one-line",
        element: name,
        content: contentBox(element),
        text,
        lines,
        cutWithTitle: cut && titled,
      });
    } else if (kind === "popup") {
      // The control that opened it points at it, or at an element inside it.
      const trigger = [...document.querySelectorAll('[aria-expanded="true"][aria-controls]')].find(
        (control) => {
          const target = document.getElementById(control.getAttribute("aria-controls") ?? "");
          return target !== null && element.contains(target) && !element.contains(control);
        },
      );
      measured.push({
        kind: "popup",
        element: name,
        box: boxOf(element),
        viewport: { width: document.documentElement.clientWidth, height: window.innerHeight },
        trigger: trigger !== undefined && visible(trigger) ? boxOf(trigger) : null,
      });
    }
  }
  return measured;
}

/** A known violation, checked in (e2e/layout-rules.known.json) until it is fixed. */
export interface Known {
  page: string;
  width: number;
  rule: Rule;
  element: string;
  /** Why it is still there, or the finding id in docs/quality/ui/sentinels.md. */
  reason: string;
}

export interface Seen {
  page: string;
  width: number;
  /** Where it was seen: "light", "dark", "light, menu open". */
  where: string;
  violation: Violation;
}

export const keyOf = (one: { page: string; width: number; rule: string; element: string }) =>
  `${one.page} @${one.width} ${one.rule} ${one.element}`;

/**
 * The ratchet: what a page shows against what is known for it. `unexpected` are new violations
 * (the test fails); `fixed` are known ones no longer seen (the test fails until they leave the
 * list, so the list only shrinks). `widths` are the widths the test looked at: a known entry of
 * another width is not judged here.
 */
export function ratchet(
  page: string,
  widths: readonly number[],
  seen: readonly Seen[],
  known: readonly Known[],
): { unexpected: Seen[]; fixed: Known[] } {
  const mine = known.filter((entry) => entry.page === page && widths.includes(entry.width));
  const knownKeys = new Set(mine.map(keyOf));
  const seenKeys = new Set(
    seen.map((one) => keyOf({ page: one.page, width: one.width, ...one.violation })),
  );
  const unexpected: Seen[] = [];
  const reported = new Set<string>();
  for (const one of seen) {
    const key = keyOf({ page: one.page, width: one.width, ...one.violation });
    if (!knownKeys.has(key) && !reported.has(key)) {
      reported.add(key);
      unexpected.push(one);
    }
  }
  return { unexpected, fixed: mine.filter((entry) => !seenKeys.has(keyOf(entry))) };
}

/** The lines a failed ratchet reports, with what to do about each. */
export function ratchetMessage(result: { unexpected: Seen[]; fixed: Known[] }): string {
  const lines: string[] = [];
  for (const one of result.unexpected) {
    lines.push(
      `new: ${keyOf({ page: one.page, width: one.width, ...one.violation })} (${one.where}): ${one.violation.detail}`,
    );
  }
  for (const entry of result.fixed) {
    lines.push(`fixed, remove it from e2e/layout-rules.known.json: ${keyOf(entry)}`);
  }
  return lines.join("\n");
}
