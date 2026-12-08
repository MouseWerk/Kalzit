import { GAP_PX } from "./menuPlacement";

/*
 * Placement at a point for the context menu (ContextMenu.tsx), in its own module so it loads with
 * the menu and not with the start, where menuPlacement.ts serves every menu at a button.
 */

/** How a context menu was opened: it decides the offset from the point and the edge gap. */
export type MenuVia = "pointer" | "keyboard" | "touch";

/**
 * The gap between a context menu and the window's edge, in pixels (board ContextMenus086, frame 2):
 * its own, apart from the gutter placeMenu keeps around a menu at a button.
 */
const EDGE_PX = 8;
/** The gap between a menu opened by touch and the finger, and the window's edge, in pixels. */
const TOUCH_PX = 12;
/** The offset from the pointer, so it does not cover the first entry, in pixels. */
const POINTER_PX = 2;

/** Where a context menu goes, and the height it may take before it scrolls in itself. */
export interface PointPlace {
  left: number;
  top: number;
  /** Null when the whole menu fits. */
  maxHeight: number | null;
}

/**
 * Where a context menu of `size` opens (board ContextMenus086, frame 2), the one placement at a
 * point next to `placeMenu` at a button. `at` is the pointer or finger; for the keyboard it is
 * the focused element's box, the menu under it and aligned to its left edge.
 *
 * - Pointer: its top left corner 2 px from the pointer; with too little room on the right it
 *   opens to the left (its right edge at the pointer), with too little room below it opens
 *   upwards (its lower edge at the pointer).
 * - Touch: 12 px above the finger, so the finger does not cover it, else 12 px below it; 12 px
 *   from the window's edges.
 * - Neither above nor below enough room: as high as the window less the two edge gaps; the menu
 *   then scrolls in itself. For touch it takes the larger side of the finger instead, as high as
 *   that side allows, so the finger never covers it.
 *
 * It always keeps the edge gap (8 px, 12 px for touch) inside the visible area, without the
 * scroll bar.
 */
export function placeAtPoint(
  at: { x: number; y: number } | { left: number; top: number; right: number; bottom: number },
  size: { width: number; height: number },
  view: { width: number; height: number },
  via: MenuVia = "pointer",
): PointPlace {
  const edge = via === "touch" ? TOUCH_PX : EDGE_PX;
  // The two lines the menu may start under or end over, and its left edge and the one it flips to.
  let below: number;
  let above: number;
  let left: number;
  let flipped: number | null;
  if ("left" in at) {
    below = at.bottom + GAP_PX;
    above = at.top - GAP_PX;
    left = at.left;
    flipped = null;
  } else if (via === "touch") {
    below = at.y + TOUCH_PX;
    above = at.y - TOUCH_PX;
    left = at.x;
    flipped = at.x - size.width;
  } else {
    below = at.y + POINTER_PX;
    above = at.y;
    left = at.x + POINTER_PX;
    flipped = at.x - size.width;
  }
  if (flipped !== null && left + size.width + edge > view.width) {
    left = flipped;
  }
  left = Math.max(edge, Math.min(left, view.width - size.width - edge));
  const fitsBelow = below + size.height + edge <= view.height;
  const fitsAbove = above - size.height >= edge;
  // Touch prefers above the finger; the pointer and the keyboard below.
  const order = via === "touch" ? [fitsAbove, fitsBelow] : [fitsBelow, fitsAbove];
  const top =
    order[0] === true
      ? via === "touch"
        ? above - size.height
        : below
      : order[1] === true
        ? via === "touch"
          ? below
          : above - size.height
        : null;
  if (top === null && via === "touch") {
    // No room either way of the finger: the larger side, scrolling in itself.
    const roomAbove = Math.max(0, above - edge);
    const roomBelow = Math.max(0, view.height - edge - below);
    return roomAbove >= roomBelow
      ? { left, top: edge, maxHeight: roomAbove }
      : { left, top: below, maxHeight: roomBelow };
  }
  if (top === null) {
    // No room either way: as high as the window allows, scrolling in itself.
    const room = Math.max(0, view.height - 2 * edge);
    return { left, top: edge, maxHeight: size.height > room ? room : null };
  }
  return {
    left,
    top: Math.max(edge, Math.min(top, view.height - size.height - edge)),
    maxHeight: null,
  };
}
