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
 * - `data-layout="sheet"`: a side sheet beside or over the page's content (the dashboard
 *   inspector, docked as a column beside the panels in edit mode). Docked, it overlaps nothing
 *   and the rule has nothing to judge; wherever it does overlap the content (a sticky bar
 *   reaching under it), every sticky part it overlaps lies under it.
 * - `data-layout="panel"`: a dashboard panel. It lies whole inside the window and inside every
 *   box that clips it, sideways: nothing of it is cut off at the left or right.
 * - `data-layout="pane"`: a pane inside a panel below the panel's own toolbar (the graph's style
 *   and details sheets). The toolbar is the nearest `data-layout-part="toolbar"` around it; the
 *   pane's top edge is neither under that toolbar nor clipped by a box around it.
 *
 * How to add a rule: measure what it needs in `measureLayout`, judge it in `judge`, give the
 * rule a name in RULES and a unit test with boxes that break it and boxes that keep it.
 *
 * The phone rules (audit of 18 Dec 2026, docs/quality/ui/mobile-2026-12/findings.md, "Gate") need
 * no marks: `measurePhone` looks at the whole page in a phone context (`isMobile`, `hasTouch`, so
 * the `pointer: coarse` styles apply) and `judge` judges them as the others:
 * - `page-overflow-x`: the document or the main area scrolls sideways, or an element reaches past
 *   the window's side with no box around it that clips it.
 * - `tabs-cut`: a row of tabs or a segmented control whose content is wider than its box, or with
 *   an item cut by its edge or the window's.
 * - `tap-target`: a visible control under 44 x 44 px (a check box or radio counts with its label).
 *   Links in running text and controls inside a data grid are left out.
 * - `field-zoom`: a text field, select or editor with text under 16 px (iOS zooms in on focus).
 * - `table-sideways`: a table wider than the box it stands in (or the window), unless it is a data
 *   grid (`[data-grid]`, `role="grid"`), which keeps its columns and scrolls.
 * - `popup-outside-viewport` also judges sheets drawn over the page, and lists (`role="listbox"`,
 *   `role="menu"`) laid over the page without a mark, such as search results.
 */

export const RULES = [
  "header-actions-wrapped",
  "row-unequal-height",
  "row-overlap",
  "one-line-wraps",
  "text-overflow",
  "popup-outside-viewport",
  "popup-away-from-trigger",
  "sheet-under-sticky",
  "panel-cut-off",
  "pane-top-hidden",
  // The phone rules, judged here, measured by `measurePhone`; glitch-rules.spec.ts runs them on a
  // phone, with a list of their own (phone-rules.known.json).
  "page-overflow-x",
  "tabs-cut",
  "tap-target",
  "tap-target-tiny",
  "field-zoom",
  "table-sideways",
  // Judged in frame-rules.ts, by focus-rings.spec.ts and frames.spec.ts with lists of their own.
  "ring-clipped",
  "box-outside-frame",
  // Judged in glitch-rules.ts, by glitch-rules.spec.ts with a list of its own.
  "scroll-in-scroll",
  "ring-partial",
  "double-frame",
  "overlap",
  "text-clipped",
  "outside-frame",
  "pane-too-tall",
  "edge-misaligned",
  "stray-close",
  "controls-wrap",
] as const;
export type Rule = (typeof RULES)[number];

/** The phone rules, measured by `measurePhone`, with their list keyed by element. */
export const PHONE_RULES: readonly Rule[] = [
  "page-overflow-x",
  "tabs-cut",
  "tap-target",
  "tap-target-tiny",
  "field-zoom",
  "table-sideways",
];
/**
 * Phone rules whose entries stay keyed by page and width as in `ratchet`, not by element: what
 * widens a page is a page's own matter, and one entry must not let every other page overflow.
 */
export const PAGE_KEYED_RULES: readonly Rule[] = ["page-overflow-x"];
/**
 * Rules that may have no known entry: any finding fails at once. `page-overflow-x`: no page may
 * scroll sideways on a phone (the audit of 18 Dec 2026 found none; the alert history's time axis,
 * M-29, was the one the first phone run found, fixed in the same change).
 */
export const BLOCKING_RULES: readonly Rule[] = ["page-overflow-x"];

/**
 * The widths the rules run at: two phones, a tablet, a small window (where settings rows wrap), a
 * laptop, 1500 (a laptop at 125 %, the owner's own width) and a large monitor. The phones run in a
 * phone context (PHONE_CONTEXT) at their own heights (PHONE_VIEWPORTS), the rest on a desktop.
 */
export const WIDTHS = [360, 390, 768, 900, 1280, 1500, 2560] as const;

/** Two phones: a small Android phone and an iPhone (audit of 18 Dec 2026). */
export const PHONE_VIEWPORTS = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
] as const;
export const PHONE_WIDTHS: readonly number[] = PHONE_VIEWPORTS.map((one) => one.width);
/**
 * A phone's browser context: touch and a mobile viewport, so `pointer: coarse` and
 * `hover: none` match as on a real phone. Set per test (`test.use`), since a context keeps it.
 */
export const PHONE_CONTEXT = { isMobile: true, hasTouch: true } as const;
/** The height of a phone width's viewport. */
export function phoneHeight(width: number): number {
  const phone = PHONE_VIEWPORTS.find((one) => one.width === width);
  if (phone === undefined) {
    throw new Error(`${width} px is not a phone width (PHONE_VIEWPORTS)`);
  }
  return phone.height;
}

/** The smallest tap target on touch, both ways (boards Redesign089 frame 9, Start089 frame 13). */
export const TAP_TARGET_PX = 44;
/**
 * Below this a target is hard to hit at all (WCAG 2.5.8's minimum): `tap-target-tiny`, a rule of
 * its own, so a 32 px control that shrinks to 20 px is a new finding, not the same entry.
 */
export const TAP_TARGET_TINY_PX = 24;
/** The smallest text in a form field on touch: below it iOS Safari zooms in on focus. */
export const FIELD_TEXT_PX = 16;
/**
 * What marks a data grid, whose table keeps its columns and scrolls sideways on a phone (query
 * results, decision D2): its controls are not judged as tap targets either.
 */
export const DATA_GRID = '[data-grid], [role="grid"], [role="treegrid"]';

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

export interface MeasuredSheet {
  kind: "sheet";
  element: string;
  box: Box;
  /**
   * The sticky elements outside the sheet that it overlaps, and whether the sheet is what is on
   * top at the middle of the overlap (the browser's own hit test, which follows the stacking).
   */
  stickies: { element: string; box: Box; sheetOnTop: boolean }[];
  /** Drawn over the page (fixed, absolute or in the top layer), not docked in its flow. */
  overlay: boolean;
  viewport: { width: number; height: number };
}

export interface MeasuredPanel {
  kind: "panel";
  element: string;
  box: Box;
  /** What of the page is visible around it: the window, cut by every box that clips it. */
  visible: Box;
}

export interface MeasuredPane {
  kind: "pane";
  element: string;
  box: Box;
  /** The toolbar above it, the nearest one around it; null without one. */
  toolbar: Box | null;
  /** What of the page is visible around it: the window, cut by every box that clips it. */
  visible: Box;
}

/** The page or an element in it that reaches past the window's side (phone rule). */
export interface MeasuredOverflow {
  kind: "overflow";
  /** `html` for the document, the main area's name, or the element's. */
  element: string;
  /** How far: the document's or main area's sideways scroll, or how far past the window. */
  overflow: number;
  what: "document" | "main" | "element";
  /**
   * For the document: the element whose right edge sets its scroll width (a hidden text that
   * escapes a scroller counts too), when there is one.
   */
  cause?: string;
}

/** A row of tabs or a segmented control (phone rule). */
export interface MeasuredTabs {
  kind: "tabs";
  element: string;
  /** The row's content width and its box (scrollWidth, clientWidth). */
  contentWidth: number;
  boxWidth: number;
  /** The items cut by the row's edge or the window's, by their label. */
  cut: string[];
}

/** A control on a touch screen; one per element name, the smallest (phone rule). */
export interface MeasuredTarget {
  kind: "target";
  element: string;
  width: number;
  height: number;
  label: string;
}

/** A form field's text (phone rule); one per element name, the smallest. */
export interface MeasuredField {
  kind: "field";
  element: string;
  fontSize: number;
}

/** A table and the box it stands in (phone rule). */
export interface MeasuredTable {
  kind: "table";
  element: string;
  width: number;
  /** The width of the box that clips or scrolls it, or of the window. */
  frame: number;
}

export type Measured =
  | MeasuredHeader
  | MeasuredRow
  | MeasuredOneLine
  | MeasuredPopup
  | MeasuredSheet
  | MeasuredPanel
  | MeasuredPane
  | MeasuredOverflow
  | MeasuredTabs
  | MeasuredTarget
  | MeasuredField
  | MeasuredTable;
export type MeasuredKind = Measured["kind"];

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

/** A popup or sheet past the viewport's edge, or taller or wider than the viewport. */
function outsideViewport(
  element: string,
  box: Box,
  viewport: { width: number; height: number },
): Violation[] {
  const out = Math.max(-box.x, -box.y, right(box) - viewport.width, bottom(box) - viewport.height);
  if (out <= TOLERANCE_PX) {
    return [];
  }
  const size = `the ${viewport.width} x ${viewport.height} viewport`;
  const taller = box.height - viewport.height > TOLERANCE_PX;
  return [
    {
      rule: "popup-outside-viewport",
      element,
      detail: taller
        ? `${px(box.height)} tall, taller than ${size}: ${px(out)} outside it`
        : `${px(out)} outside ${size}`,
    },
  ];
}

export function judgePopup(popup: MeasuredPopup): Violation[] {
  const found: Violation[] = outsideViewport(popup.element, popup.box, popup.viewport);
  const { box } = popup;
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

export function judgeSheet(sheet: MeasuredSheet): Violation[] {
  // Over the page, a sheet is a popup: what lies past the viewport cannot be scrolled to. Docked
  // in the page's flow, it scrolls with the page.
  const found: Violation[] = sheet.overlay
    ? outsideViewport(sheet.element, sheet.box, sheet.viewport)
    : [];
  for (const sticky of sheet.stickies) {
    const shared = overlap(sheet.box, sticky.box);
    if (shared.width > TOLERANCE_PX && shared.height > TOLERANCE_PX && !sticky.sheetOnTop) {
      found.push({
        rule: "sheet-under-sticky",
        element: sheet.element,
        detail: `${sticky.element} is drawn over the sheet (${px(shared.width)} x ${px(shared.height)})`,
      });
    }
  }
  return found;
}

export function judgePanel(panel: MeasuredPanel): Violation[] {
  const { box, visible } = panel;
  const left = visible.x - box.x;
  const cutRight = right(box) - right(visible);
  if (left <= TOLERANCE_PX && cutRight <= TOLERANCE_PX) {
    return [];
  }
  const sides = [
    left > TOLERANCE_PX ? `${px(left)} at the left` : "",
    cutRight > TOLERANCE_PX ? `${px(cutRight)} at the right` : "",
  ].filter((side) => side !== "");
  return [{ rule: "panel-cut-off", element: panel.element, detail: `cut off ${sides.join(", ")}` }];
}

export function judgePane(pane: MeasuredPane): Violation[] {
  const { box, toolbar, visible } = pane;
  // Under the toolbar: the toolbar starts above the pane, shares columns with it and reaches
  // below the pane's top.
  const underToolbar =
    toolbar !== null && toolbar.y <= box.y && overlap(box, toolbar).width > TOLERANCE_PX
      ? bottom(toolbar) - box.y
      : 0;
  const clipped = visible.y - box.y;
  const hidden = Math.max(underToolbar, clipped);
  if (hidden <= TOLERANCE_PX) {
    return [];
  }
  return [
    {
      rule: "pane-top-hidden",
      element: pane.element,
      detail:
        underToolbar >= clipped
          ? `its top ${px(underToolbar)} lies under the toolbar`
          : `its top ${px(clipped)} is clipped by a box around it`,
    },
  ];
}

export function judgeOverflow(page: MeasuredOverflow): Violation[] {
  if (page.overflow <= TOLERANCE_PX) {
    return [];
  }
  const detail = {
    document: `the page scrolls ${px(page.overflow)} sideways${page.cause === undefined ? "" : `, as far as ${page.cause} reaches`}`,
    main: `the main area scrolls ${px(page.overflow)} sideways`,
    element: `${px(page.overflow)} past the window's side, no box around it clips it`,
  }[page.what];
  return [{ rule: "page-overflow-x", element: page.element, detail }];
}

export function judgeTabs(tabs: MeasuredTabs): Violation[] {
  const wider = tabs.contentWidth - tabs.boxWidth > TOLERANCE_PX;
  if (!wider && tabs.cut.length === 0) {
    return [];
  }
  const parts = [
    wider ? `${px(tabs.contentWidth)} of tabs in a ${px(tabs.boxWidth)} row` : "",
    tabs.cut.length > 0 ? `cut: ${tabs.cut.join(", ")}` : "",
  ].filter((part) => part !== "");
  return [{ rule: "tabs-cut", element: tabs.element, detail: parts.join("; ") }];
}

export function judgeTarget(target: MeasuredTarget): Violation[] {
  const size = Math.min(target.width, target.height);
  if (size >= TAP_TARGET_PX - TOLERANCE_PX) {
    return [];
  }
  const tiny = size < TAP_TARGET_TINY_PX - TOLERANCE_PX;
  const limit = tiny ? TAP_TARGET_TINY_PX : TAP_TARGET_PX;
  const label = target.label === "" ? "" : ` ("${target.label}")`;
  return [
    {
      rule: tiny ? "tap-target-tiny" : "tap-target",
      element: target.element,
      detail: `${px(target.width)} x ${px(target.height)}${label}, under ${limit} x ${limit} px`,
    },
  ];
}

export function judgeField(field: MeasuredField): Violation[] {
  if (field.fontSize >= FIELD_TEXT_PX) {
    return [];
  }
  return [
    {
      rule: "field-zoom",
      element: field.element,
      detail: `text of ${field.fontSize} px, under ${FIELD_TEXT_PX} px: iOS zooms in on focus`,
    },
  ];
}

export function judgeTable(table: MeasuredTable): Violation[] {
  if (table.width - table.frame <= TOLERANCE_PX) {
    return [];
  }
  return [
    {
      rule: "table-sideways",
      element: table.element,
      detail: `${px(table.width)} wide in a ${px(table.frame)} frame, not marked as a data grid`,
    },
  ];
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
      case "sheet":
        found.push(...judgeSheet(one));
        break;
      case "panel":
        found.push(...judgePanel(one));
        break;
      case "pane":
        found.push(...judgePane(one));
        break;
      case "overflow":
        found.push(...judgeOverflow(one));
        break;
      case "tabs":
        found.push(...judgeTabs(one));
        break;
      case "target":
        found.push(...judgeTarget(one));
        break;
      case "field":
        found.push(...judgeField(one));
        break;
      case "table":
        found.push(...judgeTable(one));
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

  /**
   * What is visible around an element: cut by every box around it that clips what overflows it,
   * up to `last` (included; to the page without one), and sideways by the window when `window`
   * is set. Up and down the window is left out: scrolling the page is the reader's choice. No
   * bound on a side: a billion pixels (finite, so it survives the trip out of the page).
   */
  const far = 1e9;
  const visibleAround = (element: Element, last: Element | null, inWindow: boolean) => {
    let x0 = inWindow ? 0 : -far;
    let y0 = -far;
    let x1 = inWindow ? document.documentElement.clientWidth : far;
    let y1 = far;
    for (
      let around = element.parentElement;
      around !== null && around !== document.documentElement && around !== document.body;
      around = around === last ? null : around.parentElement
    ) {
      const style = getComputedStyle(around);
      const rect = around.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        x0 = Math.max(x0, rect.left + around.clientLeft);
        x1 = Math.min(x1, rect.left + around.clientLeft + around.clientWidth);
      }
      if (style.overflowY !== "visible" && last !== null) {
        y0 = Math.max(y0, rect.top + around.clientTop);
        y1 = Math.min(y1, rect.top + around.clientTop + around.clientHeight);
      }
    }
    return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
  };

  /** The control that opened a popup: it points at it, or at an element inside it. */
  const triggerOf = (element: Element) => {
    const trigger = [...document.querySelectorAll('[aria-expanded="true"][aria-controls]')].find(
      (control) => {
        const target = document.getElementById(control.getAttribute("aria-controls") ?? "");
        return target !== null && element.contains(target) && !element.contains(control);
      },
    );
    return trigger !== undefined && visible(trigger) ? boxOf(trigger) : null;
  };
  const viewport = { width: document.documentElement.clientWidth, height: window.innerHeight };
  /**
   * Drawn over the page: fixed, in the top layer (a modal dialog, an open popover), or absolute
   * itself or in its parent. Docked in the page's flow it is not.
   */
  const overlaid = (element: Element) => {
    for (
      let up: Element | null = element, level = 0;
      up !== null && up !== document.body;
      up = up.parentElement, level += 1
    ) {
      const position: string = getComputedStyle(up).position;
      if (position === "fixed" || up.matches("dialog:modal, :popover-open")) return true;
      if (position === "absolute" && level < 2) return true;
    }
    return false;
  };

  const measured: Measured[] = [];
  // Lists laid over the page without a mark (search results, a hand-made menu): judged as popups
  // against the viewport, as the marked ones.
  for (const element of document.querySelectorAll('[role="listbox"], [role="menu"]')) {
    if (
      element.closest("[data-layout]") !== null ||
      element.querySelector('[data-layout="popup"]') !== null ||
      !visible(element) ||
      !overlaid(element)
    ) {
      continue;
    }
    measured.push({
      kind: "popup",
      element: nameOf(element),
      box: boxOf(element),
      viewport,
      trigger: triggerOf(element),
    });
  }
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
      measured.push({
        kind: "popup",
        element: name,
        box: boxOf(element),
        viewport,
        trigger: triggerOf(element),
      });
    } else if (kind === "sheet") {
      const sheet = boxOf(element);
      const stickies: { element: string; box: Box; sheetOnTop: boolean }[] = [];
      for (const other of document.querySelectorAll("body *")) {
        if (element.contains(other) || other.contains(element) || !visible(other)) {
          continue;
        }
        if (getComputedStyle(other).position !== "sticky") {
          continue;
        }
        const box = boxOf(other);
        const x0 = Math.max(sheet.x, box.x);
        const y0 = Math.max(sheet.y, box.y);
        const x1 = Math.min(sheet.x + sheet.width, box.x + box.width);
        const y1 = Math.min(sheet.y + sheet.height, box.y + box.height);
        if (x1 - x0 <= 1 || y1 - y0 <= 1) {
          continue;
        }
        const top = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
        stickies.push({
          element: nameOf(other),
          box,
          sheetOnTop: top !== null && element.contains(top),
        });
      }
      measured.push({
        kind: "sheet",
        element: name,
        box: sheet,
        stickies,
        overlay: overlaid(element),
        viewport,
      });
    } else if (kind === "panel") {
      measured.push({
        kind: "panel",
        element: name,
        box: boxOf(element),
        visible: visibleAround(element, null, true),
      });
    } else if (kind === "pane") {
      // The nearest toolbar around the pane, within its panel: in the nearest element around it
      // that holds one.
      const panel = element.closest('[data-layout="panel"]');
      let toolbar: Element | null = null;
      for (
        let around = element.parentElement;
        around !== null && toolbar === null;
        around = around === panel ? null : around.parentElement
      ) {
        toolbar =
          [...around.querySelectorAll('[data-layout-part="toolbar"]')].find(
            (bar) => !element.contains(bar) && visible(bar),
          ) ?? null;
      }
      measured.push({
        kind: "pane",
        element: name,
        box: boxOf(element),
        toolbar: toolbar === null ? null : boxOf(toolbar),
        visible: panel === null ? boxOf(element) : visibleAround(element, panel, false),
      });
    }
  }
  return measured;
}

/**
 * Runs in the page (sent as text, so everything it needs is inside): what the phone rules judge,
 * over the whole page. Targets and fields are reported once per element name, the smallest, and
 * only those under the limits given (the judges hold the limits too); a name is the element's own
 * `tag.class` when it has a class, so one kit control is one name on every page, and
 * `parent > tag` without one.
 */
export function measurePhone(options: {
  tapTargetPx: number;
  fieldTextPx: number;
  dataGrid: string;
}): Measured[] {
  const own = (element: Element) => {
    const classes = [...element.classList]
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
  /** A control's name: its own classes say what kit part it is; a bare tag needs its parent. */
  const controlName = (element: Element) =>
    element.classList.length > 0 ? own(element) : nameOf(element);
  const viewportWidth = document.documentElement.clientWidth;
  const shown = (element: Element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    // Hidden from people: off for assistive technology, inert behind a dialog, or visually hidden.
    return element.closest('[aria-hidden="true"], [inert], .visually-hidden, .sr-only') === null;
  };
  /** Off the window's sides altogether: a closed drawer moved out of view. */
  const offSide = (rect: DOMRect) => rect.right <= 0 || rect.left >= viewportWidth;
  const clipsX = (element: Element) => getComputedStyle(element).overflowX !== "visible";
  const label = (element: Element) =>
    (element.getAttribute("aria-label") ?? element.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 30);
  const measured: Measured[] = [];
  const all = [...document.body.querySelectorAll("*")];

  // page-overflow-x: the document, the main area, and the outermost elements past the window's
  // side that no box around them clips.
  const documentWidth = document.documentElement.scrollWidth;
  const documentOverflow = documentWidth - viewportWidth;
  if (documentOverflow > 0) {
    // The deepest element whose right edge is the document's: hidden ones too, a visually hidden
    // text placed past a scroller widens the page as a shown one does.
    // Fixed layers stand at the window's edge, which follows the wider page on a phone: they
    // are no cause.
    const scrollX = window.scrollX;
    const fixed = (element: Element) => {
      for (let up: Element | null = element; up !== null; up = up.parentElement) {
        if (getComputedStyle(up).position === "fixed") return true;
      }
      return false;
    };
    const cause = all.findLast(
      (element) =>
        Math.abs(element.getBoundingClientRect().right + scrollX - documentWidth) <= 1 &&
        !fixed(element),
    );
    measured.push({
      kind: "overflow",
      // Keyed by what widens the page, so a known cause does not hide a new one.
      element: cause === undefined ? "html" : nameOf(cause),
      overflow: documentOverflow,
      what: "document",
      ...(cause === undefined ? {} : { cause: nameOf(cause) }),
    });
  }
  const main = document.querySelector(".shell__main");
  if (main !== null && shown(main) && clipsX(main)) {
    const overflow = main.scrollWidth - main.clientWidth;
    if (overflow > 0) {
      measured.push({ kind: "overflow", element: nameOf(main), overflow, what: "main" });
    }
  }
  const past = (rect: DOMRect) => Math.max(rect.right - viewportWidth, -rect.left);
  for (const element of all) {
    if (!shown(element)) continue;
    const rect = element.getBoundingClientRect();
    if (past(rect) <= 1 || offSide(rect)) continue;
    let clipped = false;
    for (
      let up = element.parentElement;
      up !== null && up !== document.body;
      up = up.parentElement
    ) {
      if (clipsX(up)) {
        clipped = true;
        break;
      }
    }
    if (clipped) continue;
    // Only the outermost: an element inside one that is past the side too is part of it.
    const parent = element.parentElement;
    if (parent !== null && parent !== document.body && past(parent.getBoundingClientRect()) > 1) {
      continue;
    }
    measured.push({
      kind: "overflow",
      element: nameOf(element),
      overflow: past(rect),
      what: "element",
    });
  }

  // tabs-cut: rows of tabs and segmented controls, the outermost.
  const TABS = '[role="tablist"], .tabs, .segmented-control';
  for (const row of document.querySelectorAll(TABS)) {
    if (!shown(row) || row.parentElement?.closest(TABS) != null) continue;
    const rect = row.getBoundingClientRect();
    // What of the row a person sees: its box, cut by the boxes around it that clip and the window.
    let left = Math.max(0, rect.left);
    let right = Math.min(viewportWidth, rect.right);
    for (let up = row.parentElement; up !== null && up !== document.body; up = up.parentElement) {
      if (!clipsX(up)) continue;
      const box = up.getBoundingClientRect();
      left = Math.max(left, box.left + up.clientLeft);
      right = Math.min(right, box.left + up.clientLeft + up.clientWidth);
    }
    if (clipsX(row)) {
      left = Math.max(left, rect.left + row.clientLeft);
      right = Math.min(right, rect.left + row.clientLeft + row.clientWidth);
    }
    const items = row.querySelectorAll(
      '[role="tab"], .tabs__tab, .segmented-control__option, :scope > a, :scope > button',
    );
    const cut = [...items]
      .filter((item) => {
        if (!shown(item)) return false;
        const box = item.getBoundingClientRect();
        return box.left < left - 1 || box.right > right + 1;
      })
      .map(label);
    measured.push({
      kind: "tabs",
      element: nameOf(row),
      contentWidth: row.scrollWidth,
      boxWidth: row.clientWidth,
      cut,
    });
  }

  // tap-target: every visible control, a check box or radio with its label.
  const targets = new Map<string, MeasuredTarget>();
  const CONTROLS =
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="checkbox"], [role="switch"], [role="radio"], [role="link"]';
  for (const element of document.querySelectorAll(CONTROLS)) {
    if (element.closest(options.dataGrid) !== null) continue;
    // The label of a check box counts: the box itself may be drawn small or hidden.
    const labelled =
      element instanceof HTMLInputElement && /^(checkbox|radio)$/.test(element.type)
        ? element.closest("label")
        : null;
    const measuredElement = labelled ?? element;
    if (!shown(measuredElement)) continue;
    // A link in running text: the inline exception of WCAG 2.5.8.
    if (
      element.tagName === "A" &&
      getComputedStyle(element).display === "inline" &&
      element.closest("p, li, dd, td, blockquote, figcaption") !== null
    ) {
      continue;
    }
    // A control inside another one counts as that one (a button in a summary, an option's link).
    if (element.parentElement?.closest(CONTROLS) != null && labelled === null) continue;
    const rect = measuredElement.getBoundingClientRect();
    if (offSide(rect)) continue;
    if (Math.min(rect.width, rect.height) >= options.tapTargetPx - 1) continue;
    const name = controlName(element);
    const before = targets.get(name);
    if (
      before === undefined ||
      Math.min(rect.width, rect.height) < Math.min(before.width, before.height)
    ) {
      targets.set(name, {
        kind: "target",
        element: name,
        width: rect.width,
        height: rect.height,
        label: label(element),
      });
    }
  }
  measured.push(...targets.values());

  // field-zoom: text fields, selects and editors.
  const fields = new Map<string, MeasuredField>();
  const FIELDS =
    'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="hidden"]):not([type="color"]):not([type="file"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="image"]), textarea, select, [contenteditable="true"], [contenteditable=""]';
  for (const element of document.querySelectorAll(FIELDS)) {
    if (!shown(element) || (element as HTMLInputElement).disabled === true) continue;
    if (offSide(element.getBoundingClientRect())) continue;
    const fontSize = Number.parseFloat(getComputedStyle(element).fontSize);
    if (!(fontSize < options.fieldTextPx)) continue;
    const name = controlName(element);
    const before = fields.get(name);
    if (before === undefined || fontSize < before.fontSize) {
      fields.set(name, { kind: "field", element: name, fontSize });
    }
  }
  measured.push(...fields.values());

  // table-sideways: tables wider than the box that clips or scrolls them, or the window.
  for (const table of document.querySelectorAll("table")) {
    if (!shown(table) || table.closest(options.dataGrid) !== null) continue;
    const rect = table.getBoundingClientRect();
    if (offSide(rect)) continue;
    let frame = viewportWidth;
    for (let up = table.parentElement; up !== null && up !== document.body; up = up.parentElement) {
      if (clipsX(up)) {
        frame = Math.min(frame, up.clientWidth);
        break;
      }
    }
    measured.push({ kind: "table", element: nameOf(table), width: rect.width, frame });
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

/**
 * The ratchet of a list keyed by element (phone-rules.known.json): one entry per rule and element
 * for the whole UI, so a control the kit draws on a hundred pages is one entry, and a fix in the
 * kit clears it everywhere at once. `unexpected` are violations whose rule and element are not
 * listed at all, on any page. Each entry names the page and width where it was seen when it was
 * listed (its witness); the test of that page fails when it is no longer seen there, so the list
 * only shrinks as with `ratchet` (a violation still seen on other pages then gets a new witness
 * from their "new:" lines, tools/reseed-known.mjs --by-element).
 */
export function ratchetByElement(
  page: string,
  widths: readonly number[],
  seen: readonly Seen[],
  known: readonly Known[],
): { unexpected: Seen[]; fixed: Known[] } {
  // The page-keyed rules go through the ratchet by page and width.
  const pageKeyed = (rule: string) => (PAGE_KEYED_RULES as readonly string[]).includes(rule);
  const byPage = ratchet(
    page,
    widths,
    seen.filter((one) => pageKeyed(one.violation.rule)),
    known.filter((entry) => pageKeyed(entry.rule)),
  );
  const byElement = ratchetElements(
    page,
    widths,
    seen.filter((one) => !pageKeyed(one.violation.rule)),
    known.filter((entry) => !pageKeyed(entry.rule)),
  );
  return {
    unexpected: [...byPage.unexpected, ...byElement.unexpected],
    fixed: [...byPage.fixed, ...byElement.fixed],
  };
}

function ratchetElements(
  page: string,
  widths: readonly number[],
  seen: readonly Seen[],
  known: readonly Known[],
): { unexpected: Seen[]; fixed: Known[] } {
  const elementKey = (one: { rule: string; element: string }) => `${one.rule} ${one.element}`;
  const listed = new Set(known.map(elementKey));
  const unexpected: Seen[] = [];
  const reported = new Set<string>();
  for (const one of seen) {
    const key = elementKey(one.violation);
    if (!listed.has(key) && !reported.has(key)) {
      reported.add(key);
      unexpected.push(one);
    }
  }
  const seenHere = new Set(
    seen.map((one) => keyOf({ page: one.page, width: one.width, ...one.violation })),
  );
  const fixed = known.filter(
    (entry) => entry.page === page && widths.includes(entry.width) && !seenHere.has(keyOf(entry)),
  );
  return { unexpected, fixed };
}

/** The lines a failed ratchet reports, with what to do about each. */
export function ratchetMessage(
  result: { unexpected: Seen[]; fixed: Known[] },
  list = "e2e/layout-rules.known.json",
): string {
  const lines: string[] = [];
  for (const one of result.unexpected) {
    lines.push(
      `new: ${keyOf({ page: one.page, width: one.width, ...one.violation })} (${one.where}): ${one.violation.detail}`,
    );
  }
  for (const entry of result.fixed) {
    lines.push(`fixed, remove it from ${list}: ${keyOf(entry)}`);
  }
  return lines.join("\n");
}
