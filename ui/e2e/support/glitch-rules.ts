/**
 * The glitch rules: how the boxes of a screen stand to each other where a person sees a glitch
 * that no single-box check finds (owner decision of 2026-12-15, docs/quality/ui/
 * glitch-sweep-2026-12-15.md). One checker for every e2e spec that wants it:
 *
 * - `scroll-in-scroll`: an element scrolls on an axis inside an ancestor that scrolls on the same
 *   axis, both with content to scroll at the time. Two scroll bars for one direction trap the
 *   wheel. Allowed where an element on the way says why (`data-scroll-nested="<reason>"`: a code
 *   editor, a panel with the grid's fixed height).
 * - `ring-partial`: the focus ring of a field does not go round the field a person sees: an icon
 *   or adornment in the field's box lies outside the ring, or the ring sits on an inner element
 *   while an outer bordered box draws a second frame (the Add pane's search of 2026-12-15).
 * - `double-frame`: a button or chip alone in a bordered or filled box only a little larger than
 *   itself, with uneven room around it or a frame of its own (the graph canvas' "Most important
 *   nodes" of 2026-12-15).
 * - `overlap`: two visible sibling controls or texts on top of each other.
 * - `text-clipped`: text cut by its own box (`scrollWidth > clientWidth`) without an ellipsis, or
 *   cut at the bottom without a line clamp.
 * - `outside-frame`: something drawn past its dialog, a popup cut by a box that clips, or a popup
 *   or dialog past the viewport.
 * - `pane-too-tall`: a pane, popover or dialog much taller than what it holds, unless it says it
 *   fills on purpose (`data-layout-fill="<reason>"`).
 * - `edge-misaligned`: a box's text and its controls below or above it start a few pixels apart
 *   (a ghost button's label indented against the text over it).
 * - `stray-close`: a "Close" at the foot of a dialog or pane: the X belongs in the title (owner
 *   decision of 2026-12-04: one Close per dialog, the X in the title, footers for real actions).
 * - `controls-wrap`: a small group of buttons broken over lines on a wide screen, or a short
 *   button label broken over lines.
 *
 * As in layout-rules.ts and frame-rules.ts the page is measured in the page (`measureGlitches`,
 * `measureFieldRings`: sent as text, so everything they need is inside them) and judged here
 * (`judgeGlitch`), so unit tests can feed the judges with boxes (glitch-rules.test.ts). The
 * thresholds are fixed; a glitch the rules find on main goes on the spec's known list, never into
 * a looser threshold.
 */

import type { Box, Violation } from "./layout-rules";

/**
 * The widths the rules run at: two phones (in a phone context, layout-rules.ts PHONE_VIEWPORTS), a
 * small window, a laptop, 1500 and a large monitor.
 */
export const GLITCH_WIDTHS = [360, 390, 900, 1280, 1500, 2560] as const;
/** The themes, as `prefers-color-scheme` (the default theme follows the system). */
export const GLITCH_THEMES = ["light", "dark"] as const;
export type GlitchTheme = (typeof GLITCH_THEMES)[number];

/** Overflow of less than this is subpixel rounding, not something to scroll. */
export const SCROLL_MIN_PX = 2;
/** A field that runs past its ring by less than this is rounding. */
export const RING_FIELD_TOLERANCE_PX = 1;
/** The widest gap between a control and the box around it that still counts as "a little larger". */
export const CHROME_MAX_GAP_PX = 16;
/** Room around a control that differs by more than this between its sides is uneven. */
export const CHROME_UNEVEN_PX = 3;
/** Two boxes overlapping by more than this in both directions overlap for the eye. */
export const OVERLAP_MIN_PX = 2;
/** Text cut by more than this is visibly cut. */
export const CLIP_MIN_PX = 1;
/** An element past its dialog, clip or the viewport by more than this is outside. */
export const OUTSIDE_MIN_PX = 2;
/** Panes lower than this are not judged for empty room. */
export const PANE_MIN_HEIGHT_PX = 200;
/** A pane whose bottom this share of its height (and at least PANE_EMPTY_MIN_PX) is empty. */
export const PANE_EMPTY_SHARE = 0.4;
export const PANE_EMPTY_MIN_PX = 120;
/** Start edges this far apart look misaligned; further apart they are an indent on purpose. */
export const EDGE_MIN_PX = 2;
export const EDGE_MAX_PX = 24;
/** The groups of buttons that should not break over lines on a wide screen: at most this many. */
export const WRAP_MAX_ITEMS = 4;
/** Below this width buttons may wrap: that is the layout of a phone. */
export const WRAP_MIN_WIDTH = 768;
/** Labels up to this many characters are short enough to stay on one line. */
export const WRAP_SHORT_LABEL = 40;

/** The names of a Close button, in the languages of the UI. */
export const CLOSE_LABELS = ["Close", "Schließen"] as const;

export interface MeasuredScroll {
  kind: "scroll";
  element: string;
  box: Box;
  axis: "x" | "y";
  /** What the element and the ancestor have to scroll, in pixels. */
  inner: number;
  outer: number;
  /** The scrolling ancestor ("the page" for the viewport). */
  around: string;
  /** The reason of a `data-scroll-nested` on the way; null without one. */
  allow: string | null;
  /** For "the page": the element that reaches furthest past the window (what makes it scroll). */
  grownBy?: string | null;
  /**
   * The element sits in a layer over the page (fixed or in the top layer: a popup, a dialog) and
   * keeps its scrolling to itself (`overscroll-behavior` contain or none on the axis): a wheel
   * never moves the page behind it.
   */
  layered?: boolean;
  /**
   * The scrolling ancestor is a scroll container (`overflow: auto` or `scroll`) whether or not it
   * has something to scroll now: how much it holds depends on the data, the nesting does not.
   */
  container?: boolean;
  /**
   * Set when `element` is a scroller whose visually hidden texts are placed against a box outside
   * it (`around`; their containing block is not inside the scroller): one of those texts, with
   * `inner` their number. Once the scroller's content is long, they sit past it and make
   * `around` scroll too, whatever the data.
   */
  escapes?: string;
  /**
   * For "the page": when what makes the page grow is a hidden text that escapes a scroller, that
   * scroller. Its own page scroll is the escape finding already; any other scroller is reported.
   */
  grownFrom?: string | null;
}

export interface MeasuredRingField {
  kind: "ring-field";
  element: string;
  /** The outer edge of the ring. */
  box: Box;
  /** The bordered box that frames the field, when the ring is inside it. */
  field: string | null;
  fieldBox: Box | null;
  /** An icon or adornment beside the ring in the same field. */
  adornment: string | null;
  adornmentBox: Box | null;
}

export interface MeasuredChrome {
  kind: "chrome";
  element: string;
  box: Box;
  /** The framed box around the control. */
  frame: string;
  /** Room between the control and the frame's inner edge, per side. */
  gaps: { left: number; right: number; top: number; bottom: number };
  /** The control draws a frame of its own (a border, a fill, a shadow). */
  framed: boolean;
}

export interface MeasuredOverlap {
  kind: "overlap";
  element: string;
  box: Box;
  other: string;
  otherBox: Box;
}

export interface MeasuredClipped {
  kind: "clipped";
  element: string;
  box: Box;
  axis: "x" | "y";
  /** How much of the text does not show. */
  by: number;
  /** `text-overflow: ellipsis` (x) or a line clamp (y): a cut that is styled. */
  styled: boolean;
}

export interface MeasuredOutside {
  kind: "outside";
  element: string;
  box: Box;
  /** The dialog, clip or "the viewport". */
  frame: string;
  frameBox: Box;
  how: "past its dialog" | "cut by" | "past the viewport";
}

export interface MeasuredPane {
  kind: "pane";
  element: string;
  box: Box;
  /** The lowest edge of what the pane holds. */
  contentBottom: number;
  /** The reason of a `data-layout-fill` on the pane; null without one. */
  fill: string | null;
}

export interface MeasuredEdges {
  kind: "edges";
  element: string;
  box: Box;
  text: string;
  /** Where the text's first line starts. */
  textLeft: number;
  control: string;
  /** Where the control's visible edge starts: its frame, or its label without one. */
  controlLeft: number;
}

export interface MeasuredClose {
  kind: "close";
  element: string;
  box: Box;
  container: string;
  /** The container's title row; null without a heading. */
  heading: Box | null;
  /** Another Close in the title row (the X). */
  titleX: boolean;
}

export interface MeasuredWrap {
  kind: "wrap";
  element: string;
  box: Box;
  /** "group": buttons of a group on several lines; "label": a label on several lines. */
  what: "group" | "label";
  lines: number;
  items: number;
}

export type GlitchMeasured =
  | MeasuredScroll
  | MeasuredRingField
  | MeasuredChrome
  | MeasuredOverlap
  | MeasuredClipped
  | MeasuredOutside
  | MeasuredPane
  | MeasuredEdges
  | MeasuredClose
  | MeasuredWrap;

/** A violation with the box to point at in a picture. */
export interface GlitchViolation extends Violation {
  box: Box;
}

const right = (box: Box) => box.x + box.width;
const bottom = (box: Box) => box.y + box.height;
const px = (value: number) => `${Math.round(value * 10) / 10} px`;

function judgeScroll(one: MeasuredScroll): GlitchViolation[] {
  if (one.escapes !== undefined) {
    return [
      {
        rule: "scroll-in-scroll",
        element: one.element,
        box: one.box,
        detail: `lets ${one.inner === 1 ? "a visually hidden text" : `${one.inner} visually hidden texts`} (${one.escapes}) be placed against ${one.around} outside it: as its content grows, they make ${one.around} scroll too`,
      },
    ];
  }
  if (one.inner < SCROLL_MIN_PX || (one.outer < SCROLL_MIN_PX && one.container !== true)) {
    return [];
  }
  if (one.allow !== null && one.allow.trim() !== "") {
    return [];
  }
  if (one.around === "the page" && one.grownFrom != null && one.grownFrom === one.element) {
    return [];
  }
  if (one.around === "the page" && one.layered === true) {
    return [];
  }
  const why =
    (one.allow === null ? "" : " (data-scroll-nested without a reason)") +
    (one.grownBy ? `; the page grows by ${one.grownBy}` : "");
  return [
    {
      rule: "scroll-in-scroll",
      element: one.element,
      box: one.box,
      detail: `scrolls ${one.axis === "x" ? "sideways" : "down"} (${px(one.inner)}) inside ${one.around}, ${one.outer < SCROLL_MIN_PX ? "a scrolling box (with nothing to scroll now)" : `which scrolls the same way (${px(one.outer)})`}${why}`,
    },
  ];
}

/** The sides on which `outer` runs past `inner` by more than the tolerance. */
function pastSides(inner: Box, outer: Box, tolerance: number): string[] {
  const sides: string[] = [];
  if (inner.x - outer.x > tolerance) sides.push(`left (${px(inner.x - outer.x)})`);
  if (right(outer) - right(inner) > tolerance)
    sides.push(`right (${px(right(outer) - right(inner))})`);
  if (inner.y - outer.y > tolerance) sides.push(`top (${px(inner.y - outer.y)})`);
  if (bottom(outer) - bottom(inner) > tolerance) {
    sides.push(`bottom (${px(bottom(outer) - bottom(inner))})`);
  }
  return sides;
}

function judgeRingField(one: MeasuredRingField): GlitchViolation[] {
  if (one.field !== null && one.fieldBox !== null) {
    const sides = pastSides(one.box, one.fieldBox, RING_FIELD_TOLERANCE_PX);
    if (sides.length > 0) {
      return [
        {
          rule: "ring-partial",
          element: one.element,
          box: one.fieldBox,
          detail: `the focus ring leaves out part of the field ${one.field}: ${sides.join(", ")}`,
        },
      ];
    }
  }
  if (one.adornment !== null && one.adornmentBox !== null) {
    const sides = pastSides(one.box, one.adornmentBox, RING_FIELD_TOLERANCE_PX);
    if (sides.length > 0) {
      return [
        {
          rule: "ring-partial",
          element: one.element,
          box: one.adornmentBox,
          detail: `the focus ring leaves out ${one.adornment} beside it: ${sides.join(", ")}`,
        },
      ];
    }
  }
  return [];
}

function judgeChrome(one: MeasuredChrome): GlitchViolation[] {
  const gaps = [one.gaps.left, one.gaps.right, one.gaps.top, one.gaps.bottom];
  const most = Math.max(...gaps);
  const least = Math.min(...gaps);
  if (least < -RING_FIELD_TOLERANCE_PX || most > CHROME_MAX_GAP_PX || most <= 1) {
    return [];
  }
  const uneven = most - least > CHROME_UNEVEN_PX;
  if (!uneven && !one.framed) {
    return [];
  }
  const room = `room left ${px(one.gaps.left)}, right ${px(one.gaps.right)}, top ${px(one.gaps.top)}, bottom ${px(one.gaps.bottom)}`;
  return [
    {
      rule: "double-frame",
      element: one.element,
      box: one.box,
      detail: `sits alone in the framed box ${one.frame}, only a little larger${one.framed ? ", with a frame of its own" : ""}${uneven ? ", uneven" : ""} (${room})`,
    },
  ];
}

function judgeOverlap(one: MeasuredOverlap): GlitchViolation[] {
  const width = Math.min(right(one.box), right(one.otherBox)) - Math.max(one.box.x, one.otherBox.x);
  const height =
    Math.min(bottom(one.box), bottom(one.otherBox)) - Math.max(one.box.y, one.otherBox.y);
  if (width <= OVERLAP_MIN_PX || height <= OVERLAP_MIN_PX) {
    return [];
  }
  return [
    {
      rule: "overlap",
      element: one.element,
      box: one.box,
      detail: `lies over ${one.other} (${px(width)} by ${px(height)})`,
    },
  ];
}

function judgeClipped(one: MeasuredClipped): GlitchViolation[] {
  if (one.styled || one.by <= CLIP_MIN_PX) {
    return [];
  }
  return [
    {
      rule: "text-clipped",
      element: one.element,
      box: one.box,
      detail: `text cut ${one.axis === "x" ? "at the end" : "at the bottom"} by ${px(one.by)} without ${one.axis === "x" ? "an ellipsis" : "a line clamp"}`,
    },
  ];
}

function judgeOutside(one: MeasuredOutside): GlitchViolation[] {
  const sides = pastSides(one.frameBox, one.box, OUTSIDE_MIN_PX);
  if (sides.length === 0) {
    return [];
  }
  return [
    {
      rule: "outside-frame",
      element: one.element,
      box: one.box,
      detail: `${one.how} ${one.frame} on the ${sides.join(", ")}`,
    },
  ];
}

function judgePane(one: MeasuredPane): GlitchViolation[] {
  if (one.fill !== null && one.fill.trim() !== "") {
    return [];
  }
  if (one.box.height < PANE_MIN_HEIGHT_PX) {
    return [];
  }
  const empty = bottom(one.box) - one.contentBottom;
  if (empty < Math.max(PANE_EMPTY_MIN_PX, one.box.height * PANE_EMPTY_SHARE)) {
    return [];
  }
  return [
    {
      rule: "pane-too-tall",
      element: one.element,
      box: one.box,
      detail: `${px(one.box.height)} high, the lowest ${px(empty)} empty (${Math.round((empty / one.box.height) * 100)} %)`,
    },
  ];
}

function judgeEdges(one: MeasuredEdges): GlitchViolation[] {
  const apart = Math.abs(one.textLeft - one.controlLeft);
  if (apart < EDGE_MIN_PX || apart >= EDGE_MAX_PX) {
    return [];
  }
  return [
    {
      rule: "edge-misaligned",
      element: one.element,
      box: one.box,
      detail: `${one.control} starts ${px(apart)} ${one.controlLeft > one.textLeft ? "right" : "left"} of the text ${one.text}`,
    },
  ];
}

function judgeClose(one: MeasuredClose): GlitchViolation[] {
  // The X in the title row is the one Close a dialog has.
  if (one.heading !== null && one.box.y < bottom(one.heading) && bottom(one.box) > one.heading.y) {
    return [];
  }
  return [
    {
      rule: "stray-close",
      element: one.element,
      box: one.box,
      detail: `a Close below the title of ${one.container}${one.titleX ? ", next to the X in the title" : one.heading === null ? " (no title)" : "; the title has no X"}`,
    },
  ];
}

function judgeWrap(one: MeasuredWrap): GlitchViolation[] {
  if (one.lines < 2) {
    return [];
  }
  return [
    {
      rule: "controls-wrap",
      element: one.element,
      box: one.box,
      detail:
        one.what === "group"
          ? `${one.items} buttons on ${one.lines} lines`
          : `a short label on ${one.lines} lines`,
    },
  ];
}

export function judgeGlitch(one: GlitchMeasured): GlitchViolation[] {
  switch (one.kind) {
    case "scroll":
      return judgeScroll(one);
    case "ring-field":
      return judgeRingField(one);
    case "chrome":
      return judgeChrome(one);
    case "overlap":
      return judgeOverlap(one);
    case "clipped":
      return judgeClipped(one);
    case "outside":
      return judgeOutside(one);
    case "pane":
      return judgePane(one);
    case "edges":
      return judgeEdges(one);
    case "close":
      return judgeClose(one);
    case "wrap":
      return judgeWrap(one);
  }
}

/** Each violation once per rule and element: a list of rows repeats the same one. */
export function judgeGlitches(measured: readonly GlitchMeasured[]): GlitchViolation[] {
  const found = new Map<string, GlitchViolation>();
  for (const one of measured) {
    for (const violation of judgeGlitch(one)) {
      const key = `${violation.rule} ${violation.element}`;
      if (!found.has(key)) {
        found.set(key, violation);
      }
    }
  }
  return [...found.values()];
}

/**
 * Runs in the page: everything the rules judge except the focus rings. `width` is the viewport's
 * (`controls-wrap` leaves phones out); `closeLabels` are the names of a Close button.
 */
export function measureGlitches(options: {
  width: number;
  closeLabels: readonly string[];
  /** Parts left out: they show or not by what the shared test account has seen. */
  volatile: string;
  wrapMinWidth: number;
  wrapMaxItems: number;
  wrapShortLabel: number;
}): GlitchMeasured[] {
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
  const boxOf = (rect: DOMRect | { x: number; y: number; width: number; height: number }) => ({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  });
  const num = (value: string) => Number.parseFloat(value) || 0;
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element) => {
    let style = styles.get(element);
    if (style === undefined) {
      style = getComputedStyle(element);
      styles.set(element, style);
    }
    return style;
  };
  const rects = new Map<Element, DOMRect>();
  const rectOf = (element: Element) => {
    let rect = rects.get(element);
    if (rect === undefined) {
      rect = element.getBoundingClientRect();
      rects.set(element, rect);
    }
    return rect;
  };
  const transparent = (color: string) =>
    color === "transparent" ||
    /^rgba\(.*,\s*0\)$/.test(color) ||
    /\/\s*0\)$/.test(color) ||
    color === "";
  const behind = (element: Element): string => {
    for (let up = element.parentElement; up !== null; up = up.parentElement) {
      const color = styleOf(up).backgroundColor;
      if (!transparent(color)) {
        return color;
      }
    }
    return "";
  };
  const bordered = (element: Element) => {
    const style = styleOf(element);
    return (["Left", "Right", "Top", "Bottom"] as const).some(
      (side) =>
        num(style[`border${side}Width`]) > 0 &&
        style[`border${side}Style`] !== "none" &&
        style[`border${side}Style`] !== "hidden" &&
        !transparent(style[`border${side}Color`]),
    );
  };
  /** Draws a frame: a visible border, a fill of its own or a shadow. */
  const framed = (element: Element) => {
    const style = styleOf(element);
    return (
      bordered(element) ||
      (!transparent(style.backgroundColor) && style.backgroundColor !== behind(element)) ||
      (style.boxShadow !== "none" && !/\binset\b/.test(style.boxShadow))
    );
  };
  /** Visually hidden on purpose (a skip link, a table head for screen readers): clipped away. */
  const hiddenCache = new Map<Element, boolean>();
  const clippedAway = (element: Element): boolean => {
    let hidden = hiddenCache.get(element);
    if (hidden === undefined) {
      const style = styleOf(element);
      hidden =
        /^inset\(50%\)$/.test(style.clipPath) ||
        /rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(style.clip) ||
        (element.parentElement !== null && clippedAway(element.parentElement));
      hiddenCache.set(element, hidden);
    }
    return hidden;
  };
  const visible = (element: Element) => {
    const rect = rectOf(element);
    return (
      rect.width > 1 &&
      rect.height > 1 &&
      element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
      !clippedAway(element)
    );
  };
  /** The part of an element that shows: its box cut by every ancestor that clips. */
  const shownPart = (element: Element) => {
    const rect = rectOf(element);
    let x1 = rect.x;
    let y1 = rect.y;
    let x2 = rect.right;
    let y2 = rect.bottom;
    for (
      let up = element.parentElement;
      up !== null && up !== document.body;
      up = up.parentElement
    ) {
      const style = styleOf(up);
      const clip = rectOf(up);
      if (style.overflowX !== "visible") {
        x1 = Math.max(x1, clip.x);
        x2 = Math.min(x2, clip.right);
      }
      if (style.overflowY !== "visible") {
        y1 = Math.max(y1, clip.y);
        y2 = Math.min(y2, clip.bottom);
      }
      if (style.position === "fixed") break;
    }
    return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
  };
  const ownText = (element: Element) =>
    [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
    );
  /** The boxes of an element's text lines. */
  const textRects = (element: Element): DOMRect[] => {
    const rects: DOMRect[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? "").trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      rects.push(
        ...[...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0),
      );
    }
    return rects;
  };
  /** Where what a control shows starts: its text and its icons. */
  const contentLeft = (element: Element): number | null => {
    const lefts = textRects(element).map((rect) => rect.x);
    for (const picture of element.querySelectorAll("svg, img")) {
      if (picture.parentElement?.closest("svg") != null) continue;
      const rect = rectOf(picture);
      if (rect.width > 0 && rect.height > 0) lefts.push(rect.x);
    }
    return lefts.length === 0 ? null : Math.min(...lefts);
  };
  /** Lines a set of boxes stands on: a new line where a top is more than half a line lower. */
  const lineCount = (boxes: readonly { y: number; height: number }[]) => {
    const tops = boxes.map((one) => one.y).sort((a, b) => a - b);
    const step = Math.max(4, Math.min(...boxes.map((one) => one.height)) / 2);
    let lines = tops.length === 0 ? 0 : 1;
    for (let index = 1; index < tops.length; index += 1) {
      if ((tops[index] as number) - (tops[index - 1] as number) > step) lines += 1;
    }
    return lines;
  };
  const CONTROL =
    'button, a[href], [role="button"], [role="tab"], [role="radio"], [role="switch"], summary';
  const POPUP =
    '[role="menu"], [role="listbox"], [role="tooltip"], [popover], [data-layout="popup"], dialog[open], [role="dialog"], [role="alertdialog"]';
  const SKIP = new Set(["script", "style", "template", "noscript", "br", "option", "optgroup"]);
  const elements = [...document.body.querySelectorAll("*")].filter(
    (element) =>
      !SKIP.has(element.tagName.toLowerCase()) &&
      element.parentElement?.closest("svg, canvas") == null &&
      element.closest(options.volatile) === null &&
      visible(element),
  );
  const shown = new Set(elements);
  const found: GlitchMeasured[] = [];

  // scroll-in-scroll
  const scrollAmount = (element: Element, axis: "x" | "y") => {
    const style = styleOf(element);
    const overflow = axis === "x" ? style.overflowX : style.overflowY;
    if (!/^(auto|scroll|overlay)$/.test(overflow)) return 0;
    return axis === "x"
      ? element.scrollWidth - element.clientWidth
      : element.scrollHeight - element.clientHeight;
  };
  const root = document.scrollingElement ?? document.documentElement;
  const rootHidden = (axis: "x" | "y") =>
    [document.documentElement, document.body].some((element) =>
      /^(hidden|clip)$/.test(
        axis === "x" ? styleOf(element).overflowX : styleOf(element).overflowY,
      ),
    );
  const rootAmount = (axis: "x" | "y") =>
    rootHidden(axis)
      ? 0
      : axis === "x"
        ? root.scrollWidth - window.innerWidth
        : root.scrollHeight - window.innerHeight;
  const scrollsOn = (element: Element, axis: "x" | "y") =>
    /^(auto|scroll|overlay)$/.test(
      axis === "x" ? styleOf(element).overflowX : styleOf(element).overflowY,
    );
  const layer = (element: Element) =>
    styleOf(element).position === "fixed" || element.matches("dialog:modal, :popover-open");
  // Visually hidden texts placed against a box outside their nearest scrolling ancestor.
  const escaped = new Map<Element, Element>();
  const escapesOf = new Map<Element, { holder: Element | null; example: Element; count: number }>();
  for (const element of Array.from(document.body.querySelectorAll("*"))) {
    if (styleOf(element).position !== "absolute" || element.closest(options.volatile) !== null)
      continue;
    const style = styleOf(element);
    if (
      !/^inset\(50%\)$/.test(style.clipPath) &&
      !/rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(style.clip)
    )
      continue;
    let scroller: Element | null = null;
    let holder: Element | null = null;
    for (
      let up = element.parentElement;
      up !== null && up !== document.body;
      up = up.parentElement
    ) {
      const upStyle = styleOf(up);
      if (upStyle.position !== "static" || upStyle.transform !== "none" || layer(up)) {
        holder = up;
        break;
      }
      if (scroller === null && (scrollsOn(up, "y") || scrollsOn(up, "x"))) scroller = up;
    }
    if (scroller === null) continue;
    escaped.set(element, scroller);
    const seen = escapesOf.get(scroller);
    if (seen === undefined) {
      escapesOf.set(scroller, { holder, example: element, count: 1 });
    } else {
      seen.count += 1;
    }
  }
  // One finding per scroller that lets them out (one fix: make it their containing block).
  for (const [scroller, { holder, example, count }] of escapesOf) {
    found.push({
      kind: "scroll",
      element: nameOf(scroller),
      box: boxOf(rectOf(scroller)),
      axis: scrollsOn(scroller, "y") ? "y" : "x",
      inner: count,
      outer: 0,
      around: holder === null ? "the page" : nameOf(holder),
      allow: null,
      escapes: nameOf(example),
    });
  }
  // The element that reaches furthest past the window on an axis, outside every clipping box
  // and every fixed layer: what makes the page itself scroll.
  const grownBy = (axis: "x" | "y"): Element | null => {
    let best: Element | null = null;
    let edge = axis === "x" ? window.innerWidth : window.innerHeight;
    for (const element of Array.from(document.body.querySelectorAll("*"))) {
      const rect = element.getBoundingClientRect();
      const reach = axis === "x" ? rect.right + window.scrollX : rect.bottom + window.scrollY;
      if (reach <= edge + 1 || rect.width === 0 || rect.height === 0) continue;
      // A box clips only what it contains as a containing block: an absolute element skips
      // the boxes up to its positioned ancestor (it escapes a scroller that is not positioned).
      let free = true;
      let escaping = styleOf(element).position === "absolute";
      for (
        let up: Element | null = element.parentElement;
        up !== null && up !== document.body;
        up = up.parentElement
      ) {
        const style = styleOf(up);
        if (style.position === "fixed") {
          free = false;
          break;
        }
        if (escaping) {
          if (style.position === "static" && style.transform === "none") continue;
          escaping = false;
        }
        const overflow = axis === "x" ? style.overflowX : style.overflowY;
        if (overflow !== "visible") {
          free = false;
          break;
        }
        escaping = style.position === "absolute";
      }
      if (styleOf(element).position === "fixed") free = false;
      if (free) {
        best = element;
        edge = reach;
      }
    }
    return best;
  };
  const layeredOver = (element: Element, axis: "x" | "y"): boolean => {
    const style = styleOf(element);
    const overscroll = axis === "x" ? style.overscrollBehaviorX : style.overscrollBehaviorY;
    if (!/^(contain|none)$/.test(overscroll)) return false;
    for (
      let up: Element | null = element;
      up !== null && up !== document.body;
      up = up.parentElement
    ) {
      if (styleOf(up).position === "fixed" || up.matches("dialog:modal, :popover-open"))
        return true;
    }
    return false;
  };
  for (const element of elements) {
    if (element.matches("textarea, select")) continue;
    for (const axis of ["x", "y"] as const) {
      const inner = scrollAmount(element, axis);
      if (inner < 2) continue;
      // The nearest scroll container on the way up; a fixed layer or the top layer (a popup, a
      // modal dialog) hands its scrolling to the page instead.
      let around: Element | null = null;
      let outer = 0;
      for (
        let up = element.parentElement;
        up !== null && up !== document.body;
        up = up.parentElement
      ) {
        if (scrollsOn(up, axis)) {
          around = up;
          outer = scrollAmount(up, axis);
          break;
        }
        if (layer(up)) break;
      }
      if (around === null) {
        outer = rootAmount(axis);
        if (outer < 2) continue;
      }
      const cause = around === null ? grownBy(axis) : null;
      // The page grows by a text that escapes its scroller: that scroller is the escape finding,
      // whatever the amount the data gives the page now (the judge drops its page scroll).
      const from = cause === null ? undefined : escaped.get(cause);
      const marked = element.closest("[data-scroll-nested]");
      const allow =
        marked !== null && (around === null || (around !== marked && around.contains(marked)))
          ? (marked.getAttribute("data-scroll-nested") ?? "")
          : null;
      found.push({
        kind: "scroll",
        element: nameOf(element),
        box: boxOf(rectOf(element)),
        axis,
        inner,
        outer,
        around: around === null ? "the page" : nameOf(around),
        allow,
        grownBy: cause === null ? null : nameOf(cause),
        grownFrom: from === undefined ? null : nameOf(from),
        container: around !== null,
        layered: around === null && layeredOver(element, axis),
      });
    }
  }

  // double-frame
  for (const control of elements) {
    if (!control.matches(CONTROL)) continue;
    const rect = rectOf(control);
    if (rect.height > 80) continue;
    let child: Element = control;
    for (let level = 0; level < 3; level += 1) {
      const box = child.parentElement;
      if (box === null || box === document.body) break;
      const kids = [...box.children].filter((kid) => shown.has(kid));
      if (kids.length !== 1 || ownText(box)) break;
      if (box.matches(`${POPUP}, main, nav, header, footer, form, fieldset, li, td, th`)) break;
      if (framed(box)) {
        const outer = rectOf(box);
        const style = styleOf(box);
        const inner = {
          x: outer.x + num(style.borderLeftWidth),
          y: outer.y + num(style.borderTopWidth),
          right: outer.right - num(style.borderRightWidth),
          bottom: outer.bottom - num(style.borderBottomWidth),
        };
        found.push({
          kind: "chrome",
          element: nameOf(control),
          box: boxOf(rect),
          frame: nameOf(box),
          gaps: {
            left: rect.x - inner.x,
            right: inner.right - rect.right,
            top: rect.y - inner.y,
            bottom: inner.bottom - rect.bottom,
          },
          framed: framed(control),
        });
        break;
      }
      child = box;
    }
  }

  // overlap: in-flow sibling controls and texts
  const content = (element: Element) =>
    element.matches(`${CONTROL}, input, select, textarea, img, svg, canvas, video`) ||
    (element.textContent ?? "").trim() !== "";
  const inFlow = (element: Element) => {
    const style = styleOf(element);
    return (
      style.position !== "absolute" &&
      style.position !== "fixed" &&
      style.position !== "sticky" &&
      style.display !== "inline" &&
      style.display !== "contents"
    );
  };
  for (const parent of elements) {
    const kids = [...parent.children]
      .filter((kid) => shown.has(kid) && inFlow(kid) && content(kid))
      .slice(0, 60);
    for (let a = 1; a < kids.length; a += 1) {
      for (let b = 0; b < a; b += 1) {
        const one = rectOf(kids[a] as Element);
        const other = rectOf(kids[b] as Element);
        const width = Math.min(one.right, other.right) - Math.max(one.x, other.x);
        const height = Math.min(one.bottom, other.bottom) - Math.max(one.y, other.y);
        // A framed card behind a sibling it wholly holds is a layer on purpose (a grid area
        // shared by a link card and its text).
        const holds = (outer: DOMRect, inner: DOMRect) =>
          outer.x <= inner.x + 1 &&
          outer.y <= inner.y + 1 &&
          outer.right >= inner.right - 1 &&
          outer.bottom >= inner.bottom - 1;
        const layered =
          (holds(one, other) && framed(kids[a] as Element)) ||
          (holds(other, one) && framed(kids[b] as Element));
        if (width > 2 && height > 2 && !layered) {
          found.push({
            kind: "overlap",
            element: nameOf(kids[a] as Element),
            box: boxOf(one),
            other: own(kids[b] as Element),
            otherBox: boxOf(other),
          });
        }
      }
    }
  }

  // text-clipped
  for (const element of elements) {
    if (!ownText(element)) continue;
    const style = styleOf(element);
    if (/^(hidden|clip)$/.test(style.overflowX) && element.scrollWidth > element.clientWidth) {
      found.push({
        kind: "clipped",
        element: nameOf(element),
        box: boxOf(rectOf(element)),
        axis: "x",
        by: element.scrollWidth - element.clientWidth,
        styled: style.textOverflow === "ellipsis",
      });
    }
    if (/^(hidden|clip)$/.test(style.overflowY) && element.scrollHeight > element.clientHeight) {
      const clamp = (style as unknown as { webkitLineClamp?: string }).webkitLineClamp ?? "none";
      found.push({
        kind: "clipped",
        element: nameOf(element),
        box: boxOf(rectOf(element)),
        axis: "y",
        by: element.scrollHeight - element.clientHeight,
        styled: clamp !== "none" && clamp !== "",
      });
    }
  }

  // outside-frame: past its dialog
  const viewport = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  const dialogs = elements.filter((element) =>
    element.matches('dialog[open], [role="dialog"], [role="alertdialog"]'),
  );
  for (const dialog of dialogs) {
    const frame = rectOf(dialog);
    const dialogStyle = styleOf(dialog);
    const reported = new Set<Element>();
    for (const element of dialog.querySelectorAll("*")) {
      if (!shown.has(element) || styleOf(element).position === "fixed") continue;
      if (element.parentElement !== null && reported.has(element.parentElement)) {
        reported.add(element);
        continue;
      }
      // What shows of it: cut by the boxes that clip between it and the dialog.
      const rect = rectOf(element);
      let x1 = rect.x;
      let y1 = rect.y;
      let x2 = rect.right;
      let y2 = rect.bottom;
      for (let up = element.parentElement; up !== null && up !== dialog; up = up.parentElement) {
        const style = styleOf(up);
        const clip = rectOf(up);
        if (style.overflowX !== "visible") {
          x1 = Math.max(x1, clip.x);
          x2 = Math.min(x2, clip.right);
        }
        if (style.overflowY !== "visible") {
          y1 = Math.max(y1, clip.y);
          y2 = Math.min(y2, clip.bottom);
        }
      }
      if (x2 - x1 <= 1 || y2 - y1 <= 1) continue;
      // Along an axis the dialog scrolls, what is past it is scrolled away, not outside.
      const scrollsX = /^(auto|scroll|overlay)$/.test(dialogStyle.overflowX);
      const scrollsY = /^(auto|scroll|overlay)$/.test(dialogStyle.overflowY);
      const box = {
        x: scrollsX ? Math.max(x1, frame.x) : x1,
        y: scrollsY ? Math.max(y1, frame.y) : y1,
        width:
          (scrollsX ? Math.min(x2, frame.right) : x2) - (scrollsX ? Math.max(x1, frame.x) : x1),
        height:
          (scrollsY ? Math.min(y2, frame.bottom) : y2) - (scrollsY ? Math.max(y1, frame.y) : y1),
      };
      const past =
        frame.x - box.x > 2 ||
        box.x + box.width - frame.right > 2 ||
        frame.y - box.y > 2 ||
        box.y + box.height - frame.bottom > 2;
      if (past) {
        reported.add(element);
        found.push({
          kind: "outside",
          element: nameOf(element),
          box,
          frame: nameOf(dialog),
          frameBox: boxOf(frame),
          how:
            dialogStyle.overflowX === "visible" && dialogStyle.overflowY === "visible"
              ? "past its dialog"
              : "cut by",
        });
      }
    }
  }
  // outside-frame: popups cut by a box that clips, popups and dialogs past the viewport
  const containingBlock = (style: CSSStyleDeclaration) =>
    style.position !== "static" ||
    style.transform !== "none" ||
    style.filter !== "none" ||
    /paint|layout|strict|content/.test(style.contain);
  for (const popup of elements) {
    if (!popup.matches(POPUP)) continue;
    const rect = rectOf(popup);
    found.push({
      kind: "outside",
      element: nameOf(popup),
      // A list that scrolls inside its popup is cut there, not past the viewport.
      box: shownPart(popup),
      frame: "the viewport",
      frameBox: viewport,
      how: "past the viewport",
    });
    // In flow, a list inside a box that scrolls is scrolled, not cut; only a positioned popup
    // can hang out of the box that clips it: the list itself, or the panel it sits in.
    let hung: Element | null = popup;
    for (let level = 0; hung !== null && level < 3; level += 1) {
      if (styleOf(hung).position === "absolute") break;
      hung = hung.parentElement;
    }
    if (hung === null || styleOf(hung).position !== "absolute") continue;
    let escaping = true;
    for (let up = hung.parentElement; up !== null && up !== document.body; up = up.parentElement) {
      const upStyle = styleOf(up);
      if (escaping) {
        if (!containingBlock(upStyle)) continue;
        escaping = false;
      }
      if (upStyle.overflowX !== "visible" || upStyle.overflowY !== "visible") {
        const clip = rectOf(up);
        found.push({
          kind: "outside",
          element: nameOf(popup),
          box: boxOf(rect),
          frame: nameOf(up),
          frameBox: {
            x: upStyle.overflowX === "visible" ? Math.min(clip.x, rect.x) : clip.x,
            y: upStyle.overflowY === "visible" ? Math.min(clip.y, rect.y) : clip.y,
            width:
              upStyle.overflowX === "visible"
                ? Math.max(clip.right, rect.right) - Math.min(clip.x, rect.x)
                : clip.width,
            height:
              upStyle.overflowY === "visible"
                ? Math.max(clip.bottom, rect.bottom) - Math.min(clip.y, rect.y)
                : clip.height,
          },
          how: "cut by",
        });
        break;
      }
      if (upStyle.position === "absolute") escaping = true;
      if (upStyle.position === "fixed") break;
    }
  }

  // pane-too-tall
  const PANE =
    'dialog[open], [role="dialog"], [role="alertdialog"], [role="complementary"], aside, section, [role="region"], [popover], [role="menu"], [role="listbox"]';
  const LEAF = `${CONTROL}, input, select, textarea, img, svg, canvas, video, iframe, hr`;
  for (const pane of elements) {
    if (!pane.matches(PANE) || pane.matches("main, nav") || pane.querySelector("main") !== null) {
      continue;
    }
    const rect = rectOf(pane);
    if (rect.height < 200 || !framed(pane)) continue;
    if (pane.scrollHeight > pane.clientHeight + 1) continue;
    let contentBottom = rect.y + num(styleOf(pane).paddingTop);
    for (const inside of pane.querySelectorAll("*")) {
      if (!shown.has(inside)) continue;
      if (inside.matches(LEAF) || ownText(inside) || framed(inside)) {
        contentBottom = Math.max(contentBottom, Math.min(rectOf(inside).bottom, rect.bottom));
      }
    }
    found.push({
      kind: "pane",
      element: nameOf(pane),
      box: boxOf(rect),
      contentBottom: contentBottom + num(styleOf(pane).paddingBottom),
      fill: pane.getAttribute("data-layout-fill"),
    });
  }

  // edge-misaligned: a box's text against its controls
  const isControlGroup = (element: Element) => {
    if (element.matches(CONTROL)) return true;
    const controls = [...element.querySelectorAll(CONTROL)].filter((one) => shown.has(one));
    if (controls.length === 0) return false;
    // Only controls: no text outside them.
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? "").trim() === "") continue;
      const parent = node.parentElement;
      if (parent === null || parent.closest(CONTROL) === null) return false;
    }
    return true;
  };
  const visibleLeft = (control: Element, stop: Element) => {
    // The edge one sees: the control's frame, or the frame of a group it sits in (a segmented
    // control), else its label and icon. The fill of the current entry (a sidebar's, a pressed
    // toggle's) is a state, and a list lines up its labels, not its fills.
    const current = control.matches(
      '[aria-current]:not([aria-current="false"]), [aria-selected="true"], [aria-pressed="true"], [aria-checked="true"]',
    );
    for (let up: Element | null = control; up !== null && up !== stop; up = up.parentElement) {
      if (up === control ? !current && framed(up) : bordered(up)) return rectOf(up).x;
    }
    return contentLeft(control) ?? rectOf(control).x;
  };
  for (const box of elements) {
    const style = styleOf(box);
    if (style.display === "inline" || style.display === "contents") continue;
    const kids = [...box.children].filter((kid) => shown.has(kid) && inFlow(kid));
    if (kids.length < 2) continue;
    const text = kids.find(
      (kid) =>
        ownText(kid) &&
        kid.querySelector(CONTROL) === null &&
        !kid.matches(`${CONTROL}, label`) &&
        /^(start|left|-webkit-auto)$/.test(styleOf(kid).textAlign),
    );
    const group = kids.find((kid) => kid !== text && isControlGroup(kid));
    if (text === undefined || group === undefined) continue;
    const textBox = rectOf(text);
    const groupBox = rectOf(group);
    const stacked = groupBox.y >= textBox.bottom - 1 || textBox.y >= groupBox.bottom - 1;
    if (!stacked) continue;
    const lines = textRects(text);
    if (lines.length === 0) continue;
    const first = group.matches(CONTROL)
      ? group
      : [...group.querySelectorAll(CONTROL)]
          .filter((one) => shown.has(one))
          .sort((a, b) => rectOf(a).x - rectOf(b).x)[0];
    if (first === undefined) continue;
    found.push({
      kind: "edges",
      element: nameOf(box),
      box: boxOf(rectOf(box)),
      text: own(text),
      textLeft: Math.min(...lines.map((line) => line.x)),
      control: own(first),
      controlLeft: visibleLeft(first, box),
    });
  }

  // stray-close
  const closeNames = new Set(options.closeLabels.map((label) => label.toLowerCase()));
  const CONTAINER =
    'dialog, [role="dialog"], [role="alertdialog"], aside, section, [role="region"], [role="complementary"], [popover]';
  for (const button of elements) {
    if (!button.matches('button, [role="button"]')) continue;
    const name = (button.getAttribute("aria-label") ?? button.textContent ?? "")
      .trim()
      .toLowerCase();
    if (!closeNames.has(name)) continue;
    const container = button.closest(CONTAINER);
    if (container === null) continue;
    const heading = [
      ...container.querySelectorAll('h1, h2, h3, h4, [role="heading"], legend'),
    ].find((one) => shown.has(one));
    const headingBox = heading === undefined ? null : boxOf(rectOf(heading));
    const titleX =
      headingBox !== null &&
      [...container.querySelectorAll('button, [role="button"]')].some((other) => {
        if (other === button || !shown.has(other)) return false;
        const otherName = (other.getAttribute("aria-label") ?? other.textContent ?? "")
          .trim()
          .toLowerCase();
        const box = rectOf(other);
        return (
          closeNames.has(otherName) &&
          box.y < headingBox.y + headingBox.height &&
          box.bottom > headingBox.y
        );
      });
    found.push({
      kind: "close",
      element: nameOf(button),
      box: boxOf(rectOf(button)),
      container: nameOf(container),
      heading: headingBox,
      titleX,
    });
  }

  // controls-wrap
  if (options.width >= options.wrapMinWidth) {
    for (const group of elements) {
      const style = styleOf(group);
      if (!/flex/.test(style.display) || style.flexWrap !== "wrap") continue;
      const kids = [...group.children].filter((kid) => shown.has(kid) && inFlow(kid));
      if (kids.length < 2 || kids.length > options.wrapMaxItems) continue;
      if (!kids.every((kid) => kid.matches(CONTROL))) continue;
      const lines = lineCount(kids.map((kid) => rectOf(kid)));
      found.push({
        kind: "wrap",
        element: nameOf(group),
        box: boxOf(rectOf(group)),
        what: "group",
        lines,
        items: kids.length,
      });
    }
  }
  for (const control of elements) {
    if (!control.matches('button, [role="button"], [role="tab"], [role="radio"]')) continue;
    const label = (control.textContent ?? "").trim();
    if (label === "" || label.length > options.wrapShortLabel) continue;
    // A label broken over lines: one text node on several lines (parts in rows of their own,
    // such as a name over an address, are a layout, not a break).
    let lines = 0;
    const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? "").trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const boxes = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
      lines = Math.max(lines, lineCount(boxes));
    }
    if (lines < 2) continue;
    found.push({
      kind: "wrap",
      element: nameOf(control),
      box: boxOf(rectOf(control)),
      what: "label",
      lines,
      items: 1,
    });
  }
  return found;
}

/** The elements that take focus, for `measureFieldRings`. */
export const FIELD_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/**
 * Runs in the page: focuses each visible focusable element (up to `max`, after a key press, so
 * `:focus-visible` matches as after Tab) and measures its ring against the field around it: the
 * nearest bordered box at most three levels up that is only a little larger than the ring's
 * element, and an icon beside it in the same row. Leaves the focus where it found it.
 */
export function measureFieldRings(options: { focus: string; max: number }): MeasuredRingField[] {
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
  const boxOf = (rect: DOMRect) => ({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  });
  const num = (value: string) => Number.parseFloat(value) || 0;
  const transparent = (color: string) =>
    color === "transparent" ||
    /^rgba\(.*,\s*0\)$/.test(color) ||
    /\/\s*0\)$/.test(color) ||
    color === "";
  /** A field's frame: a visible border on all four sides. */
  const boxed = (element: Element) => {
    const style = getComputedStyle(element);
    return (["Left", "Right", "Top", "Bottom"] as const).every(
      (side) =>
        num(style[`border${side}Width`]) > 0 &&
        style[`border${side}Style`] !== "none" &&
        style[`border${side}Style`] !== "hidden" &&
        !transparent(style[`border${side}Color`]),
    );
  };
  const INTERACTIVE =
    'a[href], button, input, select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])';
  const reach = (element: Element) => {
    const style = getComputedStyle(element);
    const sides = { left: 0, right: 0, top: 0, bottom: 0 };
    const width = num(style.outlineWidth);
    if (style.outlineStyle !== "none" && width > 0) {
      // An inset ring (negative offset) still marks the element's own box.
      const outside = num(style.outlineOffset) + width;
      sides.left = sides.right = sides.top = sides.bottom = outside;
    }
    const shadows = style.boxShadow === "none" ? [] : style.boxShadow.split(/,(?![^(]*\))/);
    let ring = style.outlineStyle !== "none" && width > 0;
    for (const shadow of shadows) {
      const lengths = [...shadow.replace(/\w+\([^)]*\)/g, "").matchAll(/-?[\d.]+px/g)].map(
        (match) => num(match[0]),
      );
      const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
      if (spread <= 0) continue;
      ring = true;
      if (/\binset\b/.test(shadow)) continue;
      sides.left = Math.max(sides.left, spread + blur - x);
      sides.right = Math.max(sides.right, spread + blur + x);
      sides.top = Math.max(sides.top, spread + blur - y);
      sides.bottom = Math.max(sides.bottom, spread + blur + y);
    }
    return ring ? sides : null;
  };
  const shown = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 1 &&
      rect.height > 1 &&
      element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    );
  };
  const measure = (focused: Element): MeasuredRingField | null => {
    if (!focused.matches(":focus-visible")) return null;
    let ringed: Element = focused;
    let sides = reach(focused);
    for (
      let up = focused.parentElement, level = 0;
      sides === null && up !== null && level < 3;
      level += 1
    ) {
      sides = reach(up);
      if (sides !== null) ringed = up;
      up = up.parentElement;
    }
    if (sides === null) return null;
    const border = ringed.getBoundingClientRect();
    if (border.width === 0 || border.height === 0) return null;
    const ring = {
      x: border.x - sides.left,
      y: border.y - sides.top,
      width: border.width + sides.left + sides.right,
      height: border.height + sides.top + sides.bottom,
    };
    const result: MeasuredRingField = {
      kind: "ring-field",
      element: nameOf(focused),
      box: ring,
      field: null,
      fieldBox: null,
      adornment: null,
      adornmentBox: null,
    };
    // The field: a bordered box a little larger than the ring's element, holding no second
    // control of a similar size (a segmented group rings one segment, rightly).
    for (
      let up = ringed.parentElement, level = 0;
      up !== null && up !== document.body && level < 3;
      level += 1
    ) {
      const rect = up.getBoundingClientRect();
      if (rect.height > border.height + 24 || rect.width > border.width + 96) break;
      const others = [
        ...up.querySelectorAll("a[href], button, input, select, textarea, [tabindex]"),
      ]
        .filter((other) => other !== focused && !ringed.contains(other) && !other.contains(ringed))
        .filter((other) => shown(other))
        .some((other) => other.getBoundingClientRect().width >= border.width * 0.4);
      if (others) break;
      if (boxed(up)) {
        result.field = nameOf(up);
        result.fieldBox = boxOf(rect);
        return result;
      }
      up = up.parentElement;
    }
    // An icon in the same row, beside the ring's element.
    for (
      let up = ringed.parentElement, level = 0;
      up !== null && up !== document.body && level < 2;
      level += 1
    ) {
      const rect = up.getBoundingClientRect();
      if (rect.height > border.height + 16 || rect.width > border.width + 64) break;
      const icon = [...up.querySelectorAll('svg, img, [class*="icon"]')].find((one) => {
        if (ringed.contains(one) || !shown(one)) return false;
        if (one.parentElement?.closest("svg") != null) return false;
        // An icon of another control is that control's, not an adornment of this field.
        if (one.closest(INTERACTIVE) !== null) return false;
        const box = one.getBoundingClientRect();
        const apart = Math.max(border.x - box.right, box.x - border.right);
        return apart <= 16 && box.y < border.bottom && box.bottom > border.y;
      });
      if (icon !== undefined) {
        result.adornment = own(icon);
        result.adornmentBox = boxOf(icon.getBoundingClientRect());
        return result;
      }
      up = up.parentElement;
    }
    return null;
  };
  const before = document.activeElement as HTMLElement | null;
  const found: MeasuredRingField[] = [];
  // With a popup open, only its own elements: focus outside would close it.
  const popups = [
    ...document.querySelectorAll(
      'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [popover]:popover-open',
    ),
  ].filter((one) => shown(one));
  const scope = popups.at(-1) ?? document;
  const targets = [...scope.querySelectorAll(options.focus)].filter(
    (element) =>
      element instanceof HTMLElement && shown(element) && element.closest("[inert]") === null,
  );
  for (const target of targets.slice(0, options.max)) {
    (target as HTMLElement).focus({ preventScroll: true });
    if (document.activeElement !== target) continue;
    const one = measure(target);
    if (one !== null) found.push(one);
  }
  (document.activeElement as HTMLElement | null)?.blur();
  before?.focus?.({ preventScroll: true });
  return found;
}
