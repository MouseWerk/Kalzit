import { type RefObject, useEffect, useState } from "react";
import { followCanvas } from "../canvas/follow";
import type { Box } from "../labelCollisions";
import type { LabelFrame } from "../labelRoom";
import type { CanvasHandle } from "../SigmaCanvas";
import type { GraphView } from "../view";
import { DIFF } from "./diff";
import "../canvas/canvas.css";
import "./timebar.css";

/** Marks drawn at most: beyond this the list and the table say the rest (frame 6, 26). */
export const MAX_DIFF_MARKS = 300;

interface Mark {
  key: string;
  kind: "added" | "removed" | "changed";
  x: number;
  y: number;
  reach: number;
}

/** A sign at the middle of a new or changed edge. */
interface EdgeSign {
  key: string;
  kind: "added" | "changed";
  x: number;
  y: number;
}

interface Line {
  key: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const KIND: Record<number, Mark["kind"] | undefined> = {
  [DIFF.added]: "added",
  [DIFF.removed]: "removed",
  [DIFF.changed]: "changed",
};

/** The sign of each kind: never only colour. */
export const DIFF_SIGN: Record<Mark["kind"], string> = { added: "+", removed: "−", changed: "≠" };

/** About one edge sign's width on screen, in px (the small text size). */
export const EDGE_SIGN_PX = 10;
/**
 * An edge sign needs at least its width of free line between the two nodes; whether it has room
 * beside the line is the room check's to say (signRoom).
 */
export const EDGE_SIGN_MIN_FREE = EDGE_SIGN_PX;
/** The places along the line a sign tries, middle first: where a label runs along the line. */
const ALONG = [0.5, 0.35, 0.65, 0.25, 0.75];
/** With edge labels shown the middle holds the edge's own label: it comes last. */
const ALONG_EDGE_LABELS = [0.35, 0.65, 0.25, 0.75, 0.5];
/** How far an edge sign stands off its line, so it sits beside the line, not on it. */
export const EDGE_SIGN_OFFSET = EDGE_SIGN_PX;
/** Half the box a sign takes, with a little air, for the check against nodes and labels. */
const SIGN_HALF = EDGE_SIGN_PX / 2 + 2;
/** The cell size of the grid the room check looks nodes and labels up in, in px. */
const ROOM_CELL = 64;
/** How far around the stage the room check takes in nodes and labels, in px. */
const ROOM_MARGIN = 2 * EDGE_SIGN_OFFSET + SIGN_HALF;

/** Whether a sign centred at a point would stand clear of every node and drawn label. */
export type SignRoom = (x: number, y: number) => boolean;

/** Every place is clear: no nodes or labels known. */
const ANYWHERE: SignRoom = () => true;

/**
 * The room check for edge signs over what is drawn: node shapes (as circles of their reach) and
 * the boxes of the labels shown. A grid keeps it cheap on every frame of a large graph.
 */
export function signRoom(
  nodes: readonly { x: number; y: number; radius: number }[],
  labels: readonly Box[],
): SignRoom {
  const cells = new Map<string, { circles: number[]; boxes: number[] }>();
  const cellOf = (cx: number, cy: number) => {
    const key = `${cx}:${cy}`;
    let cell = cells.get(key);
    if (cell === undefined) {
      cell = { circles: [], boxes: [] };
      cells.set(key, cell);
    }
    return cell;
  };
  const cover = (box: Box, add: (cell: { circles: number[]; boxes: number[] }) => void) => {
    const x0 = Math.floor((box.minX - SIGN_HALF) / ROOM_CELL);
    const x1 = Math.floor((box.maxX + SIGN_HALF) / ROOM_CELL);
    const y0 = Math.floor((box.minY - SIGN_HALF) / ROOM_CELL);
    const y1 = Math.floor((box.maxY + SIGN_HALF) / ROOM_CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) add(cellOf(cx, cy));
  };
  nodes.forEach((n, i) => {
    const reach = {
      minX: n.x - n.radius,
      maxX: n.x + n.radius,
      minY: n.y - n.radius,
      maxY: n.y + n.radius,
    };
    cover(reach, (cell) => {
      cell.circles.push(i);
    });
  });
  labels.forEach((box, i) => {
    cover(box, (cell) => {
      cell.boxes.push(i);
    });
  });
  return (x, y) => {
    const cell = cells.get(`${Math.floor(x / ROOM_CELL)}:${Math.floor(y / ROOM_CELL)}`);
    if (cell === undefined) return true;
    for (const i of cell.circles) {
      const n = nodes[i];
      if (n !== undefined && Math.hypot(x - n.x, y - n.y) < n.radius + SIGN_HALF) return false;
    }
    for (const i of cell.boxes) {
      const b = labels[i];
      if (
        b !== undefined &&
        x + SIGN_HALF > b.minX &&
        x - SIGN_HALF < b.maxX &&
        y + SIGN_HALF > b.minY &&
        y - SIGN_HALF < b.maxY
      ) {
        return false;
      }
    }
    return true;
  };
}

/**
 * Where the sign of a new or changed edge goes: beside its line, offset at a right angle, at the
 * first place clear of nodes and labels: the middle towards the top of the screen, the middle on
 * the other side, then further along the line (ALONG), and the same again twice as far off the
 * line. With `edgeLabels` the middle, where the edge's own label stands, comes last. Null only
 * when the line between the two nodes is shorter than a sign or no place is clear; the bar's list
 * and the table still name the edge.
 */
export function edgeSignAt(
  from: { x: number; y: number; reach: number },
  to: { x: number; y: number; reach: number },
  room: SignRoom = ANYWHERE,
  edgeLabels = false,
): { x: number; y: number } | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length - from.reach - to.reach < EDGE_SIGN_MIN_FREE) return null;
  // The unit normal, turned so it points up (or left on a vertical line).
  let nx = -dy / length;
  let ny = dx / length;
  if (ny > 0 || (ny === 0 && nx > 0)) {
    nx = -nx;
    ny = -ny;
  }
  // Twice as far off the line last: above or below a label that lies along all of it.
  for (const off of [EDGE_SIGN_OFFSET, 2 * EDGE_SIGN_OFFSET]) {
    for (const t of edgeLabels ? ALONG_EDGE_LABELS : ALONG) {
      const mx = from.x + t * dx;
      const my = from.y + t * dy;
      for (const side of [1, -1]) {
        const at = { x: mx + side * nx * off, y: my + side * ny * off };
        if (room(at.x, at.y)) return at;
      }
    }
  }
  return null;
}

/**
 * The difference on the canvas (board Graph084, frame 6): a sign beside every new ("+"), removed
 * ("−") and changed ("≠") node and beside the middle of every new and changed edge long enough
 * to hold it (edgeSignAt), a dashed outline
 * around a removed node and a dashed line along a removed edge, which the canvas draws faded
 * beneath. Never only by colour: sign and dash say it,
 * neutral like the pin marks; the marks follow the canvas frame by frame and are decoration, the
 * bar's list and the table's column "A → B" name everything.
 */
export interface DiffMarksProps {
  canvas: RefObject<CanvasHandle | null>;
  ready: boolean;
  stage: RefObject<HTMLElement | null>;
  view: GraphView;
  /** Per view node and edge, a `DIFF` code. */
  codes: { nodes: Uint8Array; edges: Uint8Array };
  /** What is drawn (view indexes): marks only for those. */
  visible: { nodes: Uint8Array; edges: Uint8Array };
  /** Whether the panel shows edge labels (at the middle of each edge). */
  edgeLabels: boolean;
}

export function DiffMarks({
  canvas,
  ready,
  stage,
  view,
  codes,
  visible,
  edgeLabels,
}: DiffMarksProps) {
  const [marks, setMarks] = useState<{ nodes: Mark[]; lines: Line[]; edges: EdgeSign[] }>({
    nodes: [],
    lines: [],
    edges: [],
  });
  useEffect(() => {
    const handle = canvas.current;
    if (!ready || handle === null) return;
    // The room check is kept while the camera, the nodes, the labels shown and the stage stay.
    let kept: { stamp: string; room: SignRoom } | null = null;
    const read = () => {
      const box = stage.current?.getBoundingClientRect();
      if (box === undefined) return;
      const nodes: Mark[] = [];
      // Marks off the stage are not drawn and do not count against MAX_DIFF_MARKS.
      for (let i = 0; i < codes.nodes.length && nodes.length < MAX_DIFF_MARKS; i++) {
        const kind = KIND[codes.nodes[i] ?? 0];
        if (kind === undefined || visible.nodes[i] !== 1) continue;
        const at = handle.targetOf("node", i);
        if (at === null) continue;
        const x = at.x - box.left;
        const y = at.y - box.top;
        if (!onStage(box, x - at.reach, y - at.reach, x + at.reach, y + at.reach)) continue;
        nodes.push({ key: `n${i}`, kind, x, y, reach: at.reach });
      }
      const lines: Line[] = [];
      const edges: EdgeSign[] = [];
      // What is drawn, read only when there are edge signs to place, and kept while it stays.
      const roomNow = (): SignRoom => {
        const stamp = `${handle.drawnStamp()}|${box.left}|${box.top}|${box.width}|${box.height}`;
        if (kept === null || kept.stamp !== stamp) kept = { stamp, room: drawnRoom(handle, box) };
        return kept.room;
      };
      for (let i = 0; i < codes.edges.length; i++) {
        const code = codes.edges[i];
        if (visible.edges[i] !== 1) continue;
        const removed = code === DIFF.removed;
        const kind = code === DIFF.added ? "added" : code === DIFF.changed ? "changed" : null;
        if (
          removed ? lines.length >= MAX_DIFF_MARKS : kind === null || edges.length >= MAX_DIFF_MARKS
        )
          continue;
        const edge = view.edges[i];
        if (edge === undefined) continue;
        const from = handle.targetOf("node", edge.source);
        const to = handle.targetOf("node", edge.target);
        if (from === null || to === null) continue;
        const x1 = from.x - box.left;
        const y1 = from.y - box.top;
        const x2 = to.x - box.left;
        const y2 = to.y - box.top;
        const pad = ROOM_MARGIN;
        if (
          !onStage(
            box,
            Math.min(x1, x2) - pad,
            Math.min(y1, y2) - pad,
            Math.max(x1, x2) + pad,
            Math.max(y1, y2) + pad,
          )
        ) {
          continue;
        }
        if (removed) lines.push({ key: `e${i}`, x1, y1, x2, y2 });
        else if (kind !== null) {
          const at = edgeSignAt(
            { x: x1, y: y1, reach: from.reach },
            { x: x2, y: y2, reach: to.reach },
            roomNow(),
            edgeLabels,
          );
          if (at !== null) edges.push({ key: `s${i}`, kind, ...at });
        }
      }
      const next = { nodes, lines, edges };
      setMarks((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    return followCanvas(handle, read);
  }, [canvas, ready, stage, view, codes, visible, edgeLabels]);
  return (
    <svg className="graph__marks graph-diff" aria-hidden="true">
      {marks.lines.map((line) => (
        <line
          key={line.key}
          className="graph-diff__edge"
          x1={line.x1}
          y1={line.y1}
          x2={line.x2}
          y2={line.y2}
        />
      ))}
      {marks.nodes.map((mark) => (
        <g key={mark.key} className="graph-diff__node" data-kind={mark.kind}>
          {mark.kind === "removed" ? (
            <circle className="graph-diff__outline" cx={mark.x} cy={mark.y} r={mark.reach + 2} />
          ) : null}
          <text
            className="graph-diff__sign"
            x={mark.x + mark.reach * 0.8 + 3}
            y={mark.y - mark.reach * 0.8 - 1}
          >
            {DIFF_SIGN[mark.kind]}
          </text>
        </g>
      ))}
      {marks.edges.map((mark) => (
        <text
          key={mark.key}
          className="graph-diff__sign graph-diff__edge-sign"
          data-kind={mark.kind}
          x={mark.x}
          y={mark.y}
        >
          {DIFF_SIGN[mark.kind]}
        </text>
      ))}
    </svg>
  );
}

/** Whether a box (in stage px) reaches into the stage `box`. */
function onStage(box: DOMRect, minX: number, minY: number, maxX: number, maxY: number): boolean {
  return maxX >= 0 && maxY >= 0 && minX <= box.width && minY <= box.height;
}

/**
 * The room check over a drawn frame (labelRoom.ts): its node shapes and the labels it showed,
 * moved by `shift` from the drawing's coordinates into the stage's.
 */
export function frameRoom(frame: LabelFrame, shift: { x: number; y: number }): SignRoom {
  const nodes = frame.nodes.map((n) => ({ x: n.x + shift.x, y: n.y + shift.y, radius: n.radius }));
  const labels = frame.labels.map(({ box }) => ({
    minX: box.minX + shift.x,
    maxX: box.maxX + shift.x,
    minY: box.minY + shift.y,
    maxY: box.maxY + shift.y,
  }));
  return signRoom(nodes, labels);
}

/**
 * How far the drawing's coordinates lie from the stage's: the marks count from the stage on the
 * page (`box`), the frame from the drawing inside it. One drawn node, placed both ways, says it.
 */
export function stageShift(
  frame: LabelFrame,
  handle: Pick<CanvasHandle, "targetOf">,
  box: { left: number; top: number },
): { x: number; y: number } {
  const first = frame.nodes[0];
  const page = first === undefined ? null : handle.targetOf("node", first.index);
  if (first === undefined || page === null) return { x: 0, y: 0 };
  return { x: page.x - box.left - first.x, y: page.y - box.top - first.y };
}

/**
 * The room check over the drawing as it stands: the nodes in and around the stage and the labels
 * the last frame drew (no edges, no export scene), in the stage's coordinates.
 */
export function drawnRoom(
  handle: Pick<CanvasHandle, "drawn" | "targetOf">,
  box: { left: number; top: number },
): SignRoom {
  const frame = handle.drawn(ROOM_MARGIN);
  if (frame === null || frame.nodes.length === 0) return ANYWHERE;
  return frameRoom(frame, stageShift(frame, handle, box));
}
