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

/**
 * The difference on the canvas (board Graph084, frame 6): a sign beside every new ("+"), removed
 * ("−") and changed ("~") node, a dashed outline around a removed node and a dashed line along a
 * removed edge, which the canvas draws faded beneath. Never only by colour: sign and dash say it,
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
  const [marks, setMarks] = useState<{ nodes: Mark[]; lines: Line[] }>({ nodes: [], lines: [] });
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
      for (let i = 0; i < codes.edges.length && lines.length < MAX_DIFF_MARKS; i++) {
        if (codes.edges[i] !== DIFF.removed || visible.edges[i] !== 1) continue;
        const edge = view.edges[i];
        if (edge === undefined) continue;
        const from = handle.targetOf("node", edge.source);
        const to = handle.targetOf("node", edge.target);
        if (from === null || to === null) continue;
        lines.push({
          key: `e${i}`,
          x1: from.x - box.left,
          y1: from.y - box.top,
          x2: to.x - box.left,
          y2: to.y - box.top,
        });
      }
      setMarks((current) =>
        JSON.stringify(current) === JSON.stringify({ nodes, lines }) ? current : { nodes, lines },
      );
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
            {mark.kind === "added" ? "+" : mark.kind === "removed" ? "−" : "~"}
          </text>
        </g>
      ))}
    </svg>
  );
}
