import type { Locator } from "@playwright/test";

/**
 * Two layout rules about text that a box cuts, which the checks of one box at a time (overflow to
 * the right, overlap) cannot see:
 *
 * - `text-clipped-by-ancestor`: a line of text that an ancestor with `overflow` other than
 *   `visible` (or `contain: paint`) cuts through: vertically by more than the tolerance, or
 *   sideways without an ellipsis. Text that lies wholly outside a scroll container but can be
 *   scrolled to is fine; so is a line that a scroll container cuts while the rest of it can be
 *   scrolled into view.
 * - `scroll-origin-lost`: a scroll container whose content starts before its start edge with
 *   the scroll position at the start, as centred content does once it is higher than the box:
 *   the part before the edge can never be scrolled to.
 *
 * The page is measured once (`measureClipping`, runs in the page) and the rules judge the
 * measurements here, so they are plain functions that unit tests feed with boxes
 * (clipping.test.ts). The rules follow the format of the layout relation rules
 * (layout-rules.ts, PR #521); once that lands, these two move into its RULES list.
 */

export const CLIPPING_RULES = ["text-clipped-by-ancestor", "scroll-origin-lost"] as const;
export type ClippingRule = (typeof CLIPPING_RULES)[number];

/** Boxes that touch within this many CSS pixels count as touching (subpixel layout). */
export const CLIP_TOLERANCE_PX = 1;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** An ancestor that clips: its padding box and how it treats each axis. */
export interface Clipper {
  element: string;
  /** The padding box, in viewport coordinates. */
  box: Box;
  /** The axis scrolls (`auto` or `scroll`), so content beyond its edge can be reached. */
  scrollsX: boolean;
  scrollsY: boolean;
  /** The current scroll position. */
  scrollLeft: number;
  scrollTop: number;
}

export interface MeasuredText {
  /** The element holding the text, as `parent > tag.class`. */
  element: string;
  /** The first characters of the text, to name it in a report. */
  text: string;
  /** One box per line fragment (Range.getClientRects of the text node). */
  lines: Box[];
  /** The text's element ends a cut line with an ellipsis (`text-overflow: ellipsis`). */
  ellipsis: boolean;
  /** The clipping ancestors, innermost first, up to the measured root. */
  clippers: Clipper[];
}

export interface MeasuredScroller {
  element: string;
  /** The padding box. */
  box: Box;
  scrollsX: boolean;
  scrollsY: boolean;
  scrollLeft: number;
  scrollTop: number;
  /** The union of the in-flow children's border boxes; null without children. */
  content: Box | null;
}

export interface ClippingMeasurement {
  texts: MeasuredText[];
  scrollers: MeasuredScroller[];
}

export interface ClippingViolation {
  rule: ClippingRule;
  element: string;
  detail: string;
}

const right = (box: Box) => box.x + box.width;
const bottom = (box: Box) => box.y + box.height;
const px = (value: number) => `${Math.round(value * 10) / 10} px`;

/**
 * How far a line is cut by one clipper on each side, in px (0 when it is not cut on that side).
 * A line wholly beyond an edge is hidden there, not cut.
 */
function cuts(line: Box, clip: Box): { top: number; bottom: number; left: number; right: number } {
  const across = (start: number, end: number, from: number, to: number) => ({
    before: end > from && start < from ? from - start : 0,
    after: start < to && end > to ? end - to : 0,
  });
  const vertical = across(line.y, bottom(line), clip.y, bottom(clip));
  const horizontal = across(line.x, right(line), clip.x, right(clip));
  return {
    top: vertical.before,
    bottom: vertical.after,
    left: horizontal.before,
    right: horizontal.after,
  };
}

/**
 * Whether a line beyond a scroll container's edge can be scrolled into view: in the scrolling
 * direction it can always (the container's scroll size holds it, which `scroll-origin-lost`
 * checks); before the start edge only by what is scrolled already.
 */
function reachable(line: Box, clipper: Clipper, axis: "x" | "y"): boolean {
  if (axis === "y") {
    return clipper.scrollsY && line.y + clipper.scrollTop >= clipper.box.y - CLIP_TOLERANCE_PX;
  }
  return clipper.scrollsX && line.x + clipper.scrollLeft >= clipper.box.x - CLIP_TOLERANCE_PX;
}

/**
 * The part of a line that a scroll container shows on its scrolling axes: what lies beyond its
 * edge there is reached by scrolling it, so the clippers further out only see the rest. Null
 * when nothing of the line is left.
 */
function shownBy(line: Box, clipper: Clipper): Box | null {
  let { x, y, width, height } = line;
  if (clipper.scrollsY) {
    const top = Math.max(y, clipper.box.y);
    const end = Math.min(y + height, bottom(clipper.box));
    y = top;
    height = end - top;
  }
  if (clipper.scrollsX) {
    const start = Math.max(x, clipper.box.x);
    const end = Math.min(x + width, right(clipper.box));
    x = start;
    width = end - start;
  }
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function judgeText(text: MeasuredText): ClippingViolation[] {
  const found: ClippingViolation[] = [];
  for (const measured of text.lines) {
    if (measured.width < CLIP_TOLERANCE_PX || measured.height < CLIP_TOLERANCE_PX) {
      continue;
    }
    let line: Box | null = measured;
    for (const clipper of text.clippers) {
      if (line === null) break;
      const cut = cuts(line, clipper.box);
      const vertical = Math.max(cut.top, cut.bottom);
      const sideways = Math.max(cut.left, cut.right);
      if (vertical > CLIP_TOLERANCE_PX && !reachable(line, clipper, "y")) {
        const side = cut.top >= cut.bottom ? "top" : "bottom";
        found.push({
          rule: "text-clipped-by-ancestor",
          element: text.element,
          detail: `"${text.text}" is cut ${px(vertical)} at the ${side} by ${clipper.element}`,
        });
        break;
      }
      if (sideways > CLIP_TOLERANCE_PX && !text.ellipsis && !reachable(line, clipper, "x")) {
        const side = cut.left >= cut.right ? "left" : "right";
        found.push({
          rule: "text-clipped-by-ancestor",
          element: text.element,
          detail: `"${text.text}" is cut ${px(sideways)} at the ${side} by ${clipper.element} without an ellipsis`,
        });
        break;
      }
      line = shownBy(line, clipper);
    }
  }
  // One report per text: its first cut line says enough.
  return found.slice(0, 1);
}

export function judgeScroller(scroller: MeasuredScroller): ClippingViolation[] {
  const { content, box } = scroller;
  if (content === null) {
    return [];
  }
  const found: ClippingViolation[] = [];
  const lostTop = box.y - (content.y + scroller.scrollTop);
  if (scroller.scrollsY && lostTop > CLIP_TOLERANCE_PX) {
    found.push({
      rule: "scroll-origin-lost",
      element: scroller.element,
      detail: `its content starts ${px(lostTop)} above its top edge, out of scroll reach`,
    });
  }
  const lostLeft = box.x - (content.x + scroller.scrollLeft);
  if (scroller.scrollsX && lostLeft > CLIP_TOLERANCE_PX) {
    found.push({
      rule: "scroll-origin-lost",
      element: scroller.element,
      detail: `its content starts ${px(lostLeft)} before its left edge, out of scroll reach`,
    });
  }
  return found;
}

export function judgeClipping(measured: ClippingMeasurement): ClippingViolation[] {
  return [...measured.texts.flatMap(judgeText), ...measured.scrollers.flatMap(judgeScroller)];
}

export function clippingMessage(violations: readonly ClippingViolation[]): string {
  return violations.map((v) => `${v.rule}: ${v.element}: ${v.detail}`).join("\n");
}

/**
 * Measures every text node and every scroll container inside the root (the root itself counts
 * as a clipper and a scroller). Left out: SVG text (drawn, its own rules), visually hidden text
 * (an absolute box of at most 1 px that clips, as `.visually-hidden`), and text under
 * `visibility: hidden`, `hidden` or `inert`. Wrappers with `display: contents` are looked
 * through.
 */
export function measureClipping(root: Locator): Promise<ClippingMeasurement> {
  return root.evaluate((rootElement): ClippingMeasurement => {
    const toBox = (r: DOMRect): Box => ({ x: r.x, y: r.y, width: r.width, height: r.height });
    const nameOf = (element: Element) => {
      const own = `${element.tagName.toLowerCase()}${[...element.classList]
        .map((c) => `.${c}`)
        .join("")}`;
      const parent = element.parentElement;
      if (parent === null) return own;
      const up = `${parent.tagName.toLowerCase()}${[...parent.classList].map((c) => `.${c}`).join("")}`;
      return `${up} > ${own}`;
    };
    const clips = (style: CSSStyleDeclaration) =>
      style.display !== "contents" &&
      (style.overflowX !== "visible" ||
        style.overflowY !== "visible" ||
        /\bpaint\b|\bstrict\b|\bcontent\b/.test(style.contain));
    const scrolls = (value: string) => value === "auto" || value === "scroll";
    const paddingBox = (element: Element): Box => {
      const r = element.getBoundingClientRect();
      const s = getComputedStyle(element);
      const left = Number.parseFloat(s.borderLeftWidth) || 0;
      const top = Number.parseFloat(s.borderTopWidth) || 0;
      return {
        x: r.x + left,
        y: r.y + top,
        width: element.clientWidth,
        height: element.clientHeight,
      };
    };
    const clipperOf = (element: Element): Clipper => {
      const s = getComputedStyle(element);
      return {
        element: nameOf(element),
        box: paddingBox(element),
        scrollsX: scrolls(s.overflowX),
        scrollsY: scrolls(s.overflowY),
        scrollLeft: element.scrollLeft,
        scrollTop: element.scrollTop,
      };
    };
    // The visually hidden pattern: taken out of the flow, at most 1 px, and clipped.
    const visuallyHidden = (a: Element, s: CSSStyleDeclaration): boolean => {
      if (s.position !== "absolute" && s.position !== "fixed") return false;
      const r = a.getBoundingClientRect();
      const clipped =
        (s.clipPath !== "none" && s.clipPath !== "") ||
        (s.clip !== "auto" && s.clip !== "") ||
        s.overflowX !== "visible" ||
        s.overflowY !== "visible";
      return r.width <= 1 && r.height <= 1 && clipped;
    };
    const hiddenText = (element: Element): boolean => {
      for (let a: Element | null = element; a !== null; a = a.parentElement) {
        if (a instanceof SVGElement) return true;
        if (a.closest("[hidden], [inert]") !== null) return true;
        const s = getComputedStyle(a);
        if (s.display === "none") return true;
        // A wrapper without a box of its own (display: contents) neither hides nor clips.
        if (s.display !== "contents" && visuallyHidden(a, s)) return true;
        if (a === rootElement) break;
      }
      return getComputedStyle(element).visibility !== "visible";
    };

    const texts: MeasuredText[] = [];
    const walker = document.createTreeWalker(rootElement, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const value = node.textContent ?? "";
      const parent = node.parentElement;
      if (parent === null || value.trim() === "" || hiddenText(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = [...range.getClientRects()].map(toBox);
      const clippers: Clipper[] = [];
      for (let a: Element | null = parent; a !== null; a = a.parentElement) {
        if (clips(getComputedStyle(a))) clippers.push(clipperOf(a));
        if (a === rootElement) break;
      }
      let ellipsis = false;
      for (let a: Element | null = parent; a !== null; a = a.parentElement) {
        if (getComputedStyle(a).textOverflow === "ellipsis") {
          ellipsis = true;
          break;
        }
        if (a === rootElement) break;
      }
      texts.push({
        element: nameOf(parent),
        text: value.trim().slice(0, 40),
        lines,
        ellipsis,
        clippers,
      });
    }

    const scrollers: MeasuredScroller[] = [];
    const candidates = [rootElement, ...rootElement.querySelectorAll("*")];
    for (const element of candidates) {
      if (element instanceof SVGElement) continue;
      const s = getComputedStyle(element);
      if (!scrolls(s.overflowX) && !scrolls(s.overflowY)) continue;
      let content: Box | null = null;
      for (const child of element.children) {
        const cs = getComputedStyle(child);
        if (cs.position === "absolute" || cs.position === "fixed" || cs.display === "none") {
          continue;
        }
        const r = child.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        if (content === null) {
          content = toBox(r);
        } else {
          const x = Math.min(content.x, r.x);
          const y = Math.min(content.y, r.y);
          content = {
            x,
            y,
            width: Math.max(content.x + content.width, r.right) - x,
            height: Math.max(content.y + content.height, r.bottom) - y,
          };
        }
      }
      const clipper = clipperOf(element);
      scrollers.push({ ...clipper, content });
    }
    return { texts, scrollers };
  });
}
