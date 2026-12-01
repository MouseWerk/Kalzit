import { type PointerEvent, useEffect, useRef, useState } from "react";
import { isComposingKey } from "../../../lib/ime";
import type { Area, AreaMode, Point } from "./selection";
import "./canvas.css";

/**
 * The rectangle and the lasso drawn over the canvas, which gets no pointer meanwhile. The frame
 * exists only while a drag runs: it goes when the button is released (the area then selects),
 * and without selecting on Escape, when the pointer is cancelled or loses its capture, when it
 * leaves the canvas without a capture, and when the window loses the focus. Points stay inside the canvas, so the frame never reaches past it.
 */
export function AreaMarquee({
  tool,
  keyRect,
  corner,
  pointOf,
  onStart,
  onFinish,
}: {
  tool: "rect" | "lasso";
  /** The rectangle drawn with the keyboard, once its first corner is set. */
  keyRect: { from: Point; to: Point } | null;
  /** The keyboard rectangle's moving corner. */
  corner: Point | null;
  /** A pointer position in the canvas's own coordinates. */
  pointOf: (event: { clientX: number; clientY: number }) => Point;
  /** A drag began (the keyboard rectangle gives way to it). */
  onStart: () => void;
  /** A drag ended with the button released: select what the area holds. */
  onFinish: (area: Area, mode: AreaMode) => void;
}) {
  const [area, setArea] = useState<Area | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  // The drag in progress, read by the handlers: a pointer event that arrives before React drew
  // the last change never brings back a frame that already ended.
  const drag = useRef<{ pointer: number; area: Area } | null>(null);

  const show = (next: Area | null) => {
    drag.current = next === null || drag.current === null ? null : { ...drag.current, area: next };
    setArea(next);
  };

  // Escape and a window that loses the focus end the drag without selecting; the listeners are
  // added once per drag, not on every move.
  const active = area !== null;
  useEffect(() => {
    if (!active) return;
    const cancel = () => {
      drag.current = null;
      setArea(null);
    };
    const key = (event: KeyboardEvent) => {
      if (isComposingKey(event) || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", cancel);
    };
  }, [active]);

  const clamped = (event: PointerEvent<SVGSVGElement>): Point => {
    const [x, y] = pointOf(event);
    const box = svgRef.current?.getBoundingClientRect();
    if (box === undefined || box.width === 0 || box.height === 0) return [x, y];
    return [Math.min(box.width, Math.max(0, x)), Math.min(box.height, Math.max(0, y))];
  };

  const drawn = area?.kind === "rect" ? area : keyRect;
  return (
    <svg
      ref={svgRef}
      className="graph__marquee"
      aria-hidden="true"
      data-tool={tool}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current !== null) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const at = clamped(event);
        const next: Area =
          tool === "rect" ? { kind: "rect", from: at, to: at } : { kind: "lasso", points: [at] };
        drag.current = { pointer: event.pointerId, area: next };
        onStart();
        setArea(next);
      }}
      onPointerMove={(event) => {
        const now = drag.current;
        if (now === null || now.pointer !== event.pointerId) return;
        const at = clamped(event);
        if (now.area.kind === "rect") {
          show({ ...now.area, to: at });
          return;
        }
        const last = now.area.points.at(-1) as Point;
        // A point every few px is enough for a lasso.
        if (Math.hypot(at[0] - last[0], at[1] - last[1]) >= 3) {
          show({ kind: "lasso", points: [...now.area.points, at] });
        }
      }}
      onPointerUp={(event) => {
        const now = drag.current;
        if (now === null || now.pointer !== event.pointerId) return;
        drag.current = null;
        setArea(null);
        onFinish(now.area, event.shiftKey ? "add" : event.altKey ? "remove" : "replace");
      }}
      onPointerCancel={() => {
        drag.current = null;
        setArea(null);
      }}
      onPointerLeave={(event) => {
        // With the capture the drag goes on outside (the frame stays inside the canvas, above);
        // without it (a browser that refused it) the release outside would never arrive here, so
        // the drag ends without selecting when the pointer leaves.
        const now = drag.current;
        if (now === null || now.pointer !== event.pointerId) return;
        if (event.currentTarget.hasPointerCapture?.(event.pointerId) === true) return;
        drag.current = null;
        setArea(null);
      }}
      onLostPointerCapture={(event) => {
        // The capture goes after the release too (the frame is gone by then); otherwise the drag
        // was taken away (another window, a system gesture) and ends without selecting.
        if (drag.current?.pointer !== event.pointerId) return;
        drag.current = null;
        setArea(null);
      }}
    >
      {drawn === null ? null : (
        <rect
          className="graph__area"
          x={Math.min(drawn.from[0], drawn.to[0])}
          y={Math.min(drawn.from[1], drawn.to[1])}
          width={Math.abs(drawn.to[0] - drawn.from[0])}
          height={Math.abs(drawn.to[1] - drawn.from[1])}
        />
      )}
      {area?.kind === "lasso" && area.points.length > 1 ? (
        <polygon
          className="graph__area"
          points={area.points.map((point) => `${point[0]},${point[1]}`).join(" ")}
        />
      ) : null}
      {corner === null ? null : (
        <path
          className="graph__area-corner"
          d={`M${corner[0] - 6} ${corner[1]}h12M${corner[0]} ${corner[1] - 6}v12`}
        />
      )}
    </svg>
  );
}
