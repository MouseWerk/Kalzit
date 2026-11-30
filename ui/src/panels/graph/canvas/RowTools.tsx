import { memo, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type FoldLevel, foldLevel } from "./rowFold";
import { ToolStrip, type ToolStripProps } from "./ToolStrip";
import "../graph.css";

type StripData = Omit<ToolStripProps, "narrow" | "tight">;

export interface RowToolsProps extends StripData {
  /** The toolbar row the tools stand in. */
  row: HTMLElement | null;
  /** Even folded the tools do not fit: the row may wrap. Called only on a change. */
  onWrap: (wrap: boolean) => void;
  /** The level the tools fold to, on a change (for tests and the panel's own use). */
  onLevel?: ((level: FoldLevel) => void) | undefined;
}

/** A box's width as laid out, unrounded. */
const widthOf = (element: Element) => element.getBoundingClientRect().width;

/**
 * The canvas tools in the panel's one toolbar row, after a divider (owner decision 2026-11-30).
 * They fold into "More" only as far as the row needs: hidden copies at the full, narrow and tight
 * levels give their widths, the row's other controls the rest (rowFold.ts). They measure again
 * only when a size in the row changes or their own content does, never on every render of the
 * panel: the panel's callbacks are read from a ref, and only the data props count for `memo`.
 */
export const RowTools = memo(RowToolsInner, sameData);

function sameData(before: RowToolsProps, after: RowToolsProps): boolean {
  for (const key of Object.keys(after) as (keyof RowToolsProps)[]) {
    if (typeof after[key] === "function") continue;
    if (!Object.is(before[key], after[key])) return false;
  }
  return Object.keys(before).length === Object.keys(after).length;
}

function RowToolsInner(props: RowToolsProps) {
  const { row, title, tool, locked, searching, history, disabled } = props;
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  // Stable callbacks for the strips, reading the panel's latest ones.
  const handlers = useMemo(
    () => ({
      onTool: (name: Parameters<StripData["onTool"]>[0], lock: boolean) =>
        latest.current.onTool(name, lock),
      onSearch: () => latest.current.onSearch(),
      onUndo: () => latest.current.onUndo(),
      onRedo: () => latest.current.onRedo(),
      onGoTo: (done: number) => latest.current.onGoTo(done),
      onZoom: (factor: number) => latest.current.onZoom(factor),
      onFit: () => latest.current.onFit(),
    }),
    [],
  );
  const strip: StripData = {
    title,
    tool,
    locked,
    searching,
    history,
    ...(disabled === undefined ? {} : { disabled }),
    ...handlers,
  };

  const [level, setLevel] = useState<FoldLevel>("full");
  const levelRef = useRef<FoldLevel>("full");
  const wrapRef = useRef(false);
  const wrapper = useRef<HTMLSpanElement>(null);
  const shown = useRef<HTMLSpanElement>(null);
  const fullProbe = useRef<HTMLSpanElement>(null);
  const narrowProbe = useRef<HTMLSpanElement>(null);
  const tightProbe = useRef<HTMLSpanElement>(null);
  // Bumped when a size in the row changes: the tools measure again.
  const [tick, setTick] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the widths are read from the page; these are what change them
  useLayoutEffect(() => {
    const own = wrapper.current;
    const strip = shown.current;
    const full = fullProbe.current;
    const narrow = narrowProbe.current;
    const tight = tightProbe.current;
    if (row === null || own === null || strip === null || !full || !narrow || !tight) return;
    const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
    let rest = 0;
    for (const child of Array.from(row.children)) {
      if (child === own) continue;
      const width = widthOf(child);
      if (width > 0) rest += width + gap;
    }
    const decided = foldLevel(
      {
        available: widthOf(row),
        rest,
        rule: widthOf(own) - widthOf(strip),
        full: widthOf(full),
        narrow: widthOf(narrow),
        tight: widthOf(tight),
      },
      levelRef.current,
    );
    // Only a change is passed on: an unchanged answer must not render the panel again.
    if (decided.level !== levelRef.current) {
      levelRef.current = decided.level;
      setLevel(decided.level);
      latest.current.onLevel?.(decided.level);
    }
    if (decided.wrap !== wrapRef.current) {
      wrapRef.current = decided.wrap;
      latest.current.onWrap(decided.wrap);
    }
  }, [tick, row, level, title, tool, locked, searching, history, disabled]);

  // A change of the row's size, of any control in it (also one added or removed) or of the
  // tools' own widths lays the tools out again.
  useEffect(() => {
    if (row === null || typeof ResizeObserver === "undefined") return;
    const bump = () => setTick((n) => n + 1);
    const sizes = new ResizeObserver(bump);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(row);
      for (const child of Array.from(row.children)) sizes.observe(child);
      for (const probe of [fullProbe, narrowProbe, tightProbe]) {
        if (probe.current !== null) sizes.observe(probe.current);
      }
    };
    watch();
    const children =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            watch();
            bump();
          });
    children?.observe(row, { childList: true });
    return () => {
      sizes.disconnect();
      children?.disconnect();
    };
  }, [row]);

  // Gone from the row (the table view), the tools leave it unwrapped.
  useEffect(
    () => () => {
      if (wrapRef.current) latest.current.onWrap(false);
    },
    [],
  );

  return (
    <span className="graph__row-tools" ref={wrapper}>
      <span className="graph__toolbar-rule" aria-hidden="true" />
      <span className="graph__row-tools-shown" ref={shown}>
        <ToolStrip {...strip} narrow={level !== "full"} tight={level === "tight"} />
      </span>
      <Probes
        strip={strip}
        full={fullProbe}
        narrow={narrowProbe}
        tight={tightProbe}
        title={title}
        tool={tool}
        locked={locked}
        searching={searching}
        history={history}
        disabled={disabled}
      />
    </span>
  );
}

/**
 * Copies of the tools at each level, never seen nor reached: only their widths are read. They
 * render again only when what they show changes.
 */
const Probes = memo(
  function Probes({
    strip,
    full,
    narrow,
    tight,
  }: {
    strip: StripData;
    full: RefObject<HTMLSpanElement | null>;
    narrow: RefObject<HTMLSpanElement | null>;
    tight: RefObject<HTMLSpanElement | null>;
    title: string;
    tool: StripData["tool"];
    locked: boolean;
    searching: boolean;
    history: StripData["history"];
    disabled: boolean | undefined;
  }) {
    return (
      <span className="graph__row-tools-probe" aria-hidden="true" inert>
        <span ref={full}>
          <ToolStrip {...strip} narrow={false} />
        </span>
        <span ref={narrow}>
          <ToolStrip {...strip} narrow />
        </span>
        <span ref={tight}>
          <ToolStrip {...strip} narrow tight />
        </span>
      </span>
    );
  },
  (before, after) =>
    before.title === after.title &&
    before.tool === after.tool &&
    before.locked === after.locked &&
    before.searching === after.searching &&
    before.history === after.history &&
    before.disabled === after.disabled,
);
