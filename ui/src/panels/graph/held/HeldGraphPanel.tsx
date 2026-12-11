import { type QueryClient, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { StepKind } from "../../../analysis/steps";
import { isRecord } from "../../../api/client";
import type { GraphSet } from "../../../api/generated/shapes";
import { Button, buttonClass } from "../../../components/Button";
import { Card, CardBody } from "../../../components/Card";
import { Checkbox } from "../../../components/Checkbox";
import { Input } from "../../../components/Field";
import { Notice } from "../../../components/Notice";
import { Select } from "../../../components/Select";
import { Skeleton } from "../../../components/Skeleton";
import {
  drawBudgetOf,
  fetchHeldStatus,
  fetchRows,
  fetchSummary,
  type GroupLevel,
  goneCauseOf,
  HELD_STATUS_KEY,
  type HeldGroup,
  type HeldHit,
  type HeldKeyMatch,
  type HeldRef,
  type HeldSummary,
  heldOf,
  openHeld,
  searchHeld,
} from "../../../features/datasources/heldResults";
import { errorReason, reasonText } from "../../../features/datasources/reasons";
import { type Translate, useI18n } from "../../../i18n/i18n";
import { isComposingKey } from "../../../lib/ime";
import { type DateLocale, dateTimeFormat } from "../../../lib/regionalFormat";
import { usePanelHost } from "../../host";
import "../../panels.css";
import { useRememberedView } from "../../../features/datasources/heldViews";
import type { PanelGraph } from "../../types";
import { nodeCaption } from "../adapter";
import { useBoxSize } from "../canvas/useBoxSize";
import { EMPTY_FILTERS, type GraphFilterSet, writeFilterSet } from "../filters/model";
import { type ClusterMode, MAX_NODE_LIMIT } from "../options";
import { countText } from "../plural";
import { HeldTable } from "./HeldTable";
import { HeldExportCard, HeldFilterCard, HeldTimeCard, TIME_FILTER_ID } from "./HeldTools";
import { filterSteps, heldFilters, levelSteps } from "./heldSteps";
import {
  ARC_FROM,
  ancestry,
  betweenPairs,
  closeBelow,
  closeGroup,
  compose,
  DEFAULT_LEVELS,
  type GroupWords,
  groupName,
  type HeldCanvas,
  type HeldState,
  initialHeld,
  missingGroups,
  type OpenedPart,
  pendingDraw,
  placesTaken,
  planOpen,
  prune,
  rereadChange,
  rootLabel,
  type StepRecorder,
} from "./heldView";
import { publishHeldInspect } from "./inspectStore";
import { heldFromLink, showHeld } from "./linkState";
import "./held.css";
import type { SavedHeld } from "../viewState";

/** At most this many levels (D8). */
export const MAX_LEVELS = 3;
/** "Die N am stärksten vernetzten zeigen" opens at most this many of a group too large (frame 9). */
export const BEST_CONNECTED = 500;
/** Search hits listed; the total says how many there are (frame 12). */
const SEARCH_LIMIT = 50;
const SEARCH_SETTLE_MS = 300;
/** Pulled-out nodes one request takes (the server's limit of ids). */
const MAX_PULLED = 1_000;
/** Edges drawn at most (the server's own limit of one answer, D13). */
const MAX_EDGES = 100_000;
/** On phones (the narrow layout) a quarter of the nodes and edges (D13). */
export const PHONE_NODES = 5_000;
export const PHONE_EDGES = 25_000;
const PHONE_QUERY = "(width <= 48rem)";

function subscribePhone(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isPhone(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
}

/** True on the narrow layout of phones. */
function usePhone(): boolean {
  return useSyncExternalStore(subscribePhone, isPhone);
}

function isDefaultLevels(levels: readonly GroupLevel[]): boolean {
  return levels.length === 1 && levels[0]?.by === "label";
}

const SUMMARY_KEY = "graph-held-summary";
const OPEN_KEY = "graph-held-open";
const SEARCH_KEY = "graph-held-search";

/** The question or note over the canvas after an attempt to open (frame 9) or a lost result. */
type Message =
  | { kind: "frozen"; name: string; nodes: number }
  | { kind: "tooLarge"; group: string; name: string; nodes: number; free: number }
  | { kind: "full"; group: string; name: string; nodes: number; free: number }
  | { kind: "expired" }
  | { kind: "reread"; note: Reread }
  | { kind: "missing"; missing: string[] }
  | { kind: "rights" }
  | { kind: "narrowed" }
  | { kind: "missingSaved"; count: number }
  | { kind: "offOver"; nodes: number }
  | { kind: "note"; text: string }
  | { kind: "error"; text: string };

/**
 * What waits for the first overview of the levels on screen: the groups to open and the nodes to
 * pull out, as the panel opens them (`auto`), as a person kept them, or as a link carries them.
 */
interface Pending {
  open: readonly string[];
  pulled: readonly string[];
  keys: readonly HeldKeyMatch[];
  /** As the panel opens it: its groups open on load, and all of it when it fits ("Automatisch"). */
  auto: boolean;
}

/** Pulled-out nodes found again in one request (the server's page). */
const MAX_FOUND = 200;

function sameLevels(a: readonly GroupLevel[], b: readonly GroupLevel[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** "Neu gelesen" (frame 17): the new count, how it compares, since when, and what is gone. */
interface Reread {
  kind: "more" | "fewer" | "same";
  by: number;
  nodes: number;
  /** When the result before was read (Unix ms). */
  since: number;
  /** Names of open groups the new result no longer has. */
  missing: string[];
}

/** Panels narrower than this draw no floating notes (frame 15); in px. */
export const NARROW_PX = 280;

/** The words of "Neu gelesen", for the note and the live region. */
function rereadText(t: Translate, language: string, dateLocale: DateLocale, note: Reread): string {
  const number = new Intl.NumberFormat(language);
  const nodes = number.format(note.nodes);
  const parts = [
    note.kind === "same"
      ? t("graphCanvas.held.rereadSame", { nodes })
      : t(note.kind === "more" ? "graphCanvas.held.rereadMore" : "graphCanvas.held.rereadFewer", {
          nodes,
          by: number.format(note.by),
          time: dateTimeFormat(dateLocale, { timeStyle: "short" }).format(note.since),
        }),
    note.missing.length === 0
      ? t("graphCanvas.held.reopened")
      : t("graphCanvas.held.missing", { names: note.missing.join(", ") }),
  ];
  return parts.join(" ");
}

/** Asks the views that read `resultId` to read again (an expired or released result, frame 17). */
export function rereadHeld(client: QueryClient, resultId: string): Promise<void> {
  return client.invalidateQueries({
    predicate: (query) => holdsResult(query.state.data, resultId),
  });
}

function holdsResult(data: unknown, resultId: string): boolean {
  return (
    Array.isArray(data) &&
    data.some(
      (outcome) =>
        isRecord(outcome) &&
        isRecord(outcome.result) &&
        outcome.result.shape === "graph" &&
        heldOf(outcome.result.graph as GraphSet)?.resultId === resultId,
    )
  );
}

/** Results read again once already: a second loss is said, not read again in a loop. */
const rereadOnce = new Set<string>();

export interface HeldPanelProps {
  graphs: readonly PanelGraph[];
  /** The graph that stands for a held result. */
  heldAt: number;
  /** The panel's drawing limit ("Knoten höchstens"). */
  nodeLimit: number;
  /** The property node captions come from (the panel's option). */
  caption: string;
  /** The panel's title, for its tables. */
  title?: string;
  /**
   * "Gruppieren" (frame 15): `auto` groups only what is over the draw limit, `label` ("Immer")
   * always, `off` asks the question of frame 9 when it is over.
   */
  grouping?: ClusterMode;
  /** The levels saved with the panel; by label without. */
  levels?: readonly GroupLevel[];
  /** Groups the panel opens on load. */
  openOnLoad?: readonly string[];
  /** Edges between groups drawn as one bundle each ("Kanten bündeln"); without, none are drawn. */
  bundleEdges?: boolean;
  /** The panel's stored filters: the view starts with them (worked out on the server). */
  filters?: GraphFilterSet | undefined;
  /** Draws the canvas with the composed graphs and the handles for the held result's groups. */
  children: (graphs: readonly PanelGraph[], held: HeldCanvas) => React.ReactNode;
}

/**
 * A held result on the canvas (board Graph087): the overview of its groups and bundles, groups
 * opened in place or divided by their next level, single nodes pulled out of closed groups, a
 * search over the whole result, the grouping levels, and the states of frames 9 and 17. The
 * canvas itself is the graph panel's; this asks the server and composes what it draws.
 */
export function HeldGraphPanel({
  graphs,
  heldAt,
  nodeLimit,
  caption,
  title = "",
  grouping = "auto",
  levels: savedLevels,
  openOnLoad,
  bundleEdges = true,
  filters: storedFilters,
  children,
}: HeldPanelProps) {
  const { t, language, dateLocale } = useI18n();
  const client = useQueryClient();
  const host = usePanelHost();
  const panelGraph = graphs[heldAt] as PanelGraph;
  const held = heldOf(panelGraph.graph) as HeldRef;
  // One held result is drawn per panel (the first); the others are said, and released with the
  // panel's next read like it.
  const moreHeld = graphs.filter((g, i) => i !== heldAt && heldOf(g.graph) !== undefined).length;
  const frozen = held.source?.frozen;
  // The panel's own levels and open groups (frame 15), as saved with it.
  const levelsText = JSON.stringify(savedLevels ?? []);
  const panelLevels = useMemo<GroupLevel[]>(() => {
    const levels = JSON.parse(levelsText) as GroupLevel[];
    return levels.length > 0 ? levels : DEFAULT_LEVELS;
  }, [levelsText]);
  const openText = JSON.stringify(openOnLoad ?? []);
  const panelId = host.view?.panelId;
  const dashboardId = host.view?.dashboardId;
  // A link in the organization carries what was open (frame 16); it wins over the person's own
  // state on this visit. A snapshot opens as it was frozen (D19), whatever the address says.
  const [linked] = useState(() =>
    panelId === undefined || frozen !== undefined
      ? null
      : heldFromLink(window.location.search, panelId),
  );
  // A link's divided groups go in with its levels.
  const [state, setState] = useState<HeldState>(() =>
    frozen !== undefined
      ? { ...frozen, trail: null }
      : {
          ...initialHeld(linked !== null && linked.levels.length > 0 ? linked.levels : panelLevels),
          expand: [...(linked?.expand ?? [])],
        },
  );
  const [waiting, setPending] = useState<Pending | null>(() =>
    frozen !== undefined
      ? null
      : linked === null
        ? { open: JSON.parse(openText) as string[], pulled: [], keys: [], auto: true }
        : { open: linked.open, pulled: linked.pulled, keys: [], auto: false },
  );
  // The levels saved with the panel, for a public snapshot of this view (D18).
  const savedOnPanel = useMemo<GroupLevel[]>(
    () => JSON.parse(levelsText) as GroupLevel[],
    [levelsText],
  );
  useRememberedView(held.resultId, frozen === undefined ? state : null, savedOnPanel);
  const [message, setMessage] = useState<Message | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The card open over the canvas: groups, filters, time or the file.
  const [card, setCard] = useState<"levels" | "filters" | "time" | "export" | null>(null);
  const levelsOpen = card === "levels";
  const setLevelsOpen = (open: boolean) => setCard(open ? "levels" : null);
  // Community and component levels need what the "Communities" step needs; the server says
  // whether this person has it, and the levels card offers them only then.
  const status = useQuery({
    queryKey: [HELD_STATUS_KEY, held.orgId, held.resultId],
    queryFn: ({ signal }) => fetchHeldStatus(held, signal),
    enabled: levelsOpen,
    retry: false,
  });
  const mayWorkOut = status.data?.mayWorkOut === true;
  const toggle = (which: "levels" | "filters" | "time" | "export") =>
    setCard((c) => (c === which ? null : which));
  // The filters of this view, from the panel's own; the server works out those it reads (all
  // but lifetimes and values read as times), on the whole result.
  const [filterSet, setFilterSet] = useState<GraphFilterSet>(storedFilters ?? EMPTY_FILTERS);
  const sentFilters = useMemo(() => heldFilters(filterSet).set, [filterSet]);
  const filtersBody = useMemo(
    () => (sentFilters.filters.length === 0 ? {} : { filters: writeFilterSet(sentFilters) }),
    [sentFilters],
  );
  // "Kanten zwischen geöffneten Gruppen bündeln" in "Gruppen" (frame 5, D15): on by default.
  const [arcsOn, setArcsOn] = useState(true);
  // How the canvas records a step of its history (Ctrl+Z, frames 6 and 25).
  const recorder = useRef<StepRecorder | null>(null);
  // Narrower than 280 px: no floating notes; the line under the canvas carries the count
  // (frame 15).
  const { measure, width } = useBoxSize();
  const narrow = width > 0 && width < NARROW_PX;
  // The result read before this one, for "Neu gelesen" (frame 17, D22).
  const [shown, setShown] = useState<{ resultId: string; nodes: number; at: number } | null>(null);
  // Phones draw less (D13): 5,000 nodes and 25,000 edges.
  const phone = usePhone();
  const limit = Math.max(1, Math.min(nodeLimit, MAX_NODE_LIMIT, phone ? PHONE_NODES : Infinity));
  const edgeLimit = phone ? PHONE_EDGES : MAX_EDGES;
  const number = useMemo(() => new Intl.NumberFormat(language), [language]);

  const words = useMemo<GroupWords>(
    () => ({
      other: (values) => t("graphCanvas.held.other", { count: number.format(values) }),
      rest: () => t("graphCanvas.held.rest"),
      none: (key) =>
        key === undefined ? t("graphCanvas.held.noLabel") : t("graphCanvas.held.without", { key }),
      range: (min, max) =>
        t("graphCanvas.held.range", { min: number.format(min), max: number.format(max) }),
      caption: (name, nodes, { open, pulled, matched }) =>
        open
          ? t("graphCanvas.held.captionOpen", { name, count: number.format(nodes) })
          : matched !== undefined
            ? t("graphCanvas.held.captionMatched", {
                name,
                matched: number.format(matched),
                count: number.format(nodes),
              })
            : pulled > 0
              ? t("graphCanvas.held.captionPulled", {
                  name,
                  count: number.format(nodes - pulled),
                  pulled: number.format(pulled),
                })
              : t("graphCanvas.held.caption", { name, count: number.format(nodes) }),
      community: (place) => t("graphCanvas.held.community", { n: place }),
      component: (place) => t("graphCanvas.held.component", { n: place }),
    }),
    [t, number],
  );

  // Another read of the same view (a refresh, a read after the result expired) keeps what was
  // open as far as its groups are still there (the keys below name the result); the note of an
  // expired result stays until the next step on the canvas.

  // The stream ended with the overview by label: the first look needs no request of its own.
  const streamedSummary =
    state.expand.length === 0 && isDefaultLevels(state.levels) && sentFilters.filters.length === 0
      ? held.summary
      : undefined;
  const summary = useQuery({
    queryKey: [SUMMARY_KEY, held.orgId, held.resultId, state.levels, state.expand, filtersBody],
    queryFn: ({ signal }) =>
      fetchSummary(held, { levels: state.levels, expand: state.expand, ...filtersBody }, signal),
    ...(streamedSummary === undefined ? {} : { initialData: streamedSummary }),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    // Other levels or another division keep the last overview on screen until the new one.
    placeholderData: (previous) => previous,
  });
  // Each open group is asked for once, whatever else is open or pulled out; the pulled-out nodes
  // come in one request of their own, with the drawn nodes of the open groups so the edges
  // between them are drawn too. Answers nobody shows any more are dropped at once (gcTime 0):
  // each holds up to the draw limit.
  const pulledIds = state.pulled.slice(0, MAX_PULLED).map((p) => p.id);
  const openQueries = state.open.map((o) => ({
    queryKey: [OPEN_KEY, held.orgId, held.resultId, state.levels, filtersBody, o],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      openHeld(
        held,
        {
          levels: state.levels,
          ...filtersBody,
          group: o.group,
          maxNodes: o.max,
          ...(o.edges === undefined ? {} : { maxEdges: o.edges }),
          partial: o.partial,
        },
        signal,
      ),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  }));
  const openGroups = state.open.map((o) => o.group);
  const groupsOpened = useQueries({
    queries: openQueries,
    combine: (results) => ({
      data: results.flatMap((q, i): OpenedPart[] =>
        q.data === undefined ? [] : [{ group: openGroups[i] ?? null, data: q.data }],
      ),
      loaded: results.map((q) => q.data !== undefined),
      failure: results.find((q) => q.error !== null)?.error ?? null,
      failedAt: results.findIndex((q) => q.error !== null),
    }),
  });
  // The edges between two open groups, asked for once per pair (frame 11): drawn one by one, as
  // bundled arcs from ARC_FROM on.
  const pairs = betweenPairs(summary.data ?? null, state.open, edgeLimit);
  const betweenOpened = useQueries({
    queries: pairs.map(({ pair, maxEdges }) => ({
      queryKey: [
        OPEN_KEY,
        held.orgId,
        held.resultId,
        state.levels,
        filtersBody,
        "between",
        pair,
        maxEdges,
      ],
      // With the filters, so hidden edges stay out and dimmed ones come back faded.
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        openHeld(
          held,
          { levels: state.levels, ...filtersBody, between: pair, maxNodes: 0, maxEdges },
          signal,
        ),
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: 0,
      retry: false,
    })),
    combine: (results) =>
      results.flatMap((q, i): OpenedPart[] => {
        const pair = pairs[i]?.pair;
        return q.data === undefined || pair === undefined
          ? []
          : [{ group: null, between: pair, data: q.data }];
      }),
  });
  const besidePulled = useMemo(() => {
    if (pulledIds.length === 0) return [];
    const pulled = new Set(pulledIds);
    const others = groupsOpened.data.flatMap((part) => part.data.nodes.map((n) => n.id));
    return others.filter((id) => !pulled.has(id)).slice(0, MAX_PULLED - pulledIds.length);
  }, [pulledIds, groupsOpened.data]);
  const pulledQuery = useQuery({
    queryKey: [
      OPEN_KEY,
      held.orgId,
      held.resultId,
      state.levels,
      filtersBody,
      null,
      pulledIds,
      besidePulled,
      state.pulledEdges,
    ],
    queryFn: ({ signal }) =>
      openHeld(
        held,
        {
          levels: state.levels,
          ...filtersBody,
          ids: [...pulledIds, ...besidePulled],
          maxNodes: pulledIds.length + besidePulled.length,
          // The edges free when the last node was pulled out (whole draw limit, D13).
          maxEdges: state.pulledEdges ?? edgeLimit,
        },
        signal,
      ),
    enabled: pulledIds.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    // Another pull keeps the nodes pulled before on the canvas until the new answer.
    placeholderData: (previous) => previous,
  });
  const openedData = useMemo(
    (): OpenedPart[] => [
      ...groupsOpened.data,
      ...betweenOpened,
      ...(pulledIds.length === 0 || pulledQuery.data === undefined
        ? []
        : [{ group: null, data: pulledQuery.data }]),
    ],
    [groupsOpened.data, betweenOpened, pulledQuery.data, pulledIds.length],
  );
  const opened = {
    data: openedData,
    failure: groupsOpened.failure ?? (pulledIds.length === 0 ? null : pulledQuery.error),
    failedAt: groupsOpened.failedAt,
  };

  // A lost result is read again once, keeping the view (frame 17); a lost right is said and not
  // read again; any other failure is said.
  const [searchLost, setSearchLost] = useState<Error | null>(null);
  const failure = summary.error ?? opened.failure ?? searchLost;
  const onFailure = useEffectEvent((failure: Error) => {
    const gone = goneCauseOf(failure);
    if (gone === "rights") {
      setMessage({ kind: "rights" });
      setAnnouncement(t("graphCanvas.held.rights"));
      return;
    }
    if (gone !== null && !rereadOnce.has(held.resultId)) {
      rereadOnce.add(held.resultId);
      setMessage({ kind: "expired" });
      setAnnouncement(t("graphCanvas.held.expired"));
      reread();
      return;
    }
    const budget = drawBudgetOf(failure);
    if (budget !== null) {
      // The server counted differently than the overview (a pulled node took a place): the
      // group goes back and the question of frame 9 asks what to do.
      const open = failure === opened.failure ? state.open[opened.failedAt] : undefined;
      if (open !== undefined) {
        setState((s) => closeGroup(s, open.group));
        setMessage({
          kind: "tooLarge",
          group: open.group,
          name: nameOf(open.group),
          nodes: budget.nodes,
          free: budget.max,
        });
      }
      return;
    }
    const reason = errorReason(failure);
    setMessage({
      kind: "error",
      text: (reason === undefined ? undefined : reasonText(t, reason)) ?? failure.message,
    });
  });
  useEffect(() => {
    if (failure !== null) onFailure(failure);
  }, [failure]);

  // Kalzit read the result again (it expired, or "Neu lesen"): the view stays, and a note says
  // "Neu gelesen" once the new result is there (frame 17, D22).
  const asked = useRef(false);
  function reread() {
    asked.current = true;
    void rereadHeld(client, held.resultId);
  }
  // A new result in the same view: after a reread its note; after any read, the open groups it
  // no longer has are named once its overview is there (frame 15).
  const changedFrom = useRef<{ nodes: number; at: number } | null>(null);
  const onResult = useEffectEvent(() => {
    const now = Date.now();
    if (shown !== null && shown.resultId !== held.resultId) {
      changedFrom.current = { nodes: shown.nodes, at: shown.at };
      if (asked.current) {
        asked.current = false;
        const note: Reread = {
          ...rereadChange(shown.nodes, held.nodes),
          nodes: held.nodes,
          since: shown.at,
          missing: [],
        };
        setMessage({ kind: "reread", note });
        setAnnouncement(rereadText(t, language, dateLocale, note));
      }
    }
    setShown({ resultId: held.resultId, nodes: held.nodes, at: now });
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per result read, the effect event reads the rest
  useEffect(() => {
    onResult();
  }, [held.resultId]);

  // Open groups that the new overview no longer has are let go, and said after another read.
  const data = summary.data;
  const fresh = data !== undefined && !summary.isPlaceholderData;
  const onOverview = useEffectEvent((overview: HeldSummary) => {
    if (fresh && changedFrom.current !== null) {
      changedFrom.current = null;
      const missing = missingGroups(state, overview).map((id) => nameOf(id));
      if (missing.length > 0) {
        setMessage((current) =>
          current?.kind === "reread"
            ? { kind: "reread", note: { ...current.note, missing } }
            : { kind: "missing", missing },
        );
        setAnnouncement(t("graphCanvas.held.missing", { names: missing.join(", ") }));
      }
    }
    setState((s) => prune(s, overview));
  });
  useEffect(() => {
    if (data !== undefined) onOverview(data);
  }, [data]);

  const composed = useMemo(
    () =>
      data === undefined
        ? null
        : compose(
            bundleEdges ? data : { ...data, bundles: [] },
            opened.data,
            state,
            {
              schema: panelGraph.graph.schema,
              notices: panelGraph.graph.notices,
            },
            words,
            { on: arcsOn, from: ARC_FROM },
          ),
    [data, opened.data, state, panelGraph.graph, words, bundleEdges, arcsOn],
  );
  // The limit holds for everything together: opens still on their way count before they arrive.
  const pending = pendingDraw(
    data ?? null,
    state.open,
    groupsOpened.loaded,
    pulledIds.length > 0 && pulledQuery.data === undefined ? pulledIds.length : 0,
  );
  const taken = placesTaken(data ?? null, (composed?.nodes ?? 0) + pending.nodes);
  const freeEdges = Math.max(0, edgeLimit - (composed?.graph.edges.length ?? 0) - pending.edges);
  // A group opened or closed beside the pulled-out nodes changes what the pulled request reads:
  // its edges are counted again from what is free now (its own last edges included), so the
  // whole drawing stays within the edge limit.
  const besideKey = besidePulled.join("\n");
  const onBesideChanged = useEffectEvent((_beside: string) => {
    if (pulledIds.length === 0) return;
    const pulledEdges = freeEdges + (pulledQuery.data?.edges.length ?? 0);
    setState((s) => (s.pulledEdges === pulledEdges ? s : { ...s, pulledEdges }));
  });
  useEffect(() => {
    onBesideChanged(besideKey);
  }, [besideKey]);
  // A smaller limit (the window narrowed to a phone's): open groups close, the latest first,
  // then the pulled-out nodes, until what is drawn fits; a note says so. A snapshot's view stays
  // as it was frozen: what closes there could not open again.
  const over =
    frozen === undefined &&
    data !== undefined &&
    taken > limit &&
    (state.open.length > 0 || pulledIds.length > 0);
  const onOver = useEffectEvent(() => {
    setState((s) =>
      s.open.length > 0
        ? closeGroup(s, (s.open.at(-1) as { group: string }).group)
        : { ...s, pulled: [] },
    );
    setMessage({ kind: "narrowed" });
    setAnnouncement(t("graphCanvas.held.narrowed", { limit: number.format(limit) }));
  });
  // One group per step: the next step sees the places the closed one gave back.
  const overStep = over ? state.open.length + pulledIds.length : -1;
  useEffect(() => {
    if (overStep >= 0) onOver();
  }, [overStep]);

  // What waits for the overview (frame 15 and 16): opened once the overview of these levels is
  // there; groups it no longer has are said in one line.
  const settledData = summary.isPlaceholderData ? undefined : data;
  const onSettled = useEffectEvent((overview: HeldSummary, wait: Pending) => {
    setPending(null);
    const known = new Set(overview.groups.map((g) => g.id));
    const fits = held.nodes <= limit && held.edges <= edgeLimit;
    let wanted = [...wait.open];
    if (wait.auto && grouping !== "label" && fits) {
      // "Automatisch" and "Aus" draw a result within the limit whole: every group open.
      wanted = [
        ...new Set([...wanted, ...overview.groups.filter((g) => g.depth === 0).map((g) => g.id)]),
      ];
    } else if (wait.auto && grouping === "off") {
      setMessage({ kind: "offOver", nodes: held.nodes });
    }
    const missing = wanted.filter((id) => !known.has(id)).length;
    if (!wait.auto && missing > 0) setMessage({ kind: "missingSaved", count: missing });
    openMany(
      overview,
      wanted.filter((id) => known.has(id)),
    );
    if (wait.pulled.length > 0 || wait.keys.length > 0) void findPulled(wait);
  });
  useEffect(() => {
    if (waiting !== null && settledData !== undefined) onSettled(settledData, waiting);
  }, [waiting, settledData]);

  /** Opens several groups in one step, each as far as the places left allow (or divided). */
  function openMany(overview: HeldSummary, ids: readonly string[]) {
    if (ids.length === 0) return;
    let room = taken;
    const opens: { group: string; max: number }[] = [];
    const divide: string[] = [];
    for (const id of ids) {
      const group = overview.groups.find((g) => g.id === id);
      if (group === undefined) continue;
      const plan = planOpen(group, limit, room);
      if (plan.kind === "open") {
        opens.push({ group: id, max: plan.max });
        room += group.nodes - 1;
      } else if (plan.kind === "divide") divide.push(id);
    }
    const nodes = opens.reduce((sum, o) => sum + (groupOf(o.group)?.nodes ?? 0), 0) || 1;
    setState((s) => ({
      ...s,
      expand: [...new Set([...s.expand, ...divide])],
      open: [
        ...s.open,
        ...opens.map((o) => ({
          ...o,
          partial: false,
          edges: Math.floor((freeEdges * (groupOf(o.group)?.nodes ?? 0)) / nodes),
        })),
      ],
    }));
  }

  /** Finds kept pulled-out nodes again, by id or by key value, with their groups. */
  async function findPulled(wait: Pending) {
    const asks = [
      wait.pulled.length === 0 ? null : { ids: wait.pulled.slice(0, MAX_FOUND) },
      wait.keys.length === 0 ? null : { keys: wait.keys.slice(0, MAX_FOUND) },
    ].filter((ask) => ask !== null);
    const found: { id: string; path: string[] }[] = [];
    for (const ask of asks) {
      try {
        const page = await fetchRows(held, {
          table: "nodes",
          levels: state.levels,
          ...ask,
          limit: MAX_FOUND,
        });
        if (page.table === "nodes") {
          found.push(...page.rows.map((row) => ({ id: row.node.id, path: row.path })));
        }
      } catch {
        // A node that cannot be found again is simply not pulled out.
      }
    }
    const lacking = wait.pulled.length + wait.keys.length - found.length;
    if (lacking > 0) setMessage({ kind: "missingSaved", count: lacking });
    if (found.length === 0) return;
    setState((s) => {
      const have = new Set(s.pulled.map((p) => p.id));
      return {
        ...s,
        pulled: [...s.pulled, ...found.filter((f) => !have.has(f.id))].slice(0, MAX_PULLED),
        pulledEdges: freeEdges,
      };
    });
  }

  /** The best connected nodes of every group within the limit, by each group's share (frame 9). */
  function openBestOfAll() {
    setMessage(null);
    const top = data?.groups.filter((g) => g.depth === 0) ?? [];
    const total = top.reduce((sum, g) => sum + g.nodes, 0) || 1;
    const free = Math.max(1, limit - top.length);
    setState((s) => ({
      ...s,
      open: top.map((g) => ({
        group: g.id,
        max: Math.max(1, Math.floor((free * g.nodes) / total)),
        partial: true,
        edges: Math.floor((freeEdges * g.nodes) / total),
      })),
    }));
  }

  /** Puts a kept state back: the person's own, an exploration's, or (null) the panel's. */
  function restore(saved: SavedHeld | null, keys: readonly HeldKeyMatch[] = []) {
    // A link's state wins on this visit; a snapshot stays as it was frozen.
    if (linked !== null || frozen !== undefined) return;
    if (saved === null && keys.length === 0) return;
    const levels = saved !== null && saved.levels.length > 0 ? saved.levels : panelLevels;
    setMessage(null);
    setState({ ...initialHeld(levels), expand: [...(saved?.expand ?? [])] });
    setPending({ open: saved?.open ?? [], pulled: saved?.pulled ?? [], keys, auto: false });
  }

  // What the person opened: kept in their view state and carried by a link they copy.
  const saved = useMemo<SavedHeld | null>(() => {
    const kept: SavedHeld = {
      levels: sameLevels(state.levels, panelLevels) ? [] : state.levels,
      open: state.open.map((o) => o.group),
      expand: state.expand,
      pulled: state.pulled.map((p) => p.id),
    };
    const empty =
      kept.levels.length + kept.open.length + kept.expand.length + kept.pulled.length === 0;
    return empty ? null : kept;
  }, [state.levels, state.open, state.expand, state.pulled, panelLevels]);
  useEffect(() => {
    if (dashboardId === undefined || panelId === undefined) return;
    showHeld(dashboardId, panelId, saved);
    return () => showHeld(dashboardId, panelId, null);
  }, [dashboardId, panelId, saved]);

  function groupOf(id: string): HeldGroup | undefined {
    return data?.groups.find((g) => g.id === id);
  }

  function nameOf(id: string): string {
    const group = groupOf(id);
    if (group !== undefined) return groupName(group, words);
    return stepName(id, words);
  }

  /**
   * A step on the canvas: the new state, recorded in the canvas's history so Ctrl+Z takes it
   * back (frames 6 and 25). Taking back or applying again does nothing once the levels changed:
   * the groups it named are another grouping's.
   */
  function change(label: string, next: HeldState) {
    const before = state;
    setState(next);
    recorder.current?.(
      label,
      () => setState((s) => (s.levels === before.levels ? before : s)),
      () => setState((s) => (s.levels === next.levels ? next : s)),
    );
  }

  function open(id: string) {
    const group = groupOf(id);
    if (group === undefined) return;
    if (frozen !== undefined) {
      // What was closed when the snapshot was made is not in it.
      setMessage({ kind: "frozen", name: groupName(group, words), nodes: composed?.nodes ?? 0 });
      return;
    }
    setMessage(null);
    const plan = planOpen(group, limit, taken);
    const name = groupName(group, words);
    if (plan.kind === "open") {
      change(t("graphCanvas.step.opened", { name }), {
        ...state,
        open: [...state.open, { group: id, max: plan.max, partial: false, edges: freeEdges }],
        trail: id,
      });
      setAnnouncement(
        t("graphCanvas.held.announce.opened", {
          name,
          nodes: number.format(group.nodes),
          taken: number.format(taken - 1 + group.nodes),
          limit: number.format(limit),
        }),
      );
      return;
    }
    if (plan.kind === "divide") {
      change(t("graphCanvas.step.opened", { name }), {
        ...state,
        expand: [...state.expand, id],
        trail: id,
      });
      setAnnouncement(
        t("graphCanvas.held.announce.divided", { name, nodes: number.format(group.nodes) }),
      );
      return;
    }
    setMessage({ kind: plan.kind, group: id, name, nodes: group.nodes, free: plan.free });
    setAnnouncement(
      plan.kind === "full"
        ? t("graphCanvas.held.full", {
            name,
            nodes: number.format(group.nodes),
            free: number.format(plan.free),
            limit: number.format(limit),
          })
        : t("graphCanvas.held.tooLarge", {
            name,
            nodes: number.format(group.nodes),
            free: number.format(plan.free),
          }),
    );
  }

  function openBest(id: string, free: number) {
    setMessage(null);
    const max = Math.max(1, Math.min(free, BEST_CONNECTED));
    change(t("graphCanvas.step.opened", { name: nameOf(id) }), {
      ...state,
      open: [...state.open, { group: id, max, partial: true, edges: freeEdges }],
      trail: id,
    });
  }

  function close(id: string) {
    if (frozen !== undefined) return;
    const name = nameOf(id);
    change(t("graphCanvas.step.closedOne", { name }), closeGroup(state, id));
    setAnnouncement(t("graphCanvas.held.announce.closed", { name }));
  }

  /** The path's crumb: closes everything below `id`. */
  function closeUnder(id: string) {
    change(t("graphCanvas.step.closedBelow", { name: nameOf(id) }), closeBelow(state, id));
  }

  function closeAll() {
    setMessage(null);
    change(t("graphCanvas.step.closed"), closeBelow(state, null));
  }

  function pullBack(nodeId: string, name: string) {
    change(t("graphCanvas.step.pulledBack", { name }), {
      ...state,
      pulled: state.pulled.filter((p) => p.id !== nodeId),
    });
  }

  function pull(hit: HeldHit) {
    const drawnOpen = state.open.some((o) => hit.path.includes(o.group));
    const name = nodeCaption(hit.node, caption);
    if (!drawnOpen && !state.pulled.some((p) => p.id === hit.node.id)) {
      // A pulled-out node takes a place like any other (the whole draw limit).
      if (taken >= limit || state.pulled.length >= MAX_PULLED) {
        setMessage({ kind: "full", group: "", name, nodes: 1, free: 0 });
        setAnnouncement(
          t("graphCanvas.held.full", {
            name,
            nodes: number.format(1),
            free: number.format(0),
            limit: number.format(limit),
          }),
        );
        return;
      }
      // The pulled request answers all pulled nodes again: its own last edges are free for it.
      const pulledEdges = freeEdges + (pulledQuery.data?.edges.length ?? 0);
      change(t("graphCanvas.step.pulled", { name }), {
        ...state,
        pulled: [...state.pulled, { id: hit.node.id, path: hit.path }],
        pulledEdges,
      });
    }
    setAnnouncement(t("graphCanvas.held.announce.pulled", { name }));
  }

  function setLevels(levels: GroupLevel[]) {
    setMessage(null);
    setState({ ...initialHeld(levels), pulled: state.pulled });
  }

  // Other filters change the groups: what was open is opened again as far as it still fits.
  function setFilters(next: GraphFilterSet) {
    setMessage(null);
    setFilterSet(next);
    setState((s) => ({ ...s, expand: [], open: [], trail: null }));
  }

  // "Als Schritt übernehmen" (frame 2): the first level, or the filters, as visible steps of the
  // query; what a step would do differently is said instead.
  const frame = panelGraph.refId ?? "A";
  const addStep = host.addStep;
  function adoptLevel() {
    if (addStep === undefined) return;
    const level = state.levels[0] ?? { by: "label" };
    const numeric = (data?.groups ?? []).some((g) => g.depth === 0 && g.kind === "range");
    const made = levelSteps(level, numeric, frame);
    if ("refused" in made) {
      setAnnouncement(t(`graphCanvas.held.adopt.${made.refused}`));
      setMessage({ kind: "note", text: t(`graphCanvas.held.adopt.${made.refused}`) });
      return;
    }
    for (const step of made.steps) addStep(step as unknown as StepKind);
    setMessage({ kind: "note", text: t("graphCanvas.held.adopt.added") });
  }
  function adoptFilters() {
    if (addStep === undefined) return;
    const made = filterSteps(filterSet, frame);
    for (const step of made.steps) addStep(step as unknown as StepKind);
    const text = made.dimmed
      ? t("graphCanvas.held.adopt.dimmed")
      : made.refused.length === 0
        ? t("graphCanvas.held.adopt.added")
        : t("graphCanvas.held.adopt.filtersLeft", { count: number.format(made.refused.length) });
    setAnnouncement(text);
    setMessage({ kind: "note", text });
  }

  const canvas: HeldCanvas | null =
    composed === null
      ? null
      : {
          view: composed.view,
          open,
          close,
          pullBack: (nodeId, name) => {
            if (frozen === undefined) pullBack(nodeId, name);
          },
          isPulled: (nodeId) => state.pulled.some((p) => p.id === nodeId),
          saved,
          restore,
          // A snapshot keeps only what was drawn: its graph's own table shows that.
          table:
            held.source !== undefined && held.source.rows === undefined
              ? null
              : () => (
                  <HeldTable
                    held={held}
                    levels={state.levels}
                    expand={[...state.expand, ...state.open.map((o) => o.group)]}
                    caption={caption}
                    words={words}
                    title={title}
                    name={nameOf}
                    onLost={setSearchLost}
                  />
                ),
          // Visitors and snapshot readers keep the panel's groups: G opens nothing there.
          openLevels: () => {
            if (frozen === undefined && held.source?.fixedLevels !== true) setLevelsOpen(true);
          },
          setRecorder: (record) => {
            recorder.current = record;
          },
        };

  const drawnGraphs = useMemo(
    () =>
      composed === null
        ? null
        : graphs.map((g, i) => (i === heldAt ? { ...g, graph: composed.graph } : g)),
    [graphs, heldAt, composed],
  );

  const trail = state.trail === null ? [] : ancestry(state.trail);
  const levelsShown = state.levels
    .map((level) => {
      if (level.by === "label") return t("graphCanvas.held.level.label");
      const key =
        level.by === "property"
          ? level.key
          : level.by === "community"
            ? t(`graphCanvas.held.level.${level.algorithm ?? "louvain"}`)
            : t("graphCanvas.held.level.component");
      return level.label === undefined
        ? key
        : t("graphCanvas.held.levelFor", { key, label: level.label });
    })
    .join(" › ");
  const matchedText =
    data?.totals.matchedNodes === undefined
      ? null
      : t("graphCanvas.held.matched", {
          matched: number.format(data.totals.matchedNodes),
          all: number.format(data.totals.allNodes ?? held.nodes),
        });
  const asideFilters = filterSet.filters.length - sentFilters.filters.length;
  const timeSet = filterSet.filters.some((f) => f.id === TIME_FILTER_ID);
  const groupCount = data?.groups.length ?? 0;
  const groupsText =
    new Intl.PluralRules(language).select(groupCount) === "one"
      ? t("graphCanvas.held.count.group.one", { count: number.format(groupCount) })
      : t("graphCanvas.held.count.group.other", { count: number.format(groupCount) });
  const drawnIds = useMemo(
    () =>
      composed === null
        ? []
        : composed.graph.nodes.filter((n) => !composed.view.groups.has(n.id)).map((n) => n.id),
    [composed],
  );
  // What Inspect says of this view (frame 17): how it is grouped and what is drawn.
  const drawnText = t("graphCanvas.held.inspect.drawnValue", {
    groups: groupsText,
    nodes: countText(t, language, "node", composed?.nodes ?? 0),
  });
  useEffect(() => {
    publishHeldInspect(held.resultId, { grouped: levelsShown, drawn: drawnText });
  }, [held.resultId, levelsShown, drawnText]);

  return (
    <div className={narrow ? "graph-held graph-held--narrow" : "graph-held"} ref={measure}>
      <div className="graph-held__bar">
        <p className="graph-held__status">
          {narrow ? null : <>{t("graphCanvas.held.grouped", { levels: levelsShown })} </>}
          {t("graphCanvas.held.drawn", {
            groups: groupsText,
            nodes: countText(t, language, "node", data?.totals.nodes ?? held.nodes),
          })}{" "}
          <span className="graph-held__places">
            {t("graphCanvas.held.places", {
              // Never more than the limit, also for the moment before groups close.
              taken: number.format(Math.min(taken, limit)),
              limit: number.format(limit),
            })}
          </span>
          {held.complete ? null : (
            <span className="graph-held__incomplete">{t("graphCanvas.held.incomplete")}</span>
          )}
          {matchedText === null ? null : (
            <>
              {" "}
              <span className="graph-held__matched">{matchedText}</span>
            </>
          )}
          {narrow || asideFilters === 0 ? null : (
            <>
              {" "}
              <span className="graph-held__hint">
                {t("graphCanvas.held.filters.aside", { count: number.format(asideFilters) })}
              </span>
            </>
          )}
          {(narrow ? [] : (data?.places ?? [])).map((place) => (
            <span key={place.level} className="graph-held__place">
              {" "}
              {t(
                place.ranIn === "database"
                  ? "graphCanvas.held.place.database"
                  : "graphCanvas.held.place.server",
                {
                  n: place.level + 1,
                  count: number.format(place.communities),
                },
              )}
              {place.reason === undefined
                ? null
                : ` (${reasonText(t, { reason: place.reason }) ?? t("graphCanvas.held.place.why")})`}
            </span>
          ))}
          {narrow || moreHeld === 0 ? null : (
            <>
              {" "}
              <span className="graph-held__hint">
                {t("graphCanvas.held.moreHeld", { count: number.format(moreHeld) })}
              </span>
            </>
          )}
        </p>
        {frozen === undefined ? (
          <>
            <div className="graph-held__tools">
              {held.source?.fixedLevels === true ? null : (
                <Button size="small" aria-expanded={levelsOpen} onClick={() => toggle("levels")}>
                  {t("graphCanvas.held.groups")}
                </Button>
              )}
              {/* Filters, time and files work on the organization's routes only: a public link's
                  visitors keep the panel's own filters (D18). */}
              {held.source !== undefined ? null : (
                <>
                  <Button
                    size="small"
                    aria-expanded={card === "filters"}
                    onClick={() => toggle("filters")}
                  >
                    {sentFilters.filters.length === 0
                      ? t("graphCanvas.held.filters.open")
                      : t("graphCanvas.held.filters.openCount", {
                          count: number.format(sentFilters.filters.length),
                        })}
                  </Button>
                  <Button
                    size="small"
                    aria-expanded={card === "time"}
                    aria-pressed={timeSet}
                    onClick={() => toggle("time")}
                  >
                    {t("graphCanvas.held.time.open")}
                  </Button>
                  {host.exportData?.allowed === true || host.exportsHeld === true ? (
                    <Button
                      size="small"
                      aria-expanded={card === "export"}
                      onClick={() => toggle("export")}
                    >
                      {t("graphCanvas.held.export.open")}
                    </Button>
                  ) : null}
                </>
              )}
              {state.open.length > 0 || state.expand.length > 0 || state.pulled.length > 0 ? (
                <Button size="small" variant="ghost" onClick={closeAll}>
                  {t("graphCanvas.held.closeAll")}
                </Button>
              ) : null}
            </div>
            <HeldSearch
              held={held}
              levels={state.levels}
              filters={filtersBody.filters}
              caption={caption}
              words={words}
              onShow={pull}
              onLost={setSearchLost}
            />
          </>
        ) : null}
      </div>
      {trail.length === 0 ? null : (
        <nav className="graph-held__path" aria-label={t("graphCanvas.held.path")}>
          <ol className="graph-held__crumbs">
            <li>
              <Button size="small" variant="ghost" onClick={closeAll}>
                {t("graphCanvas.held.all")}
              </Button>
            </li>
            {trail.map((id, i) => (
              <li key={id}>
                {i === trail.length - 1 ? (
                  <span className="graph-held__crumb" aria-current="location">
                    {nameOf(id)}
                  </span>
                ) : (
                  <Button size="small" variant="ghost" onClick={() => closeUnder(id)}>
                    {nameOf(id)}
                  </Button>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
      {levelsOpen ? (
        <LevelsCard
          levels={state.levels}
          schema={panelGraph.graph.schema}
          partitions={mayWorkOut}
          onChange={setLevels}
          onAdopt={addStep === undefined ? undefined : adoptLevel}
          arcs={arcsOn}
          onArcs={setArcsOn}
          onClose={() => setLevelsOpen(false)}
        />
      ) : null}
      {card === "filters" ? (
        <HeldFilterCard
          held={held}
          set={filterSet}
          onChange={setFilters}
          onAdopt={addStep === undefined ? undefined : adoptFilters}
          onClose={() => setCard(null)}
        />
      ) : null}
      {card === "time" ? (
        <HeldTimeCard
          held={held}
          set={filterSet}
          onChange={setFilters}
          onClose={() => setCard(null)}
        />
      ) : null}
      {card === "export" ? (
        <HeldExportCard
          held={held}
          view={{ levels: state.levels, ...filtersBody, expand: state.expand }}
          drawn={drawnIds}
          title={null}
          onClose={() => setCard(null)}
        />
      ) : null}
      {message === null ? null : (
        <HeldMessage
          message={message}
          narrow={narrow}
          limit={limit}
          onBest={openBest}
          onBestOfAll={openBestOfAll}
          onDivide={() => {
            setMessage(null);
            setLevelsOpen(true);
          }}
          onCloseAll={closeAll}
          onReread={() => {
            setMessage(null);
            reread();
          }}
          dashboardHref={frozen?.dashboardHref}
        />
      )}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
      <div className="graph-held__canvas">
        {drawnGraphs === null || canvas === null ? (
          <Skeleton variant="panel" className="panel-skeleton" />
        ) : (
          children(drawnGraphs, canvas)
        )}
      </div>
    </div>
  );
}

/** The name of a group the overview does not draw (a search hit's path): its last step. */
function stepName(id: string, words: GroupWords): string {
  const steps = id.split("/");
  if (steps.length === 1) return rootLabel(id) ?? words.none(undefined);
  const last = steps.at(-1) ?? "";
  const [key, value] = last.split("=");
  if (value === undefined) {
    if (last === "~other") return words.rest();
    if (last === "~none") return words.none(undefined);
    return decode(last);
  }
  if (value === "~other") return words.rest();
  if (value === "~none") return words.none(decode(key ?? ""));
  if (key === "c") return words.community(value);
  if (key === "k") return words.component(value);
  return decode(value);
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function HeldMessage({
  message,
  narrow,
  limit,
  onBest,
  onBestOfAll,
  onDivide,
  onCloseAll,
  onReread,
  dashboardHref,
}: {
  message: Message;
  /** A panel narrower than 280 px: the note is a line, not a box over the canvas (frame 15). */
  narrow: boolean;
  limit: number;
  onBest: (group: string, free: number) => void;
  onBestOfAll: () => void;
  onDivide: () => void;
  onCloseAll: () => void;
  onReread: () => void;
  dashboardHref?: string | undefined;
}) {
  const { t, language, dateLocale } = useI18n();
  const number = new Intl.NumberFormat(language);
  const Note = narrow ? NoteLine : Notice;
  switch (message.kind) {
    case "frozen":
      return <FrozenNote name={message.name} nodes={message.nodes} dashboardHref={dashboardHref} />;
    case "tooLarge":
      return (
        <Note
          className="graph-held__message"
          actions={
            <span className="graph-held__actions">
              <Button size="small" onClick={onDivide}>
                {t("graphCanvas.held.divide")}
              </Button>
              <Button size="small" onClick={() => onBest(message.group, message.free)}>
                {t("graphCanvas.held.showBest", {
                  count: number.format(Math.min(message.free, BEST_CONNECTED)),
                })}
              </Button>
            </span>
          }
        >
          {t("graphCanvas.held.tooLarge", {
            name: message.name,
            nodes: number.format(message.nodes),
            free: number.format(message.free),
          })}
        </Note>
      );
    case "full":
      return (
        <Note
          className="graph-held__message"
          actions={
            <Button size="small" onClick={onCloseAll}>
              {t("graphCanvas.held.closeAll")}
            </Button>
          }
        >
          {t("graphCanvas.held.full", {
            name: message.name,
            nodes: number.format(message.nodes),
            free: number.format(message.free),
            limit: number.format(limit),
          })}
        </Note>
      );
    case "expired":
      return <Note className="graph-held__message">{t("graphCanvas.held.expired")}</Note>;
    case "reread":
      return (
        <Note className="graph-held__message">
          {rereadText(t, language, dateLocale, message.note)}
        </Note>
      );
    case "missing":
      return (
        <Note className="graph-held__message">
          {t("graphCanvas.held.missing", { names: message.missing.join(", ") })}
        </Note>
      );
    case "narrowed":
      return (
        <Note className="graph-held__message">
          {t("graphCanvas.held.narrowed", { limit: number.format(limit) })}
        </Note>
      );
    case "missingSaved":
      return (
        <Note className="graph-held__message">
          {t("graphCanvas.held.missingSaved", { count: number.format(message.count) })}
        </Note>
      );
    case "offOver":
      return (
        <Note
          className="graph-held__message"
          actions={
            <span className="graph-held__actions">
              <Button size="small" onClick={onDivide}>
                {t("graphCanvas.held.divide")}
              </Button>
              <Button size="small" onClick={onBestOfAll}>
                {t("graphCanvas.held.showBest", { count: number.format(limit) })}
              </Button>
            </span>
          }
        >
          {t("graphCanvas.held.offOver", {
            nodes: number.format(message.nodes),
            limit: number.format(limit),
          })}
        </Note>
      );
    case "note":
      return <Notice className="graph-held__message">{message.text}</Notice>;
    case "rights":
      return (
        <Note className="graph-held__message" tone="danger">
          {t("graphCanvas.held.rights")}
        </Note>
      );
    case "error":
      return (
        <Note
          className="graph-held__message"
          tone="danger"
          actions={
            <Button size="small" onClick={onReread}>
              {t("graphCanvas.held.reread")}
            </Button>
          }
        >
          {message.text}
        </Note>
      );
  }
}

/** A closed group of a snapshot (frame 16, "Im Snapshot"). */
function FrozenNote({
  name,
  nodes,
  dashboardHref,
}: {
  name: string;
  nodes: number;
  dashboardHref?: string | undefined;
}) {
  const { t, language } = useI18n();
  return (
    <Notice
      className="graph-held__message"
      actions={
        dashboardHref === undefined ? undefined : (
          <a className={buttonClass({ size: "small" })} href={dashboardHref}>
            {t("graphCanvas.held.toDashboard")}
          </a>
        )
      }
    >
      {t("graphCanvas.held.frozenClosed", {
        name,
        count: new Intl.NumberFormat(language).format(nodes),
      })}
    </Notice>
  );
}

/**
 * A note as a line of text with its buttons, for panels narrower than 280 px: nothing floats or
 * boxes over a canvas that small (frame 15). Danger still reads first, in words, never in colour
 * alone.
 */
function NoteLine({
  tone,
  actions,
  className,
  children,
}: {
  tone?: "info" | "danger";
  actions?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <p
      className={[
        className,
        "graph-held__line",
        tone === "danger" ? "graph-held__line--danger" : "",
      ]
        .filter((part) => part !== undefined && part !== "")
        .join(" ")}
    >
      {children} {actions}
    </p>
  );
}

/** Search in the whole held result, not only in what is drawn (frame 12, D17). */
function HeldSearch({
  held,
  levels,
  filters,
  caption,
  words,
  onShow,
  onLost,
}: {
  held: HeldRef;
  levels: readonly GroupLevel[];
  filters: GraphFilterSet | undefined;
  caption: string;
  words: GroupWords;
  onShow: (hit: HeldHit) => void;
  onLost: (error: Error) => void;
}) {
  const { t, language } = useI18n();
  const id = useId();
  const [text, setText] = useState("");
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text.trim()), SEARCH_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [text]);
  const search = useQuery({
    queryKey: [SEARCH_KEY, held.orgId, held.resultId, levels, filters, settled],
    queryFn: ({ signal }) =>
      searchHeld(
        held,
        {
          levels,
          ...(filters === undefined ? {} : { filters }),
          text: settled,
          limit: SEARCH_LIMIT,
        },
        signal,
      ),
    enabled: settled !== "",
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const number = new Intl.NumberFormat(language);
  const pathText = (path: string[]) => path.map((group) => stepName(group, words)).join(" › ");
  // A lost result goes to the panel, which reads it again once (frame 17).
  const lost = search.error !== null && goneCauseOf(search.error) !== null ? search.error : null;
  useEffect(() => {
    if (lost !== null) onLost(lost);
  }, [lost, onLost]);
  return (
    <div className="graph-held__search">
      <label className="visually-hidden" htmlFor={id}>
        {t("graphCanvas.held.search.label")}
      </label>
      <Input
        id={id}
        type="search"
        value={text}
        placeholder={t("graphCanvas.held.search.label")}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && text !== "" && !isComposingKey(event)) {
            event.stopPropagation();
            setText("");
          }
        }}
      />
      {settled === "" ? null : (
        <section className="graph-held__hits" aria-label={t("graphCanvas.held.search.hits")}>
          {search.isPending ? (
            <p className="graph-held__hint">{t("graphCanvas.held.search.searching")}</p>
          ) : search.data === undefined ? (
            <p className="graph-held__hint">
              {reasonText(t, errorReason(search.error) ?? { reason: "" }) ??
                t("graphCanvas.held.search.failed")}
            </p>
          ) : search.data.total === 0 ? (
            <p className="graph-held__hint">{t("graphCanvas.held.search.none")}</p>
          ) : (
            <>
              <p className="graph-held__hint">
                {t("graphCanvas.held.search.total", {
                  shown: number.format(search.data.hits.length),
                  total: number.format(search.data.total),
                })}
              </p>
              <ul className="graph-held__hit-list">
                {search.data.hits.map((hit) => (
                  <li key={hit.node.id} className="graph-held__hit">
                    <span className="graph-held__hit-name">{nodeCaption(hit.node, caption)}</span>
                    <span className="graph-held__hint">
                      {[
                        hit.node.labels.join(", "),
                        hit.path.length === 0
                          ? null
                          : t("graphCanvas.held.search.in", { path: pathText(hit.path) }),
                      ]
                        .filter((part) => part !== null && part !== "")
                        .join(" · ")}
                    </span>
                    <Button size="small" onClick={() => onShow(hit)}>
                      {t("graphCanvas.held.search.show")}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  );
}

/** The value of a level in its choice: `label`, `p:<key>`, `c:louvain`, `c:leiden` or `k`. */
function levelValue(level: GroupLevel): string {
  switch (level.by) {
    case "label":
      return "label";
    case "property":
      return `p:${level.key}`;
    case "community":
      return `c:${level.algorithm ?? "louvain"}`;
    case "component":
      return "k";
  }
}

/** The level a choice stands for, keeping the label it is limited to. */
function levelOf(value: string, scope: string | undefined): GroupLevel {
  const only = scope === undefined ? {} : { label: scope };
  if (value === "label") return { by: "label" };
  if (value === "k") return { by: "component", ...only };
  if (value === "c:louvain" || value === "c:leiden") {
    return { by: "community", algorithm: value === "c:leiden" ? "leiden" : "louvain", ...only };
  }
  return { by: "property", key: value.slice(2), ...only };
}

/**
 * "Gruppen": up to three levels, from outside in (frame 5, D8 and D9): label, property,
 * community (Louvain or Leiden) or what hangs together. Communities are worked out on the server
 * once a level is chosen, in the source's library where it has one, so the card asks first (D7:
 * ask only when it costs something); components cost little and apply at once. Both are offered
 * only to those who may run the "Communities" step.
 */
function LevelsCard({
  levels,
  schema,
  partitions,
  onChange,
  onAdopt,
  arcs,
  onArcs,
  onClose,
}: {
  levels: readonly GroupLevel[];
  schema: GraphSet["schema"];
  /** Whether community and component levels may be chosen. */
  partitions: boolean;
  onChange: (levels: GroupLevel[]) => void;
  /** "Als Schritt übernehmen", where the panel takes steps. */
  onAdopt?: (() => void) | undefined;
  /** Whether edges between open groups are bundled from 2,000 on (frame 5, D15). */
  arcs: boolean;
  onArcs: (on: boolean) => void;
  onClose: () => void;
}) {
  const { t, language } = useI18n();
  const titleId = useId();
  const allKeys = [...new Set(Object.values(schema.propertyKeys).flat())].sort();
  const keysOf = (label: string | undefined) =>
    label === undefined ? allKeys : [...(schema.propertyKeys[label] ?? [])].sort();
  // A community level chosen and not yet confirmed: its place and the level.
  const [asking, setAsking] = useState<{ at: number; level: GroupLevel } | null>(null);
  const set = (at: number, level: GroupLevel) => {
    setAsking(null);
    onChange(levels.map((l, i) => (i === at ? level : l)));
  };
  const choose = (at: number, level: GroupLevel) => {
    const before = levels[at];
    const costly =
      level.by === "community" &&
      (before?.by !== "community" || before.algorithm !== level.algorithm);
    if (costly) {
      setAsking({ at, level });
    } else {
      set(at, level);
    }
  };
  // Without community levels, a new level divides by a property, else by what hangs together.
  const firstKey = allKeys[0];
  const fresh: GroupLevel | undefined =
    firstKey !== undefined
      ? { by: "property", key: firstKey }
      : partitions
        ? { by: "component" }
        : undefined;
  return (
    <Card
      className="graph-held__levels"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isComposingKey(event)) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <CardBody>
        <h3 id={titleId} className="graph-held__levels-title">
          {t("graphCanvas.held.levels.title")}
        </h3>
        <p className="graph-held__hint">{t("graphCanvas.held.levels.hint")}</p>
        <ol className="graph-held__level-list">
          {levels.map((level, at) => {
            const scope = level.by === "label" ? undefined : level.label;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a level is its place
              <li key={at} className="graph-held__level">
                <span className="graph-held__level-number">
                  {t("graphCanvas.held.levels.level", { n: at + 1 })}
                </span>
                <Select
                  aria-label={t("graphCanvas.held.levels.by", { n: at + 1 })}
                  value={levelValue(level)}
                  onChange={(value) => choose(at, levelOf(value, scope))}
                >
                  {at === 0 || levels.slice(0, at).every((l) => l.by !== "label") ? (
                    <option value="label">{t("graphCanvas.held.level.label")}</option>
                  ) : null}
                  {partitions || level.by === "community" ? (
                    <>
                      <option value="c:louvain">{t("graphCanvas.held.level.louvain")}</option>
                      <option value="c:leiden">{t("graphCanvas.held.level.leiden")}</option>
                    </>
                  ) : null}
                  {partitions || level.by === "component" ? (
                    <option value="k">{t("graphCanvas.held.level.component")}</option>
                  ) : null}
                  {keysOf(scope).map((key) => (
                    <option key={key} value={`p:${key}`}>
                      {key}
                    </option>
                  ))}
                </Select>
                {at === 0 || level.by === "label" ? null : (
                  <Select
                    aria-label={t("graphCanvas.held.levels.only", { n: at + 1 })}
                    value={scope ?? ""}
                    onChange={(value) => {
                      const { label: _label, ...rest } = level;
                      set(at, value === "" ? rest : { ...rest, label: value });
                    }}
                  >
                    <option value="">{t("graphCanvas.held.levels.allNodes")}</option>
                    {schema.labels.map((label) => (
                      <option key={label} value={label}>
                        {label}
                      </option>
                    ))}
                  </Select>
                )}
                {level.by !== "property" ? null : (
                  <Select
                    aria-label={t("graphCanvas.held.levels.unit", { n: at + 1 })}
                    value={level.unit ?? ""}
                    onChange={(value) => {
                      const { unit: _unit, ...rest } = level;
                      set(
                        at,
                        value === "year" || value === "quarter" || value === "month"
                          ? { ...rest, unit: value }
                          : rest,
                      );
                    }}
                  >
                    <option value="">{t("graphCanvas.held.levels.asValue")}</option>
                    <option value="year">{t("graphCanvas.held.levels.year")}</option>
                    <option value="quarter">{t("graphCanvas.held.levels.quarter")}</option>
                    <option value="month">{t("graphCanvas.held.levels.month")}</option>
                  </Select>
                )}
                {level.by === "community" || level.by === "component" ? (
                  <span className="graph-held__hint">{t("graphCanvas.held.levels.computes")}</span>
                ) : null}
                {asking?.at === at ? (
                  <div className="graph-held__ask">
                    <span className="graph-held__hint" role="status">
                      {t("graphCanvas.held.levels.ask")}
                    </span>
                    <Button size="small" onClick={() => set(asking.at, asking.level)}>
                      {t("graphCanvas.held.levels.askConfirm")}
                    </Button>
                    <Button size="small" variant="ghost" onClick={() => setAsking(null)}>
                      {t("graphCanvas.held.levels.askCancel")}
                    </Button>
                  </div>
                ) : null}
                {at === 0 ? null : (
                  <Button
                    size="small"
                    variant="ghost"
                    onClick={() => onChange(levels.filter((_, i) => i !== at))}
                  >
                    {t("graphCanvas.held.levels.remove", { n: at + 1 })}
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
        <div className="graph-held__actions">
          <Button
            size="small"
            disabled={levels.length >= MAX_LEVELS || fresh === undefined}
            onClick={() => {
              if (fresh !== undefined) {
                onChange([...levels, fresh]);
              }
            }}
          >
            {t("graphCanvas.held.levels.add")}
          </Button>
          {onAdopt === undefined ? null : (
            <Button size="small" onClick={onAdopt}>
              {t("graphCanvas.held.adopt.action")}
            </Button>
          )}
          <Button size="small" variant="ghost" onClick={onClose}>
            {t("graphCanvas.held.levels.done")}
          </Button>
        </div>
        <p className="graph-held__hint">{t("graphCanvas.held.levels.view")}</p>
        {levels.length >= MAX_LEVELS ? (
          <p className="graph-held__hint">{t("graphCanvas.held.levels.max")}</p>
        ) : null}
        <Checkbox
          label={t("graphCanvas.held.levels.arcs", {
            count: new Intl.NumberFormat(language).format(ARC_FROM),
          })}
          checked={arcs}
          onChange={(event) => onArcs(event.currentTarget.checked)}
        />
      </CardBody>
    </Card>
  );
}
