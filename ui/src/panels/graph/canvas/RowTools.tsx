import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type FoldLevel, foldLevel } from "./rowFold";
import { ToolStrip, type ToolStripProps } from "./ToolStrip";
import "../graph.css";

/**
 * The canvas tools in the panel's one toolbar row, after a divider (owner decision 2026-11-30).
 * They fold into "More" only as far as the row needs: hidden copies at the full and narrow levels
 * give their widths, the row's other controls the rest (rowFold.ts).
 */
export function RowTools({
  row,
  onWrap,
  ...strip
}: Omit<ToolStripProps, "narrow" | "tight"> & {
  /** The toolbar row the tools stand in. */
  row: HTMLElement | null;
  /** Even folded the tools do not fit: the row may wrap. */
  onWrap: (wrap: boolean) => void;
}) {
  const [level, setLevel] = useState<FoldLevel>("full");
  const levelRef = useRef<FoldLevel>("full");
  const wrapRef = useRef(false);
  const wrapper = useRef<HTMLSpanElement>(null);
  const shown = useRef<HTMLSpanElement>(null);
  const probes = {
    full: useRef<HTMLSpanElement>(null),
    narrow: useRef<HTMLSpanElement>(null),
    tight: useRef<HTMLSpanElement>(null),
  };
  const [tick, setTick] = useState(0);

  useLayoutEffect(() => {
    void tick;
    const own = wrapper.current;
    const strip = shown.current;
    const full = probes.full.current;
    const narrow = probes.narrow.current;
    const tight = probes.tight.current;
    if (row === null || own === null || strip === null || !full || !narrow || !tight) return;
    const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
    let rest = 0;
    for (const child of Array.from(row.children)) {
      if (child === own || !(child instanceof HTMLElement) || child.offsetWidth === 0) continue;
      rest += child.offsetWidth + gap;
    }
    const decided = foldLevel(
      {
        available: row.clientWidth,
        rest,
        rule: own.offsetWidth - strip.offsetWidth,
        full: full.offsetWidth,
        narrow: narrow.offsetWidth,
        tight: tight.offsetWidth,
      },
      levelRef.current,
    );
    // Only a change is passed on: an unchanged answer must not render the panel again.
    if (decided.level !== levelRef.current) {
      levelRef.current = decided.level;
      setLevel(decided.level);
    }
    if (decided.wrap !== wrapRef.current) {
      wrapRef.current = decided.wrap;
      onWrap(decided.wrap);
    }
  });

  // A change of the row's size lays the tools out again.
  useEffect(() => {
    if (row === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setTick((n) => n + 1));
    observer.observe(row);
    return () => observer.disconnect();
  }, [row]);

  return (
    <span className="graph__row-tools" ref={wrapper}>
      <span className="graph__toolbar-rule" aria-hidden="true" />
      <span className="graph__row-tools-shown" ref={shown}>
        <ToolStrip {...strip} narrow={level !== "full"} tight={level === "tight"} />
      </span>
      {/* Copies at each level, never seen nor reached: only their widths are read. */}
      <span className="graph__row-tools-probe" aria-hidden="true" inert>
        <span ref={probes.full}>
          <ToolStrip {...strip} narrow={false} />
        </span>
        <span ref={probes.narrow}>
          <ToolStrip {...strip} narrow />
        </span>
        <span ref={probes.tight}>
          <ToolStrip {...strip} narrow tight />
        </span>
      </span>
    </span>
  );
}
