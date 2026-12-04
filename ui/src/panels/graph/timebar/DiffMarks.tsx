import { type RefObject, useEffect, useState } from "react";
import { followCanvas } from "../canvas/follow";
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
/** An edge sign needs this much free line between the two nodes, or it is left out. */
export const EDGE_SIGN_MIN_FREE = 6 * EDGE_SIGN_PX;
/** How far an edge sign stands off its line, so it sits beside the line, not on a label. */
export const EDGE_SIGN_OFFSET = EDGE_SIGN_PX;

/**
 * Where the sign of a new or changed edge goes: beside the middle of its line, offset at a right
 * angle towards the top of the screen (labels sit beside nodes, along their middle). Null when
 * the line between the two nodes is too short to hold it clear of both nodes and their labels;
 * the bar's list and the table still name the edge.
 */
export function edgeSignAt(
  from: { x: number; y: number; reach: number },
  to: { x: number; y: number; reach: number },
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
  return {
    x: (from.x + to.x) / 2 + nx * EDGE_SIGN_OFFSET,
    y: (from.y + to.y) / 2 + ny * EDGE_SIGN_OFFSET,
  };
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
export function DiffMarks({
  canvas,
  ready,
  stage,
  view,
  codes,
  visible,
}: {
  canvas: RefObject<CanvasHandle | null>;
  ready: boolean;
  stage: RefObject<HTMLElement | null>;
  view: GraphView;
  /** Per view node and edge, a `DIFF` code. */
  codes: { nodes: Uint8Array; edges: Uint8Array };
  /** What is drawn (view indexes): marks only for those. */
  visible: { nodes: Uint8Array; edges: Uint8Array };
}) {
  const [marks, setMarks] = useState<{ nodes: Mark[]; lines: Line[]; edges: EdgeSign[] }>({
    nodes: [],
    lines: [],
    edges: [],
  });
  useEffect(() => {
    const handle = canvas.current;
    if (!ready || handle === null) return;
    const read = () => {
      const box = stage.current?.getBoundingClientRect();
      if (box === undefined) return;
      const nodes: Mark[] = [];
      for (let i = 0; i < codes.nodes.length && nodes.length < MAX_DIFF_MARKS; i++) {
        const kind = KIND[codes.nodes[i] ?? 0];
        if (kind === undefined || visible.nodes[i] !== 1) continue;
        const at = handle.targetOf("node", i);
        if (at === null) continue;
        nodes.push({ key: `n${i}`, kind, x: at.x - box.left, y: at.y - box.top, reach: at.reach });
      }
      const lines: Line[] = [];
      const edges: EdgeSign[] = [];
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
        if (removed) lines.push({ key: `e${i}`, x1, y1, x2, y2 });
        else if (kind !== null) {
          const at = edgeSignAt(
            { x: x1, y: y1, reach: from.reach },
            { x: x2, y: y2, reach: to.reach },
          );
          if (at !== null) edges.push({ key: `s${i}`, kind, ...at });
        }
      }
      const next = { nodes, lines, edges };
      setMarks((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    return followCanvas(handle, read);
  }, [canvas, ready, stage, view, codes, visible]);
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
