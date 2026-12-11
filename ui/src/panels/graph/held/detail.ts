/**
 * Detail levels by zoom (board Graph087, frame 10, D14): how much of each node, edge and name is
 * drawn follows how large a node is on screen, nothing else. A level changes how what is loaded
 * looks, never what is loaded: zooming opens and closes no group. Pure, so the levels and the
 * frame-rate hint are tested without a renderer.
 */

export type DetailLevel = "overview" | "dots" | "full";

export const DETAIL_LEVELS: readonly DetailLevel[] = ["overview", "dots", "full"];

/** Below this size on screen (px) a node is a dot of its label's colour: "Übersicht". */
export const OVERVIEW_BELOW_PX = 3;
/** From this size on (px) everything of 0.8.1 to 0.8.4 is drawn: "Voll". */
export const FULL_FROM_PX = 10;
/** "Voll" can be held by hand only up to this many nodes in the picture. */
export const FULL_UP_TO = 2_000;
/** A node drawn as a dot in "Übersicht", in px. */
export const DOT_PX = 2;

/** The level for nodes of this size on screen. */
export function detailFor(px: number): DetailLevel {
  if (px < OVERVIEW_BELOW_PX) return "overview";
  if (px < FULL_FROM_PX) return "dots";
  return "full";
}

/**
 * How large a node is on screen, for the level: its drawn size, but no larger than half the room
 * each node in the picture has. A crowd of nodes far away reads as dots even where each would be
 * drawn large; zooming in gives each more room.
 */
export function nodeSizeOnScreen(drawnPx: number, area: number, inView: number): number {
  if (inView <= 0) return drawnPx;
  const room = Math.sqrt(area / inView) / 2;
  return Math.min(drawnPx, room);
}

/** One level less: what "Detail senken" picks (frame 9); "Übersicht" stays. */
export function lowerDetail(level: DetailLevel): DetailLevel {
  return level === "full" ? "dots" : "overview";
}

/** The level drawn: the one held by hand for this session, else the one the zoom gives. */
export function shownDetail(auto: DetailLevel, held: DetailLevel | null): DetailLevel {
  return held ?? auto;
}

/** The frame-rate hint (frame 9): fewer than 20 frames a second over 3 s of drawing. */
export const SLOW_FPS = 20;
export const SLOW_FOR_MS = 3_000;
/** A pause this long between frames ends a stretch of drawing: nothing moved meanwhile. */
export const STILL_MS = 500;

/**
 * Watches the frames the renderer draws: while the drawing moves (frames follow each other
 * without a pause of STILL_MS), and has for SLOW_FOR_MS at fewer than SLOW_FPS frames a second,
 * it says so once. The renderer draws only when something changes, so a still picture is never
 * slow.
 */
export class FrameWatch {
  private start = -1;
  private last = -1;
  private frames = 0;
  private told = false;

  /** Takes a frame drawn at `now` (ms); true the one time the drawing was found slow. */
  frame(now: number): boolean {
    if (this.told) return false;
    if (this.last < 0 || now - this.last > STILL_MS) {
      this.start = now;
      this.frames = 0;
    }
    this.last = now;
    this.frames += 1;
    const span = now - this.start;
    if (span < SLOW_FOR_MS) return false;
    const fps = ((this.frames - 1) * 1000) / span;
    if (fps < SLOW_FPS) {
      this.told = true;
      return true;
    }
    // A stretch that was fast enough starts again, so a later slow one is still seen.
    this.start = now;
    this.frames = 1;
    return false;
  }
}

/** The hint comes once per session (frame 9): the key in the session's storage. */
export const SLOW_HINT_KEY = "kalzit.graph.slowHint";

export function slowHintShown(storage: Pick<Storage, "getItem"> | null): boolean {
  try {
    return storage?.getItem(SLOW_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

export function markSlowHintShown(storage: Pick<Storage, "setItem"> | null): void {
  try {
    storage?.setItem(SLOW_HINT_KEY, "1");
  } catch {
    // Without storage the hint may come again in a new panel; nothing breaks.
  }
}
