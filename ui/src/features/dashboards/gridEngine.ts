import {
  clampGrid,
  GRID_COLUMNS,
  type GridPos,
  MAX_GRID_Y,
  MAX_PANEL_HEIGHT,
  MIN_PANEL_HEIGHT,
  MIN_PANEL_WIDTH,
} from "./model";

/**
 * The layout engine of one section of the dashboard grid (the panels outside every row, or one
 * row). Moving or resizing a panel puts it where the person points, pushes every panel it now
 * covers down (and the panels those cover, on down), then lets every panel of the section float
 * up into free space above it. Pure functions: the same panels and the same target always give
 * the same layout, whatever order the panels come in, so the live preview during a drag and the
 * drop that stores it agree cell for cell.
 */

/** One panel as the engine sees it: an id and its place. Any other fields are kept as they are. */
export interface Placed {
  readonly id: string;
  readonly grid: GridPos;
}

/** A panel's place while the engine works on it. */
interface Box {
  id: string;
  grid: GridPos;
}

function overlaps(a: GridPos, b: GridPos): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function sharesColumns(a: GridPos, b: GridPos): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w;
}

/** Top to bottom, left to right, then by id: one fixed order for any input order. */
function byPlace(a: Box, b: Box): number {
  return a.grid.y - b.grid.y || a.grid.x - b.grid.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const sameGrid = (a: GridPos, b: GridPos) =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** A layout as text, for comparing two layouts at once. */
export function layoutKey(items: readonly Placed[]): string {
  return [...items]
    .map((p) => `${p.id}:${p.grid.x},${p.grid.y},${p.grid.w},${p.grid.h}`)
    .sort()
    .join(";");
}

/**
 * A new size at the panel's own place: the top-left corner stays, the width ends at the last
 * column (it never moves the panel left), height and width keep the server's limits.
 */
export function clampSize(grid: GridPos): GridPos {
  const x = Math.min(Math.max(grid.x, 0), GRID_COLUMNS - MIN_PANEL_WIDTH);
  return {
    x,
    y: Math.min(Math.max(grid.y, 0), MAX_GRID_Y),
    w: Math.min(Math.max(grid.w, MIN_PANEL_WIDTH), GRID_COLUMNS - x),
    h: Math.min(Math.max(grid.h, MIN_PANEL_HEIGHT), MAX_PANEL_HEIGHT),
  };
}

/**
 * Puts `mover` at `grid` and clears the cells it covers. On a move downwards a covered panel
 * first tries the space right above the mover (so dragging a panel down past another swaps the
 * two); every other covered panel goes below the mover, and whatever that one now covers goes
 * below it in turn. The mover itself never moves here.
 */
function put(boxes: Box[], mover: Box, grid: GridPos, downward: boolean) {
  mover.grid = grid;
  const others = boxes.filter((b) => b !== mover).sort(byPlace);
  const pushed: Box[] = [];
  for (const other of others) {
    if (!overlaps(other.grid, mover.grid)) {
      continue;
    }
    if (downward) {
      const above = { ...other.grid, y: mover.grid.y - other.grid.h };
      if (above.y >= 0 && boxes.every((b) => b === other || !overlaps(b.grid, above))) {
        other.grid = above;
        continue;
      }
    }
    other.grid = { ...other.grid, y: mover.grid.y + mover.grid.h };
    pushed.push(other);
  }
  // Each push moves a panel strictly down, so this ends; the guard only bounds odd input.
  for (let guard = 0; pushed.length > 0 && guard < 100_000; guard++) {
    pushed.sort(byPlace);
    const pusher = pushed.shift() as Box;
    for (const other of others) {
      if (other !== pusher && overlaps(other.grid, pusher.grid)) {
        other.grid = { ...other.grid, y: pusher.grid.y + pusher.grid.h };
        pushed.push(other);
      }
    }
  }
}

/**
 * Gravity: from the top down, every panel floats up until a panel above it in its columns stops
 * it (or the section's top). Panels keep their order within each column. A layout whose panels
 * overlap (an old or hand-written one) comes out without overlaps: a panel goes below every
 * panel already placed in its columns.
 */
function settle(boxes: Box[]) {
  const done: Box[] = [];
  for (const box of [...boxes].sort(byPlace)) {
    let y = 0;
    for (const above of done) {
      if (sharesColumns(above.grid, box.grid)) {
        y = Math.max(y, above.grid.y + above.grid.h);
      }
    }
    if (y !== box.grid.y) {
      box.grid = { ...box.grid, y };
    }
    done.push(box);
  }
}

/** The input with each panel's new place; a panel whose place did not change stays the same object. */
function result<T extends Placed>(items: readonly T[], boxes: readonly Box[]): T[] {
  return items.map((item, index) => {
    const grid = (boxes[index] as Box).grid;
    return sameGrid(grid, item.grid) ? item : { ...item, grid: { ...grid } };
  });
}

const boxesOf = (items: readonly Placed[]): Box[] =>
  items.map((p) => ({ id: p.id, grid: { ...p.grid } }));

/** Floats every panel of the section up into free space above it. */
export function compact<T extends Placed>(items: readonly T[]): T[] {
  const boxes = boxesOf(items);
  settle(boxes);
  return result(items, boxes);
}

/** Moves panel `id` to `target` (its size included), clears its cells and compacts the section. */
export function moveWithin<T extends Placed>(
  items: readonly T[],
  id: string,
  target: GridPos,
): T[] {
  const boxes = boxesOf(items);
  const mover = boxes.find((b) => b.id === id);
  if (mover === undefined) {
    return [...items];
  }
  const grid = clampGrid(target);
  put(boxes, mover, grid, grid.y > mover.grid.y);
  settle(boxes);
  return result(items, boxes);
}

/**
 * Gives panel `id` a new width and height at its place: panels below and beside it that it now
 * covers are pushed down (never narrowed), then the section compacts.
 */
export function resizeWithin<T extends Placed>(
  items: readonly T[],
  id: string,
  size: { w: number; h: number },
): T[] {
  const boxes = boxesOf(items);
  const mover = boxes.find((b) => b.id === id);
  if (mover === undefined) {
    return [...items];
  }
  put(boxes, mover, clampSize({ ...mover.grid, w: size.w, h: size.h }), false);
  settle(boxes);
  return result(items, boxes);
}

/**
 * A new place or size for panel `id`, as a drag, the arrange keys or the inspector ask for it: at
 * the panel's own corner it is a resize, anywhere else a move.
 */
export function arrange<T extends Placed>(items: readonly T[], id: string, grid: GridPos): T[] {
  const current = items.find((p) => p.id === id);
  if (current === undefined) {
    return [...items];
  }
  return grid.x === current.grid.x && grid.y === current.grid.y
    ? resizeWithin(items, id, grid)
    : moveWithin(items, id, grid);
}

/** Where panel `id` lands when it is arranged to `grid`. */
export function landing(items: readonly Placed[], id: string, grid: GridPos): GridPos {
  return arrange(items, id, grid).find((p) => p.id === id)?.grid ?? clampGrid(grid);
}

/** A pointer drag's live layout in one section. */
export interface DragPreview {
  id: string;
  target: GridPos;
  /** The section's layout when the drag started, and that layout as text. */
  base: readonly Placed[];
  baseKey: string;
  /** Dropped: the previewed places stay until the dashboard has them. */
  settling: boolean;
}

/**
 * The preview for a drag's new target cell (`null`: the drag ended without a drop), and where the
 * dragged panel lands. A drag goes on from the layout it started on. A new drag starts from the
 * layout as it is now: the stored one, or the one a drop still settling puts in place. A target on
 * the panel's own start cell shows the layout from before the drag, as a drop there keeps it.
 */
export function previewFor(
  current: DragPreview | null,
  stored: readonly Placed[],
  id: string,
  target: GridPos | null,
): { preview: DragPreview | null; landing: GridPos | undefined } {
  if (target === null) {
    return { preview: null, landing: undefined };
  }
  const continuing = current !== null && current.id === id && !current.settling;
  const base = continuing
    ? current.base
    : current?.settling === true
      ? arrange(current.base, current.id, current.target)
      : stored;
  const start = base.find((p) => p.id === id)?.grid;
  if (start !== undefined && sameGrid(target, start)) {
    return { preview: current?.settling === true ? current : null, landing: { ...start } };
  }
  return {
    preview: {
      id,
      target,
      base,
      baseKey: continuing ? current.baseKey : layoutKey(base),
      settling: false,
    },
    landing: landing(base, id, target),
  };
}

/**
 * The target of one arrange key. Moving down one row into space the panel would float back out
 * of changes nothing, so the key goes on to the first row where the panel really lands
 * elsewhere: past the panel below it, as a drag that far would. Every other key is taken as it is.
 */
export function keyboardTarget(items: readonly Placed[], id: string, grid: GridPos): GridPos {
  const current = items.find((p) => p.id === id);
  if (
    current === undefined ||
    grid.y <= current.grid.y ||
    grid.x !== current.grid.x ||
    grid.w !== current.grid.w ||
    grid.h !== current.grid.h
  ) {
    return grid;
  }
  const now = landing(items, id, current.grid);
  const bottom = items.reduce((max, p) => Math.max(max, p.grid.y + p.grid.h), 0);
  for (let y = grid.y; y <= bottom; y++) {
    const there = landing(items, id, { ...grid, y });
    if (!sameGrid(there, now)) {
      return { ...grid, y };
    }
  }
  return grid;
}
