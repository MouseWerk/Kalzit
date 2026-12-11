import { lazy, type Ref, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CameraState } from "sigma/types";
import type { GraphSet } from "../../api/generated/shapes";
import type { MenuVia } from "../../components/pointPlacement";
import { useI18n } from "../../i18n/i18n";
import type { AreaMode } from "./canvas/selection";
import { type GraphPalette, prefersReducedMotion } from "./colors";
import type { DrawStyle, Emphasis } from "./drawing";
import type { DetailLevel } from "./held/detail";
import type { LayoutMode } from "./layoutProtocol";
import { createFrameSource, GuideLayer } from "./layouts/GuideLayer";
import { LayoutWork } from "./layouts/LayoutNotes";
import { type Communities, components } from "./metrics";
import { buildGraphModel, edgeTimes, edgeWidths, GRAPH_COLORS, nodeSizes } from "./model";
import {
  AUTO_CLUSTER_EDGES,
  AUTO_CLUSTER_NODES,
  type ElkSettings,
  type GraphPanelOptions,
} from "./options";
import { labelGroupOf, propertyPaint } from "./paint";
import type { CanvasHandle, CanvasTarget, CanvasTool, NodeMove } from "./SigmaCanvas";
import { labelShapeOf } from "./shapes";
import type { KeepOut } from "./spread";
import type { StyledView } from "./style/apply";
import {
  ELK_NODE_LIMIT,
  type LayoutExtras,
  type LayoutState,
  useGraphLayout,
} from "./useGraphLayout";
import {
  buildView,
  type GraphView,
  type HeldViewInput,
  labelRanks,
  shouldCluster,
  timeSteps,
  type Visibility,
} from "./view";
import "./graph.css";
import { dateTimeFormat } from "../../lib/regionalFormat";

// The graph panel's smaller pieces, compiled by the React Compiler like the rest of the UI;
// the panel's body is in GraphPanelBody.tsx, which the compiler skips (vite.config.ts).

type CanvasModule = typeof import("./SigmaCanvas");

let canvasCode: Promise<CanvasModule> | null = null;
let canvasLoaded: CanvasModule | null = null;

/**
 * Sigma loads with the graph panels, not in the start bundle: it is asked for as soon as their code
 * is there (GraphPanelBody.tsx), so it arrives while the result is read and the nodes are placed,
 * not after them. Each call returns the same load.
 */
export function loadCanvas(): Promise<CanvasModule> {
  canvasCode ??= import("./SigmaCanvas").then((module) => {
    canvasLoaded = module;
    return module;
  });
  return canvasCode;
}

const LazySigmaCanvas = lazy(() =>
  loadCanvas().then((module) => ({ default: module.SigmaCanvas })),
);

type Canvas = typeof LazySigmaCanvas | CanvasModule["SigmaCanvas"];
/** The smallest node of a hierarchy, in px: a leaf stays a node, not a dot. */
export const HIERARCHY_MIN_NODE_SIZE = 7;

/** Turns the panel's results and options into what is drawn; memoized on what each step uses. */
export function useGraph(
  sets: readonly GraphSet[],
  options: GraphPanelOptions,
  mode: LayoutMode,
  /** Whether the panel groups large graphs by label: the network does, in every layout. */
  grouping: boolean,
  open: ReadonlySet<number>,
  unclustered: boolean,
  texts: { cluster: (label: string, members: number) => string; unlabelled: string },
  found: Communities | null,
  /** A held result's groups and bundles in `sets` (board Graph087); they replace the label groups. */
  held: HeldViewInput | null = null,
) {
  const model = useMemo(
    () => buildGraphModel(sets, { nodeLimit: options.nodeLimit, caption: options.caption }),
    [sets, options.nodeLimit, options.caption],
  );
  const parts = useMemo(() => components(model), [model]);
  // In a hierarchy most nodes are leaves of degree one: sized by degree they shrank to dots
  // beside their parents, so the layers start at a size a leaf stays visible at.
  const sizes = useMemo(() => {
    const out = nodeSizes(model, options.sizeBy, options.sizeMin, options.sizeMax);
    return mode === "hierarchy"
      ? out.map((size) => Math.max(size, Math.min(HIERARCHY_MIN_NODE_SIZE, options.sizeMax)))
      : out;
  }, [model, options.sizeBy, options.sizeMin, options.sizeMax, mode]);
  const widths = useMemo(
    () => edgeWidths(model, options.edgeWidthBy),
    [model, options.edgeWidthBy],
  );
  const {
    labelColors,
    labelShapes,
    colorBy,
    colorProperty,
    colorScheme,
    colorRange,
    colorMin,
    colorMax,
  } = options;
  const labelGroup = useMemo(() => labelGroupOf(model, labelColors), [model, labelColors]);
  const labelShape = useMemo(() => labelShapeOf(model, labelShapes), [model, labelShapes]);
  const property = useMemo(
    () =>
      colorBy === "property"
        ? propertyPaint(model, { colorProperty, colorScheme, colorRange, colorMin, colorMax })
        : null,
    [model, colorBy, colorProperty, colorScheme, colorRange, colorMin, colorMax],
  );
  const groups = useMemo(() => {
    if (property !== null) return property.groups;
    const of =
      colorBy === "component"
        ? parts.of
        : colorBy === "community" && found !== null && found.of.length === model.nodes.length
          ? found.of
          : null;
    return Int32Array.from(model.nodes, (node, i) =>
      of === null ? labelGroup(node.label) : (of[i] ?? 0) % GRAPH_COLORS,
    );
  }, [model, parts, found, colorBy, property, labelGroup]);
  const cluster =
    held === null &&
    grouping &&
    !unclustered &&
    shouldCluster(
      options.cluster,
      { nodes: model.nodes.length, edges: model.edges.length },
      { nodes: AUTO_CLUSTER_NODES, edges: AUTO_CLUSTER_EDGES },
    );
  const { cluster: clusterText, unlabelled } = texts;
  const view = useMemo(
    () =>
      buildView(model, {
        sizes,
        widths,
        groups,
        cluster,
        open,
        clusterCaption: clusterText,
        unlabelled,
        labelGroup,
        labelShape,
        held,
      }),
    [
      model,
      sizes,
      widths,
      groups,
      cluster,
      open,
      clusterText,
      unlabelled,
      labelGroup,
      labelShape,
      held,
    ],
  );
  const times = useMemo(
    () => edgeTimes(model, options.timeProperty),
    [model, options.timeProperty],
  );
  const steps = useMemo(() => timeSteps(times), [times]);
  const ranks = useMemo(() => labelRanks(view), [view]);
  return { model, parts, view, times, steps, ranks, property, labelGroup, labelShape };
}

/**
 * The previous list while its items are the same objects: the page around the panel may build
 * the list anew on every render, and the graph should only be rebuilt when a result changed.
 */
export function useSameList<T>(list: readonly T[]): readonly T[] {
  const ref = useRef(list);
  const previous = ref.current;
  const same = previous.length === list.length && previous.every((item, i) => item === list[i]);
  useEffect(() => {
    if (!same) ref.current = list;
  });
  return same ? previous : list;
}

/** Hidden elements carrying the theme colors the renderer reads (colors.ts). */
export function Probes() {
  const names = [
    ...Array.from({ length: GRAPH_COLORS }, (_, i) => `${i + 1}`),
    ...["blues", "gyr", "grays"].flatMap((ramp) =>
      Array.from({ length: 5 }, (_, i) => `${ramp}-${i + 1}`),
    ),
    "neutral",
    "edge",
    "text",
    "bg",
    "active",
    // The status tones of style rules: good, warning, critical (--tone-ok, --tone-warn,
    // --tone-critical), drawn by style/colors.ts.
    "tone-good",
    "tone-warning",
    "tone-critical",
  ];
  return (
    <div className="graph__probes" aria-hidden="true">
      {names.map((name) => (
        <span key={name} className={`graph__probe graph__probe--${name}`} />
      ))}
    </div>
  );
}

interface DrawnGraphProps {
  view: GraphView;
  mode: LayoutMode;
  /** ELK's settings when the panel's hierarchy uses ELK; null for Kalzit's own layout. */
  elk: ElkSettings | null;
  /** What the layout reads besides the view: its plan, the pinned nodes, the seed. */
  extras: LayoutExtras;
  /** Cancels a layout at work, back to the one before; null where there is none to go back to. */
  onCancel: (() => void) | null;
  /** Whether the layout's axes are drawn behind the graph. */
  guideAxes: boolean;
  palette: GraphPalette;
  visibility: Visibility;
  ranks: Int32Array;
  selected: ReadonlySet<number>;
  primary: number | null;
  neighbours: ReadonlySet<number>;
  selectedEdges: ReadonlySet<number>;
  fixed: ReadonlyMap<number, readonly [number, number]>;
  keepOut: readonly KeepOut[];
  tool: CanvasTool;
  draggable: boolean;
  drawStyle: DrawStyle;
  /** What the style rules set, by view index; null without rules. */
  styled: StyledView | null;
  /** A quick action's answer held up, the rest dimmed (drawing.ts). */
  emphasis: Emphasis | null;
  /** What the filter bar dims: 1 where it does not match (drawing.ts). */
  faded: Visibility | null;
  /** Suggested edges by view node indexes (canvas/suggestions.ts). */
  suggested: readonly { source: number; target: number }[];
  showSuggested: boolean;
  onPick: (node: number | null, additive: boolean) => void;
  onPickEdge: (edge: number, additive: boolean) => void;
  onMove: (moves: readonly NodeMove[]) => void;
  onHover: (target: CanvasTarget | null) => void;
  onMenu: (target: CanvasTarget | null, at: { x: number; y: number }, via: MenuVia) => void;
  onArea: (nodes: readonly number[], mode: AreaMode) => void;
  onGestureHint: (gesture: "wheel" | "touch") => void;
  onReady: (ready: boolean) => void;
  camera: { current: CameraState | null };
  /** A held result's detail level and its reports (board Graph087, frames 9 and 10). */
  detail?: DetailLevel | null | undefined;
  onDetail?: ((auto: { level: DetailLevel; inView: number }) => void) | undefined;
  onSlow?: (() => void) | undefined;
  restEdges?: boolean | undefined;
  ref: Ref<CanvasHandle>;
}

/** The drawing with its layout. With reduced motion, nodes jump to where the layout settles. */
export function DrawnGraph({
  view,
  mode,
  elk,
  extras,
  onCancel,
  guideAxes,
  ref,
  drawStyle,
  ...rest
}: DrawnGraphProps) {
  const { t } = useI18n();
  const layout = useGraphLayout(view, mode, elk, extras);
  // The way from the layout to the stage, for the guides behind the canvas (layouts/GuideLayer).
  const [frames] = useState(createFrameSource);
  const reduced = prefersReducedMotion();
  const [shown, setShown] = useState<Float32Array | null>(null);
  const positions = layout.positions;
  // The layout settles visibly for small graphs. With reduced motion, and for large graphs (where
  // each redraw of every node is a noticeable pause), only the start and the end are drawn.
  const progressive = !reduced && view.nodes.length <= PROGRESSIVE_NODES;
  // The canvas component, chosen once (another one would build the renderer anew): the renderer's
  // code itself, taken when it is there instead of suspending for it. A suspended canvas would
  // show only after React's pause for revealing suspended content, about 300 ms after the code
  // arrived. Should the code fail to load, the lazy canvas reports it where it is drawn.
  const [canvas, setCanvas] = useState<{ Canvas: Canvas } | null>(() =>
    canvasLoaded === null ? null : { Canvas: canvasLoaded.SigmaCanvas },
  );
  useEffect(() => {
    if (canvas !== null) return;
    let current = true;
    loadCanvas().then(
      (module) => {
        if (current) setCanvas({ Canvas: module.SigmaCanvas });
      },
      () => {
        if (current) setCanvas({ Canvas: LazySigmaCanvas });
      },
    );
    return () => {
      current = false;
    };
  }, [canvas]);
  useEffect(() => {
    if (positions !== null && (progressive || !layout.running)) {
      setShown(positions);
    } else if (positions !== null) {
      setShown((current) => current ?? positions);
    }
  }, [positions, layout.running, progressive]);
  if (shown === null || shown.length !== view.nodes.length * 2) {
    return null;
  }
  // The nodes are placed and the renderer's code is still on its way: the same note as while a
  // suspended canvas waited for it.
  if (canvas === null) {
    return <p className="panel-empty">{t("common.loading")}</p>;
  }
  const { Canvas } = canvas;
  return (
    <>
      <GuideLayer guides={layout.guides} axes={guideAxes} frames={frames} />
      <Canvas
        ref={ref}
        onFrame={frames.emit}
        view={view}
        positions={shown}
        reducedMotion={reduced}
        drawStyle={drawStyle}
        spread={mode === "force"}
        settling={layout.running}
        {...rest}
      />
      <LayoutNotes
        layout={layout}
        hierarchy={mode === "hierarchy"}
        settling={layout.running && !progressive && layout.work === null}
      />
      <LayoutWork mode={mode} work={layout.work} onCancel={onCancel} />
    </>
  );
}

/** Graphs above this many nodes are drawn when their layout has settled, not while it moves. */
export const PROGRESSIVE_NODES = 2_000;

/**
 * Notes over the drawing, one under the other: the layout still at work (ELK loading and
 * running, or a large graph settling), why ELK's layout is not shown, and edges closing a cycle.
 */
function LayoutNotes({
  layout,
  hierarchy,
  settling,
}: {
  layout: LayoutState;
  hierarchy: boolean;
  settling: boolean;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const lines: string[] = [];
  if (layout.engine === "elk" && layout.running) {
    lines.push(t("graphCanvas.layout.elkRunning"));
  } else if (settling) {
    lines.push(t("graphCanvas.layout.settling"));
  }
  if (layout.notice === "elkFailed") lines.push(t("graphCanvas.layout.elkFailed"));
  if (layout.notice === "elkNoWorker") lines.push(t("graphCanvas.layout.elkNoWorker"));
  if (layout.notice === "elkAboveLimit") {
    lines.push(t("graphCanvas.layout.elkAboveLimit", { limit: number.format(ELK_NODE_LIMIT) }));
  }
  if (hierarchy && layout.reversed > 0) {
    lines.push(t("graph.notice.cycles", { count: number.format(layout.reversed) }));
  }
  if (lines.length === 0) return null;
  return (
    <div className="graph__overlay-note" role="status">
      {lines.map((line) => (
        <p key={line} className="graph__overlay-line">
          {line}
        </p>
      ))}
    </div>
  );
}

/** How long the slider rests before the graph follows it; dragging redraws once, not per step. */
export const SLIDER_DEBOUNCE_MS = 150;

/** The graph at a point in time: edges with a later timestamp are hidden. */
export function TimeSlider({
  steps,
  index,
  onChange,
}: {
  steps: readonly number[];
  index: number | null;
  onChange: (index: number | null) => void;
}) {
  const { t, dateLocale } = useI18n();
  const id = useId();
  const last = steps.length - 1;
  // The slider and its text follow at once; the graph after SLIDER_DEBOUNCE_MS.
  const [moving, setMoving] = useState<number | null>(null);
  useEffect(() => {
    if (moving === null) return;
    const timer = setTimeout(() => {
      onChange(moving >= last ? null : moving);
      setMoving(null);
    }, SLIDER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [moving, last, onChange]);
  const at = moving ?? index ?? last;
  const format = dateTimeFormat(dateLocale, { dateStyle: "medium", timeStyle: "short" });
  const text = format.format(steps[at] ?? 0);
  return (
    <div className="graph__time">
      <label className="graph__time-label" htmlFor={id}>
        {t("graph.time.label")}
      </label>
      <input
        id={id}
        className="graph__time-range"
        type="range"
        min={0}
        max={last}
        step={1}
        value={at}
        aria-valuetext={text}
        onChange={(event) => setMoving(Number(event.currentTarget.value))}
      />
      <output className="graph__time-value" htmlFor={id}>
        {text}
      </output>
    </div>
  );
}
