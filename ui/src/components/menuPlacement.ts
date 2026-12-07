/** The gap between a menu and its button, in pixels. */
export const GAP_PX = 4;
/** The fewest items a menu shows before it scrolls in itself, when it has more. */
const LEAST_ITEMS = 5;

/** The least gap between a menu and the window's edge: --space-4 (16 px when it cannot be read). */
function edgeOf(list: HTMLElement): number {
  return tokenPx(list, "--space-4") || 16;
}

/** Where a menu goes up or down: its top, and the height it is capped to when it does not fit. */
interface Vertical {
  top: number;
  max?: number;
}

/**
 * Under the button when the menu fits there, else above it when it fits there; when neither side
 * holds the whole menu, on the side with more room, capped to that room (it scrolls in itself).
 */
function belowOrAbove(box: DOMRect, height: number, viewHeight: number, edge: number): Vertical {
  const below = viewHeight - box.bottom - GAP_PX - edge;
  const above = box.top - GAP_PX - edge;
  if (height <= below) {
    return { top: box.bottom + GAP_PX };
  }
  if (height <= above) {
    return { top: box.top - GAP_PX - height };
  }
  return below >= above ? { top: box.bottom + GAP_PX, max: below } : { top: edge, max: above };
}

/** The height of the menu's first `count` items: what it shows at least before it scrolls. */
function leastHeight(list: HTMLElement, height: number): number {
  const item = list.querySelector('[role^="menuitem"]')?.getBoundingClientRect().height ?? 0;
  return item > 0 ? Math.min(height, item * LEAST_ITEMS) : 0;
}

/**
 * Places a menu drawn in the window (position: fixed, through --menu-top, --menu-left) next to
 * its button. "below" puts it under the button, its right edge on the button's; "beside" puts it
 * to the right of the button, its top on the button's (a menu in the sidebar). Either flips when
 * the window's edge is near: up instead of down, left instead of right, and stays inside the
 * visible area (without the scroll bar), a gutter (--space-4) from its edges. When neither side
 * of the button holds the whole menu, it opens on the side with more room, capped to it
 * (--menu-max); when that room shows fewer than five of its items (a button low on a phone), the
 * page first scrolls the button to the middle of the window.
 */
export function placeMenu(
  button: HTMLElement,
  list: HTMLElement,
  side: "below" | "beside" = "below",
): void {
  list.style.removeProperty("--menu-max");
  const { width, height } = list.getBoundingClientRect();
  const viewWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewHeight = document.documentElement.clientHeight || window.innerHeight;
  const edge = edgeOf(list);
  let box = button.getBoundingClientRect();
  const least = leastHeight(list, height);
  const room = Math.max(viewHeight - box.bottom, box.top) - GAP_PX - edge;
  if (room < least && typeof button.scrollIntoView === "function") {
    button.scrollIntoView({ block: "center", inline: "nearest" });
    box = button.getBoundingClientRect();
  }
  let left: number;
  let vertical: Vertical;
  if (side === "beside") {
    left =
      box.right + GAP_PX + width + edge <= viewWidth
        ? box.right + GAP_PX
        : box.left - GAP_PX - width;
    vertical = { top: box.top + height + edge <= viewHeight ? box.top : box.bottom - height };
    // No room on either side (a phone): under the button, or above it, instead.
    if (left < edge) {
      left = box.right - width;
      vertical = belowOrAbove(box, height, viewHeight, edge);
    }
  } else {
    left = box.right - width;
    vertical = belowOrAbove(box, height, viewHeight, edge);
  }
  const shown = vertical.max ?? height;
  if (vertical.max !== undefined) {
    list.style.setProperty("--menu-max", `${vertical.max}px`);
  }
  const maxLeft = viewWidth - width - edge;
  const maxTop = viewHeight - shown - edge;
  list.style.setProperty("--menu-left", `${Math.max(Math.min(left, maxLeft), edge)}px`);
  list.style.setProperty("--menu-top", `${Math.max(Math.min(vertical.top, maxTop), edge)}px`);
}

/**
 * The left edge of a popover whose right edge sits on its button's, moved sideways to stay
 * inside the window, a gutter from each edge: a button near the left edge does not push it out
 * on the left. A popover wider than the room starts at the gutter.
 */
export function endAlignedLeft(
  buttonRight: number,
  width: number,
  viewWidth: number,
  gutter: number,
): number {
  return Math.max(gutter, Math.min(buttonRight - width, viewWidth - gutter - width));
}

/** A popover's place in the window: under its button (top) or above it (bottom). */
export interface PopoverPlace {
  left: number;
  /** Distance of the popover's top from the window's top edge, when it opens downwards. */
  top?: number;
  /** Distance of the popover's bottom from the window's bottom edge, when it opens upwards. */
  bottom?: number;
  /** The height it may take before it scrolls in itself. */
  maxHeight: number;
}

/**
 * Where a popover with its right edge on its button's goes (the time range picker): under the
 * button, or above it when the room below is too short for it and there is more room above;
 * sideways as endAlignedLeft. Above its button it is anchored by its bottom, so content that
 * grows later (the calendar) never covers the button.
 */
export function placeUnderButton(
  button: { top: number; bottom: number; right: number },
  popover: { width: number; height: number },
  view: { width: number; height: number },
  gutter: number,
  gap: number,
): PopoverPlace {
  const left = endAlignedLeft(button.right, popover.width, view.width, gutter);
  const below = Math.max(0, view.height - button.bottom - gap - gutter);
  const above = Math.max(0, button.top - gap - gutter);
  if (popover.height <= below || below >= above) {
    return { left, top: button.bottom + gap, maxHeight: below };
  }
  return { left, bottom: view.height - button.top + gap, maxHeight: above };
}

/** A font size in pixels, or the browser default when it cannot be read. */
function fontPx(element: Element): number {
  const size = Number.parseFloat(getComputedStyle(element).fontSize);
  return Number.isFinite(size) ? size : 16;
}

/**
 * A length token ("1rem", "0.5em", "4px", "0") in pixels, as the element's computed style gives
 * it. A missing token, or one in another unit ("2vw", a calc()), counts as 0: the spacing tokens
 * are rem.
 */
export function tokenPx(element: Element, name: string): number {
  const value = getComputedStyle(element).getPropertyValue(name).trim();
  const match = /^(-?\d*\.?\d+)(px|rem|em)?$/.exec(value);
  if (match === null) {
    return 0;
  }
  const number = Number.parseFloat(match[1] ?? "");
  switch (match[2]) {
    case "rem":
      return number * fontPx(document.documentElement);
    case "em":
      return number * fontPx(element);
    case "px":
      return number;
    default:
      // A bare number is no length in CSS, except 0.
      return 0;
  }
}
