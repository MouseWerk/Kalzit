/** The gap between a menu and the window's edge, in pixels. */
export const EDGE_PX = 8;
/** The gap between a menu and its button, in pixels. */
export const GAP_PX = 4;

/** Under the button, or above it when there is no room below. */
function belowOrAbove(box: DOMRect, height: number, viewHeight: number): number {
  return box.bottom + GAP_PX + height + EDGE_PX <= viewHeight
    ? box.bottom + GAP_PX
    : box.top - GAP_PX - height;
}

/**
 * Places a menu drawn in the window (position: fixed, through --menu-top, --menu-left) next to
 * its button. "below" puts it under the button, its right edge on the button's; "beside" puts it
 * to the right of the button, its top on the button's (a menu in the sidebar). Either flips when
 * the window's edge is near: up instead of down, left instead of right, and stays inside the
 * visible area (without the scroll bar).
 */
export function placeMenu(
  button: HTMLElement,
  list: HTMLElement,
  side: "below" | "beside" = "below",
): void {
  const box = button.getBoundingClientRect();
  const { width, height } = list.getBoundingClientRect();
  const viewWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewHeight = document.documentElement.clientHeight || window.innerHeight;
  let left: number;
  let top: number;
  if (side === "beside") {
    left =
      box.right + GAP_PX + width + EDGE_PX <= viewWidth
        ? box.right + GAP_PX
        : box.left - GAP_PX - width;
    top = box.top + height + EDGE_PX <= viewHeight ? box.top : box.bottom - height;
    // No room on either side (a phone): under the button, or above it, instead.
    if (left < EDGE_PX) {
      left = box.right - width;
      top = belowOrAbove(box, height, viewHeight);
    }
  } else {
    left = box.right - width;
    top = belowOrAbove(box, height, viewHeight);
  }
  const maxLeft = viewWidth - width - EDGE_PX;
  const maxTop = viewHeight - height - EDGE_PX;
  list.style.setProperty("--menu-left", `${Math.max(Math.min(left, maxLeft), EDGE_PX)}px`);
  list.style.setProperty("--menu-top", `${Math.max(Math.min(top, maxTop), EDGE_PX)}px`);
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
