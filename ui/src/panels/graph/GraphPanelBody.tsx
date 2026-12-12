import {
  type KeyboardEvent,
  type ReactNode,
  Suspense,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CameraState } from "sigma/types";
import type { StepKind } from "../../analysis/steps";
import { Button } from "../../components/Button";
import type { MenuOpening } from "../../components/ContextMenu";
import { LazyPiece, pieceSource } from "../../components/LazyPiece";
import type { MenuVia } from "../../components/pointPlacement";
import type { GraphExplainTarget } from "../../features/ai/calls";
import { ExplainButton, useGraphExplain } from "../../features/ai/graph/GraphExplain";
import { SEQUENCE_MS } from "../../features/dashboards/timeShortcuts";
import { noticeText } from "../../features/datasources/reasons";
import type { ExplorationShareDialogProps } from "../../features/sharing/ExplorationShareDialog";
import { translate, useI18n } from "../../i18n/i18n";
import { isComposingKey } from "../../lib/ime";
import { useEscapeLayer } from "../../lib/layers";
import { matchesShortcut, shortcutSpoken } from "../../shortcuts/registry";
import { useLinkValues } from "../DataLinkViews";
import { isMultiVariable, setVariableFromClick, setVariableValues, usePanelHost } from "../host";
import {
  selectionValues as interplayValues,
  MAX_SELECTION_VALUES,
  markedNodes,
  nodeKeyPairs,
} from "../interplay/model";
import { useInterplay } from "../interplay/useInterplay";
import type { PanelGraph, PanelProps } from "../types";
import { missingText } from "./ActionViews";
import { edgeActions, nodeActions, runAction } from "./actions";
import { canOpenAsQuery, explorationQuery, MAX_QUERY_NODES, propertyText } from "./adapter";
import {
  HiddenList,
  NoteMarks,
  PinMarks,
  type Placeholder,
  Placeholders,
  SelectionBar,
} from "./canvas/CanvasParts";
import { CanvasContextMenu, type CanvasMenu, type CanvasMenuEntry } from "./canvas/ContextMenu";
import { CARD_DELAY_MS } from "./canvas/cardContent";
import { EdgeSheet } from "./canvas/EdgeSheet";
import {
  hide as hideIn,
  pinUpTo,
  release as releaseIn,
  show as showIn,
  stateFromEdits,
} from "./canvas/edits";
import { InfoCard } from "./canvas/InfoCard";
import {
  edgeIdOf,
  edgeIndex,
  fixedIndexes,
  hiddenIndexes,
  idsOf,
  nodeIndexOf,
} from "./canvas/indexes";
import { canvasKey, pressOf, timeSequence } from "./canvas/keys";
import {
  MINIMAP_HEIGHT,
  MINIMAP_MIN_HEIGHT,
  MINIMAP_MIN_WIDTH,
  MINIMAP_WIDTH,
  Minimap,
} from "./canvas/Minimap";
import { usePointerFocusMark } from "./canvas/pointerFocus";
import { QuickBar, QuickSheet, useAnswerEscape, useQuickActions } from "./canvas/QuickActions";
import { adopted, topProperty, topStep } from "./canvas/quickSteps";
import { RowTools } from "./canvas/RowTools";
import { SearchBox } from "./canvas/SearchBox";
import { DEFAULT_SCOPE, type SearchHit, type SearchScope, searchGraph } from "./canvas/search";
import {
  type AreaMode,
  allNodes,
  applyArea,
  edgesOfType,
  edgesWithin,
  inverted,
  neighboursOf,
  shownCounts,
  withoutHidden,
} from "./canvas/selection";
import { useBoxSize } from "./canvas/useBoxSize";
import { useHistory } from "./canvas/useHistory";
import { useViewEdits } from "./canvas/useViewEdits";
import { type GraphPalette, readPalette, useThemeVersion } from "./colors";
import { hierarchyElk, useViewDirection } from "./direction";
import type { DrawStyle, Emphasis } from "./drawing";
import { ExplorerBar } from "./ExplorerBar";
import type {
  DifferenceDialogProps,
  ExplorationMenuProps,
  ExplorationNoticesProps,
  NodeNotesProps,
  NotesDialogProps,
  NotesSourceProps,
  SnapshotDifference,
} from "./exploration/ExplorationParts";
import { noteMatches } from "./exploration/model";
import { useExploration } from "./exploration/useExploration";
import { useExplorerOnOpen } from "./exploration/useExplorerOnOpen";
import { type ExportOpen, GraphExport } from "./export/GraphExport";
import {
  evaluateFilters,
  fadedOf,
  filterCatalog,
  keepMatched,
  matchedInView,
} from "./filters/evaluate";
import { FilterBar } from "./filters/FilterBar";
import { FilterHelp } from "./filters/FilterHelp";
import { type GraphFilterSet, writeFilterSet } from "./filters/model";
import { useFilterLimits, useGraphFilters } from "./filters/useGraphFilters";
import { GraphState } from "./GraphState";
import { GraphTable } from "./GraphTable";
import { type GraphDisplay, GraphToolbar, TOOLBAR_DIRECTIONS } from "./GraphToolbar";
import { DetailMenu, NARROW_STAGE_PX, SlowHint, useHeldDetail } from "./held/DetailControl";
import type { HeldCanvas } from "./held/heldView";
import {
  capValues,
  labelCounts,
  nodeIds,
  onlySelection,
  type PinnedNode,
  pinnedGraph,
  pinOf,
  selectionValues,
  withoutLabels,
} from "./inspect";
import { Legend } from "./Legend";
import type { LayoutMode } from "./layoutProtocol";
import { HIERARCHY_NODE_LIMIT, type LayoutSettings } from "./layouts/inputs";
import { placedText, refusedText } from "./layouts/LayoutNotes";
import { useLayoutChoice, useLayoutPlans } from "./layouts/useLayout";
import { COMMUNITY_LIMIT, type Communities, communities, communitiesFrom } from "./metrics";
import type { GraphModel, ModelNode } from "./model";
import { NodeSheet, type PinEntry } from "./NodeSheet";
import {
  AUTO_CLUSTER_EDGES,
  AUTO_CLUSTER_NODES,
  canRearrange,
  edgeLabelsOn,
  type GraphPanelOptions,
} from "./options";
import type { PropertyPaint } from "./paint";
import type { PinnedPositions } from "./pinned";
import { countText } from "./plural";
import type { CanvasHandle, CanvasTarget, CanvasTool, NodeMove } from "./SigmaCanvas";
import { useShortPanel } from "./shortPanel";
import type { KeepOut } from "./spread";
import { usePanelStyle } from "./style/usePanelStyle";
import type { DiffMarksProps } from "./timebar/DiffMarks";
import { diffFaded, diffInView, diffVisibility, timeDiff } from "./timebar/diff";
import {
  activeSource,
  barFilterOf,
  barRange,
  sourceKey,
  type TimeBarSettings,
  withBarRange,
  withDefaultSource,
  writeTimeBar,
} from "./timebar/model";
import type { BarRange, TimeBarProps, TimeChange } from "./timebar/TimeBar";
import { TimeHelp } from "./timebar/TimeHelp";
import { useTimeBar } from "./timebar/useTimeBar";
import type { Explorer, ExplorerStep } from "./useExplorer";
import { type LayoutExtras, warmLayoutWorker } from "./useGraphLayout";
import { allVisible, nodeIdOfKey, type ViewEdge, type ViewNode, visibleAt } from "./view";
import { MAX_VIEW_IDS, usePanelViewState } from "./viewState";
import "./graph.css";
import "../panels.css";
import { Kbd } from "../../components/Kbd";
import { isInsideSelectPopup } from "../../components/Select";
import {
  DrawnGraph,
  loadCanvas,
  Probes,
  TimeSlider,
  useGraph,
  useSameList,
} from "./GraphPanelParts";

/**
 * The time bar's code (the bar, its menus, "Als Zeit lesen…", playback) loads after the panel
 * drew, not with it: every graph panel has the Time button, few open the bar, and the panel's
 * own chunk is what a dashboard waits for before the graph shows. A panel starts the import once
 * it is drawn, so the bar is there by the time it is opened. The bar, its tip and the
 * difference's marks come in one chunk (timebar/pieces.ts).
 */
const TIME_PIECES = () => import("./timebar/pieces");

const TIME_BAR = pieceSource<TimeBarProps>(() =>
  TIME_PIECES().then((module) => ({ default: module.TimeBar })),
);

/**
 * The exploration's parts (board Graph084, frames 11 to 17: its menu, notices, notes, snapshot
 * and difference) load after the panel drew, like the time bar, and only where the page offers
 * an exploration (Explore, a saved analysis's page).
 */
const EXPLORATION_PIECES = () => import("./exploration/pieces");
const EXPLORATION_MENU = pieceSource<ExplorationMenuProps>(() =>
  EXPLORATION_PIECES().then((module) => ({ default: module.ExplorationMenu })),
);
const EXPLORATION_NOTICES = pieceSource<ExplorationNoticesProps>(() =>
  EXPLORATION_PIECES().then((module) => ({ default: module.ExplorationNotices })),
);
const NOTES_DIALOG = pieceSource<NotesDialogProps>(() =>
  EXPLORATION_PIECES().then((module) => ({ default: module.NotesDialog })),
);
// It speaks with the sharing texts and the exploration's: both areas before it loads.
const SHARE_DIALOG = pieceSource<ExplorationShareDialogProps>(() =>
  import("../../features/sharing/ExplorationShareDialog").then((module) => ({
    default: module.ExplorationShareDialog,
  })),
);
const SNAPSHOT_DIFFERENCE = pieceSource<{
  difference: SnapshotDifference;
  onEnd: () => void;
}>(() => EXPLORATION_PIECES().then((module) => ({ default: module.SnapshotDifferenceNotice })));
const NOTES_SOURCE = pieceSource<NotesSourceProps>(() =>
  EXPLORATION_PIECES().then((module) => ({ default: module.NotesSource })),
);
const NODE_NOTES = pieceSource<NodeNotesProps>(() =>
  EXPLORATION_PIECES().then((module) => ({ default: module.NodeNotes })),
);
const DIFFERENCE_DIALOG = pieceSource<DifferenceDialogProps>(() =>
  EXPLORATION_PIECES().then((module) => ({ default: module.DifferenceDialog })),
);

/** Whether this browser can draw with WebGL 2, which the renderer needs. */
function canDraw(): boolean {
  if (typeof document === "undefined" || /jsdom/i.test(navigator.userAgent)) {
    return false;
  }
  try {
    return document.createElement("canvas").getContext("webgl2") !== null;
  } catch {
    return false;
  }
}

const DRAWABLE = canDraw();
// The renderer's code loads alongside the result, not once the first graph is ready to draw; a
// failed load shows where the canvas is drawn (its lazy component asks again for the same load).
// The layout worker starts alongside too (useGraphLayout.ts says why).
if (DRAWABLE) {
  loadCanvas().catch(() => {});
  warmLayoutWorker();
}

/**
 * The first time the time bar opens, how to use it (board Graph084, frame 25); the account's
 * "Show tips" decides. Drawn only for a signed-in person (a public link has none). Loads with the
 * bar (TIME_BAR).
 */
const TIME_TIP = pieceSource<{ userId: string }>(() =>
  TIME_PIECES().then((module) => ({ default: module.TimeTip })),
);

/** The difference's marks on the drawing, only in the difference mode; loads with the bar. */
const DIFF_MARKS = pieceSource<DiffMarksProps>(() =>
  TIME_PIECES().then((module) => ({ default: module.DiffMarks })),
);
/** Keys that only modify another: pressed alone they do nothing, so a playback goes on. */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Shift", "Control", "Alt", "Meta"]);

/**
 * A hierarchy lays out at most this many drawn nodes, in the layout worker (Graph081 board,
 * frame 14); beyond it the hierarchy panel offers the network instead (Graph board, frame 3).
 */
export const HIERARCHY_LIMIT = HIERARCHY_NODE_LIMIT;

export interface GraphPanelProps extends PanelProps<GraphPanelOptions> {
  mode: LayoutMode;
}

const NO_STEPS: readonly ExplorerStep[] = [];
const NO_PINS: ReadonlyMap<string, PinnedNode> = new Map();

interface BodyProps extends GraphPanelProps {
  graphs: readonly PanelGraph[];
  explorer: Explorer | null;
  /**
   * A held result's overview (board Graph087): its groups and bundles are in `graphs`; opening,
   * closing and pulling nodes out ask the server through these.
   */
  held?: HeldCanvas | null | undefined;
}

/**
 * The graph panel itself: drawing, selection, sheets, explorer, time bar, filters and exploration.
 *
 * Compiled by the React Compiler in the dev server and the build; unit tests skip it
 * (vite.config.ts, NOT_COMPILED_IN_TESTS), since compiling it takes about 7 s per cold transform.
 * The compiler leaves a function as written when it finds one thing it cannot keep, so keep it
 * compiling: declare a value before any function above it reads it, keep refs out of what render
 * reads (no `ref.current = ...` in render, no `ref={size.measure}` on an object whose size render
 * reads), and build menu entries as one array rather than pushing closures into it.
 */
export function GraphPanelBody({
  graphs,
  options,
  title,
  mode,
  explorer,
  timeRange,
  held = null,
}: BodyProps) {
  const { t, language } = useI18n();
  const host = usePanelHost();
  const linkValues = useLinkValues();
  const hintId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<CanvasHandle>(null);
  // Whether the lazily loaded canvas is there: the minimap and the pin marks follow it then.
  const [canvasReady, setCanvasReady] = useState(false);

  // The camera outlives the canvas: a view with other nodes (a loaded neighbourhood, an opened
  // group) draws in a new one, and the zoom and centre stay where the user left them.
  const camera = useRef<CameraState | null>(null);
  const number = new Intl.NumberFormat(language);
  const [display, setDisplay] = useState<GraphDisplay>(DRAWABLE ? "graph" : "table");
  // The hierarchy's direction, chosen per view; it starts where the panel's options put it.
  const [direction, setDirection] = useViewDirection(options.elkDirection);
  // The explorer is the viewer's: on as the panel says, switched for this view only; an open
  // exploration draws its steps whether or not it is on.
  const [exploring, setExploring] = useState(options.explorer);
  const explorationHost = host.exploration;
  const explorationOpen = explorationHost !== undefined && explorationHost.stored !== undefined;
  const [explorationDialog, setExplorationDialog] = useState<
    "notes" | "org" | "snapshot" | "difference" | null
  >(null);
  // Bumped to put the focus into the note field of the node sheet (Shift+N, "Notiz").
  const [noteFocus, setNoteFocus] = useState(0);
  // Selected view keys in the order they were selected; the cursor is the node the keyboard
  // moves from and the details are of.
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(true);
  const [only, setOnly] = useState(false);
  const [hiddenLabels, setHiddenLabels] = useState<ReadonlySet<string>>(new Set());
  // The history of the view (Graph 0.8.1 board, frame 6) and what the person changed about it:
  // pinned nodes with their places, and what they hid. In the panel editor the pinned nodes are
  // the panel's options, saved for everyone.
  const history = useHistory();
  // A held result's group steps (open, close, pull out) are steps of this history too, so Ctrl+Z
  // takes them back like every step on the canvas (board Graph087, frames 6 and 25).
  const heldRecorder = held?.setRecorder;
  useEffect(() => {
    if (heldRecorder === undefined) return;
    heldRecorder((label, undo, redo) => history.record(label, undo, redo));
    return () => heldRecorder(null);
  });
  const editOptions = host.editOptions;
  // The layout shown: the panel's until the viewer picks another in the layout menu; in the
  // panel editor a pick is written to the panel's options.
  const choice = useLayoutChoice(
    options,
    mode,
    editOptions === undefined ? undefined : (patch) => editOptions({ ...options, ...patch }),
  );
  const layout = choice.settings.mode;
  const viewEdits = useViewEdits({
    panel: options.pinned,
    editOptions:
      editOptions === undefined ? undefined : (pinned) => editOptions({ ...options, pinned }),
    record: (label, undo, redo) => history.record(label, undo, redo),
  });
  const pins = viewEdits.ids;
  // The pinned nodes as the layouts read them (pinned.ts): a change of layout releases them
  // (`releaseAll`).
  const pinnedPlaces: PinnedPositions = viewEdits.places;
  // The filter bar (board Graph084, frames 8 to 10): the panel's filters in the panel editor, the
  // viewer's own while viewing a dashboard, the analysis's in Explore (decision 10).
  const filterLimits = useFilterLimits(host.orgId);
  const panelFiltersText = options.filters === undefined ? "" : JSON.stringify(options.filters);
  const panelFilters = useMemo(
    () => (panelFiltersText === "" ? undefined : (JSON.parse(panelFiltersText) as GraphFilterSet)),
    [panelFiltersText],
  );
  const keepViewOptions = host.keepViewOptions;
  // In the panel editor the filters and the time bar may change in one step (a range is a
  // filter): each change builds on the one before, not on the options of the last render.
  const optionsNow = useRef(options);
  useEffect(() => {
    optionsNow.current = options;
  }, [options]);
  function editPanelOptions(patch: Partial<GraphPanelOptions>) {
    if (editOptions === undefined) return;
    optionsNow.current = { ...optionsNow.current, ...patch };
    editOptions({ ...optionsNow.current });
  }
  const filters = useGraphFilters({
    panel: panelFilters,
    editPanel:
      editOptions === undefined
        ? undefined
        : (next) => editPanelOptions({ filters: writeFilterSet(next) }),
    keepView:
      keepViewOptions === undefined
        ? undefined
        : (next) => keepViewOptions({ filters: writeFilterSet(next) }),
    record: (label, undo, redo) => history.record(label, undo, redo),
  });
  const restoreFilters = filters.restore;
  // The time bar (board Graph084, frames 2 to 7): its settings kept where the filters are; its
  // range is a filter of the set ("one filter, two views", decision 5).
  const panelTimeBarText = options.timeBar === undefined ? "" : JSON.stringify(options.timeBar);
  const panelTimeBar = useMemo(
    () => (panelTimeBarText === "" ? undefined : (JSON.parse(panelTimeBarText) as TimeBarSettings)),
    [panelTimeBarText],
  );
  const timeBarState = useTimeBar({
    panel: panelTimeBar,
    editPanel:
      editOptions === undefined
        ? undefined
        : (next) => editPanelOptions({ timeBar: writeTimeBar(next) }),
    keepView:
      keepViewOptions === undefined
        ? undefined
        : (next) => keepViewOptions({ timeBar: writeTimeBar(next) }),
    record: (label, undo, redo) => history.record(label, undo, redo),
  });
  const restoreTimeBar = timeBarState.restore;
  // The bar shows once a source is set up, or as the person opened or closed it (T).
  const [timeBarOpen, setTimeBarOpen] = useState<boolean | null>(null);
  // A held result's filters and time bar are its own, worked out on the server (held/HeldFilters):
  // these bars work on loaded nodes.
  const timeBarShown = held === null && (timeBarOpen ?? timeBarState.bar.sources.length > 0);
  const [timeFocus, setTimeFocus] = useState(0);
  // A range under way (dragging, playing): drawn at once, kept when it ends.
  const [timePreview, setTimePreview] = useState<BarRange | null>(null);
  const [playing, setPlaying] = useState(false);
  const [onlyChanges, setOnlyChanges] = useState(false);
  // The bar shows while filters are set, or as the person opened or closed it (Shift+F).
  const [filterBarOpen, setFilterBarOpen] = useState<boolean | null>(null);
  const filterBarShown = held === null && (filterBarOpen ?? filters.set.filters.length > 0);
  const [filterFocus, setFilterFocus] = useState(0);
  // Each pinned node as it was when pinned (kept while its step is gone).
  const [pinned, setPinned] = useState<ReadonlyMap<string, PinnedNode>>(NO_PINS);
  // Selected edges (view keys); the edge whose sheet is open; the tool on the canvas.
  const [edgeSelection, setEdgeSelection] = useState<readonly string[]>([]);
  const [sheetEdge, setSheetEdge] = useState<string | null>(null);
  const [tool, setTool] = useState<{ name: CanvasTool; locked: boolean }>({
    name: "pointer",
    locked: false,
  });
  // The info card (after the pointer rested), the open context menu, the search, the minimap
  // (null: as the panel's size suggests) and the walk along a node's edges (K).
  const [card, setCard] = useState<CanvasTarget | null>(null);
  const [menu, setMenu] = useState<CanvasMenu | null>(null);
  const menuReturn = useRef<HTMLElement | null>(null);
  // The export dialog that is open: from the export menu or a context menu (export/).
  const [exportOpen, setExportOpen] = useState<ExportOpen>(null);
  const [search, setSearch] = useState<{
    query: string;
    scope: SearchScope;
    current: number;
  } | null>(null);
  const [minimap, setMinimap] = useState<boolean | null>(null);
  const [showPins, setShowPins] = useState(false);
  // The walk along edges (K) or along the bundles of a held result (B, with their `list`).
  const [edgeWalk, setEdgeWalk] = useState<{
    node: number;
    at: number;
    list?: readonly number[];
  } | null>(null);
  // Taken apart: an object whose `measure` is given as a ref counts as a ref for the React
  // Compiler, and reading its size during render would then keep the panel uncompiled.
  const { measure: measureStage, width: stageWidth, height: stageHeight } = useBoxSize();
  // The minimap starts folded in small panels (frame 6); M and its button switch it.
  const minimapSmall =
    stageWidth > 0 && (stageWidth < MINIMAP_MIN_WIDTH || stageHeight < MINIMAP_MIN_HEIGHT);
  const minimapOpen = minimap ?? !minimapSmall;
  const narrowStage = stageWidth > 0 && stageWidth < NARROW_STAGE_PX;
  // Whether the focus is inside the panel; Escape clears the selection only then.
  const rootRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const short = useShortPanel(rootRef);
  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    const onIn = () => setFocused(true);
    const onOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (!(next instanceof Node && (root.contains(next) || isInsideSelectPopup(next)))) {
        setFocused(false);
      }
    };
    root.addEventListener("focusin", onIn);
    root.addEventListener("focusout", onOut);
    return () => {
      root.removeEventListener("focusin", onIn);
      root.removeEventListener("focusout", onOut);
    };
  }, []);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [unclustered, setUnclustered] = useState(false);
  const [timeIndex, setTimeIndex] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [gestureHint, setGestureHint] = useState<"wheel" | "touch" | null>(null);
  const [found, setFound] = useState<Communities | null>(null);
  const themeVersion = useThemeVersion();
  const [palette, setPalette] = useState<GraphPalette | null>(null);

  const explorerOn = explorer !== null && exploring && explorer.unavailable === null;
  const steps = explorer !== null && (explorerOn || explorationOpen) ? explorer.steps : NO_STEPS;
  // Pins kept from an earlier visit show whether or not the explorer is on.
  const restored = explorer?.restored ?? null;
  const fromResults = useSameList([
    ...graphs.map((g) => g.graph),
    ...steps.map((s) => s.graph),
    ...(restored === null ? [] : [restored]),
  ]);
  // The panel's own result: a data file holds only its nodes, not those the explorer loaded.
  // Read only while an export dialog is open (the only place that uses it): the ids of up to
  // 100,000 nodes are not worth working out before the first drawing.
  const ownGraphs = useSameList(graphs.map((g) => g.graph));
  const exporting = exportOpen !== null;
  const own = useMemo(() => (exporting ? nodeIds(ownGraphs) : undefined), [exporting, ownGraphs]);
  // Pinned nodes stay when their step is taken back; edges only to nodes still there.
  const pinSet = useMemo(() => {
    const kept = new Map<string, PinnedNode>();
    for (const id of pins) {
      const pin = pinned.get(id);
      if (pin !== undefined) kept.set(id, pin);
    }
    // The ids of every result (up to 100,000) only where there are pins to place among them.
    return kept.size === 0 ? null : pinnedGraph(kept, nodeIds(fromResults));
  }, [pins, pinned, fromResults]);
  const sets = useMemo(
    () => (pinSet === null ? fromResults : [...fromResults, pinSet]),
    [fromResults, pinSet],
  );
  // Stable per language, so the view is not rebuilt on every render.
  const texts = useMemo(() => {
    const format = new Intl.NumberFormat(language);
    return {
      cluster: (label: string, members: number) =>
        translate(language, "graph.cluster.caption", { label, count: format.format(members) }),
      unlabelled: translate(language, "graph.cluster.unlabelled"),
    };
  }, [language]);
  const graph = useGraph(
    sets,
    options,
    layout,
    mode === "force",
    open,
    unclustered,
    texts,
    found,
    held?.view ?? null,
  );
  const { model, parts, view, times, ranks, labelGroup, labelShape } = graph;
  // A held result's detail levels and the frame-rate hint (board Graph087, frames 9 and 10);
  // under 280 px no hint floats over the canvas (frame 15).
  const heldDetail = useHeldDetail(view.edges.length);
  // What the chosen layout reads from the result, and the layout drawn: the panel's own while
  // the chosen one cannot apply (no coordinates, no times, too many nodes for a hierarchy).
  const plans = useLayoutPlans(model, view, choice, mode, language);
  const drawnLayout = plans.effective;
  const hierarchyTooLarge =
    mode === "hierarchy" && layout === "hierarchy" && plans.chosen.reason === "tooLarge";

  // Larger graphs from one Neo4j or Memgraph source the viewer may query: the database's own
  // algorithm (GDS, MAGE), when it has one.
  const databaseSource =
    explorer !== null &&
    explorer.unavailable === null &&
    graphs.every((g) => g.datasourceId === explorer.datasourceId)
      ? explorer.datasourceId
      : null;
  const [fromDatabase, setFromDatabase] = useState(false);
  const askDatabase = useEffectEvent((ids: string[], signal: AbortSignal) =>
    explorer === null ? Promise.resolve(null) : explorer.communities(ids, signal),
  );

  // Communities in the browser for graphs small enough to compute them without a noticeable
  // pause; above that by the database where it can, else none.
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    setFound(null);
    setFromDatabase(false);
    if (model.nodes.length <= COMMUNITY_LIMIT) {
      void communities(model).then((result) => {
        if (current) setFound(result);
      });
    } else if (databaseSource !== null) {
      void askDatabase(
        model.nodes.map((node) => node.id),
        controller.signal,
      ).then((assigned) => {
        if (current && assigned !== null && assigned.size > 0) {
          setFound(communitiesFrom(model, assigned));
          setFromDatabase(true);
        }
      });
    }
    return () => {
      current = false;
      controller.abort();
    };
  }, [model, databaseSource]);

  // Colors of the theme, read again when it changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: themeVersion only triggers a new read
  useEffect(() => {
    if (stageRef.current !== null) setPalette(readPalette(stageRef.current));
  }, [themeVersion, display, hierarchyTooLarge]);

  useEffect(() => {
    if (gestureHint === null) return;
    const timer = setTimeout(() => setGestureHint(null), 2_000);
    return () => clearTimeout(timer);
  }, [gestureHint]);

  const viewIndex = useMemo(() => new Map(view.nodes.map((node, i) => [node.key, i])), [view]);
  const selectedList = useMemo(
    () => selection.flatMap((key) => (viewIndex.has(key) ? [viewIndex.get(key) as number] : [])),
    [selection, viewIndex],
  );
  const selected = useMemo(() => new Set(selectedList), [selectedList]);
  const cursorIndex = cursor === null ? null : (viewIndex.get(cursor) ?? null);
  const primary =
    cursorIndex !== null && selected.has(cursorIndex) ? cursorIndex : (selectedList.at(-1) ?? null);

  const edgeViewIndex = useMemo(() => new Map(view.edges.map((edge, i) => [edge.key, i])), [view]);
  const selectedEdges = useMemo(
    () =>
      new Set(
        edgeSelection.flatMap((key) =>
          edgeViewIndex.has(key) ? [edgeViewIndex.get(key) as number] : [],
        ),
      ),
    [edgeSelection, edgeViewIndex],
  );
  const sheetEdgeIndex = sheetEdge === null ? null : (edgeViewIndex.get(sheetEdge) ?? null);

  const { hidden: hiddenIds, hiddenEdges: hiddenEdgeIds } = viewEdits.edits;
  // What is hidden in this result is listed and counted; entries for nodes and edges the result
  // no longer has rest, counted apart, until they come back.
  const edgeById = useMemo(() => edgeIndex(model), [model]);
  const hiddenHere = useMemo(
    () => ({
      nodes: hiddenIds.filter((id) => model.index.has(id)),
      edges: hiddenEdgeIds.filter((id) => edgeById.has(id)),
    }),
    [model, edgeById, hiddenIds, hiddenEdgeIds],
  );
  const hiddenResting =
    hiddenIds.length + hiddenEdgeIds.length - hiddenHere.nodes.length - hiddenHere.edges.length;
  const hiddenEntries = [
    ...hiddenHere.nodes.map((id) => ({ id, caption: hiddenCaption(id, "node") })),
    ...hiddenHere.edges.map((id) => ({ id, caption: hiddenCaption(id, "edge") })),
  ];
  const hidden = useMemo(
    () => hiddenIndexes(model, view, hiddenIds, hiddenEdgeIds),
    [model, view, hiddenIds, hiddenEdgeIds],
  );
  const timeAt = timeIndex === null ? null : (graph.steps[timeIndex] ?? null);
  // What the time slider and the legend leave, before the person's hiding: the counts of
  // "10 of 15 nodes visible" count from here.
  const unhidden = useMemo(() => {
    const atTime = timeAt === null ? allVisible(view) : visibleAt(model, view, times, timeAt);
    return withoutLabels(model, view, atTime, hiddenLabels);
  }, [model, view, times, timeAt, hiddenLabels]);
  // What the filters let through, on the loaded result (filters/evaluate.ts).
  const filterEntries = useMemo(() => filterCatalog(model), [model]);
  // The time bar with a source picked from the result while none is set up.
  const timeBar = useMemo(
    () => withDefaultSource(timeBarState.bar, filterEntries),
    [timeBarState.bar, filterEntries],
  );
  const timeSource = activeSource(timeBar);
  const dashboardRange = timeRange ?? null;
  const timeFollowing =
    timeBar.followDashboard && dashboardRange !== null && timeSource !== undefined;
  // The set in effect: the bar's range under way, or the dashboard's when the bar follows it.
  const effectiveSet = useMemo(() => {
    if (timeSource === undefined || timeBar.mode === "difference") return filters.set;
    const range = timeFollowing ? dashboardRange : timePreview;
    return range === null ? filters.set : withBarRange(filters.set, timeSource, range);
  }, [filters.set, timeSource, timeBar.mode, timeFollowing, dashboardRange, timePreview]);
  const filterOutcome = useMemo(() => evaluateFilters(model, effectiveSet), [model, effectiveSet]);
  const timeRangeShown: BarRange =
    timeSource === undefined
      ? {}
      : timeFollowing && dashboardRange !== null
        ? dashboardRange
        : (timePreview ?? barRange(filters.set, timeSource));
  const timeReport = useMemo(() => {
    const filter = barFilterOf(effectiveSet, timeSource);
    return filter === undefined
      ? null
      : (filterOutcome.reports.find((r) => r.id === filter.id) ?? null);
  }, [effectiveSet, timeSource, filterOutcome]);
  const timeDifference = useMemo(
    () =>
      timeBar.mode === "difference" && timeBar.a !== undefined && timeBar.b !== undefined
        ? timeDiff(model, timeBar.sources, timeBar.a, timeBar.b)
        : null,
    [model, timeBar.mode, timeBar.a, timeBar.b, timeBar.sources],
  );
  // The difference to a snapshot (board Graph084, frame 5) in the time bar's marks; it holds for
  // the graph it was worked out on. Chosen in the time bar or the exploration's menu, it stands
  // in for the bar's dates (A = the snapshot, B = now) until it is ended.
  const [snapshotDiff, setSnapshotDiff] = useState<{
    model: GraphModel;
    difference: SnapshotDifference;
  } | null>(null);
  const snapshotDifference =
    snapshotDiff !== null && snapshotDiff.model === model ? snapshotDiff.difference : null;
  const shownDifference = snapshotDifference?.outcome ?? timeDifference ?? null;
  const diffCodes = useMemo(
    () => (shownDifference === null ? null : diffInView(view, shownDifference)),
    [view, shownDifference],
  );
  const filterMatched = useMemo(
    () => (filterOutcome.active ? matchedInView(view, filterOutcome) : null),
    [view, filterOutcome],
  );
  const filtersHide = filterMatched !== null && filters.set.mode === "hide";
  const visibility = useMemo(() => {
    const shown = withoutHidden(view, unhidden, hidden.nodes, hidden.edges);
    const narrowed = only && selected.size > 0 ? onlySelection(view, shown, selected) : shown;
    // The difference draws what is there at A or B (frame 6).
    const atTimes =
      diffCodes === null
        ? narrowed
        : keepMatched(narrowed, diffVisibility(diffCodes, view, onlyChanges));
    // Filters that hide take out what does not match; dimming filters draw it faded (decision 9).
    return filtersHide && filterMatched !== null ? keepMatched(atTimes, filterMatched) : atTimes;
  }, [view, unhidden, hidden, only, selected, filtersHide, filterMatched, diffCodes, onlyChanges]);
  // A held result's dimming filters name what does not match among the drawn nodes and edges.
  const heldFaded = held?.view.faded;
  const faded = useMemo(() => {
    const ofFilters =
      heldFaded !== undefined
        ? {
            nodes: Uint8Array.from(view.nodes, (n) =>
              n.node >= 0 && heldFaded.nodes.has(model.nodes[n.node]?.id ?? "") ? 1 : 0,
            ),
            edges: Uint8Array.from(view.edges, (e) =>
              e.edge >= 0 && heldFaded.edges.has(model.edges[e.edge]?.id ?? "") ? 1 : 0,
            ),
          }
        : filterMatched !== null && !filtersHide
          ? fadedOf(filterMatched)
          : null;
    if (diffCodes === null) return ofFilters;
    // What is gone at B is drawn faded beneath its dashed outline.
    const gone = diffFaded(diffCodes);
    if (ofFilters === null) return gone;
    return {
      nodes: gone.nodes.map((v, i) => v | (ofFilters.nodes[i] ?? 0)),
      edges: gone.edges.map((v, i) => v | (ofFilters.edges[i] ?? 0)),
    };
  }, [filterMatched, filtersHide, diffCodes, heldFaded, view, model]);
  // The table and "Visible nodes" of the export take what matches, in either mode.
  const matchedVisibility = useMemo(
    () => (filterMatched === null ? visibility : keepMatched(visibility, filterMatched)),
    [visibility, filterMatched],
  );
  // The quick actions of the canvas (board Graph082, frames 8 to 10): none without an
  // organization, so none on a public link or snapshot.
  const quick = useQuickActions({
    orgId: host.orgId,
    model,
    view,
    visibility,
    announce: setAnnouncement,
  });
  const chosenIds = useMemo(
    () =>
      selectedList.flatMap((i) => {
        const at = view.nodes[i]?.node ?? -1;
        const node = at >= 0 ? model.nodes[at] : undefined;
        return node === undefined ? [] : [node.id];
      }),
    [selectedList, view, model],
  );
  // "Erklären" (board Graph088, D11): a selection, a path or a community, where the page offers
  // it (Explore). Hidden without a usable provider, locked with its reason otherwise.
  const explain = useGraphExplain(host.graphAi, held !== null);
  // Suggested edges of a link prediction step, drawn apart from the graph's edges.
  const suggestedView = useMemo(
    () =>
      model.suggested.flatMap((s) => {
        const source = view.nodeOf[s.source] ?? -1;
        const target = view.nodeOf[s.target] ?? -1;
        return source >= 0 &&
          target >= 0 &&
          source !== target &&
          (view.nodes[source]?.node ?? -1) >= 0 &&
          (view.nodes[target]?.node ?? -1) >= 0
          ? [{ source, target }]
          : [];
      }),
    [model, view],
  );
  const [showSuggested, setShowSuggested] = useState(true);
  // Pinned nodes with a place, by view index: the canvas holds them there.
  const fixed = useMemo(
    () => fixedIndexes(model, view, viewEdits.places),
    [model, view, viewEdits.places],
  );
  const pinMarkNodes = useMemo(
    () => [...fixed.keys()].filter((i) => visibility.nodes[i] === 1),
    [fixed, visibility],
  );

  const neighbours = useMemo(() => {
    const set = new Set<number>();
    if (selected.size > 0) {
      for (const edge of view.edges) {
        if (selected.has(edge.source)) set.add(edge.target);
        if (selected.has(edge.target)) set.add(edge.source);
      }
    }
    return set;
  }, [view, selected]);

  // Declared before the interplay and the Escape layer, which both call it.
  function clearSelection() {
    setSelection([]);
    setEdgeSelection([]);
    setSheetEdge(null);
    setEdgeWalk(null);
    setCursor(null);
    setOnly(false);
    setAnnouncement(t("graph.announce.cleared"));
  }

  // The dashboard's interplay (Graph084 board, frames 18 to 20). The selection goes to the
  // panels that take it, under the keys of the selected nodes' labels; another panel's
  // selection marks the nodes that carry one of its values: held up, the rest dimmed, the own
  // selection kept.
  const interplay = useInterplay(() => clearSelection());
  const giveSelection = useEffectEvent((ids: readonly string[]) => {
    if (interplay.give === null) return;
    const pairs = ids.flatMap((id) => {
      const at = model.index.get(id);
      const node = at === undefined ? undefined : model.nodes[at];
      return node === undefined ? [] : nodeKeyPairs(node, interplay.settings, interplay.keys);
    });
    const { values, capped } = interplayValues(pairs);
    interplay.give(
      Object.keys(values).length === 0
        ? null
        : { count: ids.length, what: "nodes", values, capped },
    );
  });
  const givenIds = chosenIds.join("\n");
  // The ids' text stands for the list: a new selection, not a new array, passes it on.
  useEffect(() => {
    giveSelection(givenIds === "" ? [] : givenIds.split("\n"));
  }, [givenIds]);
  const taken = interplay.taken;
  const marked = useMemo(() => {
    if (taken === null) return null;
    const found = markedNodes(model.nodes, taken, interplay.settings);
    // Only what is drawn is marked: nodes that hiding filters, the time bar, the legend or the
    // person's hiding take out are neither counted nor selected by "Markierte wählen". Dimmed
    // nodes are drawn, so they count.
    const nodes = new Set<number>();
    for (const at of found.nodes) {
      const index = view.nodeOf[at] ?? -1;
      if (index >= 0 && visibility.nodes[index] === 1) nodes.add(index);
    }
    const edges = new Set<number>();
    view.edges.forEach((edge, index) => {
      if (visibility.edges[index] === 1 && nodes.has(edge.source) && nodes.has(edge.target)) {
        edges.add(index);
      }
    });
    // The own selection stays lit next to what is marked.
    const lit = new Set([...nodes, ...selected]);
    return {
      nodes: [...nodes],
      edges: edges.size,
      missing: found.missing,
      emphasis: { nodes: lit, edges, strong: new Set<number>() } satisfies Emphasis,
    };
  }, [taken, model, view, visibility, interplay.settings, selected]);
  const markedText =
    marked === null || taken === null
      ? null
      : t("graphCanvas.interplay.marked", {
          nodes: countText(t, language, "node", marked.nodes.length),
          edges: countText(t, language, "edge", marked.edges),
          title: taken.title,
        });
  // Said once per new marking, not on every redraw.
  useEffect(() => {
    if (markedText !== null) setAnnouncement(markedText);
  }, [markedText]);

  const style = useMemo<DrawStyle>(
    () => ({
      arrows: options.arrows,
      edgeLabels: options.edgeLabels,
      labels: options.labels,
      labelTop: options.labelTop,
      ramp: options.colorScheme === "values" ? "blues" : options.colorScheme,
    }),
    [options.arrows, options.edgeLabels, options.labels, options.labelTop, options.colorScheme],
  );

  // The panel's style rules: the looks they give, their sheet and legend (style/).
  const panelStyle = usePanelStyle({
    options,
    model,
    view,
    onSelect: (nodes) => {
      const keys = nodes.flatMap((i) => {
        const key = view.nodes[i]?.key;
        return key === undefined ? [] : [key];
      });
      setSelection(keys);
      setCursor(keys.at(-1) ?? null);
      setAnnouncement(t("graph.summary.selectionMany", { count: number.format(keys.length) }));
    },
    record: (label, undo, redo) => history.record(label, undo, redo),
  });

  // Escape clears the selection only while the panel has the focus, and the selection does not
  // hold back the shell's shortcuts: Ctrl+K, ?, / and F6 still work after clicking a node. While
  // the search is open, Escape closes it and leaves the selection (its jump just made one).
  useEscapeLayer(
    focused && search === null && (selected.size > 0 || selectedEdges.size > 0),
    () => clearSelection(),
    // Under every other layer however late it comes back (after the search closes, or a new
    // selection while an answer is open): the answer, sheet or search close first.
    { blocking: false, base: true },
  );
  // The info card, the search, a selection tool and the walk along edges close before the
  // selection does.
  useEscapeLayer(
    focused && (card !== null || search !== null || tool.name !== "pointer" || edgeWalk !== null),
    () => {
      if (card !== null) setCard(null);
      else if (search !== null) {
        setSearch(null);
        stageRef.current?.focus();
      } else if (tool.name !== "pointer") {
        canvasRef.current?.areaKey("cancel", false);
        setTool({ name: "pointer", locked: false });
      } else setEdgeWalk(null);
    },
  );
  // The quick actions' answer closes before the selection it was asked about.
  useAnswerEscape(focused, quick);

  // The viewer's own pins and selection of this dashboard panel, kept on the server. The panel
  // editor's preview never reads or writes it: there, pins are the panel's own.
  const kept = usePanelViewState(host.orgId, editOptions === undefined ? host.view : undefined);
  const [restoredState, setRestoredState] = useState(false);
  useEffect(() => {
    // Pins that need fetching wait until the panel knows whether the source may be queried.
    if (restoredState || !kept.settled || explorer?.unavailable === "loading") return;
    setRestoredState(true);
    const state = kept.state;
    // The panel's own pinned nodes may come from explorer steps too: fetched like the person's.
    const ofPanel = options.pinned.map((place) => place.id);
    if (state !== null && editOptions === undefined) {
      viewEdits.restore(state);
      restoreFilters(state.filters);
      restoreTimeBar(state.timeBar);
      setSelection(state.selected.map((id) => `n:${id}`));
    }
    const released = new Set(state?.released ?? []);
    const wanted = [
      ...new Set([...ofPanel.filter((id) => !released.has(id)), ...(state?.pinned ?? [])]),
    ];
    const missing = wanted.filter((id) => !model.index.has(id)).slice(0, MAX_VIEW_IDS);
    if (missing.length > 0 && explorer !== null) explorer.restore(missing);
  }, [
    restoredState,
    kept.settled,
    kept.state,
    model,
    explorer,
    options.pinned,
    viewEdits,
    editOptions,
    restoreFilters,
    restoreTimeBar,
  ]);
  // A pinned node's data, once it is in the model (pinned now, or kept from an earlier visit).
  useEffect(() => {
    const lacking = pins.filter((id) => !pinned.has(id) && model.index.has(id));
    if (lacking.length === 0) return;
    setPinned((current) => {
      const next = new Map(current);
      for (const id of lacking) {
        const pin = pinOf(model, model.index.get(id) as number);
        if (pin !== null) next.set(id, pin);
      }
      return next;
    });
  }, [pins, pinned, model]);
  const keptSelection = useMemo(
    () =>
      selection.flatMap((key) => {
        const id = nodeIdOfKey(key);
        return id === null ? [] : [id];
      }),
    [selection],
  );
  const keptEdits = viewEdits.edits;
  const keptFilters = filters.own;
  const keptTimeBar = timeBarState.own;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `kept.keep` sends; the state decides when
  useEffect(() => {
    if (restoredState && editOptions === undefined) {
      kept.keep({
        ...stateFromEdits(keptEdits, keptSelection),
        filters: keptFilters,
        timeBar: keptTimeBar,
      });
    }
  }, [restoredState, keptEdits, keptSelection, keptFilters, keptTimeBar]);

  // The exploration (board Graph084, frames 11 to 13): what saving reads, and the stored steps
  // and view put back when a saved one opens.
  const exploration = useExploration({
    host: explorationHost,
    explorer,
    timeRange,
    model,
    view: () => stateFromEdits(viewEdits.edits, keptSelection),
    apply: (state) => {
      viewEdits.restore(state);
      setSelection(state.selected.map((id) => `n:${id}`));
    },
    camera: () => canvasRef.current?.cameraState() ?? camera.current,
    setCamera: (saved) => {
      // Kept for the next renderer too: restoring the view may draw the nodes anew.
      camera.current = { ...saved, angle: 0 };
      canvasRef.current?.setCameraState(camera.current);
    },
    shown: host.shownExploration,
  });
  useExplorerOnOpen(
    exploration.stored === null ? null : (explorationHost?.analysisId ?? null),
    explorationHost?.fresh === true,
    () => setExploring(true),
  );

  // Notes on the nodes (board Graph084, frames 16 and 17): a saved exploration's and the drafts of
  // this tab before the first save come from the exploration's piece (NOTES_SOURCE), a public
  // page's as given along. Per model node id, the notes' texts, first written first.
  const [sourceNotes, setSourceNotes] = useState<ReadonlyMap<string, readonly string[]>>(
    () => new Map(),
  );
  const shownNotes = host.shownExploration?.notes ?? null;
  const notesOn = explorationHost !== undefined || (shownNotes !== null && shownNotes.length > 0);
  const nodeNotes = useMemo(() => {
    let byId: ReadonlyMap<string, readonly string[]> = sourceNotes;
    if (explorationHost === undefined) {
      const shown = new Map<string, string[]>();
      for (const note of shownNotes ?? []) {
        shown.set(note.nodeId, [...(shown.get(note.nodeId) ?? []), note.text]);
      }
      byId = shown;
    }
    const byNode = new Map<number, readonly string[]>();
    if (byId.size === 0) return byNode;
    view.nodes.forEach((node, index) => {
      const data = node.node >= 0 ? model.nodes[node.node] : undefined;
      const texts = data === undefined ? undefined : byId.get(data.id);
      if (texts !== undefined && texts.length > 0) byNode.set(index, texts);
    });
    return byNode;
  }, [view, model, explorationHost, shownNotes, sourceNotes]);
  const noteCounts = useMemo(
    () => new Map([...nodeNotes].map(([index, texts]) => [index, texts.length])),
    [nodeNotes],
  );

  // Placeholders where nodes not found again stood (frame 13), until they are taken away.
  const [placeholdersCleared, setPlaceholdersCleared] = useState<object | null>(null);
  const missingRefs = exploration.replay?.missing;
  const placeholders = useMemo((): readonly Placeholder[] => {
    const stored = exploration.stored;
    if (stored === null || missingRefs === undefined || missingRefs.length === 0) return [];
    const at = new Map((stored.view.positions ?? []).map((place) => [place.id, place]));
    return missingRefs.flatMap((ref) => {
      const place = at.get(ref.id);
      return place === undefined
        ? []
        : [{ id: ref.id, caption: ref.caption ?? ref.id, x: place.x, y: place.y }];
    });
  }, [exploration.stored, missingRefs]);
  const placeholdersShown =
    placeholders.length > 0 && placeholdersCleared !== missingRefs ? placeholders : null;

  const variable =
    options.variable !== "" &&
    (host.variables?.names.includes(options.variable) === true ||
      isMultiVariable(host, options.variable))
      ? options.variable
      : null;
  const multi = variable !== null && isMultiVariable(host, variable);

  function modelIndex(index: number): number | null {
    const node = view.nodes[index];
    return node !== undefined && node.node >= 0 ? node.node : null;
  }

  function describeNode(index: number): string {
    const node = view.nodes[index];
    if (node === undefined) return "";
    if (node.node < 0) {
      return t("graph.announce.cluster", { name: node.caption });
    }
    const data = model.nodes[node.node];
    return t("graph.announce.node", {
      name: node.caption,
      labels: data?.labels.join(", ") || t("graph.cluster.unlabelled"),
      count: number.format(data?.degree ?? 0),
    });
  }

  /** Selects one node (replacing the selection), or adds it to or takes it out of it. */
  function select(index: number | null, additive = false) {
    if (index === null) {
      if (!additive) clearSelection();
      return;
    }
    const node = view.nodes[index];
    if (node === undefined) return;
    setCursor(node.key);
    if (additive) {
      const has = selection.includes(node.key);
      setSelection(has ? selection.filter((k) => k !== node.key) : [...selection, node.key]);
      setAnnouncement(
        has
          ? t("graph.announce.deselected", { name: node.caption })
          : t("graph.announce.added", {
              name: node.caption,
              count: number.format(selection.length + 1),
            }),
      );
    } else {
      setSelection([node.key]);
      setEdgeSelection([]);
      setSheetEdge(null);
      setAnnouncement(describeNode(index));
    }
    canvasRef.current?.reveal(index);
  }

  function setVariableFrom(index: number) {
    const m = modelIndex(index);
    const data = m === null ? undefined : model.nodes[m];
    if (variable === null || data === undefined) return;
    const value =
      options.variableProperty === ""
        ? data.id
        : propertyText(data.properties[options.variableProperty]);
    const outcome = setVariableFromClick(host, variable, value);
    setAnnouncement(
      outcome === "set"
        ? t("graph.announce.variable", { name: variable, value })
        : t("graph.announce.variableRefused", { name: variable, value }),
    );
  }

  const selectionModel = selectedList.flatMap((i) => {
    const m = modelIndex(i);
    return m === null ? [] : [m];
  });
  const { values, capped } = capValues(
    multi
      ? selectionValues(model, selectionModel, options.variableProperty).filter(
          (value) => host.variables?.accepts(variable as string, value) === true,
        )
      : [],
  );

  function setVariableValuesFromSelection() {
    if (variable === null || values.length === 0) return;
    const outcome = setVariableValues(host, variable, values);
    setAnnouncement(
      outcome === "set"
        ? t("graph.announce.variableMany", {
            name: variable,
            count: number.format(values.length),
          })
        : t("graph.announce.variableManyRefused", { name: variable }),
    );
  }

  /** The newest step of a node, for "load more". */
  function lastStepOf(id: string): ExplorerStep | undefined {
    return steps.findLast((s) => s.nodeId === id);
  }

  /** Whether the node has neighbours not loaded yet (unknown counts as yes). */
  function hasMore(step: ExplorerStep | undefined): boolean {
    return step === undefined || step.total === null || step.skipped + step.loaded < step.total;
  }

  /** Loads the node's neighbours, or its next ones when a step already loaded some. */
  function expand(index: number) {
    const m = modelIndex(index);
    const data = m === null ? undefined : model.nodes[m];
    if (!explorerOn || data === undefined || explorer.pending !== null) return;
    const step = lastStepOf(data.id);
    if (step === undefined) explorer.expand(data.id, data.caption);
    else if (hasMore(step)) explorer.more(step);
  }

  /** A click or Enter on a node: open a group, or the panel's click action. */
  function activate(index: number) {
    const node = view.nodes[index];
    if (node === undefined) return;
    if (node.node < 0) {
      openNode(node);
      return;
    }
    if (options.clickAction === "variable") setVariableFrom(index);
    if (options.clickAction === "expand") expand(index);
  }

  /**
   * Opens the group a cluster stands for: a held result's group on the server (an open one stays
   * as it is; its menu closes it), else the label group.
   */
  function openNode(node: ViewNode) {
    if (node.held !== undefined) {
      // Enter on an open group's ring closes it (board Graph087, frame 25).
      if (held !== null) {
        if (node.heldOpen === true) held.close(node.held);
        else held.open(node.held);
      }
      return;
    }
    openGroup(node.cluster, node.caption);
  }

  /** Opens a group, as a step of the history. */
  function openGroup(cluster: number, caption: string) {
    if (open.has(cluster)) return;
    const before = open;
    const after = new Set([...open, cluster]);
    setOpen(after);
    setAnnouncement(t("graph.announce.opened", { name: caption }));
    history.record(
      t("graphCanvas.step.opened", { name: caption }),
      () => setOpen(before),
      () => setOpen(after),
    );
  }

  function closeGroups() {
    const before = open;
    const after: ReadonlySet<number> = new Set();
    setOpen(after);
    history.record(
      t("graphCanvas.step.closed"),
      () => setOpen(before),
      () => setOpen(after),
    );
  }

  function pick(index: number | null, additive: boolean) {
    // The details of a picked node take the place of the sheet "Stil".
    if (index !== null) panelStyle.close();
    select(index, additive);
    if (index === null || additive) return;
    // A click whose action cannot happen here (no explorer, no rights, TigerGraph) opens the
    // details instead of doing nothing.
    const actionless = options.clickAction === "expand" && !explorerOn;
    setSheetOpen(options.clickAction === "details" || options.clickDetails || actionless);
    activate(index);
  }

  /** "Edge PLACED, Anna Weber → Gateway G1", or what an edge between groups stands for. */
  function describeEdge(index: number): string {
    const edge = view.edges[index];
    if (edge === undefined) return "";
    const from = view.nodes[edge.source]?.caption ?? "";
    const to = view.nodes[edge.target]?.caption ?? "";
    const data = edge.edge >= 0 ? model.edges[edge.edge] : undefined;
    return data === undefined
      ? t("graphCanvas.edge.merged", { count: number.format(edge.count), from, to })
      : t("graphCanvas.edge.named", { type: data.type, from, to });
  }

  /** Selects an edge with its sheet (replacing the selection), or adds it or takes it out. */
  function pickEdge(index: number, additive = false) {
    const edge = view.edges[index];
    if (edge === undefined) return;
    // The details of a picked edge take the place of the sheet "Stil", as a node's do.
    panelStyle.close();
    if (additive) {
      const has = edgeSelection.includes(edge.key);
      setEdgeSelection(
        has ? edgeSelection.filter((key) => key !== edge.key) : [...edgeSelection, edge.key],
      );
      if (!has) setSheetEdge(edge.key);
      else if (sheetEdge === edge.key) setSheetEdge(null);
      setAnnouncement(
        t(has ? "graphCanvas.announce.edgeOut" : "graphCanvas.announce.edgeIn", {
          edge: describeEdge(index),
        }),
      );
      return;
    }
    setSelection([]);
    setEdgeSelection([edge.key]);
    setSheetEdge(edge.key);
    setSheetOpen(true);
    setAnnouncement(t("graphCanvas.announce.edge", { edge: describeEdge(index) }));
  }

  /** "5 nodes, 4 edges": what a selection of nodes holds (edges with both ends in it). */
  function selectionText(nodes: ReadonlySet<number>, extraEdges = 0): string {
    return t("graphCanvas.selection.count", {
      nodes: countText(t, language, "node", nodes.size),
      edges: countText(
        t,
        language,
        "edge",
        edgesWithin(view, visibility, nodes).length + extraEdges,
      ),
    });
  }

  /** Replaces the selection with these nodes (view indexes) and says what it holds. */
  function selectMany(indexes: readonly number[]) {
    const keys = [
      ...new Set(
        indexes.flatMap((i) => {
          const key = view.nodes[i]?.key;
          return key === undefined ? [] : [key];
        }),
      ),
    ];
    setSelection(keys);
    setEdgeSelection([]);
    setSheetEdge(null);
    setCursor(keys.at(-1) ?? null);
    setAnnouncement(
      keys.length === 0
        ? t("graph.announce.cleared")
        : t("graphCanvas.announce.selected", { what: selectionText(new Set(indexes)) }),
    );
  }

  function selectArea(nodes: readonly number[], mode: AreaMode) {
    const keys = nodes.flatMap((i) => {
      const key = view.nodes[i]?.key;
      return key === undefined ? [] : [key];
    });
    const next = applyArea(selection, keys, mode);
    selectMany(next.flatMap((key) => (viewIndex.has(key) ? [viewIndex.get(key) as number] : [])));
    if (!tool.locked) setTool({ name: "pointer", locked: false });
  }

  const invertSelection = () => selectMany(inverted(view, visibility, selected));
  const selectAll = () => selectMany(allNodes(view, visibility));
  const addNeighbours = () =>
    selectMany([...selectedList, ...neighboursOf(view, visibility, selected)]);

  /** "Show only this node and its neighbours": they become the selection, shown alone. */
  function onlyWithNeighbours(index: number) {
    const around = neighboursOf(view, visibility, new Set([index]));
    selectMany([index, ...around]);
    if (!only) {
      setOnly(true);
      history.record(
        t("graphCanvas.step.only"),
        () => setOnly(false),
        () => setOnly(true),
      );
    }
  }

  /** The edges a walk goes through: its own list (the bundles, B) or the node's edges (K). */
  function walkedEdges(walk: { node: number; list?: readonly number[] }): readonly number[] {
    return walk.list ?? edgesAt(walk.node);
  }

  /** The caption of a view node, for the history's words. */
  function nodeCaptionOf(index: number): string {
    return view.nodes[index]?.caption ?? "";
  }

  /** The visible edges at a node, for the walk along them (K). */
  function edgesAt(node: number): number[] {
    const out: number[] = [];
    view.edges.forEach((edge, i) => {
      if (visibility.edges[i] === 1 && (edge.source === node || edge.target === node)) out.push(i);
    });
    return out;
  }

  /** A caption for a hidden node or edge id, as the list of hidden elements names it. */
  function hiddenCaption(id: string, kind: "node" | "edge"): string {
    if (kind === "node") {
      const m = model.index.get(id);
      return (m === undefined ? undefined : model.nodes[m]?.caption) ?? id;
    }
    const at = edgeById.get(id);
    const data = at === undefined ? undefined : model.edges[at];
    if (data === undefined) return id;
    return t("graphCanvas.edge.named", {
      type: data.type,
      from: model.nodes[data.source]?.caption ?? "",
      to: model.nodes[data.target]?.caption ?? "",
    });
  }

  /** Hides nodes (a group: all its members) and edges (view indexes), as one step. */
  function hideItems(nodes: readonly number[], edges: readonly number[] = []) {
    const nodeIds = nodes.flatMap((i) => idsOf(model, view, i));
    const edgeIds = edges.flatMap((i) => {
      const id = edgeIdOf(model, view, i);
      return id === null ? [] : [id];
    });
    if (nodeIds.length === 0 && edgeIds.length === 0) return;
    const next = hideIn(viewEdits.now(), nodeIds, edgeIds);
    if (next.hidden.length > MAX_VIEW_IDS || next.hiddenEdges.length > MAX_VIEW_IDS) {
      setAnnouncement(t("graphCanvas.announce.hideLimit", { max: number.format(MAX_VIEW_IDS) }));
      return;
    }
    const count = nodes.length + edges.length;
    const first = nodes[0];
    const label =
      count > 1
        ? t("graphCanvas.step.hidden", { count: number.format(count) })
        : t("graphCanvas.step.hiddenOne", {
            name:
              first === undefined
                ? describeEdge(edges[0] ?? -1)
                : (view.nodes[first]?.caption ?? ""),
          });
    if (!viewEdits.change(next, label)) return;
    // Hidden elements leave the selection.
    const goneNodes = new Set(nodes.map((i) => view.nodes[i]?.key));
    const goneEdges = new Set(edges.map((i) => view.edges[i]?.key));
    setSelection(selection.filter((key) => !goneNodes.has(key)));
    setEdgeSelection(edgeSelection.filter((key) => !goneEdges.has(key)));
    if (sheetEdge !== null && goneEdges.has(sheetEdge)) setSheetEdge(null);
    const after = hiddenIndexes(model, view, next.hidden, next.hiddenEdges);
    const counts = {
      shown: number.format(
        shownCounts(withoutHidden(view, unhidden, after.nodes, after.edges)).nodes,
      ),
      total: number.format(shownCounts(unhidden).nodes),
    };
    setAnnouncement(
      count === 1
        ? t("graphCanvas.announce.hiddenOne", {
            name:
              first === undefined
                ? describeEdge(edges[0] ?? -1)
                : (view.nodes[first]?.caption ?? ""),
            ...counts,
          })
        : t("graphCanvas.announce.hidden", { count: number.format(count), ...counts }),
    );
  }

  /** H: hides the selection (nodes and edges), else the focused node. */
  function hideSelection() {
    if (selectedList.length > 0 || selectedEdges.size > 0) {
      hideItems(selectedList, [...selectedEdges]);
    } else if (cursorIndex !== null) {
      hideItems([cursorIndex]);
    }
  }

  /** Shows hidden nodes and edges again (by id), or all of them, as one step. */
  function showItems(ids?: readonly string[]) {
    const now = viewEdits.now();
    const count = ids?.length ?? now.hidden.length + now.hiddenEdges.length;
    if (count === 0) return;
    const one = ids?.length === 1 ? (ids[0] as string) : null;
    const name = one === null ? "" : hiddenCaption(one, now.hidden.includes(one) ? "node" : "edge");
    const changed = viewEdits.change(
      showIn(now, ids),
      ids === undefined
        ? t("graphCanvas.step.shownAll", { count: number.format(count) })
        : one !== null
          ? t("graphCanvas.step.shownOne", { name })
          : t("graphCanvas.step.shown", { count: number.format(count) }),
    );
    if (changed) {
      setAnnouncement(
        one !== null
          ? t("graphCanvas.announce.shownOne", { name })
          : t("graphCanvas.announce.shown", { count: number.format(count) }),
      );
    }
  }

  /** The selection as what "Erklären" explains: its nodes and its edges, by model id. */
  function selectionTarget(): GraphExplainTarget | null {
    const edges = [...selectedEdges].flatMap((i) => {
      const at = view.edges[i]?.edge ?? -1;
      const edge = at >= 0 ? model.edges[at] : undefined;
      return edge === undefined ? [] : [edge.id];
    });
    if (chosenIds.length === 0 && edges.length === 0) return null;
    return { kind: "selection", nodes: [...chosenIds], edges };
  }

  /** The community of a node (model index), with all its members. */
  function communityTarget(at: number): GraphExplainTarget | null {
    if (found === null) return null;
    const community = found.of[at];
    if (community === undefined) return null;
    const nodes = model.nodes.flatMap((node, i) => (found.of[i] === community ? [node.id] : []));
    return { kind: "community", nodes };
  }

  /** The node id a view node draws; undefined for a group. */
  function idOf(index: number): string | undefined {
    const m = modelIndex(index);
    return m === null ? undefined : model.nodes[m]?.id;
  }

  /**
   * Pins these nodes (view indexes) where they stand, or releases them when all of them are
   * pinned, as one step. A group cannot be pinned.
   */
  /** Opens the node's sheet with the focus in its note field (frame 16). */
  function writeNoteOn(index: number) {
    if (!selected.has(index) || selectedList.length > 1) select(index);
    setSheetOpen(true);
    setNoteFocus(Date.now());
  }

  function togglePins(indexes: readonly number[]) {
    const nodes = indexes.flatMap((i) => {
      const id = idOf(i);
      return id === undefined ? [] : [{ i, id }];
    });
    const first = nodes[0];
    if (first === undefined) return;
    const pinnedNow = new Set(pins);
    const name = view.nodes[first.i]?.caption ?? first.id;
    const count = number.format(nodes.length);
    if (nodes.every((node) => pinnedNow.has(node.id))) {
      viewEdits.change(
        releaseIn(
          viewEdits.now(),
          nodes.map((node) => node.id),
          options.pinned,
        ),
        nodes.length === 1
          ? t("graphCanvas.step.released", { name })
          : t("graphCanvas.step.releasedMany", { count }),
      );
      setAnnouncement(
        nodes.length === 1
          ? t("graph.announce.unpinned", { name })
          : t("graphCanvas.announce.releasedMany", { count }),
      );
      return;
    }
    const places = new Map(
      nodes.flatMap((node) => {
        const at = canvasRef.current?.placeOf(node.i) ?? null;
        return at === null ? [] : [[node.id, at] as const];
      }),
    );
    const { edits: next, refused } = pinUpTo(
      viewEdits.now(),
      nodes.map((node) => node.id),
      places,
    );
    const taken = nodes.length - refused.length;
    if (taken === 0) {
      setAnnouncement(t("graphCanvas.announce.pinLimit", { max: number.format(MAX_VIEW_IDS) }));
      return;
    }
    viewEdits.change(
      next,
      taken === 1
        ? t("graphCanvas.step.pinned", { name })
        : t("graphCanvas.step.pinnedMany", { count: number.format(taken) }),
    );
    setAnnouncement(
      refused.length > 0
        ? t("graphCanvas.announce.pinSome", {
            count: number.format(taken),
            left: number.format(refused.length),
            max: number.format(MAX_VIEW_IDS),
          })
        : nodes.length === 1
          ? t("graph.announce.pinned", { name })
          : t("graphCanvas.announce.pinnedMany", { count }),
    );
  }

  /** The side sheet's pin button and its list of pinned nodes, by node id. */
  function togglePin(id: string) {
    const index = nodeIndexOf(model, view, id);
    if (index !== null) {
      togglePins([index]);
      return;
    }
    // A pinned node that is not drawn on its own (inside a group, or its step gone) can only be
    // released.
    if (!pins.includes(id)) return;
    const m = model.index.get(id);
    const name = (m === undefined ? undefined : model.nodes[m]?.caption) ?? id;
    viewEdits.change(
      releaseIn(viewEdits.now(), [id], options.pinned),
      t("graphCanvas.step.released", { name }),
    );
    setAnnouncement(t("graph.announce.unpinned", { name }));
  }

  /** "Release all": every pinned node, the panel's and the person's own, as one step. */
  function releaseAll() {
    if (pins.length === 0) return;
    const count = number.format(pins.length);
    viewEdits.change(
      releaseIn(viewEdits.now(), pins, options.pinned),
      t("graphCanvas.step.releasedMany", { count }),
    );
    setAnnouncement(t("graphCanvas.announce.releasedMany", { count }));
  }

  /** Nodes dragged (or moved with Alt+arrows) are pinned where they were dropped, as one step. */
  function moved(moves: readonly NodeMove[]) {
    // A node moved by hand ends a playback: the layout stays as the person left it.
    if (playing) changePlaying(false);
    const entries = moves.flatMap((move) => {
      const id = idOf(move.node);
      return id === undefined ? [] : [[id, [move.x, move.y] as const] as const];
    });
    const first = moves[0];
    if (entries.length === 0 || first === undefined) return;
    // Beyond the bound of pinned nodes the rest goes back to where the layout put it.
    const { edits: next, refused } = pinUpTo(
      viewEdits.now(),
      entries.map(([id]) => id),
      new Map(entries),
    );
    if (refused.length > 0) canvasRef.current?.placeAgain();
    const taken = entries.length - refused.length;
    if (taken === 0) {
      setAnnouncement(t("graphCanvas.announce.pinLimit", { max: number.format(MAX_VIEW_IDS) }));
      return;
    }
    const name = view.nodes[first.node]?.caption ?? "";
    const count = number.format(taken);
    viewEdits.change(
      next,
      taken === 1
        ? t("graphCanvas.step.moved", { name })
        : t("graphCanvas.step.movedMany", { count }),
    );
    setAnnouncement(
      refused.length > 0
        ? t("graphCanvas.announce.pinSome", {
            count,
            left: number.format(refused.length),
            max: number.format(MAX_VIEW_IDS),
          })
        : taken === 1
          ? t("graphCanvas.announce.moved", { name })
          : t("graphCanvas.announce.movedMany", { count }),
    );
  }

  /** Back to the panel's state: the person's own pins, places and hiding forgotten, one step. */
  function backToPanel() {
    viewEdits.change(
      { pins: [], places: new Map(), hidden: [], hiddenEdges: [], released: [] },
      t("graphCanvas.step.backToPanel"),
    );
    filters.toPanel(t("graphCanvas.step.backToPanel"));
    timeBarState.toPanel();
    setAnnouncement(t("graphCanvas.step.backToPanel"));
  }

  /** Shows the time bar and puts the focus on its histogram (T, the toolbar's button). */
  function openTime() {
    setTimeBarOpen(true);
    setTimeFocus((n) => n + 1);
  }

  /**
   * A change of the time bar: its settings, its range (a filter of the set) or both, as one step
   * of the view's history. A bar that picked its source from the result keeps it once a range is
   * set, so the range stays with the property it was made on. `open` false leaves a closed bar
   * closed (a playback kept as the bar closes).
   */
  function changeTime(change: TimeChange, step?: string, open = true) {
    const beforeBar = timeBarState.bar;
    const beforeSet = filters.set;
    const nextBar = change.bar ?? timeBar;
    const before = activeSource(timeBar);
    const after = activeSource(nextBar);
    let nextSet = beforeSet;
    // The bar has one source of time: a range on the old one goes.
    if (before !== undefined && (after === undefined || sourceKey(after) !== sourceKey(before))) {
      nextSet = withBarRange(nextSet, before, null);
    }
    if (change.range !== undefined && after !== undefined) {
      nextSet = withBarRange(nextSet, after, change.range);
    }
    const barNow =
      change.bar !== undefined || (beforeBar.sources.length === 0 && nextSet !== beforeSet)
        ? nextBar
        : beforeBar;
    if (barNow === beforeBar && nextSet === beforeSet) return;
    // Opened by a change, the bar stays open also when the change takes the range away.
    if (open) setTimeBarOpen(true);
    timeBarState.change(barNow);
    filters.change(nextSet);
    if (step !== undefined) {
      history.record(
        step,
        () => {
          timeBarState.change(beforeBar);
          filters.change(beforeSet);
        },
        () => {
          timeBarState.change(barNow);
          filters.change(nextSet);
        },
      );
    }
  }

  /** Starts or ends a playback; where it stopped is kept as one step. */
  function changePlaying(next: boolean, open = true) {
    setPlaying(next);
    if (!next && playing && timePreview !== null) {
      changeTime({ range: timePreview }, t("graphCanvas.time.step.play"), open);
      setTimePreview(null);
    }
  }
  /** Ends a playback where it stands (a click, a key or a zoom on the canvas). */
  function endPlayback() {
    if (playing) changePlaying(false);
  }
  // Nodes the explorer loads end a playback (frame 4): they get their places, the others stay.
  const stopPlaying = useEffectEvent(() => {
    if (playing) changePlaying(false);
  });
  // A bar that closes or hides (the Time button, T, a panel grown short) ends its playback too:
  // where it stood is kept, nothing plays on unseen.
  const timeBarVisible = timeBarShown && !short;
  // The bar's code, its tip and the difference's marks, once the panel has drawn and offers the
  // Time button (TIME_BAR above). A failed import is tried again when the bar opens.
  useEffect(() => {
    if (short) return;
    for (const piece of [TIME_BAR, TIME_TIP, DIFF_MARKS]) piece.load().catch(() => undefined);
  }, [short]);
  const stopHidden = useEffectEvent(() => {
    if (playing) changePlaying(false, false);
  });
  useEffect(() => {
    if (!timeBarVisible) stopHidden();
  }, [timeBarVisible]);
  const playedModel = useRef(model);
  useEffect(() => {
    if (playedModel.current === model) return;
    playedModel.current = model;
    stopPlaying();
  }, [model]);

  /** Shows the filter bar and puts the focus on "+ Filter" (Shift+F, the toolbar's button). */
  function openFilters() {
    setFilterBarOpen(true);
    setFilterFocus((n) => n + 1);
  }

  /** Ctrl+Z: a step being loaded is cancelled; otherwise the newest step of the history goes. */
  function undo(): boolean {
    if (explorerOn && explorer.pending !== null) {
      const name = explorer.pending.caption;
      explorer.undo();
      setAnnouncement(t("graph.announce.undone", { name }));
      return true;
    }
    const step = history.undo();
    if (step === null) return false;
    setAnnouncement(t("graphCanvas.announce.undone", { step: step.label }));
    return true;
  }

  function redo(): boolean {
    const step = history.redo();
    if (step === null) return false;
    setAnnouncement(t("graphCanvas.announce.redone", { step: step.label }));
    return true;
  }

  /** Shows or hides the suggested edges and says which (key U, the summary's button). */
  function toggleSuggestions() {
    const next = !showSuggested;
    setShowSuggested(next);
    setAnnouncement(
      next
        ? t("graphCanvas.quick.suggestionsShown", { count: number.format(suggestedView.length) })
        : t("graphCanvas.quick.suggestionsHidden"),
    );
  }

  /** The view indexes of nodes by their model ids. */
  function viewNodes(ids: readonly string[]): number[] {
    return ids.flatMap((id) => {
      const at = model.index.get(id);
      const v = at === undefined ? -1 : (view.nodeOf[at] ?? -1);
      return v >= 0 ? [v] : [];
    });
  }

  /** "Nur Pfad zeigen", "Nur diese zeigen": these nodes become the selection, shown alone. */
  function onlyThese(ids: readonly string[]) {
    selectMany(viewNodes(ids));
    if (!only) {
      setOnly(true);
      history.record(
        t("graphCanvas.step.only"),
        () => setOnly(false),
        () => setOnly(true),
      );
    }
  }

  function toggleOnly() {
    if (selected.size === 0 && !only) return;
    const next = !only;
    setOnly(next);
    history.record(
      t(next ? "graphCanvas.step.only" : "graphCanvas.step.all"),
      () => setOnly(!next),
      () => setOnly(next),
    );
  }

  function chooseTool(name: CanvasTool, locked: boolean) {
    setTool({ name, locked });
    const toolName = t(`graphCanvas.tool.${name}`);
    setAnnouncement(
      locked
        ? t("graphCanvas.tool.locked", { tool: toolName })
        : t("graphCanvas.announce.tool", { tool: toolName }),
    );
  }

  function openSearch() {
    setSearch((current) => current ?? { query: "", scope: DEFAULT_SCOPE, current: -1 });
  }

  // The search's hits.
  const searchQuery = search?.query ?? "";
  const searchScope = search?.scope ?? DEFAULT_SCOPE;
  // Typing stays quick in large graphs: the hits follow the field when there is time.
  const deferredQuery = useDeferredValue(searchQuery);
  const hits = useMemo(
    () => (deferredQuery === "" ? [] : searchGraph(model, deferredQuery, searchScope)),
    [model, deferredQuery, searchScope],
  );

  /** The search jumps to a hit: shown first when hidden, its group opened, then selected. */
  function jumpTo(at: number) {
    const hit = hits[at];
    if (hit === undefined) return;
    setSearch((current) => (current === null ? current : { ...current, current: at }));
    setAnnouncement(
      t("graphCanvas.announce.hit", {
        at: number.format(at + 1),
        count: number.format(hits.length),
        name: hit.caption,
        label: hit.label === "" ? t("graph.cluster.unlabelled") : hit.label,
      }),
    );
    if (hit.kind === "edge") {
      const data = model.edges[hit.index];
      if (data !== undefined && hiddenEdgeIds.includes(data.id)) showItems([data.id]);
      const index = view.edgeOf[hit.index] ?? -1;
      if (index >= 0) pickEdge(index);
      return;
    }
    const data = model.nodes[hit.index];
    if (data === undefined) return;
    if (hiddenIds.includes(data.id)) showItems([data.id]);
    const node = view.nodes[view.nodeOf[hit.index] ?? -1];
    if (node !== undefined && node.node < 0) openNode(node);
    setJumpTarget(data.id);
  }

  /** What a hit needs before it can be shown: "hidden", or "in group Supplier". */
  function noteOf(hit: SearchHit): string | null {
    if (hit.kind === "edge") {
      const data = model.edges[hit.index];
      return data !== undefined && hiddenEdgeIds.includes(data.id)
        ? t("graphCanvas.search.hidden")
        : null;
    }
    const data = model.nodes[hit.index];
    if (data !== undefined && hiddenIds.includes(data.id)) return t("graphCanvas.search.hidden");
    const node = view.nodes[view.nodeOf[hit.index] ?? -1];
    return node !== undefined && node.node < 0
      ? t("graphCanvas.search.inGroup", { name: node.caption })
      : null;
  }

  /** Opens the context menu for the focused element, the selection or the canvas (Shift+F10). */
  function menuAtFocus() {
    const box = stageRef.current?.getBoundingClientRect();
    const middle = {
      x: (box?.left ?? 0) + (box?.width ?? 0) / 2,
      y: (box?.top ?? 0) + (box?.height ?? 0) / 2,
    };
    const walked = edgeWalk === null ? undefined : walkedEdges(edgeWalk)[edgeWalk.at];
    const kind: "node" | "edge" = walked !== undefined ? "edge" : "node";
    const index = walked ?? cursorIndex ?? primary;
    const target = index === null ? null : (canvasRef.current?.targetOf(kind, index) ?? null);
    const at = target === null ? middle : { x: target.x + target.reach, y: target.y };
    openMenu(
      target ?? (index === null ? null : { kind, index, x: at.x, y: at.y, reach: 0 }),
      at,
      "keyboard",
    );
  }

  /** The menu for what lies at `target`: a node of a larger selection opens the selection's. */
  function openMenu(
    target: CanvasTarget | null,
    at: { x: number; y: number },
    via: MenuVia = "pointer",
  ) {
    const owner = rootRef.current;
    if (owner === null) return;
    setCard(null);
    menuReturn.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const opening: MenuOpening = { at, via, target: owner, owner };
    if (target === null) {
      setMenu({ kind: "canvas", index: -1, opening });
    } else if (target.kind === "edge") {
      setMenu({ kind: "edge", index: target.index, opening });
    } else if (selected.has(target.index) && selected.size > 1) {
      setMenu({ kind: "selection", index: target.index, opening });
    } else {
      const key = view.nodes[target.index]?.key;
      if (key !== undefined) setCursor(key);
      setMenu({ kind: "node", index: target.index, opening });
    }
  }

  /** Another layout, or another option of the one shown. A radial one stands around the selection. */
  function changeLayout(patch: Partial<LayoutSettings>) {
    const before = choice.settings;
    const after = { ...before, ...patch };
    // Each change of the layout is a step of the view's history (canvas/history.ts).
    history.record(
      t("graphCanvas.step.layout", { name: t(`graphCanvas.layout.${after.mode}`) }),
      () => choice.change(before),
      () => choice.change(after),
    );
    const next = patch.mode;
    if (next === undefined || next === layout) {
      choice.change(patch);
      return;
    }
    choice.change(patch, selection);
    // A change of layout releases the pinned nodes and says so (Graph081 board, frame 14).
    const released = pinnedPlaces.size;
    if (released > 0) releaseAll();
    const name = t(`graphCanvas.layout.${next}`);
    setAnnouncement(
      released > 0
        ? t("graph.announce.layoutReleased", { name, count: number.format(released) })
        : t("graph.announce.layout", { name }),
    );
  }

  function rearrange() {
    // Only forces and radial can come out differently; the others are fixed by their input.
    if (!canRearrange(drawnLayout)) return;
    choice.rearrange(selection);
    setAnnouncement(t("graph.announce.rearranged"));
  }

  function cancelLayout() {
    choice.back();
    setAnnouncement(
      t("graph.announce.layoutCancelled", { name: t(`graphCanvas.layout.${drawnLayout}`) }),
    );
  }

  // Follows "t" sequences, so their second key reaches the time range (keys.ts). T on its own
  // toggles the bar once no second key followed within the sequence's time.
  const timeKeys = useRef(timeSequence());
  const timeToggle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toggleTimeBar = useEffectEvent(() => {
    timeToggle.current = null;
    if (short) return;
    if (timeBarShown) setTimeBarOpen(false);
    else openTime();
  });
  function cancelTimeToggle() {
    if (timeToggle.current === null) return;
    clearTimeout(timeToggle.current);
    timeToggle.current = null;
  }
  // A toggle still waiting when the panel goes does nothing.
  useEffect(
    () => () => {
      if (timeToggle.current !== null) clearTimeout(timeToggle.current);
    },
    [],
  );
  const pointerFocus = usePointerFocusMark();

  function onStageKey(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposingKey(event)) return;
    // Any key on the canvas ends a playback, so what it does acts on a graph that holds still.
    if (!MODIFIER_KEYS.has(event.key)) endPlayback();
    // A held result's keys (board Graph087, frame 25): G opens "Gruppen", B goes to the bundles,
    // Backspace closes the open group the focus is in.
    if (held !== null && heldKey(event)) return;
    if (explain.entry === "ready" && matchesShortcut("graph.explain", event)) {
      const target = selectionTarget();
      if (target !== null) {
        event.preventDefault();
        explain.explain(target);
        return;
      }
    }
    // The quick actions' keys (board Graph082, frame 20); Escape closes their answer first.
    if (quick !== null) {
      if (event.key === "Escape" && quick.state !== null) {
        event.preventDefault();
        quick.close();
        return;
      }
      if (matchesShortcut("graph.path", event) && chosenIds.length >= 2) {
        event.preventDefault();
        if (chosenIds.length === 2) {
          quick.path("shortest", chosenIds[0] as string, chosenIds[1] as string);
        } else {
          quick.connect(chosenIds);
        }
        return;
      }
      if (matchesShortcut("graph.previousPath", event) && quick.state?.kind === "path") {
        event.preventDefault();
        quick.step(-1);
        return;
      }
      if (matchesShortcut("graph.nextPath", event) && quick.state?.kind === "path") {
        event.preventDefault();
        quick.step(1);
        return;
      }
      if (matchesShortcut("graph.top", event)) {
        event.preventDefault();
        if (quick.state?.kind === "top") quick.close();
        else quick.top("pageRank");
        return;
      }
    }
    if (matchesShortcut("graph.filters", event)) {
      event.preventDefault();
      openFilters();
      return;
    }
    if (matchesShortcut("graph.suggestions", event) && suggestedView.length > 0) {
      event.preventDefault();
      toggleSuggestions();
      return;
    }
    // The second key of a "t" sequence belongs to the time range (timeShortcuts.ts); T on its
    // own opens and closes the time bar, which the sequence leaves as it is.
    const timeStart = matchesShortcut("graph.timeBar", event);
    if (timeKeys.current({ ...pressOf(event), timeStamp: event.timeStamp })) {
      // A second key of the sequence: the "t" before it was not meant for the bar.
      cancelTimeToggle();
      if (timeStart && !short) {
        timeToggle.current = setTimeout(() => toggleTimeBar(), SEQUENCE_MS);
      }
      return;
    }
    const action = canvasKey(pressOf(event), {
      rect: tool.name === "rect",
      walking: edgeWalk !== null,
    });
    if (action === null) {
      // Shift+L is the layout's "Arrange again" (keys.ts leaves it to the panel).
      if (matchesShortcut("graph.rearrange", event)) {
        event.preventDefault();
        rearrange();
      }
      return;
    }
    const cursorAt = cursorIndex ?? primary;
    switch (action.kind) {
      case "undo":
        if (undo()) event.preventDefault();
        return;
      case "redo":
        if (redo()) event.preventDefault();
        return;
      case "selectAll":
        event.preventDefault();
        selectAll();
        return;
      case "invert":
        event.preventDefault();
        invertSelection();
        return;
      case "menu":
        event.preventDefault();
        menuAtFocus();
        return;
      case "nudge": {
        // Alt+arrows move the selection or the focused node and pin it there.
        event.preventDefault();
        const nodes = (
          selectedList.length > 0 ? selectedList : cursorAt === null ? [] : [cursorAt]
        ).filter((i) => idOf(i) !== undefined);
        moved(canvasRef.current?.nudge(nodes, action.dx, action.dy) ?? []);
        return;
      }
      case "area":
        // The rectangle with the keyboard: arrows move the corner, Enter sets it and then selects.
        event.preventDefault();
        canvasRef.current?.areaKey(action.key, action.big);
        return;
      case "walkMove":
      case "walkSelect": {
        event.preventDefault();
        if (edgeWalk === null) return;
        const around = walkedEdges(edgeWalk);
        if (around.length === 0) return;
        if (action.kind === "walkSelect") {
          const edge = around[edgeWalk.at];
          if (edge !== undefined) pickEdge(edge);
          return;
        }
        const at = (edgeWalk.at + action.by + around.length) % around.length;
        setEdgeWalk({ ...edgeWalk, at });
        setAnnouncement(
          t("graphCanvas.announce.edgeAt", {
            edge: describeEdge(around[at] as number),
            at: number.format(at + 1),
            count: number.format(around.length),
          }),
        );
        return;
      }
      case "move": {
        event.preventDefault();
        const next = canvasRef.current?.nodeToward(primary, action.direction) ?? null;
        if (next === null) return;
        const node = view.nodes[next];
        if (node === undefined) return;
        if (selection.length > 1) {
          // Several selected: the arrows move the cursor, Space takes it in or out.
          setCursor(node.key);
          setAnnouncement(describeNode(next));
          canvasRef.current?.reveal(next);
        } else {
          select(next);
        }
        return;
      }
      case "activate": {
        if (cursorAt === null) return;
        event.preventDefault();
        const node = view.nodes[cursorAt];
        if (node !== undefined && node.node >= 0 && explorerOn) expand(cursorAt);
        else activate(cursorAt);
        return;
      }
      case "toggleSelect":
        if (cursorAt === null) return;
        event.preventDefault();
        select(cursorAt, true);
        return;
      case "pin":
        if (cursorAt === null) return;
        event.preventDefault();
        togglePins(selected.has(cursorAt) && selectedList.length > 1 ? selectedList : [cursorAt]);
        return;
      case "only":
        event.preventDefault();
        toggleOnly();
        return;
      case "hide":
        event.preventDefault();
        hideSelection();
        return;
      case "showAll":
        event.preventDefault();
        showItems();
        return;
      case "neighbours":
        event.preventDefault();
        addNeighbours();
        return;
      case "note": {
        if (!notesOn || explorationHost === undefined || cursorAt === null) return;
        const node = view.nodes[cursorAt];
        if (node === undefined || node.node < 0) return;
        event.preventDefault();
        writeNoteOn(cursorAt);
        return;
      }
      case "walk":
        event.preventDefault();
        walkEdges(cursorAt);
        return;
      case "tool":
        event.preventDefault();
        chooseTool(action.tool, false);
        return;
      case "search":
        event.preventDefault();
        openSearch();
        return;
      case "card":
        event.preventDefault();
        toggleCard(cursorAt);
        return;
      case "minimap":
        event.preventDefault();
        setMinimap(!minimapOpen);
        return;
      case "view":
        event.preventDefault();
        setDisplay("table");
        return;
      case "zoom":
        event.preventDefault();
        canvasRef.current?.zoom(action.factor);
        return;
      case "fit":
        event.preventDefault();
        canvasRef.current?.reset();
        return;
    }
  }

  /** The keys of a held result's canvas; true when the key was taken. */
  function heldKey(event: KeyboardEvent<HTMLDivElement>): boolean {
    if (held === null) return false;
    if (matchesShortcut("graph.groups", event)) {
      event.preventDefault();
      held.openLevels();
      return true;
    }
    if (matchesShortcut("graph.bundles", event)) {
      event.preventDefault();
      walkBundles(cursorIndex ?? primary);
      return true;
    }
    if (matchesShortcut("graph.closeGroup", event)) {
      const at = cursorIndex ?? primary;
      const node = at === null ? undefined : view.nodes[at];
      const ring = node?.heldOpen === true ? at : node?.within;
      const group = ring === undefined || ring === null ? undefined : view.nodes[ring];
      if (group?.held === undefined || group.heldOpen !== true) return false;
      event.preventDefault();
      held.close(group.held);
      // The focus goes to the group, which stands closed in the same place.
      setCursor(group.key);
      return true;
    }
    return false;
  }

  /**
   * B: from the focused node or group to the bundles (frame 25): the bundles at it, or at the
   * ring it lies in, else all bundles; the arrow keys go through them like K's walk.
   */
  function walkBundles(cursorAt: number | null) {
    const node = cursorAt === null ? undefined : view.nodes[cursorAt];
    const from = node === undefined ? null : node.node >= 0 ? (node.within ?? null) : cursorAt;
    const bundles = view.edges.flatMap((edge, i) =>
      edge.edge < 0 && visibility.edges[i] === 1 ? [i] : [],
    );
    const at =
      from === null
        ? []
        : bundles.filter((i) => {
            const edge = view.edges[i] as ViewEdge;
            return edge.source === from || edge.target === from;
          });
    const list = at.length > 0 ? at : bundles;
    if (list.length === 0) {
      setAnnouncement(t("graphCanvas.held.noBundles"));
      return;
    }
    setEdgeWalk({ node: from ?? cursorAt ?? -1, at: 0, list });
    setAnnouncement(
      t("graphCanvas.announce.edgeAt", {
        edge: describeEdge(list[0] as number),
        at: number.format(1),
        count: number.format(list.length),
      }),
    );
  }

  /** K: to the edges of the focused node, and back. */
  function walkEdges(cursorAt: number | null) {
    if (edgeWalk !== null) {
      setEdgeWalk(null);
      if (edgeWalk.node >= 0) setAnnouncement(describeNode(edgeWalk.node));
      return;
    }
    if (cursorAt === null) return;
    const around = edgesAt(cursorAt);
    if (around.length === 0) {
      setAnnouncement(t("graphCanvas.announce.noEdges"));
      return;
    }
    setEdgeWalk({ node: cursorAt, at: 0 });
    setAnnouncement(
      t("graphCanvas.announce.edgeAt", {
        edge: describeEdge(around[0] as number),
        at: number.format(1),
        count: number.format(around.length),
      }),
    );
  }

  /** I: the info card of the focused node or edge, or away again. */
  function toggleCard(cursorAt: number | null) {
    if (card !== null) {
      setCard(null);
      return;
    }
    const walked = edgeWalk === null ? undefined : walkedEdges(edgeWalk)[edgeWalk.at];
    const target =
      walked !== undefined
        ? canvasRef.current?.targetOf("edge", walked)
        : cursorAt === null
          ? null
          : canvasRef.current?.targetOf("node", cursorAt);
    setCard(target ?? null);
  }

  // Announces what a finished step loaded, once per step (not again when a later one is taken
  // back or the step is put back by "Redo").
  const announcedSteps = useRef(new Set<number>());
  const newest = explorer?.steps.at(-1);
  useEffect(() => {
    if (newest === undefined || announcedSteps.current.has(newest.id)) return;
    announcedSteps.current.add(newest.id);
    setAnnouncement(
      newest.total === null
        ? t("graph.announce.loaded", { name: newest.caption, count: newest.loaded })
        : t("graph.announce.loadedOf", {
            name: newest.caption,
            count: newest.skipped + newest.loaded,
            total: newest.total,
          }),
    );
  }, [newest, t]);

  // Explorer steps are steps of the view's history too: Ctrl+Z takes back the newest step,
  // explorer step or not. A step taken back in the step bar leaves the history (decision 5).
  const explorerRef = useRef(explorer);
  useLayoutEffect(() => {
    explorerRef.current = explorer;
  });
  const recordedSteps = useRef(new Set<number>());
  const explorerSteps = explorer?.steps;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the steps decide; history and texts follow
  useEffect(() => {
    if (explorerSteps === undefined) return;
    const ids = new Set(explorerSteps.map((step) => step.id));
    const now = history.now();
    history.drop((step) => {
      const id = step.tag?.startsWith("explorer:") === true ? Number(step.tag.slice(9)) : null;
      return id !== null && !ids.has(id) && now.steps.indexOf(step) < now.done;
    });
    for (const step of explorerSteps) {
      if (recordedSteps.current.has(step.id)) continue;
      recordedSteps.current.add(step.id);
      history.record(
        t("graphCanvas.step.explorer", {
          name: step.caption,
          count: countText(t, language, "node", step.loaded),
        }),
        () => explorerRef.current?.remove(step.id),
        () => explorerRef.current?.putBack(step),
        `explorer:${step.id}`,
      );
    }
  }, [explorerSteps]);

  // The node the search jumps to once the view draws it (a group opened, a hidden node shown).
  const [jumpTarget, setJumpTarget] = useState<string | null>(null);
  useEffect(() => {
    if (jumpTarget === null) return;
    const index = nodeIndexOf(model, view, jumpTarget);
    if (index === null || visibility.nodes[index] !== 1) return;
    setJumpTarget(null);
    const key = view.nodes[index]?.key;
    if (key === undefined) return;
    setSelection([key]);
    setEdgeSelection([]);
    setSheetEdge(null);
    setCursor(key);
    canvasRef.current?.focus(index);
  }, [jumpTarget, model, view, visibility]);

  // The info card shows once the pointer rested on a node or an edge; it goes at once.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    },
    [],
  );
  function hovered(target: CanvasTarget | null) {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    if (target === null) {
      setCard(null);
      return;
    }
    hoverTimer.current = setTimeout(() => setCard(target), CARD_DELAY_MS);
  }

  // The panel's one toolbar row, which the canvas tools fold into as far as it needs (RowTools).
  const [row, setRow] = useState<HTMLElement | null>(null);
  const [rowWrap, setRowWrap] = useState(false);
  const { measure: measureTools, width: toolsWidth, height: toolsHeight } = useBoxSize();
  const minimapSize = useBoxSize();
  // The folded minimap's button, for the corner kept free: in a small panel it sits in the corner
  // itself, otherwise at the top of the minimap's place. The open minimap has its fixed size.
  const foldedWidth = minimapOpen ? 0 : minimapSize.width;
  const foldedHeight = minimapOpen
    ? 0
    : minimapSmall
      ? minimapSize.height
      : Math.max(minimapSize.height, MINIMAP_HEIGHT);
  // No node is placed under the open search box (top left) or the minimap, open or folded to its
  // button (bottom right).
  const keepOut = useMemo<KeepOut[]>(
    () => [
      { corner: "topLeft", width: toolsWidth, height: toolsHeight },
      ...(minimapOpen
        ? [{ corner: "bottomRight" as const, width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT }]
        : foldedWidth > 0
          ? [{ corner: "bottomRight" as const, width: foldedWidth, height: foldedHeight }]
          : []),
    ],
    [toolsWidth, toolsHeight, minimapOpen, foldedWidth, foldedHeight],
  );

  const notices: ReactNode[] = [];
  if (model.cut) {
    notices.push(
      t("graph.notice.cut", {
        shown: number.format(model.nodes.length),
        count: number.format(model.total.nodes),
      }),
    );
  }
  for (const notice of model.notices) {
    notices.push(noticeText(t, notice) || t("graph.notice.truncated"));
  }
  if (model.truncated && model.notices.length === 0) notices.push(t("graph.notice.truncated"));
  if (model.dangling > 0)
    notices.push(t("graph.notice.dangling", { count: number.format(model.dangling) }));

  const drawn = display === "graph" && DRAWABLE && !hierarchyTooLarge;
  const legend = useMemo(
    () =>
      labelCounts(model).map(({ label, index, count }) => ({
        label,
        count,
        group: labelGroup(index),
        shape: labelShape(index),
      })),
    [model, labelGroup, labelShape],
  );

  // The query's own node count (before the node limit) and the nodes the steps added beyond it;
  // counted only while the explorer bar or the step note can show them.
  const needsBase = explorerOn || steps.length > 0;
  const baseCount = useMemo(
    () => (needsBase ? nodeIds(graphs.map((g) => g.graph)).size : model.nodes.length),
    [graphs, needsBase, model],
  );
  const fromSteps = Math.max(0, model.nodes.length - baseCount);

  // Pins in the order they were pinned, with the step that brought each.
  const pinEntries: PinEntry[] = pins.map((id) => {
    const at = model.index.get(id);
    const index = at === undefined ? -1 : (view.nodeOf[at] ?? -1);
    const stepAt = steps.findIndex((s) => s.graph.nodes.some((n) => n.id === id));
    const inBase = graphs.some((g) => g.graph.nodes.some((n) => n.id === id));
    return {
      id,
      caption: (at === undefined ? undefined : model.nodes[at]?.caption) ?? id,
      step: inBase || stepAt < 0 ? 0 : stepAt + 1,
      index: index >= 0 && view.nodes[index]?.node === at ? index : null,
    };
  });

  const primaryModel = primary === null ? null : modelIndex(primary);
  const primaryData = primaryModel === null ? undefined : model.nodes[primaryModel];
  const primaryStep = primaryData === undefined ? undefined : lastStepOf(primaryData.id);
  // The node actions (Graph084 board, frame 21), with the dashboard's values and time range.
  const actionContext = { values: linkValues, range: host.linkRange };
  const actionsOf = (at: number | null) => {
    const data = at === null ? undefined : model.nodes[at];
    return data === undefined ? [] : nodeActions(options.actions, data, actionContext);
  };
  const primaryLinks = actionsOf(primaryModel);
  const edgeLinksOf = (edge: number) => {
    const data = model.edges[edge];
    return data === undefined
      ? []
      : edgeActions(options.actions, data, actionContext).flatMap((a) =>
          "href" in a ? [{ title: a.title, href: a.href, newTab: a.newTab }] : [],
        );
  };
  const expandText =
    !explorerOn || primaryData === undefined
      ? null
      : explorer.pending?.nodeId === primaryData.id
        ? t("graph.explorer.loading")
        : primaryStep === undefined
          ? t("graph.explorer.expand")
          : hasMore(primaryStep)
            ? t("graph.explorer.more", { count: number.format(primaryStep.settings.limit) })
            : null;
  const moreText =
    primaryStep === undefined || primaryStep.total === null
      ? null
      : t("graph.explorer.loadedOf", {
          name: primaryStep.caption,
          total: number.format(primaryStep.total),
          count: number.format(primaryStep.skipped + primaryStep.loaded),
        });

  // The exploration as a Cypher query, for Explore (Neo4j and Memgraph: TigerGraph's steps are
  // GSQL the server writes, with no text of their own to open).
  const shownIds =
    explorerOn && host.openInExplore !== undefined && canOpenAsQuery(explorer.kind)
      ? view.nodes.flatMap((node, i) =>
          node.node >= 0 && visibility.nodes[i] === 1 ? [model.nodes[node.node]?.id ?? ""] : [],
        )
      : [];
  const queryNote =
    shownIds.length > MAX_QUERY_NODES
      ? t("graph.steps.tooManyForQuery", { max: number.format(MAX_QUERY_NODES) })
      : null;
  const openQuery = (() => {
    if (!explorerOn || host.openInExplore === undefined) return null;
    const ids = shownIds;
    if (ids.length > MAX_QUERY_NODES) return null;
    const cypher = explorationQuery(explorer.kind, ids);
    if (cypher === null) return null;
    const openInExplore = host.openInExplore;
    return () => openInExplore(explorer.datasourceId, { cypher });
  })();

  const explorerNote =
    explorer === null
      ? null
      : explorer.unavailable === "kind"
        ? t("graph.explorer.noKind")
        : explorer.unavailable === "right"
          ? t("graph.explorer.noRight")
          : null;
  const showSheet =
    (sheetOpen && primary !== null) || selectedList.length > 1 || pinEntries.length > 0;

  // The board offers top to bottom and left to right; a panel set to another direction keeps it.
  const directionChoices = TOOLBAR_DIRECTIONS.includes(options.elkDirection)
    ? TOOLBAR_DIRECTIONS
    : [...TOOLBAR_DIRECTIONS, options.elkDirection];
  // Kalzit's layers point down; another direction lays the hierarchy out with ELK.
  const elk = hierarchyElk(options, direction);
  const layoutExtras = useMemo<LayoutExtras>(
    () => ({ input: plans.input, pinned: pinnedPlaces, seed: choice.seed }),
    [plans.input, pinnedPlaces, choice.seed],
  );
  const captionOf = (key: string) => view.nodes[viewIndex.get(key) ?? -1]?.caption;
  const captions = (keys: readonly string[]) =>
    keys.flatMap((key) => {
      const caption = captionOf(key);
      return caption === undefined ? [] : [caption];
    });
  const placedNote = placedText(t, number, drawnLayout, plans.chosen);
  const refusedNote =
    hierarchyTooLarge || layout === drawnLayout
      ? null
      : refusedText(t, number, layout, drawnLayout, plans.chosen, options.nodeLimit);
  const primaryCaption = primary === null ? null : (view.nodes[primary]?.caption ?? null);
  const sizeNote =
    options.sizeBy === ""
      ? null
      : options.sizeBy === "degree"
        ? t("graph.legend.sizeByDegree")
        : t("graph.legend.sizeBy", { name: options.sizeBy });

  /** The table view takes the history's keys too, and A goes back to the drawing. */
  function onTableKey(event: KeyboardEvent<HTMLElement>) {
    if (isComposingKey(event)) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    if (matchesShortcut("graph.undo", event)) {
      if (undo()) event.preventDefault();
    } else if (matchesShortcut("graph.redo", event)) {
      if (redo()) event.preventDefault();
    } else if (matchesShortcut("graph.showAll", event)) {
      event.preventDefault();
      showItems();
    } else if (matchesShortcut("graph.view", event) && DRAWABLE) {
      event.preventDefault();
      setDisplay("graph");
    }
  }

  const pinnedText =
    editOptions === undefined
      ? t("graphCanvas.summary.pinned", { count: number.format(pins.length) })
      : t("graphCanvas.summary.pinnedPanel", { count: number.format(pins.length) });

  /** Copies an element's properties as JSON, for "Copy properties". */
  function copyProperties(properties: Record<string, unknown>) {
    const text = JSON.stringify(properties, null, 2);
    void navigator.clipboard?.writeText(text).then(
      () => setAnnouncement(t("graphCanvas.announce.copied")),
      () => setAnnouncement(t("graphCanvas.announce.notCopied")),
    );
  }

  /**
   * The entries of a context menu (Graph 0.8.1 board, frame 3). An entry the person may not use
   * is left out; one that can do nothing right now stays, greyed, with the reason.
   */
  function menuOf(open: CanvasMenu): {
    title: string;
    detail?: string;
    entries: CanvasMenuEntry[];
  } {
    const query = explorerOn;
    const nothingPinned = pins.length === 0 ? t("graphCanvas.menu.nothingPinned") : undefined;
    if (open.kind === "edge") {
      const edge = view.edges[open.index];
      const data = edge !== undefined && edge.edge >= 0 ? model.edges[edge.edge] : undefined;
      const type = data?.type ?? "";
      return {
        title: describeEdge(open.index),
        entries: [
          {
            key: "ends",
            label: t("graphCanvas.edge.selectEnds"),
            onSelect: () => edge !== undefined && selectMany([edge.source, edge.target]),
          },
          ...(data === undefined
            ? []
            : [
                {
                  key: "type",
                  label: t("graphCanvas.menu.edgesOfType", { type }),
                  onSelect: () => {
                    const all = edgesOfType(view, visibility, type);
                    setSelection([]);
                    setEdgeSelection(all.flatMap((i) => view.edges[i]?.key ?? []));
                    setSheetEdge(edge?.key ?? null);
                    setAnnouncement(
                      t("graphCanvas.announce.edgesSelected", {
                        edges: countText(t, language, "edge", all.length),
                      }),
                    );
                  },
                },
              ]),
          { kind: "separator", key: "s1" },
          {
            key: "hide",
            label: t("graphCanvas.hide"),
            icon: "eyeOff",
            shortcut: "graph.hide",
            onSelect: () => hideItems([], [open.index]),
          },
          ...(data === undefined
            ? []
            : [
                {
                  key: "hideType",
                  label: t("graphCanvas.menu.hideType", { type }),
                  onSelect: () => hideItems([], edgesOfType(view, visibility, type)),
                },
                { kind: "separator" as const, key: "s2" },
                {
                  key: "copy",
                  label: t("graphCanvas.menu.copy"),
                  icon: "copy" as const,
                  onSelect: () => copyProperties(data.properties),
                },
              ]),
          ...(data === undefined || explain.entry === "hidden"
            ? []
            : [
                { kind: "separator" as const, key: "sAi" },
                {
                  key: "explain",
                  label: t("ai.graph.explainEdge"),
                  icon: "sparkle" as const,
                  unavailable: explain.reason,
                  onSelect: () =>
                    explain.explain({ kind: "selection", nodes: [], edges: [data.id] }),
                },
              ]),
        ],
      };
    }
    if (open.kind === "selection") {
      const allPinned = selectedList.every((i) => {
        const id = idOf(i);
        return id !== undefined && pins.includes(id);
      });
      return {
        title: selectionText(selected),
        entries: [
          {
            key: "invert",
            label: t("graphCanvas.selection.invert"),
            shortcut: "graph.invert",
            onSelect: invertSelection,
          },
          {
            key: "neighbours",
            label: t("graphCanvas.menu.addNeighbours"),
            shortcut: "graph.neighbours",
            onSelect: addNeighbours,
          },
          ...(explain.entry === "hidden"
            ? []
            : [
                {
                  key: "explain",
                  label: t("ai.graph.explainSelection"),
                  icon: "sparkle" as const,
                  shortcut: "graph.explain" as const,
                  unavailable: explain.reason,
                  onSelect: () => {
                    const target = selectionTarget();
                    if (target !== null) explain.explain(target);
                  },
                },
              ]),
          { kind: "separator", key: "s1" },
          {
            key: "hide",
            label: t("graphCanvas.hide"),
            icon: "eyeOff",
            shortcut: "graph.hide",
            onSelect: hideSelection,
          },
          {
            key: "only",
            label: t("graphCanvas.selection.only"),
            shortcut: "graph.only",
            checked: only,
            onSelect: toggleOnly,
          },
          {
            key: "pin",
            label: allPinned ? t("graph.pin.remove") : t("graph.pin.add"),
            shortcut: "graph.pin",
            onSelect: () => togglePins(selectedList),
          },
          ...(multi && variable !== null
            ? [
                {
                  key: "variable",
                  label: t("graphCanvas.menu.setValues", {
                    name: variable,
                    count: number.format(values.length),
                  }),
                  unavailable: values.length === 0 ? t("graphCanvas.menu.noValues") : undefined,
                  onSelect: setVariableValuesFromSelection,
                },
              ]
            : []),
          // The selected nodes as a file: the export's dialog, where "Selection" is a scope.
          ...(host.exportData?.allowed === true && held === null
            ? [
                { kind: "separator" as const, key: "s2" },
                {
                  key: "csvNodes",
                  label: t("graphCanvas.menu.export", { format: t("graph.export.csvNodes") }),
                  icon: "download" as const,
                  onSelect: () => setExportOpen({ kind: "data", format: "csvNodes" }),
                },
              ]
            : []),
        ],
      };
    }
    if (open.kind === "node") {
      const node = view.nodes[open.index];
      const m = modelIndex(open.index);
      const data = m === null ? undefined : model.nodes[m];
      const isPinned = data !== undefined && pins.includes(data.id);
      // Its name, and its kind with the labels quieter under it (board ContextMenus086, frame 5).
      const title = node?.caption ?? "";
      const detail =
        data === undefined
          ? undefined
          : t("contextMenu.kind.node", {
              labels: data.labels.join(", ") || t("graph.cluster.unlabelled"),
            });
      const step = data === undefined ? undefined : lastStepOf(data.id);
      const openOne =
        data !== undefined && query && host.openInExplore !== undefined
          ? explorationQuery(explorer.kind, [data.id])
          : null;
      const openInExplore = host.openInExplore;
      const actions = actionsOf(m);
      // One literal, not pushes: the React Compiler takes an array that closures are pushed into
      // as one that reads their refs during render, and then leaves the whole panel uncompiled.
      const entries: CanvasMenuEntry[] = [
        ...(data !== undefined && query
          ? [
              {
                key: "expand",
                label: t("graphCanvas.menu.expand"),
                unavailable:
                  explorer.pending !== null
                    ? t("graph.explorer.loading")
                    : step !== undefined && !hasMore(step)
                      ? t("graphCanvas.menu.allLoaded")
                      : undefined,
                onSelect: () => expand(open.index),
              },
            ]
          : []),
        ...(node !== undefined && node.node < 0 && node.heldOpen !== true
          ? [
              {
                key: "open",
                label: t("graphCanvas.menu.openGroup"),
                onSelect: () => openNode(node),
              },
            ]
          : []),
        // A held result's open group closes from its ring; a pulled-out node goes back into its
        // group (board Graph087, frames 8 and 12).
        ...(node?.held !== undefined && node.heldOpen === true && held !== null
          ? [
              {
                key: "close",
                label: t("graphCanvas.held.close"),
                onSelect: () => held.close(node.held as string),
              },
            ]
          : []),
        ...(data !== undefined && held?.isPulled(data.id) === true
          ? [
              {
                key: "pullBack",
                label: t("graphCanvas.held.pullBack"),
                onSelect: () => held.pullBack(data.id, nodeCaptionOf(open.index)),
              },
            ]
          : []),
        {
          key: "neighbours",
          label: t("graphCanvas.menu.selectNeighbours"),
          shortcut: "graph.neighbours",
          onSelect: () =>
            selectMany([open.index, ...neighboursOf(view, visibility, new Set([open.index]))]),
        },
        ...(data !== undefined && explain.entry !== "hidden"
          ? [
              {
                key: "explain",
                label: t("ai.graph.explainNode"),
                icon: "sparkle" as const,
                unavailable: explain.reason,
                onSelect: () => explain.explain({ kind: "selection", nodes: [data.id], edges: [] }),
              },
            ]
          : []),
        ...(m !== null && found !== null && explain.entry !== "hidden"
          ? [
              {
                key: "explainCommunity",
                label: t("ai.graph.explainCommunity"),
                unavailable: explain.reason,
                onSelect: () => {
                  const target = communityTarget(m);
                  if (target !== null) explain.explain(target);
                },
              },
            ]
          : []),
        { kind: "separator", key: "s1" },
        ...(data !== undefined
          ? [
              {
                key: "pin",
                label: isPinned ? t("graph.pin.remove") : t("graph.pin.add"),
                icon: "pin" as const,
                shortcut: "graph.pin" as const,
                onSelect: () => togglePins([open.index]),
              },
            ]
          : []),
        ...(data !== undefined && explorationHost !== undefined
          ? [
              {
                key: "note",
                label: t("graphCanvas.exploration.notes.menu"),
                shortcut: "graph.note" as const,
                onSelect: () => writeNoteOn(open.index),
              },
            ]
          : []),
        {
          key: "hide",
          label: t("graphCanvas.hide"),
          icon: "eyeOff",
          shortcut: "graph.hide",
          onSelect: () => hideItems([open.index]),
        },
        {
          key: "onlyAround",
          label: t("graphCanvas.menu.onlyAround"),
          onSelect: () => onlyWithNeighbours(open.index),
        },
        ...(data !== undefined && variable !== null && !multi
          ? [
              {
                key: "variable",
                label: t("graphCanvas.menu.setVariable", { name: variable }),
                onSelect: () => setVariableFrom(open.index),
              },
            ]
          : []),
        ...(openOne !== null && openInExplore !== undefined
          ? [
              {
                key: "explore",
                label: t("graphCanvas.menu.openInExplore"),
                onSelect: () => openInExplore(explorer?.datasourceId ?? "", { cypher: openOne }),
              },
            ]
          : []),
        ...(actions.length > 0
          ? [
              { kind: "separator", key: "sa" } as const,
              { kind: "group", key: "actions", label: t("graphCanvas.actions.group") } as const,
              ...actions.map((action, at): CanvasMenuEntry => {
                if ("missing" in action) {
                  return {
                    key: `action-${at}`,
                    label: action.title,
                    unavailable: missingText(t, action.missing),
                    onSelect: () => {},
                  };
                }
                return {
                  key: `action-${at}`,
                  label: action.title,
                  icon: action.leaves === null ? "dashboards" : "external",
                  note:
                    action.leaves === null
                      ? undefined
                      : t("graphCanvas.actions.leaves", { host: action.leaves }),
                  onSelect: () => runAction(action),
                };
              }),
            ]
          : []),
        ...(data !== undefined
          ? [
              { kind: "separator", key: "s2" } as const,
              {
                key: "copy",
                label: t("graphCanvas.menu.copy"),
                icon: "copy" as const,
                onSelect: () => copyProperties(data.properties),
              },
            ]
          : []),
      ];
      return detail === undefined ? { title, entries } : { title, detail, entries };
    }
    const hiddenCount = hiddenEntries.length;
    const ownEdits =
      viewEdits.edits.pins.length +
      viewEdits.edits.hidden.length +
      viewEdits.edits.hiddenEdges.length +
      viewEdits.edits.released.length +
      (filters.own === null ? 0 : 1);
    return {
      title: t("graphCanvas.menu.canvas"),
      entries: [
        {
          key: "all",
          label: t("graphCanvas.menu.selectAll"),
          shortcut: "graph.selectAll",
          onSelect: selectAll,
        },
        {
          key: "search",
          label: t("graphCanvas.search.open"),
          icon: "search",
          shortcut: "graph.search",
          onSelect: openSearch,
        },
        { kind: "separator", key: "s1" },
        {
          key: "show",
          label: t("graphCanvas.menu.showHidden", { count: number.format(hiddenCount) }),
          icon: "eye",
          shortcut: "graph.showAll",
          unavailable: hiddenCount === 0 ? t("graphCanvas.menu.nothingHidden") : undefined,
          onSelect: () => showItems(),
        },
        {
          key: "release",
          label: t("graphCanvas.menu.releaseAll"),
          unavailable: nothingPinned,
          // The layouts release the same way when the layout changes (pinned.ts).
          onSelect: () => releaseAll(),
        },
        {
          key: "showPins",
          label: t("graphCanvas.menu.showPinned"),
          checked: showPins,
          onSelect: () => setShowPins(!showPins),
        },
        ...(editOptions === undefined && ownEdits > 0
          ? [{ key: "back", label: t("graphCanvas.menu.backToPanel"), onSelect: backToPanel }]
          : []),
        { kind: "separator", key: "s2" },
        {
          key: "fit",
          label: t("graph.fit"),
          icon: "expand",
          shortcut: "graph.zoomReset",
          onSelect: () => canvasRef.current?.reset(),
        },
        // The layout menu's "Arrange again", where the layout can come out differently.
        ...(canRearrange(drawnLayout)
          ? [
              {
                key: "rearrange",
                label: t("graphCanvas.layout.rearrange"),
                shortcut: "graph.rearrange" as const,
                onSelect: rearrange,
              },
            ]
          : []),
        // The pictures of the export menu, from the place the picture is of.
        { kind: "separator", key: "s3" },
        ...(["png", "svg", "pdf"] as const).map((format) => ({
          key: `export-${format}`,
          label: t("graphCanvas.menu.export", { format: t(`graph.export.${format}`) }),
          icon: "download" as const,
          unavailable: drawn ? undefined : t("graph.export.notDrawn"),
          onSelect: () => setExportOpen({ kind: "image", format }),
        })),
      ],
    };
  }

  // The quick actions: inside the selection bar while two or more are chosen, alone otherwise.
  const quickBar =
    quick === null ? null : (
      <QuickBar
        quick={quick}
        chosen={chosenIds}
        caption={(id) => {
          const at = model.index.get(id);
          return at === undefined ? id : (model.nodes[at]?.caption ?? id);
        }}
      />
    );

  return (
    <div className="graph" ref={rootRef}>
      <GraphToolbar
        title={title}
        drawable={DRAWABLE}
        layout={
          mode === "force" || layout !== mode
            ? {
                settings: choice.settings,
                availability: plans.availability,
                properties: plans.properties,
                resolved: plans.resolved,
                labels: model.labels,
                selection: captions(selection),
                centers: captions(choice.centers),
                pinned: pinnedPlaces.size,
                onChange: changeLayout,
                onRearrange: canRearrange(drawnLayout) ? rearrange : null,
                onRelease: pinnedPlaces.size > 0 ? releaseAll : null,
              }
            : null
        }
        direction={
          drawnLayout === "hierarchy"
            ? { value: direction, choices: directionChoices, onChange: setDirection }
            : null
        }
        display={display}
        onDisplay={setDisplay}
        explorer={
          explorer === null
            ? null
            : {
                on: explorerOn,
                disabled: explorer.unavailable !== null,
                note: explorerNote,
                onToggle: () => setExploring(!exploring),
              }
        }
        onCloseGroups={open.size > 0 ? closeGroups : null}
        styleRules={panelStyle.button}
        filters={
          held !== null
            ? undefined
            : {
                count: filters.set.filters.length,
                open: filterBarShown,
                toggle: () => (filterBarShown ? setFilterBarOpen(false) : openFilters()),
              }
        }
        time={
          short || held !== null
            ? undefined
            : {
                open: timeBarShown,
                toggle: () => (timeBarShown ? setTimeBarOpen(false) : openTime()),
              }
        }
        measure={setRow}
        wrap={rowWrap}
      >
        {drawn ? (
          <RowTools
            row={row}
            onWrap={setRowWrap}
            title={title}
            tool={tool.name}
            locked={tool.locked}
            onTool={chooseTool}
            searching={search !== null}
            onSearch={() => (search === null ? openSearch() : setSearch(null))}
            history={history.history}
            onUndo={() => undo()}
            onRedo={() => redo()}
            onGoTo={(done) => {
              history.goTo(done);
              setAnnouncement(t("graphCanvas.announce.restored"));
            }}
            onZoom={(factor) => canvasRef.current?.zoom(factor)}
            onFit={() => canvasRef.current?.reset()}
            disabled={palette === null}
          />
        ) : null}
        {explorationHost === undefined ? null : (
          <LazyPiece
            source={EXPLORATION_MENU}
            props={{
              host: explorationHost,
              onNotes: () => setExplorationDialog("notes"),
              onShare: (tab) => setExplorationDialog(tab),
              onDifference: () => setExplorationDialog("difference"),
            }}
          />
        )}
        <GraphExport
          title={title}
          scene={drawn ? () => canvasRef.current?.scene() ?? null : null}
          root={rootRef}
          palette={palette}
          model={model}
          view={view}
          visibility={matchedVisibility}
          selected={selected}
          {...(own === undefined ? {} : { own })}
          open={exportOpen}
          onOpen={setExportOpen}
          dataNote={held === null ? undefined : t("graphCanvas.held.noDataExport")}
          legend={{
            labels: legend,
            hidden: hiddenLabels,
            swatches: options.colorBy === "label",
            property: graph.property as PropertyPaint | null,
            ramp: style.ramp,
            propertyName: options.colorProperty,
            sizeNote,
          }}
        />
      </GraphToolbar>
      {filterBarShown ? (
        <FilterBar
          model={model}
          catalog={filterEntries}
          set={effectiveSet}
          outcome={filterOutcome}
          limits={filterLimits}
          onChange={(next, step) => {
            // A change made in the bar keeps it open, also when it removes the last filter.
            setFilterBarOpen(true);
            filters.change(next, step);
          }}
          announce={setAnnouncement}
          focusSignal={filterFocus}
          help={<FilterHelp />}
        />
      ) : null}
      <p className="graph__summary">
        {t("graph.summary", {
          nodes: countText(t, language, "node", model.nodes.length),
          edges: countText(t, language, "edge", model.edges.length),
          components: countText(t, language, "component", parts.sizes.length),
        })}{" "}
        {fromSteps > 0 && steps.length > 0
          ? `${t("graph.steps.summary", {
              nodes: countText(t, language, "node", fromSteps),
              steps: countText(t, language, "step", steps.length),
            })} `
          : ""}
        {found !== null && fromDatabase
          ? t("graph.communities.database", {
              communities: countText(t, language, "community", found.count),
            })
          : model.nodes.length > COMMUNITY_LIMIT
            ? t("graph.communities.tooLarge", { limit: number.format(COMMUNITY_LIMIT) })
            : found === null
              ? ""
              : t("graph.communities.count", {
                  communities: countText(t, language, "community", found.count),
                })}
        {pins.length > 0 ? ` ${pinnedText} ` : null}
        {suggestedView.length > 0 ? (
          <>
            {` ${t("graphCanvas.quick.suggested", { count: number.format(suggestedView.length) })} `}
            <Button
              variant="ghost"
              size="small"
              aria-pressed={showSuggested}
              onClick={toggleSuggestions}
            >
              {t("graphCanvas.quick.suggestionsToggle")}
            </Button>{" "}
          </>
        ) : null}
        {selectedList.length === 0 && selectedEdges.size === 0 ? null : (
          <span className="graph__summary-hint">
            {" "}
            {sheetEdgeIndex !== null && selectedList.length === 0 && selectedEdges.size === 1
              ? t("graphCanvas.summary.edge", { edge: describeEdge(sheetEdgeIndex) })
              : selectedList.length === 1 && selectedEdges.size === 0 && primaryCaption !== null
                ? t("graph.summary.selection", { name: primaryCaption })
                : selectedList.length > 0
                  ? t("graphCanvas.summary.selection", {
                      what: selectionText(selected, selectedEdges.size),
                    })
                  : t("graphCanvas.announce.edgesSelected", {
                      edges: countText(t, language, "edge", selectedEdges.size),
                    })}{" "}
            <Kbd>Esc</Kbd> {t("graph.summary.clears")}
          </span>
        )}
      </p>
      {hiddenEntries.length + hiddenResting > 0 ? (
        <p className="graph__summary">
          {t("graphCanvas.summary.hidden", {
            nodes: number.format(
              shownCounts(withoutHidden(view, unhidden, hidden.nodes, hidden.edges)).nodes,
            ),
            totalNodes: number.format(shownCounts(unhidden).nodes),
            edges: number.format(
              shownCounts(withoutHidden(view, unhidden, hidden.nodes, hidden.edges)).edges,
            ),
            totalEdges: number.format(shownCounts(unhidden).edges),
            count: number.format(hiddenEntries.length),
          })}
          {hiddenResting > 0
            ? ` ${t("graphCanvas.summary.resting", { count: number.format(hiddenResting) })}`
            : null}
        </p>
      ) : null}
      {marked === null || markedText === null ? null : (
        <p className="graph__summary graph__marked">
          {markedText}{" "}
          {marked.nodes.length > 0 ? (
            <Button variant="ghost" size="small" onClick={() => selectMany(marked.nodes)}>
              {t("graphCanvas.interplay.selectMarked")}
            </Button>
          ) : null}
          <Button variant="ghost" size="small" onClick={interplay.clear}>
            {t("graphCanvas.interplay.clear")}
          </Button>
          {marked.missing > 0 ? (
            <span className="graph__marked-missing">
              {t("graphCanvas.interplay.missing", { count: number.format(marked.missing) })}
            </span>
          ) : null}
          {taken !== null && taken.capped > 0 ? (
            <span className="graph__marked-missing">
              {t("graphCanvas.interplay.capped", {
                count: number.format(MAX_SELECTION_VALUES),
                total: number.format(MAX_SELECTION_VALUES + taken.capped),
              })}
            </span>
          ) : null}
        </p>
      )}
      {only && selected.size > 0 ? (
        <p className="graph__summary">
          {t("graph.selection.onlySummary", {
            shown: number.format(selected.size),
            count: number.format(model.nodes.length),
            edges: countText(
              t,
              language,
              "edge",
              visibility.edges.reduce((sum, v) => sum + v, 0),
            ),
          })}{" "}
          <Button variant="ghost" size="small" onClick={() => setOnly(false)}>
            {t("graph.selection.showAll")}
          </Button>
        </p>
      ) : null}
      {placedNote === null ? null : <p className="graph__summary">{placedNote}</p>}
      {notices.length > 0 || view.clustered || !DRAWABLE || refusedNote !== null ? (
        <ul className="graph__notices">
          {!DRAWABLE ? <li>{t("graph.notice.noWebgl")}</li> : null}
          {refusedNote === null ? null : (
            <li className="graph-layouts__refused">
              {refusedNote}
              {plans.chosen.reason === "tooLarge" && (open.size > 0 || unclustered) ? (
                <Button
                  variant="ghost"
                  size="small"
                  onClick={() => {
                    setOpen(new Set());
                    setUnclustered(false);
                  }}
                >
                  {t("graph.cluster.closeAll")}
                </Button>
              ) : null}
              {plans.chosen.reason === "tooLarge" && host.editQuery !== undefined ? (
                <Button variant="ghost" size="small" onClick={host.editQuery}>
                  {t("graph.editQuery")}
                </Button>
              ) : null}
            </li>
          )}
          {notices.map((notice, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: notices keep their order
            <li key={i}>{notice}</li>
          ))}
          {view.clustered ? (
            <li>
              {t("graph.notice.clustered", {
                nodes: number.format(AUTO_CLUSTER_NODES),
                edges: number.format(AUTO_CLUSTER_EDGES),
              })}{" "}
              <Button variant="ghost" size="small" onClick={() => setUnclustered(true)}>
                {t("graph.cluster.showAll")}
              </Button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {explorerNote !== null && options.explorer ? (
        <p className="graph__note">{explorerNote}</p>
      ) : null}
      {explorer?.error ? (
        <p className="graph__note graph__note--error" role="alert">
          {explorer.error}
        </p>
      ) : null}
      {exploration.stored !== null && exploration.replay !== null ? (
        <LazyPiece
          source={EXPLORATION_NOTICES}
          props={{
            exploration: exploration.stored,
            replay: exploration.replay,
            onCancel: exploration.cancel,
            onRetry: exploration.retry,
            onClearPlaceholders:
              placeholdersShown === null
                ? undefined
                : () => setPlaceholdersCleared(missingRefs ?? null),
          }}
        />
      ) : null}
      {explorationHost === undefined ? null : (
        <LazyPiece
          source={NOTES_SOURCE}
          props={{
            host: explorationHost,
            exploration: exploration.stored,
            nodes: model.nodes,
            onNotes: setSourceNotes,
          }}
        />
      )}
      {snapshotDifference === null ? null : (
        <LazyPiece
          source={SNAPSHOT_DIFFERENCE}
          props={{ difference: snapshotDifference, onEnd: () => setSnapshotDiff(null) }}
        />
      )}
      {explorerOn ? (
        <ExplorerBar
          explorer={explorer}
          baseNodes={baseCount}
          edgeTypes={model.edgeTypes}
          onBack={(removed) =>
            setAnnouncement(t("graph.announce.stepsUndone", { count: number.format(removed) }))
          }
          onOpenQuery={openQuery}
          queryNote={queryNote}
          compact={short}
        />
      ) : null}
      {graph.steps.length > 1 ? (
        <TimeSlider steps={graph.steps} index={timeIndex} onChange={setTimeIndex} />
      ) : null}
      <div className="graph__body">
        {hierarchyTooLarge && display === "graph" && DRAWABLE ? (
          <GraphState
            icon="alert"
            actions={
              <Button size="small" onClick={() => changeLayout({ mode: "force" })}>
                {t("graph.hierarchy.asNetwork")}
              </Button>
            }
          >
            {t("graph.hierarchy.tooLarge", {
              limit: number.format(HIERARCHY_LIMIT),
              count: number.format(model.nodes.length),
            })}
          </GraphState>
        ) : drawn ? (
          <div className="graph-canvas" ref={measureStage}>
            <div
              className="graph__stage"
              ref={stageRef}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the drawing takes arrow keys to move the selection
              tabIndex={0}
              role="application"
              aria-roledescription={t("graph.roleDescription")}
              aria-label={title}
              aria-describedby={hintId}
              aria-busy={(explorer?.pending ?? null) !== null}
              onKeyDown={onStageKey}
              // A click, a drag, a pan or a zoom on the canvas ends a playback.
              onPointerDownCapture={endPlayback}
              onWheelCapture={endPlayback}
              // A drawing focused with the pointer shows no focus ring, also after a key such as
              // Escape; from the keyboard it shows the ring (canvas/pointerFocus.ts).
              {...pointerFocus}
            >
              <Probes />
              {palette === null ? null : (
                <Suspense fallback={<p className="panel-empty">{t("common.loading")}</p>}>
                  <DrawnGraph
                    ref={canvasRef}
                    onReady={setCanvasReady}
                    view={view}
                    mode={drawnLayout}
                    elk={elk}
                    extras={layoutExtras}
                    onCancel={layout === drawnLayout && choice.canGoBack ? cancelLayout : null}
                    guideAxes={choice.settings.axes}
                    palette={palette}
                    visibility={visibility}
                    ranks={ranks}
                    selected={selected}
                    primary={primary}
                    neighbours={neighbours}
                    selectedEdges={selectedEdges}
                    fixed={fixed}
                    keepOut={keepOut}
                    tool={tool.name}
                    // On the map a node's place comes from its data: dragging moves the map.
                    draggable={drawnLayout !== "map"}
                    drawStyle={style}
                    styled={panelStyle.styled}
                    emphasis={quick?.emphasis ?? marked?.emphasis ?? null}
                    faded={faded}
                    suggested={suggestedView}
                    showSuggested={showSuggested}
                    onPick={(index, additive) => {
                      setEdgeWalk(null);
                      pick(index, additive);
                    }}
                    onPickEdge={pickEdge}
                    onMove={moved}
                    onHover={hovered}
                    onMenu={openMenu}
                    onArea={selectArea}
                    onGestureHint={setGestureHint}
                    camera={camera}
                    {...(held === null
                      ? {}
                      : {
                          detail: heldDetail.level,
                          onDetail: heldDetail.onDetail,
                          onSlow: heldDetail.onSlow,
                          restEdges: heldDetail.restEdges,
                        })}
                  />
                </Suspense>
              )}
              {gestureHint === null ? null : (
                <p className="graph__gesture" aria-hidden="true">
                  {gestureHint === "wheel" ? t("graph.gesture.wheel") : t("graph.gesture.touch")}
                </p>
              )}
            </div>
            {visibility.nodes.length > 0 &&
            hiddenHere.nodes.length > 0 &&
            !filtersHide &&
            shownCounts(visibility).nodes === 0 ? (
              <div className="graph-canvas__state">
                <GraphState
                  icon="eyeOff"
                  actions={
                    <Button size="small" onClick={() => showItems()}>
                      {t("graphCanvas.hidden.showAll")}
                    </Button>
                  }
                >
                  {t("graphCanvas.hidden.allHidden", {
                    count: number.format(shownCounts(unhidden).nodes),
                  })}
                </GraphState>
              </div>
            ) : null}
            <div className="graph-canvas__tools" ref={measureTools}>
              {search === null ? null : (
                <SearchBox
                  query={search.query}
                  onQuery={(query) => setSearch({ ...search, query, current: -1 })}
                  scope={search.scope}
                  onScope={(scope) => setSearch({ ...search, scope, current: -1 })}
                  hits={hits}
                  current={search.current}
                  onJump={jumpTo}
                  onClose={() => {
                    setSearch(null);
                    stageRef.current?.focus();
                  }}
                  noteOf={noteOf}
                  nodes={model.nodes.length}
                />
              )}
            </div>
            {held === null ? null : <SlowHint detail={heldDetail} narrow={narrowStage} />}
            <div className="graph-canvas__bottom">
              {held === null ? (
                <HiddenList
                  entries={hiddenEntries}
                  onShow={(id) => showItems([id])}
                  onShowAll={() => showItems()}
                />
              ) : (
                // A held result's detail menu bottom left, with what was hidden above it.
                <div className="graph-canvas__start">
                  <HiddenList
                    entries={hiddenEntries}
                    onShow={(id) => showItems([id])}
                    onShowAll={() => showItems()}
                  />
                  <DetailMenu detail={heldDetail} />
                </div>
              )}
              <div className="graph-canvas__middle">
                {selectedList.length >= 2 ? (
                  <SelectionBar
                    text={selectionText(selected, selectedEdges.size)}
                    only={only}
                    quick={quickBar}
                    explain={<ExplainButton explain={explain} target={selectionTarget} />}
                    onInvert={invertSelection}
                    onHide={hideSelection}
                    onOnly={toggleOnly}
                  />
                ) : (
                  <>
                    {quickBar}
                    {selectedList.length === 1 || selectedEdges.size > 0 ? (
                      <ExplainButton explain={explain} target={selectionTarget} />
                    ) : null}
                  </>
                )}
              </div>
              <Minimap
                canvas={canvasRef}
                ready={canvasReady}
                open={minimapOpen}
                small={minimapSmall}
                measure={minimapSize.measure}
                onToggle={() => setMinimap(!minimapOpen)}
              />
            </div>
            {diffCodes === null ? null : (
              <LazyPiece
                source={DIFF_MARKS}
                props={{
                  canvas: canvasRef,
                  ready: canvasReady,
                  stage: stageRef,
                  view,
                  codes: diffCodes,
                  visible: visibility,
                  edgeLabels: edgeLabelsOn({ drawStyle: style, styled: panelStyle.styled }),
                }}
              />
            )}
            {noteCounts.size === 0 ? null : (
              <NoteMarks
                canvas={canvasRef}
                ready={canvasReady}
                stage={stageRef}
                counts={noteCounts}
              />
            )}
            {placeholdersShown === null ? null : (
              <Placeholders
                canvas={canvasRef}
                ready={canvasReady}
                stage={stageRef}
                places={placeholdersShown}
              />
            )}
            {showPins ? (
              <PinMarks
                canvas={canvasRef}
                ready={canvasReady}
                stage={stageRef}
                nodes={pinMarkNodes}
              />
            ) : null}
            {card === null || menu !== null ? null : (
              <InfoCard
                target={card}
                model={model}
                view={view}
                chosen={options.infoCard}
                captionProperty={options.caption}
              />
            )}
          </div>
        ) : (
          <GraphTable
            model={model}
            view={view}
            visibility={matchedVisibility}
            diff={diffCodes}
            selected={selected}
            onSelect={pick}
            title={title}
            pinned={pins}
            onTogglePin={togglePin}
            selectedEdges={selectedEdges}
            onSelectEdge={pickEdge}
            hidden={hiddenEntries}
            onShow={(id) => showItems(id === undefined ? undefined : [id])}
            onKeyDown={onTableKey}
            onSelectMany={selectMany}
            onRowMenu={(row, at, via) => openMenu({ ...row, x: at.x, y: at.y, reach: 0 }, at, via)}
            noteOf={notesOn ? (index) => nodeNotes.get(index)?.[0] : undefined}
          />
        )}
        {/* One sheet at a time: a quick action's answer wins while it is open (board, frame 9);
            an explanation stands beside it as a tab (board Graph088, D11). */}
        {explain.wrap(
          quick !== null && quick.state !== null ? (
            <QuickSheet
              quick={quick}
              model={model}
              onSelect={(ids: readonly string[]) => selectMany(viewNodes(ids))}
              onOnly={onlyThese}
              onSize={
                host.addStep === undefined
                  ? undefined
                  : (measure) => {
                      host.addStep?.(
                        adopted(topStep(measure, false), graphs[0]?.refId ?? "A") as StepKind,
                      );
                      const n = panelStyle.addRule("size", topProperty(measure));
                      setAnnouncement(
                        t("graphCanvas.quick.ruleAdded", {
                          n: String(n),
                          property: topProperty(measure),
                        }),
                      );
                    }
              }
              onAdopt={
                host.addStep === undefined
                  ? undefined
                  : (steps) => {
                      for (const step of steps) {
                        host.addStep?.(adopted(step, graphs[0]?.refId ?? "A") as StepKind);
                      }
                      quick.close();
                    }
              }
              explainPath={
                explain.entry === "hidden"
                  ? undefined
                  : (path) => (
                      <ExplainButton
                        explain={explain}
                        target={() => ({
                          kind: "path",
                          nodes: [...path.nodes],
                          edges: [...path.edges],
                        })}
                      />
                    )
              }
            />
          ) : panelStyle.sheet !== null ? (
            panelStyle.sheet
          ) : sheetEdgeIndex !== null && sheetOpen && selectedEdges.has(sheetEdgeIndex) ? (
            <EdgeSheet
              model={model}
              view={view}
              edge={sheetEdgeIndex}
              links={edgeLinksOf(view.edges[sheetEdgeIndex]?.edge ?? -1)}
              actions={{
                selectNode: (index) => select(index),
                selectEnds: (edge) => {
                  const drawnEdge = view.edges[edge];
                  if (drawnEdge !== undefined) selectMany([drawnEdge.source, drawnEdge.target]);
                },
                selectEdge: (edge) => pickEdge(edge),
                hide: (edge) => hideItems([], [edge]),
              }}
            />
          ) : showSheet ? (
            <NodeSheet
              model={model}
              view={view}
              parts={parts}
              found={found}
              selected={selectedList}
              primary={sheetOpen ? primary : null}
              pinned={new Set(pins)}
              pins={pinEntries}
              only={only}
              variable={variable}
              values={values}
              capped={capped}
              expandText={expandText}
              moreText={moreText}
              links={primaryLinks}
              edgeLinksOf={edgeLinksOf}
              notes={
                !notesOn || primary === null || (view.nodes[primary]?.node ?? -1) < 0 ? null : (
                  <LazyPiece
                    source={NODE_NOTES}
                    props={{
                      host: explorationHost,
                      exploration: exploration.stored,
                      node: model.nodes[view.nodes[primary]?.node ?? -1] as ModelNode,
                      userId: host.userId,
                      maxChars: filterLimits.maxNoteChars,
                      focusKey: noteFocus,
                      shown: shownNotes,
                    }}
                  />
                )
              }
              actions={{
                select: (index) => select(index),
                deselect: (index) => select(index, true),
                clear: clearSelection,
                togglePin,
                open: activate,
                expand: explorerOn && explorer.pending === null ? expand : null,
                setVariable: variable === null || multi ? null : setVariableFrom,
                setValues: multi && values.length > 0 ? setVariableValuesFromSelection : null,
                toggleOnly,
              }}
              explainCommunity={
                explain.entry === "hidden" || found === null
                  ? undefined
                  : (at) => (
                      <ExplainButton
                        explain={explain}
                        label={t("ai.graph.explainCommunityShort")}
                        target={() => communityTarget(at)}
                      />
                    )
              }
            />
          ) : null,
        )}
      </div>
      {timeBarVisible && host.userId !== undefined ? (
        <LazyPiece source={TIME_TIP} props={{ userId: host.userId }} />
      ) : null}
      {timeBarVisible ? (
        <LazyPiece
          source={TIME_BAR}
          props={{
            model,
            catalog: filterEntries,
            bar: timeBar,
            range: timeRangeShown,
            following: timeFollowing,
            onChange: changeTime,
            onPreview: setTimePreview,
            report: timeReport,
            diff: shownDifference,
            onlyChanges,
            onOnlyChanges: setOnlyChanges,
            limits: filterLimits,
            dashboardRange,
            playing,
            onPlaying: changePlaying,
            announce: setAnnouncement,
            focusSignal: timeFocus,
            help: <TimeHelp />,
            snapshot:
              explorationHost === undefined || explorationHost.analysisId === null
                ? undefined
                : {
                    title: snapshotDifference?.title ?? null,
                    onPick: () => setExplorationDialog("difference"),
                    onEnd: () => setSnapshotDiff(null),
                  },
          }}
        />
      ) : null}
      {explorationHost === undefined ||
      explorationHost.analysisId === null ||
      explorationDialog === null ? null : explorationDialog === "notes" ? (
        <LazyPiece
          source={NOTES_DIALOG}
          props={{
            orgId: explorationHost.orgId,
            analysisId: explorationHost.analysisId,
            find: (node) => {
              const found = model.nodes.find((n) => noteMatches(node, n));
              return found === undefined ? null : found.id;
            },
            onJump: (id) => {
              setExplorationDialog(null);
              setSelection([`n:${id}`]);
            },
            onClose: () => setExplorationDialog(null),
          }}
        />
      ) : explorationDialog === "org" || explorationDialog === "snapshot" ? (
        <LazyPiece
          source={SHARE_DIALOG}
          props={{
            orgId: explorationHost.orgId,
            analysisId: explorationHost.analysisId,
            title: explorationHost.title ?? title,
            timeRange,
            view: () => ({ ...stateFromEdits(viewEdits.edits, keptSelection) }),
            mayShare: explorationHost.mayShare,
            tab: explorationDialog,
            onClose: () => setExplorationDialog(null),
          }}
        />
      ) : (
        <LazyPiece
          source={DIFFERENCE_DIALOG}
          props={{
            orgId: explorationHost.orgId,
            analysisId: explorationHost.analysisId,
            exploration: exploration.stored,
            model,
            captionProperty: options.caption,
            onShow: (difference) => setSnapshotDiff({ model, difference }),
            onClose: () => setExplorationDialog(null),
          }}
        />
      )}
      {menu === null ? null : (
        <CanvasContextMenu
          menu={menuOf(menu)}
          opening={menu.opening}
          onClose={(refocus) => {
            setMenu(null);
            // Back to where the menu was opened from: the canvas, or a row of the table.
            const back = menuReturn.current;
            menuReturn.current = null;
            if (refocus) (back?.isConnected === true ? back : stageRef.current)?.focus();
          }}
        />
      )}
      {legend.length > 1 || graph.property !== null || sizeNote !== null ? (
        <Legend
          sizeNote={sizeNote}
          labels={legend}
          hidden={hiddenLabels}
          onToggle={(label) => {
            const next = new Set(hiddenLabels);
            if (next.has(label)) next.delete(label);
            else next.add(label);
            setHiddenLabels(next);
          }}
          swatches={options.colorBy === "label"}
          property={graph.property as PropertyPaint | null}
          ramp={style.ramp}
          propertyName={options.colorProperty}
        />
      ) : null}
      {panelStyle.legend}
      {explain.parts}
      <p className="visually-hidden" id={hintId}>
        {t("graph.keyboardHint", {
          next: shortcutSpoken("graph.next", language),
          open: shortcutSpoken("graph.open", language),
          select: shortcutSpoken("graph.select", language),
          pin: shortcutSpoken("graph.pin", language),
          only: shortcutSpoken("graph.only", language),
          undo: shortcutSpoken("graph.undo", language),
          clear: shortcutSpoken("graph.clear", language),
          rearrange: shortcutSpoken("graph.rearrange", language),
          zoom: shortcutSpoken("graph.zoom", language),
        })}
      </p>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </div>
  );
}
