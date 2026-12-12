import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import {
  type ComponentProps,
  type KeyboardEvent,
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { exportQuery } from "../../analysis/api";
import { ExportDialog, exportResults } from "../../analysis/ExportDialog";
import {
  graphStepsByQuery,
  namedInputs,
  runPanelSteps,
  useAnalysisCalendar,
} from "../../analysis/panel";
import { StepsEditor } from "../../analysis/StepsEditor";
import { asSteps, isTraceStep, type Step } from "../../analysis/steps";
import { isRecord } from "../../api/client";
import type { DocumentSet, PatternParameter, QueryResult, Shape } from "../../api/generated/shapes";
import { dropOlderResults, RESULT_GC_MS } from "../../api/resultCache";
import { BUSY_RETRY } from "../../api/retry";
import { Breadcrumbs } from "../../components/Breadcrumbs";
import { EmptyState } from "../../components/EmptyState";
import { FormAlert } from "../../components/FormAlert";
import { Icon } from "../../components/Icon";
import { WithTooltip } from "../../components/IconButton";
import { LazyPiece, pieceSource } from "../../components/LazyPiece";
import { Page } from "../../components/Page";
import { Skeleton } from "../../components/Skeleton";
import { ProjectionEditor } from "../../documents/ProjectionEditor";
import {
  hasProjectionProblems,
  projectionApplies,
  projectionFor,
  projectionPaths,
  storableTransformations,
  withProjection,
} from "../../documents/projection";
import { schemaOf } from "../../documents/schema";
import { Tip } from "../../help/components/Tip";
import { useHelpPanelShortcut } from "../../help/shortcut";
import { type Hint, hintFor, problemOf } from "../../help/sources/errors";
import { useTip } from "../../help/tips";
import { useI18n } from "../../i18n/i18n";
import { writeClipboard } from "../../lib/clipboard";
import { readPreference, writePreference } from "../../lib/storage";
import { tabForKey } from "../../lib/tabKeys";
import { showErrorToast, showToast } from "../../lib/toasts";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { useSettled } from "../../lib/useSettled";
import { type LiveSpec, liveClient } from "../../live/client";
import { liveNote } from "../../live/text";
import { useLiveSubscription } from "../../live/useLive";
import { LogsView } from "../../logs/LogsView";
import { logSourceOf, logsOfferFor, resolveFields } from "../../logs/model";
import { readFieldChoice } from "../../logs/prefs";
import { useCurrentOrg, useOrgPermissions } from "../../org/useOrg";
import { type ExplorationSource, PanelHostContext } from "../../panels/host";
import { PANELS, panelsForShapes, suggestPanel } from "../../panels/registry";
import { useCrumbTitle, usePublishCrumbTitle } from "../../shell/crumbTitle";
import { KEYS_SLOT, KeysInText } from "../../shortcuts/Keys";
import { shortcutAria } from "../../shortcuts/registry";
import { AiGate } from "../ai/AiGate";
import { ExploreAiTools, useExploreAiSummary } from "../ai/ExploreAi";
import {
  ANALYSES_KEY,
  ANALYSIS_SCHEMA_VERSION,
  type Analysis,
  type AnalysisModel,
  analysisFromConflict,
  analysisQuery,
  createAnalysis,
  fetchVersions,
  recordOpen,
  saveAnalysis,
} from "../analyses/api";
import { ConflictDialog, ConflictNotice, type NewerVersion } from "../analyses/Conflict";
import { SaveControls, SavedAgo, SavedHeading, SaveShortcuts } from "../analyses/ExploreSaved";
import { draftCounts, draftOf, type ExplorationDraft } from "../analyses/explorationDraft";
import { copyNotes } from "../analyses/explorationNotes";
import { explorationCounts } from "../analyses/kind";
import { OpenDialog } from "../analyses/OpenDialog";
import { placeGroups, placeLabel } from "../analyses/places";
import {
  SaveAnalysisDialog,
  type SaveExploration,
  type SaveMode,
  type SaveTemplate,
  type SaveValues,
} from "../analyses/SaveAnalysisDialog";
import { visualizationName } from "../analyses/visualization";
import { foldersQuery } from "../dashboards/api";
import type { PanelModel } from "../dashboards/model";
import { PanelBody } from "../dashboards/PanelCard";
import { rangeLabel } from "../dashboards/rangeLabel";
import { appendPages, documentsOf, outcomesOf, type TargetOutcome } from "../dashboards/results";
import { TimeRangePicker } from "../dashboards/TimeRangePicker";
import {
  intervalFor,
  MAX_DATA_POINTS,
  resolveRange,
  type TextRange,
} from "../dashboards/timeRange";
import { ConfirmDialog } from "../dashboards/ui/Dialog";
import { errorBodyMessage, errorMessage } from "../dashboards/ui/errors";
import { Inspect } from "../dashboards/ui/Inspect";
import { useLeaveGuard } from "../dashboards/ui/useLeaveGuard";
import { writeLiveResult } from "../dashboards/usePanelLive";
import {
  type DatasourceSummary,
  datasourcesQuery,
  fetchDistribution,
  kindsQuery,
  preferredSource,
  runQuery,
  sourceAccess,
} from "../datasources/api";
import { preloadCodeEditor } from "../datasources/editors/CodeEditor";
import { QueryEditor } from "../datasources/editors/QueryEditor";
import {
  heldOwnerOf,
  readGraphs,
  runQueryStreamed,
  STREAM_RETRY,
} from "../datasources/graphStream";
import { addMatch, isMongoQuery, parseMongoQuery } from "../datasources/mongoQuery";
import {
  emptyQuery,
  familyOf,
  hasQuery,
  normalizeQuery,
  parseLokiQuery,
  queryText,
} from "../datasources/queryKinds";
import { exploreReadingKey, GRAPH_STREAM_KINDS } from "../datasources/reading";
import { parseTraceSearch, traceMode, traceSearchQuery } from "../datasources/traceQuery";
import type { GraphSchemaView } from "../graphPatterns/GraphSchemaView";
import type { PlanView } from "../graphPatterns/PlanView";
import { addNode, patternOf, sampleVariables, textParameters } from "../graphPatterns/pattern";
import { AddToDashboardDialog } from "./AddToDashboardDialog";
import {
  ErrorHelp,
  ExploreCheatSheet,
  ExploreStart,
  SchemaList,
  StepsQuery,
  snippetOfTopic,
  useExploreGuide,
} from "./ExploreGuide";
import { HistoryPanel } from "./HistoryPanel";
import { clearExploreHandoff, peekExploreHandoff } from "./handoff";
import { HISTORY_KEY, type HistoryEntry } from "./history";
import { LAST_DATASOURCE_KEY } from "./lastSource";
import { useLogsVolume } from "./logsVolume";
import { decodeShare, encodeShare, MAX_SHARE_CHARS, type SharedExplore, shareUrl } from "./share";
import { useSavedHere } from "./useSavedHere";
import "./explore.css";
import { Button, buttonClass } from "../../components/Button";
import { Notice } from "../../components/Notice";
import { Select } from "../../components/Select";

// Explore always shows a query editor; its editor starts loading with the page.
preloadCodeEditor();

/** The single query of Explore; panels created from it keep this reference id. */
const REF_ID = "A";

// The schema and plan of a graph source load with the texts of graph patterns (board Graph083,
// frames 15 to 22).
const GRAPH_SCHEMA = pieceSource<ComponentProps<typeof GraphSchemaView>>(() =>
  import("../graphPatterns/GraphSchemaView").then((module) => ({
    default: module.GraphSchemaView,
  })),
);
const PLAN = pieceSource<ComponentProps<typeof PlanView>>(() =>
  import("../graphPatterns/PlanView").then((module) => ({ default: module.PlanView })),
);
/** The cache key of Explore runs: `[EXPLORE_KEY, orgId, submitted]`. */
const EXPLORE_KEY = "explore";
/** The cache key of the runs with graph steps (a key of their own, so a new run keeps them). */
const EXPLORE_STEPS_KEY = "explore-steps";
/** How long graph steps stay unchanged before they run in the database. */
export const GRAPH_STEPS_SETTLE_MS = 600;

const exploreRoute = getRouteApi("/_app/explore");
const appRoute = getRouteApi("/_app");

/** The saved analysis open in Explore, as last loaded or saved. */
interface SavedState {
  analysis: Analysis & { model: AnalysisModel };
  /**
   * The editor's queries, steps, look and kept range when it last matched the saved version;
   * worked out on the first render after loading. "Changed" compares against it.
   */
  baseline: string | null;
  /** When it was opened, for the conflict dialog. */
  openedAt: number;
}

/** What "Changed" compares: everything but the name and description, which save on their own. */
function editedPart(model: AnalysisModel): string {
  return JSON.stringify([
    model.timeRange,
    model.targets,
    model.steps,
    model.visualization,
    model.parameters ?? [],
  ]);
}

/** Sources whose graphs the explorer steps through, so they can be saved as explorations. */
const EXPLORABLE: ReadonlySet<string> = new Set(["neo4j", "memgraph"]);

function withModel(analysis: Analysis): (Analysis & { model: AnalysisModel }) | null {
  return analysis.model === undefined ? null : { ...analysis, model: analysis.model };
}

interface Submitted {
  datasourceId: string;
  query: unknown;
  range: TextRange;
  /** Resolved when run, so the result and its axes belong to one moment. */
  from: number;
  to: number;
  run: number;
  /** A graph pattern's sample values (Probewert), typed; Explore has no other variables. */
  variables: Record<string, unknown>;
}

/**
 * The variables a run sends: a pattern's parameters with their sample values, or the `$name`s
 * of a Cypher text with the values and types they had in the pattern it came from.
 */
function runVariables(
  query: unknown,
  samples: Readonly<Record<string, unknown>>,
  declared: readonly PatternParameter[],
): Record<string, unknown> {
  const pattern = patternOf(query);
  if (pattern !== undefined) {
    return sampleVariables(pattern.parameters ?? [], samples);
  }
  if (isRecord(query) && typeof query.cypher === "string") {
    const names = textParameters(query.cypher);
    return sampleVariables(
      declared.filter((p) => names.includes(p.name)),
      samples,
    );
  }
  return {};
}

export function ExplorePage() {
  const { t } = useI18n();
  useDocumentTitle("explore.title");
  const org = useCurrentOrg();
  const permissions = useOrgPermissions();
  const orgWide = permissions.has("datasources:query");
  // Without the org-wide permission, a `query` grant on one source is enough for Explore.
  const sources = useQuery({
    ...datasourcesQuery(org?.id ?? ""),
    enabled: org !== undefined && permissions.loaded && !orgWide,
  });
  const granted = sources.data?.some((source) => source.access?.query === true) ?? false;
  let body = null;
  const { analysis, source: startSource, share } = exploreRoute.useSearch();
  if (org !== undefined && (orgWide || granted)) {
    body = <Explore orgId={org.id} analysisId={analysis} startSource={startSource} share={share} />;
  } else if (permissions.loaded && (org === undefined || !sources.isPending)) {
    body = (
      <EmptyState icon="lock" title={t("explore.forbidden.title")}>
        {t("explore.forbidden.text")}
      </EmptyState>
    );
  }
  return (
    <Page title={t("explore.title")}>
      <ExploreCrumbs />
      {body}
    </Page>
  );
}

/** Names the open saved analysis in the page's trail; a part of its own, so it holds a hook. */
function SavedCrumb({ title }: { title: string | undefined }) {
  usePublishCrumbTitle(title);
  return null;
}

/** Explore, and behind it the saved analysis that is open (it publishes its title). */
function ExploreCrumbs() {
  const { t } = useI18n();
  const saved = useCrumbTitle();
  return (
    <Breadcrumbs
      crumbs={
        saved === undefined
          ? [{ label: t("explore.title") }]
          : [{ label: t("explore.title"), link: { to: "/explore", search: {} } }, { label: saved }]
      }
    />
  );
}

function Explore({
  orgId,
  analysisId,
  startSource,
  share,
}: {
  orgId: string;
  analysisId: string | undefined;
  /** The data source to start with, when the address names one. */
  startSource?: string | undefined;
  /** A shared Explore state from a link (`share.ts`), opened once; it runs only on Run. */
  share?: string | undefined;
}) {
  const { dateLocale, t, language, timeZone } = useI18n();
  const navigate = useNavigate();
  const meId = appRoute.useRouteContext().me.id;
  const calendar = useAnalysisCalendar();
  const permissions = useOrgPermissions();
  const datasourceId = useId();
  const datasources = useQuery(datasourcesQuery(orgId));
  const client = useQueryClient();
  const [historyOpen, setHistoryOpen] = useState(false);
  // The cheat sheet of the source's language, and the entry an error hint points to.
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpFocus, setHelpFocus] = useState<string | undefined>(undefined);
  useHelpPanelShortcut(() => setHelpOpen((open) => !open));
  // Moments a tip may follow: a run started with the mouse, a start without writing a query.
  const [ranWithMouse, setRanWithMouse] = useState(false);
  const [startedNoCode, setStartedNoCode] = useState(false);
  const schemaSearch = useRef<HTMLInputElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  // Bumped when a history entry is loaded, so the editor starts over with its query.
  const [loads, setLoads] = useState(0);
  const kinds = useQuery(kindsQuery(orgId));
  // A query another page handed over (a graph panel's exploration) opens in the editor, unrun.
  const [handoff] = useState(peekExploreHandoff);
  useEffect(() => clearExploreHandoff(), []);
  const [chosen, setChosen] = useState<string | null>(
    () => handoff?.datasourceId ?? startSource ?? readPreference(LAST_DATASOURCE_KEY),
  );
  const [queries, setQueries] = useState<Record<string, unknown>>(() =>
    handoff === null ? {} : { [handoff.datasourceId]: handoff.query },
  );
  // Per data source: the sample values of pattern parameters, and the parameters last drawn
  // (their types still count once the pattern became text).
  const [samples, setSamples] = useState<Record<string, Record<string, unknown>>>({});
  const [declared, setDeclared] = useState<Record<string, PatternParameter[]>>({});
  // Pages loaded after the first one through `nextCursor`, for the run they belong to.
  const [more, setMore] = useState<{
    of: Submitted | null;
    pages: DocumentSet[];
    loading: boolean;
    error: string | null;
  }>({ of: null, pages: [], loading: false, error: null });
  const [range, setRange] = useState<TextRange>({ from: "now-1h", to: "now" });
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  // Live: the submitted query runs again whenever its data changes, pushed by the server.
  const [liveOn, setLiveOn] = useState(false);
  // The "load more" request on its way; a new run or leaving the page stops it on the server.
  const moreAbort = useRef<AbortController | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cleanup is what runs when a new run starts
  useEffect(() => () => moreAbort.current?.abort(), [submitted]);
  // The search a trace was opened from (a row of the result list), for the way back to it.
  const [traceReturn, setTraceReturn] = useState<unknown>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);
  // Per data source: whether its editor holds text that does not parse yet.
  const [pendingText, setPendingText] = useState<Record<string, boolean>>({});
  const [panelType, setPanelType] = useState<string | null>(null);
  const [tab, setTab] = useState<"result" | "inspect" | "graphSchema" | "plan">("result");
  // Logs or another view, as picked for the data source shown; without a pick, log sources open
  // on "Logs" and other document sources on "Documents" (board Logs.dc.html, frame 7).
  const [logsChoice, setLogsChoice] = useState<{ source: string; logs: boolean } | null>(null);
  // How long the last run took, from asking to the answer, for the bar above the result.
  const [timing, setTiming] = useState<{ run: Submitted; ms: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const [exporting, setExporting] = useState(false);
  // Analysis steps on the result; they go with the panel when it is added to a dashboard.
  const [steps, setSteps] = useState<Step[]>([]);
  // The result and the steps editor share one run, a moment behind typing.
  const deferredSteps = useDeferredValue(steps);
  const tabsId = useId();
  // The saved analysis this editor holds, with the dialogs around saving it.
  const [saved, setSaved] = useState<SavedState | null>(null);
  // Options the view keeps itself (a graph's filter bar), for its type and the analysis open
  // when it set them; they travel with the analysis when it is saved (Graph084, decision 10).
  const [viewLook, setViewLook] = useState<{
    type: string;
    analysis: string | null;
    options: Record<string, unknown>;
  } | null>(null);
  const [saveDialog, setSaveDialog] = useState<SaveMode | null>(null);
  // The graph panel's exploration (board Graph084, frames 11 to 13): what saving reads from it,
  // the keys chosen per label, and whether the dialog open saves one.
  const explorationSource = useRef<ExplorationSource | null>(null);
  const registerExploration = useCallback((source: ExplorationSource | null) => {
    explorationSource.current = source;
  }, []);
  const [explorationKeys, setExplorationKeys] = useState<Record<string, string | null>>({});
  // What the save dialog shows of the exploration: captured when it opens and when a key
  // changes, in handlers, never while the page renders.
  const [explorationDraft, setExplorationDraft] = useState<ExplorationDraft | null>(null);
  const [savedHere, setSavedHere] = useSavedHere(saved?.analysis.id ?? null);
  const [opening, setOpening] = useState(false);
  // `retry` sends the refused save again over the newer version (a rename or a move); without
  // it, overwriting saves the editor.
  const [conflict, setConflict] = useState<{
    newer: NewerVersion;
    compareOnly: boolean;
    retry?: ((version: number) => void) | undefined;
  } | null>(null);
  // Another analysis to open, waiting for "discard" while the editor has unsaved changes.
  const [switchTo, setSwitchTo] = useState<Analysis | null>(null);
  const [confirmLoad, setConfirmLoad] = useState<Analysis | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The editor holds a query from a share link that has not run yet: anyone can craft such a
  // link, so it waits for an explicit Run under the signed-in person's name.
  const [fromLink, setFromLink] = useState(false);
  const folders = useQuery({
    ...foldersQuery(orgId),
    enabled: permissions.has("folders:read"),
  });
  // The analysis named in the address, loaded once into the editor.
  const requested = useQuery({
    ...analysisQuery(orgId, analysisId ?? ""),
    enabled: analysisId !== undefined && saved?.analysis.id !== analysisId,
  });
  // The open analysis, read again now and then: a newer version saved elsewhere shows at once.
  const watched = useQuery({
    ...analysisQuery(orgId, saved?.analysis.id ?? ""),
    enabled: saved !== null,
    refetchInterval: 30_000,
  });
  const newer =
    saved !== null &&
    watched.data !== undefined &&
    watched.data.id === saved.analysis.id &&
    watched.data.version > saved.analysis.version
      ? withModel(watched.data)
      : null;
  const newerAuthor = useQuery({
    queryKey: [ANALYSES_KEY, orgId, "author", newer?.id ?? "", newer?.version ?? 0],
    queryFn: async ({ signal }) => {
      const page = await fetchVersions(orgId, newer?.id ?? "", { limit: 1 }, signal);
      return page.items[0]?.authorName ?? null;
    },
    enabled: newer !== null,
    retry: false,
  });
  // Leaving for Explore without an analysis in the address keeps the editor, now unsaved.
  const [lastId, setLastId] = useState(analysisId);
  if (lastId !== analysisId) {
    setLastId(analysisId);
    if (analysisId === undefined && saved !== null) {
      setSaved(null);
    }
  }
  // One save at a time: a second Ctrl+S while one is on its way does nothing, so the second
  // cannot run into a conflict with the first.
  const saving = useRef(false);
  const persist = useMutation({
    mutationFn: (job: () => Promise<Analysis>) => job(),
    onSettled: () => {
      saving.current = false;
    },
  });

  // Only the sources the caller may query (the role or a grant).
  const list = (datasources.data ?? []).filter(
    (source) => sourceAccess(source.access, permissions).query,
  );
  // The chosen source (or the last one used), else the organization's default, else the first.
  const datasource = list.find((d) => d.id === chosen) ?? preferredSource(list);
  const query =
    datasource === undefined ? null : (queries[datasource.id] ?? emptyQuery(datasource.kind));
  // A field holding something the server would refuse keeps the query from running; a MongoDB
  // field keeps its last valid text and runs that, as its editor says.
  const queryBlocked =
    datasource !== undefined &&
    pendingText[datasource.id] === true &&
    familyOf(datasource.kind) !== "mongo";

  const result = useQuery({
    queryKey: [EXPLORE_KEY, orgId, submitted],
    enabled: submitted !== null,
    staleTime: Number.POSITIVE_INFINITY,
    // Each run is a new answer of up to the response size limit; only the latest one stays.
    gcTime: RESULT_GC_MS,
    ...STREAM_RETRY,
    queryFn: async ({ signal, queryKey }) => {
      const run = submitted as Submitted;
      const timeRange = { from: run.from, to: run.to };
      const started = performance.now();
      const body = {
        queries: [{ refId: REF_ID, datasourceId: run.datasourceId, query: run.query }],
        timeRange,
        maxDataPoints: MAX_DATA_POINTS,
        intervalMs: intervalFor(timeRange),
        variables: run.variables,
        // Explore keeps what the user ran, for them alone (docs/api/explore-history.md).
        explore: true,
      };
      // Graph sources read as a stream (board Graph087, D3), with the reading card in the result.
      const kind = list.find((d) => d.id === run.datasourceId)?.kind;
      const response =
        kind !== undefined && GRAPH_STREAM_KINDS.has(kind)
          ? await readGraphs(
              exploreReadingKey(orgId),
              // Held results live as long as this run's cache entry.
              heldOwnerOf(client, queryKey),
              orgId,
              (options) => runQueryStreamed(orgId, body, options),
              signal,
            )
          : await runQuery(orgId, body, signal);
      setTiming({ run, ms: Math.round(performance.now() - started) });
      void client.invalidateQueries({ queryKey: [HISTORY_KEY, orgId] });
      dropOlderResults(client, [EXPLORE_KEY, orgId], queryKey);
      return outcomesOf(response, [REF_ID]);
    },
  });
  // The count query of the logs view runs beside the line query (Loki only, see logsVolume.ts).
  const submittedKind =
    submitted === null ? undefined : list.find((d) => d.id === submitted.datasourceId)?.kind;
  const logsVolume = useLogsVolume(orgId, submitted, submittedKind);
  // Graph steps run with the query, in the database where the source can: the result above stays
  // the query's own (drawn as the graph); this run answers what the steps make of it.
  // Settled for a moment first: a number being typed or a choice being tried asks the database
  // once; the browser previews the steps meanwhile.
  const graphSteps = useSettled(
    graphStepsByQuery(deferredSteps).get(REF_ID),
    GRAPH_STEPS_SETTLE_MS,
  );
  const stepped = useQuery({
    queryKey: [EXPLORE_STEPS_KEY, orgId, submitted, graphSteps ?? null],
    enabled: submitted !== null && graphSteps !== undefined && result.data !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: RESULT_GC_MS,
    ...BUSY_RETRY,
    queryFn: async ({ signal }) => {
      const run = submitted as Submitted;
      const timeRange = { from: run.from, to: run.to };
      const response = await runQuery(
        orgId,
        {
          queries: [
            {
              refId: REF_ID,
              datasourceId: run.datasourceId,
              query: run.query,
              steps: graphSteps ?? [],
            },
          ],
          timeRange,
          maxDataPoints: MAX_DATA_POINTS,
          intervalMs: intervalFor(timeRange),
          variables: run.variables,
        },
        signal,
      );
      return outcomesOf(response, [REF_ID]);
    },
  });
  // A range that ends now moves with each live run; any other stays as it was resolved.
  const moving = submitted !== null && submitted.range.to.trim() === "now";
  const length = submitted === null ? 0 : submitted.to - submitted.from;
  const liveSpec: LiveSpec | null =
    !liveOn || submitted === null
      ? null
      : {
          queries: [
            { refId: REF_ID, datasourceId: submitted.datasourceId, query: submitted.query },
          ],
          ...(moving
            ? { lastMs: length }
            : { timeRange: { from: submitted.from, to: submitted.to } }),
          maxDataPoints: MAX_DATA_POINTS,
          intervalMs: intervalFor({ from: submitted.from, to: submitted.to }),
          variables: submitted.variables,
        };
  // Results go to the run the subscription was started for; a new run starts a new one.
  const live = useLiveSubscription(
    orgId,
    liveSpec,
    [EXPLORE_KEY, orgId, submitted],
    (results, _at, key) => {
      // The pushed result replaces the run's answer; pages loaded after it belonged to the old one.
      void writeLiveResult(client, key, results, [REF_ID]);
      setMore({ of: null, pages: [], loading: false, error: null });
    },
  );
  const liveText = liveNote(t, live);

  function run(
    nextRange = range,
    nextQuery: unknown = query,
    target: DatasourceSummary | undefined = datasource,
    // A history entry replaces the editor's text, so text still waiting in a field is moot.
    ignoreBlocked = false,
  ) {
    // A field that holds something the server would refuse keeps the query from running; the
    // field says why.
    if (
      target === undefined ||
      !hasQuery(nextQuery, target.kind) ||
      (queryBlocked && !ignoreBlocked)
    ) {
      return;
    }
    // A new run leaves an old filter refusal behind.
    setFilterError(null);
    const resolved = resolveRange(nextRange, Date.now());
    if (!resolved.ok) {
      setRangeError(t(`dashboards.time.error.${resolved.error}`));
      return;
    }
    setRangeError(null);
    setFromLink(false);
    // Any run but a trace by its id leaves the list a trace was opened from behind.
    if (traceMode(nextQuery) !== "traceId") {
      setTraceReturn(null);
    }
    setSubmitted((current) => ({
      datasourceId: target.id,
      query: normalizeQuery(nextQuery, target.kind),
      range: nextRange,
      ...resolved.range,
      run: (current?.run ?? 0) + 1,
      variables: runVariables(nextQuery, samples[target.id] ?? {}, declared[target.id] ?? []),
    }));
  }

  /** Puts a saved analysis into the editor and runs it. */
  function load(analysis: Analysis) {
    const full = withModel(analysis);
    const target = full?.model.targets[0];
    const source =
      target === undefined ? undefined : list.find((d) => d.id === target.datasourceId);
    if (full === null || target === undefined || source === undefined) {
      setLoadError(t("analyses.explore.noSource"));
      return;
    }
    setLoadError(null);
    setChosen(source.id);
    setQueries((current) => ({ ...current, [source.id]: target.query }));
    setPendingText((current) => ({ ...current, [source.id]: false }));
    setSteps(asSteps(full.model.steps));
    setPanelType(full.model.visualization.type);
    setViewLook(null);
    const nextRange = full.model.timeRange ?? range;
    setRange(nextRange);
    setFilterError(null);
    setLoads((n) => n + 1);
    setSaved({ analysis: full, baseline: null, openedAt: Date.now() });
    setConflict(null);
    client.setQueryData(analysisQuery(orgId, full.id).queryKey, full);
    // For the list's "last opened" order; a failure there changes nothing here.
    recordOpen(orgId, full.id).catch(() => undefined);
    run(nextRange, target.query, source, true);
  }
  // A shared state from a link goes into the editor once the sources are there, without running:
  // the link may come from anyone, so the person checks the query and runs it themselves. The
  // address then forgets it, so a reload keeps what was changed since.
  const [shareSeen, setShareSeen] = useState<string | undefined>(undefined);
  const shareArrived =
    share !== undefined && share !== shareSeen && datasources.data !== undefined
      ? share
      : undefined;
  function openShared(state: SharedExplore | null) {
    const target = state === null ? undefined : list.find((d) => d.id === state.datasourceId);
    if (state === null) {
      setLoadError(t("explore.share.broken"));
    } else if (state.orgId !== orgId) {
      setLoadError(t("explore.share.otherOrg"));
    } else if (target === undefined) {
      setLoadError(t("explore.share.noSource"));
    } else {
      setLoadError(null);
      setChosen(target.id);
      setQueries((current) => ({ ...current, [target.id]: state.query }));
      setPendingText((current) => ({ ...current, [target.id]: false }));
      setSteps(asSteps(state.steps));
      setPanelType(state.panel ?? null);
      setViewLook(null);
      setRange(state.range);
      setFilterError(null);
      setLoads((n) => n + 1);
      // A result shown before belongs to another query, and a new time range must not run this one.
      setSubmitted(null);
      setFromLink(true);
      // The link's query is not the open analysis: saving it makes a new one, never overwrites.
      // (Leaving the analysis's address detaches it as well; this does not depend on that.)
      setSaved(null);
      setConflict(null);
    }
    void navigate({ to: "/explore", search: {}, replace: true });
  }
  const onShareArrived = useEffectEvent((value: string) => {
    setShareSeen(value);
    openShared(
      decodeShare(
        value,
        PANELS.map((p) => p.type),
      ),
    );
  });
  useEffect(() => {
    if (shareArrived !== undefined) {
      onShareArrived(shareArrived);
    }
  }, [shareArrived]);
  // The analysis from the address goes into the editor once both it and the sources are there.
  const arrived =
    requested.data !== undefined &&
    requested.data.id === analysisId &&
    saved?.analysis.id !== analysisId &&
    datasources.data !== undefined
      ? requested.data
      : undefined;
  const onArrived = useEffectEvent((analysis: Analysis) => load(analysis));
  useEffect(() => {
    if (arrived !== undefined) {
      onArrived(arrived);
    }
  }, [arrived]);

  // "Summarize" at the result: the source and query of the run shown (board frame 9).
  const summarySource =
    submitted === null ? undefined : list.find((source) => source.id === submitted.datasourceId);
  const summary = useExploreAiSummary(
    orgId,
    {
      id: summarySource?.id ?? "",
      kind: summarySource?.kind ?? "",
      name: summarySource?.name ?? "",
    },
    submitted === null || summarySource === undefined
      ? null
      : {
          query: submitted.query,
          timeRange: { from: submitted.from, to: submitted.to },
          intervalMs: intervalFor({ from: submitted.from, to: submitted.to }),
        },
  );

  const guide = useExploreGuide(orgId, datasource ?? { id: "", kind: "" });
  const succeeded = result.data?.some((outcome) => "result" in outcome) === true;
  const firstResultTip = useTip("explore.first-result", succeeded);
  const runShortcutTip = useTip("explore.run-shortcut", succeeded && ranWithMouse);
  const stepsTip = useTip("explore.steps", succeeded && startedNoCode);

  // A query handed over to be saved ("Als Panel speichern" in Fragen) opens the save dialog once
  // it is in the editor, for someone who may save analyses.
  const saveOnArrival = useRef(handoff?.save === true);
  // That dialog shows the query in full before it is saved: it was written in the chat.
  const [savingHandoff, setSavingHandoff] = useState(false);
  useEffect(() => {
    if (saveDialog === null) {
      setSavingHandoff(false);
      // The next dialog captures the exploration anew, or saves none.
      setExplorationDraft(null);
    }
  }, [saveDialog]);
  const mayCreateAny =
    permissions.has("analyses:write") ||
    (folders.data ?? []).some((folder) => folder.access?.write === true);
  useEffect(() => {
    if (saveOnArrival.current && mayCreateAny && datasource !== undefined && query !== null) {
      saveOnArrival.current = false;
      setSaveDialog("save");
      setSavingHandoff(true);
    }
  }, [mayCreateAny, datasource, query]);

  if (datasources.isPending) {
    return <Skeleton lines={4} />;
  }
  if (datasources.isError) {
    return (
      <FormAlert>
        <p>{errorMessage(t, datasources.error)}</p>
        <Button
          size="small"
          className="notice__action"
          onClick={() => void datasources.refetch()}
          disabled={datasources.isFetching}
        >
          {t("common.retry")}
        </Button>
      </FormAlert>
    );
  }
  if (datasource === undefined || query === null) {
    return (
      <EmptyState
        icon="dataSources"
        title={t("explore.noDatasources.title")}
        actions={
          permissions.has("datasources:write") ? (
            <Link to="/data-sources/new" search={{}} className={buttonClass()}>
              <Icon name="plus" />
              {t("explore.noDatasources.add")}
            </Link>
          ) : undefined
        }
      >
        {permissions.has("datasources:write")
          ? t("explore.noDatasources.textAdmin")
          : t("explore.noDatasources.text")}
      </EmptyState>
    );
  }

  const current = more.of === submitted ? more : { pages: [], loading: false, error: null };
  const outcomes = appendPages(result.data ?? [], REF_ID, current.pages);
  const nextCursor = documentsOf(outcomes)[0]?.documents.nextCursor;

  async function loadMore(cursor: string) {
    const run = submitted;
    if (run === null) {
      return;
    }
    setMore({ of: run, pages: current.pages, loading: true, error: null });
    const keep = (update: (pages: DocumentSet[]) => typeof more) =>
      setMore((state) => (state.of === run ? update(state.pages) : state));
    moreAbort.current?.abort();
    const controller = new AbortController();
    moreAbort.current = controller;
    try {
      const timeRange = { from: run.from, to: run.to };
      const response = await runQuery(
        orgId,
        {
          queries: [{ refId: REF_ID, datasourceId: run.datasourceId, query: run.query, cursor }],
          timeRange,
          maxDataPoints: MAX_DATA_POINTS,
          intervalMs: intervalFor(timeRange),
          variables: run.variables,
        },
        controller.signal,
      );
      const [outcome] = outcomesOf(response, [REF_ID]);
      if (outcome !== undefined && "result" in outcome && outcome.result.shape === "documents") {
        const page = outcome.result.documents;
        keep((pages) => ({ of: run, pages: [...pages, page], loading: false, error: null }));
      } else {
        const message =
          outcome !== undefined && "error" in outcome
            ? errorBodyMessage(t, outcome.error)
            : t("documents.more.failed");
        keep((pages) => ({ of: run, pages, loading: false, error: message }));
      }
    } catch (problem) {
      // Stopped on purpose (a new run, or the page was left): nothing to report.
      if (controller.signal.aborted) {
        return;
      }
      keep((pages) => ({ of: run, pages, loading: false, error: errorMessage(t, problem) }));
    }
  }
  // An entry goes into the editor without running; a data source the caller can no longer pick
  // is never loaded (the server hides such entries, so this only guards a stale list).
  function loadEntry(entry: HistoryEntry): DatasourceSummary | undefined {
    const target = list.find((d) => d.id === entry.datasourceId);
    if (target === undefined) {
      return undefined;
    }
    setChosen(target.id);
    setFilterError(null);
    writePreference(LAST_DATASOURCE_KEY, target.id);
    setQueries((current) => ({ ...current, [target.id]: entry.query }));
    setPendingText((current) => ({ ...current, [target.id]: false }));
    setLoads((n) => n + 1);
    return target;
  }
  /** Copies a link to what is on screen: the saved analysis when unchanged, else the state. */
  function shareCurrent() {
    if (datasource === undefined) {
      return;
    }
    let url: string;
    if (saved !== null && !dirty) {
      url = shareUrl(window.location.origin, { analysis: saved.analysis.id });
    } else {
      const value = encodeShare({
        orgId,
        datasourceId: datasource.id,
        query,
        range,
        steps: storableTransformations(steps),
        panel: panelType ?? undefined,
      });
      if (value.length > MAX_SHARE_CHARS) {
        showToast({ message: t("explore.share.tooLong") });
        return;
      }
      url = shareUrl(window.location.origin, { share: value });
    }
    void writeClipboard(url).then((done) =>
      showToast({ message: done ? t("explore.share.copied") : t("explore.share.failed") }),
    );
  }
  /**
   * Puts a query from the guide into the editor (a starter, a schema action, a cheat sheet
   * entry), runs it when asked, and offers to undo replacing a query that was there.
   */
  function applyGuideQuery(
    value: unknown,
    how: "run" | "insert",
    noCode = false,
    // Puts back what else the change took (a step folded into the query).
    restore?: () => void,
  ) {
    const target = datasource;
    if (target === undefined) {
      return;
    }
    const before = query;
    setQueries((current) => ({ ...current, [target.id]: value }));
    setPendingText((current) => ({ ...current, [target.id]: false }));
    setFilterError(null);
    // A new editor, so editors with state of their own (MongoDB stages) start from the query.
    setLoads((n) => n + 1);
    if (how === "run") {
      run(range, value, target, true);
    }
    // Whatever was written before can come back, whether the new query runs or not.
    if (
      before !== null &&
      hasQuery(before, target.kind) &&
      JSON.stringify(before) !== JSON.stringify(value)
    ) {
      showToast({
        message: t("explore.guide.replaced"),
        undo: () => {
          setQueries((current) => ({ ...current, [target.id]: before }));
          setLoads((n) => n + 1);
          restore?.();
        },
      });
    }
    if (noCode) {
      setStartedNoCode(true);
      // The steps are where the result is shaped without code: the way to add one gets focus.
      requestAnimationFrame(() =>
        (
          asideRef.current?.querySelector<HTMLElement>(".steps__add-button") ??
          asideRef.current?.querySelector<HTMLElement>("button.select")
        )?.focus(),
      );
    }
  }
  /** Puts a trace query into the editor and runs it, without the undo toast of a guide query. */
  function runTraceQuery(value: unknown) {
    const target = datasource;
    if (target === undefined) {
      return;
    }
    setQueries((current) => ({ ...current, [target.id]: value }));
    setPendingText((current) => ({ ...current, [target.id]: false }));
    setLoads((n) => n + 1);
    run(range, value, target, true);
  }
  /** What Explore offers a trace: open one by its id, go back to the list, filter by a value. */
  const traceHost =
    datasource === undefined || familyOf(datasource.kind) !== "trace"
      ? undefined
      : {
          open: (traceId: string) => {
            // The list the trace is opened from stays the way back, also across linked traces.
            const from =
              submitted !== null && traceMode(submitted.query) !== "traceId"
                ? submitted.query
                : traceReturn;
            runTraceQuery({ traceId });
            setTraceReturn(from);
          },
          back:
            traceReturn === null
              ? undefined
              : () => {
                  runTraceQuery(traceReturn);
                },
          widen:
            range.from === "now-24h" && range.to === "now"
              ? undefined
              : () => {
                  const next = { from: "now-24h", to: "now" };
                  setRange(next);
                  run(next);
                },
          reset: () => {
            const target = datasource;
            setQueries((current) => ({ ...current, [target.id]: emptyQuery(target.kind) }));
            setLoads((n) => n + 1);
            setSubmitted(null);
          },
          filter: (key: string, value: string) => {
            const base = parseTraceSearch(
              traceReturn !== null && traceMode(traceReturn) === "search" ? traceReturn : {},
            );
            runTraceQuery(
              traceSearchQuery({
                ...base,
                tags: [...base.tags.filter(([name]) => name !== key), [key, value]],
              }),
            );
          },
        };
  function openCheatSheet(topic?: string) {
    setHelpFocus(topic === undefined ? undefined : snippetOfTopic(guide, topic));
    setHelpOpen(true);
  }
  const kindShapes = kinds.data?.find((k) => k.kind === datasource.kind)?.shapes ?? ["frame"];
  const kindName = kinds.data?.find((k) => k.kind === datasource.kind)?.name ?? datasource.kind;
  // Nothing written and nothing run yet: the start panel shows instead of the hint.
  // The pattern builder has a start of its own (board Graph083, frame 3).
  const blank =
    (submitted === null || submitted.datasourceId !== datasource.id) &&
    patternOf(query) === undefined &&
    (!hasQuery(query, datasource.kind) ||
      JSON.stringify(query) === JSON.stringify(emptyQuery(datasource.kind)));
  // A hint next to a failed run, else next to a result cut at the row limit without a time filter.
  const failure =
    result.error ??
    outcomes.flatMap((outcome) => ("error" in outcome ? [outcome.error] : []))[0] ??
    null;
  const problem = failure === null ? null : problemOf(failure);
  const truncated = outcomes.some(
    (outcome) =>
      "result" in outcome &&
      outcome.result.shape === "frame" &&
      outcome.result.frame.meta?.rowsTruncated === true,
  );
  const hint: Hint | null =
    guide.guide === undefined || submitted === null
      ? null
      : problem !== null
        ? hintFor(guide.guide.errors, problem)
        : truncated && !/\$__time|timeRange/.test(queryText(submitted.query))
          ? { id: "rowLimit", text: "help.hint.rowLimit", params: {}, topic: "time" }
          : null;
  const takesDocuments = kindShapes.includes("documents");
  // Paths to suggest for the projection: those of the last result's documents.
  const resultFields = documentsOf(outcomes).flatMap(({ documents }) =>
    projectionPaths(schemaOf(documents)),
  );
  // One list of steps for the result: the projection (edited under the query) and the
  // analysis steps after it, run once for the panel and the steps editor.
  const projection = projectionFor(steps, REF_ID);
  const projected = projection !== undefined && projectionApplies(projection);
  // A projection step the server would refuse waits for a fix before it leaves the page.
  const blocked = hasProjectionProblems(steps);
  const stepsRun = runPanelSteps(
    deferredSteps,
    outcomes,
    calendar,
    graphSteps === undefined ? undefined : stepped.data,
  );
  // The suggestion follows what the panel will get: documents, or the frame of a projection.
  // With a trace step, that is what the steps left: a smaller trace, a table or a graph.
  const traceStepped = deferredSteps.some((step) => step.disabled !== true && isTraceStep(step));
  const results: QueryResult[] = traceStepped
    ? [
        ...stepsRun.traces.map((x) => ({ shape: "trace" as const, trace: x.trace })),
        ...stepsRun.graphs.map((g) => ({ shape: "graph" as const, graph: g.graph })),
        ...stepsRun.frames.map((f) => ({ shape: "frame" as const, frame: f.frame })),
      ]
    : [
        ...outcomes.flatMap((o) =>
          "result" in o && !(projected && o.result.shape === "documents") ? [o.result] : [],
        ),
        ...(projected
          ? stepsRun.frames.map((f) => ({ shape: "frame" as const, frame: f.frame }))
          : []),
      ];
  const shapes: Shape[] = projected ? [...new Set<Shape>([...kindShapes, "frame"])] : kindShapes;
  const choices = panelsForShapes(shapes);
  const type = panelType ?? (results.length > 0 ? suggestPanel(results) : "table");
  // A saved analysis keeps its visualization options while its type stays.
  const savedLook =
    saved !== null && saved.analysis.model.visualization.type === type
      ? saved.analysis.model.visualization
      : undefined;
  const ownLook =
    viewLook !== null &&
    viewLook.type === type &&
    viewLook.analysis === (saved?.analysis.id ?? null)
      ? viewLook.options
      : {};
  const panel: PanelModel = {
    id: "explore",
    type,
    title: "",
    grid: { x: 0, y: 0, w: 12, h: 8 },
    targets:
      submitted === null
        ? []
        : [{ refId: REF_ID, datasourceId: submitted.datasourceId, query: submitted.query }],
    transformations: steps,
    options: { ...(savedLook?.options ?? {}), ...ownLook },
    fieldConfig: savedLook?.fieldConfig ?? {},
  };

  // Documents get their own views as on the board: the documents, their schema, and the table
  // of a projection. The views are visualizations; the projection stays a visible step.
  const docsResult = outcomes.some(
    (outcome) => "result" in outcome && outcome.result.shape === "documents",
  );
  // Logs are a view on the same documents (board Logs.dc.html): offered where the view finds a
  // time to read, chosen first for log sources. Nothing about the result changes with it.
  const logDocuments = documentsOf(outcomes)[0]?.documents;
  const logSource = submittedKind === undefined ? undefined : logSourceOf(submittedKind);
  const logsOffer =
    logDocuments === undefined || logSource === undefined || submitted === null
      ? "none"
      : logsOfferFor(
          logSource,
          resolveFields(
            logSource,
            logDocuments.documents,
            readFieldChoice(submitted.datasourceId),
            timeFieldOf(submitted.query),
          ),
        );
  const logsOffered = logsOffer !== "none";
  const logsPicked =
    logsChoice !== null && submitted !== null && logsChoice.source === submitted.datasourceId
      ? logsChoice.logs
      : logsOffer === "preselect";
  // A graph source shows its schema and the query plan beside the result (board Graph083).
  const submittedFamily = submittedKind === undefined ? undefined : familyOf(submittedKind);
  const graphTabs = submittedFamily === "cypher" || submittedFamily === "gsql";
  const tabNames: ResultTab[] = docsResult
    ? [...(logsOffered ? (["logs"] as const) : []), "documents", "schema", "result", "inspect"]
    : graphTabs
      ? ["result", "graphSchema", "plan", "inspect"]
      : ["result", "inspect"];
  const view: ResultTab =
    tab === "inspect"
      ? "inspect"
      : graphTabs && (tab === "graphSchema" || tab === "plan")
        ? tab
        : logsOffered && logsPicked
          ? "logs"
          : docsResult && type === "documents"
            ? "documents"
            : docsResult && type === "schema"
              ? "schema"
              : "result";
  // The documents and their schema as the query answered them, before any projection.
  const viewPanel: PanelModel =
    (view === "documents" || view === "schema") && projected
      ? { ...panel, transformations: [] }
      : panel;
  // A table of documents needs a projection first; the view offers to add one.
  const tableWaits = docsResult && view === "result" && !projected && type === "table";
  const topFields = [...new Set(resultFields)].filter((path) => !path.includes(".")).slice(0, 12);
  const sizeLabel = resultSize(t, language, outcomes, nextCursor !== undefined);

  /** The editor as an analysis model; `base` gives the name and the queries beyond the first. */
  function currentModel(
    base: AnalysisModel | undefined,
    keepRange: boolean,
    target: DatasourceSummary,
    text: unknown,
  ): AnalysisModel {
    const sameType = base?.visualization.type === type;
    return {
      schemaVersion: ANALYSIS_SCHEMA_VERSION,
      title: base?.title ?? "",
      description: base?.description,
      timeRange: keepRange ? range : null,
      targets: [
        { refId: REF_ID, datasourceId: target.id, query: normalizeQuery(text, target.kind) },
        ...(base?.targets.slice(1) ?? []),
      ],
      steps: storableTransformations(steps),
      visualization: {
        type,
        options: sameType ? { ...(base?.visualization.options ?? {}), ...ownLook } : ownLook,
        fieldConfig: sameType ? (base?.visualization.fieldConfig ?? {}) : {},
      },
      // A template from typed text keeps its inputs while its `$name`s stay in the text.
      ...(base?.parameters === undefined
        ? {}
        : {
            parameters: base.parameters.filter((p) =>
              textParameters(queryText(text)).includes(p.name),
            ),
          }),
    };
  }

  /** The inputs the save dialog asks about: a pattern's parameters, or a Cypher text's `$name`s. */
  function templateOf(text: unknown, target: DatasourceSummary): SaveTemplate | undefined {
    const pattern = patternOf(text);
    const common = { orgId, datasourceId: target.id, refId: REF_ID };
    if (pattern !== undefined) {
      const parameters = pattern.parameters ?? [];
      return parameters.length === 0 ? undefined : { ...common, parameters, typesEditable: false };
    }
    if (familyOf(target.kind) !== "cypher" || !isRecord(text) || typeof text.cypher !== "string") {
      return undefined;
    }
    const names = textParameters(text.cypher);
    if (names.length === 0) return undefined;
    const known = [...(saved?.analysis.model.parameters ?? []), ...(declared[target.id] ?? [])];
    return {
      ...common,
      typesEditable: true,
      parameters: names.map(
        (name) => known.find((p) => p.name === name) ?? { name, type: "string" as const },
      ),
    };
  }

  /** The query and model with the inputs the save dialog set. */
  function withInputs(
    model: AnalysisModel,
    parameters: PatternParameter[] | undefined,
  ): AnalysisModel {
    if (parameters === undefined) return model;
    const [first, ...rest] = model.targets;
    const pattern = first === undefined ? undefined : patternOf(first.query);
    if (first !== undefined && pattern !== undefined) {
      return {
        ...model,
        targets: [{ ...first, query: { pattern: { ...pattern, parameters } } }, ...rest],
      };
    }
    return { ...model, parameters };
  }
  const mine =
    saved === null
      ? null
      : currentModel(
          saved.analysis.model,
          saved.analysis.model.timeRange !== null,
          datasource,
          query,
        );
  // The first render after loading is what "unchanged" means.
  if (saved !== null && saved.baseline === null && mine !== null) {
    setSaved({ ...saved, baseline: editedPart(mine) });
  }
  const dirty =
    saved !== null &&
    saved.baseline !== null &&
    mine !== null &&
    editedPart(mine) !== saved.baseline;
  const allFolders = folders.data ?? [];
  const mayWrite = saved?.analysis.access.write ?? false;
  const mayCreate =
    permissions.has("analyses:write") || allFolders.some((folder) => folder.access?.write === true);

  /** A saved or created analysis becomes the open one; `baseline` is what it matched. */
  function adopt(analysis: Analysis, baseline: string | null) {
    const full = withModel(analysis);
    if (full === null) {
      return;
    }
    setSaved((current) => ({
      analysis: full,
      baseline,
      openedAt: current?.analysis.id === full.id ? current.openedAt : Date.now(),
    }));
    setConflict(null);
    client.setQueryData(analysisQuery(orgId, full.id).queryKey, full);
    void client.invalidateQueries({ queryKey: [ANALYSES_KEY, orgId, "list"] });
    if (analysisId !== full.id) {
      void navigate({ to: "/explore", search: { analysis: full.id }, replace: true });
    }
  }

  async function showConflict(
    current: Analysis,
    compareOnly: boolean,
    retry?: (version: number) => void,
  ) {
    const full = withModel(current);
    if (full === null) {
      return;
    }
    const authorName = await fetchVersions(orgId, full.id, { limit: 1 })
      .then((page) => page.items[0]?.authorName ?? null)
      .catch(() => null);
    setConflict({ newer: { analysis: full, authorName }, compareOnly, retry });
  }

  /** The keys per label an exploration is saved with: stored, then chosen. */
  function chosenKeys(
    chosen: Readonly<Record<string, string | null>> = explorationKeys,
  ): Record<string, string | null> {
    const stored = saved?.analysis.model.exploration?.keys;
    const kept: Record<string, string | null> = {};
    if (stored !== null && typeof stored === "object") {
      for (const [label, key] of Object.entries(stored as Record<string, unknown>)) {
        if (key === null || typeof key === "string") kept[label] = key;
      }
    }
    return { ...kept, ...chosen };
  }

  /** Opens the save dialog's exploration part (or none), captured from the panel now. */
  function startDraft(asked: boolean) {
    const source = explorationSource.current;
    setExplorationDraft(asked && source !== null ? draftOf(source, chosenKeys()) : null);
  }

  /**
   * The model with the exploration on screen (board Graph084, frame 11) when it is saved as one:
   * asked for ("Erkundung speichern"), or the open analysis already is one.
   */
  function withExploration(model: AnalysisModel, asked: boolean): AnalysisModel {
    const source = explorationSource.current;
    if (source === null || (!asked && saved?.analysis.model.exploration === undefined)) {
      return model;
    }
    const exploration = draftOf(source, chosenKeys()).captured;
    return { ...model, exploration: exploration as unknown as Record<string, unknown> };
  }

  function saveCurrent(version?: number, asExploration = false) {
    if (datasource === undefined || query === null || saving.current) {
      return;
    }
    if (saved === null) {
      if (mayCreate) {
        persist.reset();
        startDraft(asExploration);
        setSaveDialog("save");
      }
      return;
    }
    if (!mayWrite) {
      persist.reset();
      startDraft(asExploration || saved.analysis.model.exploration !== undefined);
      setSaveDialog("saveAs");
      return;
    }
    // A plain analysis saved as an exploration (frame 11): the dialog asks how its nodes are
    // found again, and it is kept as an exploration of its own next to the analysis.
    if (asExploration && saved.analysis.model.exploration === undefined) {
      persist.reset();
      startDraft(true);
      setSaveDialog("saveAs");
      return;
    }
    const model = withExploration(
      currentModel(
        saved.analysis.model,
        saved.analysis.model.timeRange !== null,
        datasource,
        query,
      ),
      asExploration,
    );
    saving.current = true;
    persist.mutate(
      () =>
        saveAnalysis(orgId, saved.analysis.id, {
          model,
          version: version ?? saved.analysis.version,
        }),
      {
        onSuccess: (analysis) => {
          if (model.exploration !== undefined) setSavedHere(analysis.id);
          adopt(analysis, editedPart(model));
          showToast({ message: t("analyses.explore.savedToast", { title: analysis.title }) });
        },
        onError: (error) => {
          const current = analysisFromConflict(error);
          if (current !== null) {
            void showConflict(current, false);
          } else {
            showErrorToast(errorMessage(t, error));
          }
        },
      },
    );
  }

  function submitDialog(mode: SaveMode, values: SaveValues) {
    if (datasource === undefined || query === null || saving.current) {
      return;
    }
    if (mode === "save" || mode === "saveAs") {
      const plain = withInputs(
        {
          ...currentModel(saved?.analysis.model, values.keepRange, datasource, query),
          title: values.title,
          description: values.description === "" ? undefined : values.description,
        },
        values.parameters,
      );
      // The exploration as the dialog showed it, with the keys chosen there.
      const model: AnalysisModel =
        explorationDraft === null
          ? plain
          : {
              ...plain,
              exploration: explorationDraft.captured as unknown as Record<string, unknown>,
            };
      // "Speichern als…" of an exploration with its notes (frame 17): copied once it exists.
      const notesFrom =
        mode === "saveAs" && values.withNotes === true && model.exploration !== undefined
          ? (saved?.analysis.id ?? null)
          : null;
      // The labels and choices of a pattern's inputs belong to the pattern in the editor too.
      if (values.parameters !== undefined && patternOf(query) !== undefined) {
        setQueries((all) => ({ ...all, [datasource.id]: model.targets[0]?.query }));
      }
      saving.current = true;
      persist.mutate(() => createAnalysis(orgId, { model, folderId: values.folderId }), {
        onSuccess: (analysis) => {
          setSaveDialog(null);
          if (model.exploration !== undefined) setSavedHere(analysis.id);
          if (notesFrom !== null) {
            copyNotes(orgId, analysis.id, notesFrom).catch((error: unknown) =>
              showErrorToast(errorMessage(t, error)),
            );
          }
          adopt(analysis, editedPart(model));
          showToast({
            message: t("analyses.explore.savedIn", {
              place: placeLabel(t, allFolders, analysis.folderId),
            }),
            action: {
              label: t("analyses.explore.showInList"),
              run: () =>
                void navigate({
                  to: "/explore/saved",
                  search: analysis.folderId === null ? {} : { folder: analysis.folderId },
                }),
            },
          });
        },
      });
      return;
    }
    if (saved === null) {
      return;
    }
    const base = saved.analysis.model;
    const model =
      mode === "rename"
        ? {
            ...base,
            title: values.title,
            description: values.description === "" ? undefined : values.description,
          }
        : base;
    const send = (version: number) => {
      saving.current = true;
      persist.mutate(
        () =>
          saveAnalysis(orgId, saved.analysis.id, {
            model,
            version,
            ...(mode === "move" ? { folderId: values.folderId } : {}),
          }),
        {
          onSuccess: (analysis) => {
            setSaveDialog(null);
            adopt(analysis, saved.baseline);
            showToast({
              message:
                mode === "move"
                  ? t("analyses.list.moved", {
                      title: analysis.title,
                      place: placeLabel(t, allFolders, analysis.folderId),
                    })
                  : t("analyses.explore.savedToast", { title: analysis.title }),
            });
          },
          // Saved elsewhere meanwhile: the same choice as for a save, then this change again.
          onError: (error) => {
            const current = analysisFromConflict(error);
            if (current !== null) {
              setSaveDialog(null);
              void showConflict(current, false, send);
            }
          },
        },
      );
    };
    send(saved.analysis.version);
  }

  /** What the save dialog shows of the exploration on screen (frames 11 and 13). */
  function explorationSaving(draft: ExplorationDraft): SaveExploration {
    return {
      keys: draft.keys,
      suggestions: draft.suggestions,
      counts: draftCounts(draft),
      onKeys: (keys) => {
        setExplorationKeys(keys);
        const source = explorationSource.current;
        if (source !== null) setExplorationDraft(draftOf(source, chosenKeys(keys)));
      },
      notes: saved === null ? 0 : (explorationCounts(saved.analysis)?.notes ?? 0),
    };
  }

  const groups = placeGroups(t, allFolders, permissions.has("analyses:write"));
  const firstPlace = groups[0]?.places[0]?.id ?? null;

  return (
    <div className="explore">
      <SavedCrumb title={saved?.analysis.title} />
      <SaveShortcuts
        onSave={() => saveCurrent()}
        onSaveAs={() => {
          if (mayCreate) {
            persist.reset();
            startDraft(saved?.analysis.model.exploration !== undefined);
            setSaveDialog(saved === null ? "save" : "saveAs");
          }
        }}
        onOpen={permissions.has("analyses:read") ? () => setOpening(true) : undefined}
      />
      <LeaveGuard dirty={dirty} title={saved?.analysis.title ?? ""} />
      {saved === null ? null : (
        <SavedHeading analysis={saved.analysis} folders={allFolders} dirty={dirty} />
      )}
      {loadError === null ? null : <FormAlert>{loadError}</FormAlert>}
      {fromLink ? <Notice role="status">{t("explore.share.review")}</Notice> : null}
      {requested.isError ? <FormAlert>{errorMessage(t, requested.error)}</FormAlert> : null}
      {newer !== null && conflict === null && saved !== null ? (
        <ConflictNotice
          newer={{ analysis: newer, authorName: newerAuthor.data ?? null }}
          workingVersion={saved.analysis.version}
          onCompare={() =>
            setConflict({
              newer: { analysis: newer, authorName: newerAuthor.data ?? null },
              compareOnly: true,
            })
          }
          onLoad={() => (dirty ? setConfirmLoad(newer) : load(newer))}
        />
      ) : null}
      <div className="explore__toolbar">
        {saved === null ? (
          <span className="explore-saved__untitled">{t("analyses.explore.untitled")}</span>
        ) : null}
        <div className="preference">
          <label htmlFor={datasourceId}>{t("explore.datasource")}</label>
          <Select
            id={datasourceId}
            value={datasource.id}
            onChange={(next) => {
              setChosen(next);
              setFilterError(null);
              writePreference(LAST_DATASOURCE_KEY, next);
            }}
          >
            {list.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="explore__run">
          {saved === null ? null : <SavedAgo analysis={saved.analysis} meId={meId} />}
          {/*
            Open, History, Share and Cheat sheet keep their words where the row has room for
            them; narrower, they are icon buttons, so the row stays one row. Their names stay
            as labels and tooltips.
          */}
          {permissions.has("analyses:read") ? (
            <WithTooltip label={t("analyses.explore.open")} shortcut="explore.open">
              <Button
                className="explore__tool"
                aria-label={t("analyses.explore.open")}
                onClick={() => setOpening(true)}
                aria-keyshortcuts={shortcutAria("explore.open")}
              >
                <Icon name="folder" />
                <span className="explore__tool-text">{t("analyses.explore.open")}</span>
              </Button>
            </WithTooltip>
          ) : null}
          <WithTooltip label={t("explore.history.button")}>
            <Button
              className="explore__tool"
              aria-label={t("explore.history.button")}
              aria-pressed={historyOpen}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              <Icon name="history" />
              <span className="explore__tool-text">{t("explore.history.button")}</span>
            </Button>
          </WithTooltip>
          <WithTooltip label={t("explore.share.hint")}>
            <Button
              className="explore__tool"
              aria-label={t("explore.share.button")}
              aria-describedby={`${tabsId}-share-hint`}
              onClick={shareCurrent}
            >
              <Icon name="link" />
              <span className="explore__tool-text">{t("explore.share.button")}</span>
            </Button>
          </WithTooltip>
          <span className="visually-hidden" id={`${tabsId}-share-hint`}>
            {t("explore.share.hint")}
          </span>
          {guide.guide === undefined ? null : (
            <WithTooltip label={t("explore.guide.cheatSheet")} shortcut="explore.helpPanel">
              <Button
                className="explore__tool"
                aria-label={t("explore.guide.cheatSheet")}
                aria-pressed={helpOpen}
                aria-keyshortcuts={shortcutAria("explore.helpPanel")}
                onClick={() => {
                  setHelpFocus(undefined);
                  setHelpOpen((open) => !open);
                }}
              >
                <Icon name="help" />
                <span className="explore__tool-text">{t("explore.guide.cheatSheet")}</span>
              </Button>
            </WithTooltip>
          )}
          <TimeRangePicker
            value={range}
            onChange={(next) => {
              setRange(next);
              if (submitted !== null) {
                run(next);
              }
            }}
          />
          {mayCreate || mayWrite ? (
            <SaveControls
              saved={saved?.analysis ?? null}
              dirty={dirty}
              mayWrite={mayWrite}
              busy={persist.isPending}
              actions={{
                save: () => saveCurrent(),
                saveAs: () => {
                  persist.reset();
                  setSaveDialog("saveAs");
                },
                rename: () => {
                  persist.reset();
                  setSaveDialog("rename");
                },
                move: () => {
                  persist.reset();
                  setSaveDialog("move");
                },
                versions: () => {
                  if (saved !== null) {
                    void navigate({
                      to: "/explore/saved/$analysisId/versions",
                      params: { analysisId: saved.analysis.id },
                    });
                  }
                },
                discard: () => {
                  if (saved !== null) {
                    setConfirmLoad(saved.analysis);
                  }
                },
              }}
            />
          ) : null}
          <Button
            aria-pressed={liveOn}
            aria-describedby={`${tabsId}-live-hint`}
            onClick={() => {
              if (!liveOn) {
                liveClient(orgId).restart();
              }
              setLiveOn(!liveOn);
            }}
          >
            {t("live.explore.toggle")}
          </Button>
          <span className="visually-hidden" id={`${tabsId}-live-hint`}>
            {t("live.explore.hint")}
          </span>
          <Button
            variant="primary"
            onClick={(event) => {
              // A click, not Enter or Space on the focused button: the shortcut is worth a tip.
              if (event.detail > 0) {
                setRanWithMouse(true);
              }
              run();
            }}
            disabled={!hasQuery(query, datasource.kind) || queryBlocked}
          >
            {result.isFetching ? t("explore.running") : t("explore.run")}
          </Button>
        </div>
      </div>
      <div className="explore__body">
        <div className="explore__main">
          {saved?.analysis.model.description === undefined ? null : (
            <p className="explore-saved__description">{saved.analysis.model.description}</p>
          )}
          {rangeError === null ? null : <FormAlert>{rangeError}</FormAlert>}
          {filterError === null ? null : <FormAlert>{filterError}</FormAlert>}
          <AiGate feature="explain">
            <ExploreAiTools
              key={datasource.id}
              orgId={orgId}
              source={{ id: datasource.id, kind: datasource.kind, name: datasource.name }}
              query={query}
              hasQuery={hasQuery(query, datasource.kind)}
              onApply={(draft) =>
                setQueries((current) => ({
                  ...current,
                  [datasource.id]:
                    // A search draft is a Lucene query: the index and fields of the query stay.
                    familyOf(datasource.kind) === "search" && typeof query === "object"
                      ? {
                          ...Object.fromEntries(
                            Object.entries(query ?? {}).filter(([k]) => k !== "dsl"),
                          ),
                          ...(draft as object),
                        }
                      : draft,
                }))
              }
            />
          </AiGate>
          <QueryEditor
            key={`${datasource.id}:${loads}`}
            orgId={orgId}
            datasource={datasource}
            query={query}
            onChange={(next) => {
              setQueries((current) => ({ ...current, [datasource.id]: next }));
              const drawn = patternOf(next)?.parameters;
              if (drawn !== undefined) {
                setDeclared((current) => ({ ...current, [datasource.id]: drawn }));
              }
            }}
            samples={samples[datasource.id] ?? {}}
            onSamples={(next) => setSamples((current) => ({ ...current, [datasource.id]: next }))}
            onSaveTemplate={
              mayCreate
                ? () => {
                    persist.reset();
                    setSaveDialog(saved === null ? "save" : "saveAs");
                  }
                : undefined
            }
            onRun={() => run()}
            onPendingText={(pending) =>
              setPendingText((current) =>
                current[datasource.id] === pending
                  ? current
                  : { ...current, [datasource.id]: pending },
              )
            }
            previewRun={() => {
              // Previews run over the range Explore shows, resolved when asked; Explore has no variables.
              const resolved = resolveRange(range, Date.now());
              const now = Date.now();
              return {
                range: resolved.ok ? resolved.range : { from: now - 3_600_000, to: now },
                variables: {},
              };
            }}
          />
          {takesDocuments ? (
            <ProjectionEditor
              projection={projection}
              fields={[...new Set(resultFields)]}
              onChange={(next) =>
                // The projection joins the one list of steps, before the analysis steps.
                setSteps((all) => asSteps(withProjection(all, REF_ID, next)))
              }
            />
          ) : null}
          <Tip tip={firstResultTip}>
            <KeysInText
              text={t(guide.guide?.tip ?? "help.source.plugin.tip", { keys: KEYS_SLOT })}
              id="explore.helpPanel"
            />
          </Tip>
          <Tip tip={runShortcutTip}>
            <KeysInText text={t("explore.tip.runShortcut", { keys: KEYS_SLOT })} id="explore.run" />
          </Tip>
          <Tip tip={stepsTip}>{t("explore.tip.steps")}</Tip>
          {blank ? (
            <ExploreStart
              state={guide}
              source={datasource}
              kindName={kindName}
              onUse={(value, options) => applyGuideQuery(value, "run", options.steps)}
              onCheatSheet={() => openCheatSheet()}
            />
          ) : null}
          {submitted === null ? (
            blank ? null : (
              <p className="explore__hint">
                <KeysInText text={t("explore.hint", { keys: KEYS_SLOT })} id="explore.run" />
              </p>
            )
          ) : (
            <section
              className="explore__result"
              aria-label={t("explore.result")}
              aria-busy={result.isFetching}
            >
              <div className="explore__result-bar">
                <Tabs
                  idPrefix={tabsId}
                  tabs={tabNames}
                  tab={view}
                  label={(name) =>
                    // With documents, the third view is their table, or the chart picked instead.
                    name === "result" && docsResult
                      ? type === "documents" || type === "schema" || type === "table"
                        ? t("explore.tab.table")
                        : visualizationName(t, type)
                      : t(`explore.tab.${name === "graphSchema" ? "schema" : name}`)
                  }
                  onTab={(name) => {
                    if (name === "inspect" || name === "graphSchema" || name === "plan") {
                      setTab(name);
                      return;
                    }
                    setTab("result");
                    setLogsChoice({ source: submitted.datasourceId, logs: name === "logs" });
                    if (name === "logs") {
                      return;
                    }
                    if (name === "documents" || name === "schema") {
                      setPanelType(name);
                    } else if (type === "documents" || type === "schema") {
                      setPanelType("table");
                    }
                  }}
                />
                {sizeLabel === null ? null : (
                  <span className="explore__size">
                    {timing?.run === submitted
                      ? t("explore.size.timed", { size: sizeLabel, ms: timing.ms })
                      : sizeLabel}
                  </span>
                )}
                <div className="preference">
                  <label htmlFor={`${datasourceId}-panel`}>{t("explore.visualization")}</label>
                  <Select
                    id={`${datasourceId}-panel`}
                    value={type}
                    onChange={(next) => setPanelType(next)}
                  >
                    {choices.map(({ panel: choice }) => (
                      <option key={choice.type} value={choice.type}>
                        {t(choice.name)}
                      </option>
                    ))}
                  </Select>
                </div>
                {summary.button}
                {liveText === null ? null : (
                  <p className="explore__live" role="status">
                    {liveText.label}: {liveText.detail}
                  </p>
                )}
                {blocked ? (
                  <p className="field__error" id={`${tabsId}-blocked`}>
                    {t("documents.projection.blockedExplore")}
                  </p>
                ) : null}
              </div>
              {summary.card}
              {/*
                The tab panels in a box of their own: the bar, the summary, "load more" and the
                hints above and below take their natural height, the box the rest (explore.css).
              */}
              <div className="explore__panels">
                {/* Every tab's panel exists, so every aria-controls points at an element. */}
                {tabNames
                  .filter((name) => name !== "inspect")
                  .map((name) => (
                    <div
                      key={name}
                      className="explore__panel"
                      role="tabpanel"
                      id={`${tabsId}-${name}`}
                      aria-labelledby={`${tabsId}-${name}-tab`}
                      hidden={view !== name}
                    >
                      {view !== name ? null : name === "graphSchema" ? (
                        <LazyPiece
                          source={GRAPH_SCHEMA}
                          props={{
                            orgId,
                            datasource: { id: submitted.datasourceId, kind: submittedKind ?? "" },
                            onUseLabel:
                              submitted.datasourceId === datasource.id
                                ? (label: string) => {
                                    // The label opens in the builder as a new node.
                                    const current = patternOf(query) ?? { nodes: [] };
                                    setQueries((all) => ({
                                      ...all,
                                      [datasource.id]: {
                                        pattern: addNode(current, [label]).pattern,
                                      },
                                    }));
                                    setLoads((n) => n + 1);
                                  }
                                : undefined,
                          }}
                          pending={<p className="loading">{t("common.loading")}</p>}
                        />
                      ) : name === "plan" ? (
                        <LazyPiece
                          source={PLAN}
                          props={{
                            orgId,
                            datasource: { id: submitted.datasourceId, kind: submittedKind ?? "" },
                            query:
                              submitted.datasourceId === datasource.id ? query : submitted.query,
                            variables:
                              submitted.datasourceId === datasource.id
                                ? runVariables(
                                    query,
                                    samples[datasource.id] ?? {},
                                    declared[datasource.id] ?? [],
                                  )
                                : submitted.variables,
                            onInspect: () => setTab("inspect"),
                          }}
                          pending={<p className="loading">{t("common.loading")}</p>}
                        />
                      ) : name === "logs" && logDocuments !== undefined ? (
                        <LogsView
                          key={submitted.datasourceId}
                          kind={submittedKind ?? ""}
                          datasourceId={submitted.datasourceId}
                          documents={logDocuments}
                          range={{ from: submitted.from, to: submitted.to }}
                          volume={logsVolume.answer}
                          query={submitted.datasourceId === datasource.id ? query : submitted.query}
                          timeField={timeFieldOf(submitted.query)}
                          draftPending={pendingText[submitted.datasourceId] === true}
                          onQuery={
                            submitted.datasourceId === datasource.id
                              ? (next) => {
                                  // The filter joins the query in the editor, visibly, and runs.
                                  setFilterError(null);
                                  setQueries((all) => ({ ...all, [datasource.id]: next }));
                                  run(range, next);
                                }
                              : undefined
                          }
                          onOrder={
                            submittedKind === "loki" && submitted.datasourceId === datasource.id
                              ? (order) => {
                                  // More lines than loaded: Loki answers the oldest going forward.
                                  // Built from the query that was run, never from an unrun draft.
                                  const { direction: _old, ...rest } = parseLokiQuery(
                                    submitted.query,
                                  );
                                  const next =
                                    order === "oldest"
                                      ? { ...rest, direction: "forward" as const }
                                      : rest;
                                  setQueries((all) => ({ ...all, [datasource.id]: next }));
                                  setRange(submitted.range);
                                  run(submitted.range, next);
                                }
                              : undefined
                          }
                          sourceOrder={
                            submittedKind === "loki" &&
                            parseLokiQuery(submitted.query).direction === "forward"
                              ? "oldest"
                              : "newest"
                          }
                          onRange={(from, to) => {
                            const next = {
                              from: new Date(from).toISOString(),
                              to: new Date(to).toISOString(),
                            };
                            setRange(next);
                            run(next);
                          }}
                        />
                      ) : tableWaits ? (
                        <div className="explore__project">
                          <p>{t("explore.table.lead")}</p>
                          <Button
                            disabled={topFields.length === 0}
                            onClick={() =>
                              setSteps((all) =>
                                asSteps(
                                  withProjection(all, REF_ID, {
                                    columns: topFields.map((path) => ({ path })),
                                  }),
                                ),
                              )
                            }
                          >
                            {t("explore.table.project")}
                          </Button>
                        </div>
                      ) : (
                        <PanelHostContext
                          value={{
                            orgId,
                            userId: meId,
                            exportsHeld: permissions.has("data:export"),
                            ...(traceHost === undefined ? {} : { traces: traceHost }),
                            ...(EXPLORABLE.has(datasource.kind)
                              ? {
                                  exploration: {
                                    orgId,
                                    analysisId:
                                      saved?.analysis.model.exploration === undefined
                                        ? null
                                        : saved.analysis.id,
                                    title:
                                      saved?.analysis.model.exploration === undefined
                                        ? null
                                        : saved.analysis.title,
                                    stored: saved?.analysis.model.exploration,
                                    mayWrite,
                                    mayShare: permissions.has("dashboards:share"),
                                    fresh: savedHere,
                                    register: registerExploration,
                                    ...(mayCreate || mayWrite
                                      ? {
                                          save: () => saveCurrent(undefined, true),
                                          saveAs: () => {
                                            persist.reset();
                                            startDraft(true);
                                            setSaveDialog("saveAs");
                                          },
                                        }
                                      : {}),
                                  },
                                }
                              : {}),
                            // "Erklären" on the graph canvas runs this run again on the server,
                            // as the signed-in person, with the graph steps (board Graph088).
                            graphAi: {
                              orgId,
                              datasourceId: submitted.datasourceId,
                              datasourceName:
                                list.find((d) => d.id === submitted.datasourceId)?.name ?? "",
                              run: () => ({
                                query: {
                                  refId: REF_ID,
                                  datasourceId: submitted.datasourceId,
                                  query: submitted.query,
                                  steps: graphSteps ?? [],
                                },
                                timeRange: { from: submitted.from, to: submitted.to },
                                intervalMs: intervalFor({ from: submitted.from, to: submitted.to }),
                                maxDataPoints: MAX_DATA_POINTS,
                                variables: submitted.variables,
                              }),
                            },
                            keepViewOptions: (patch) =>
                              setViewLook((current) => ({
                                type,
                                analysis: saved?.analysis.id ?? null,
                                options: {
                                  ...(current !== null &&
                                  current.type === type &&
                                  current.analysis === (saved?.analysis.id ?? null)
                                    ? current.options
                                    : {}),
                                  ...patch,
                                },
                              })),
                          }}
                        >
                          <PanelBody
                            panel={viewPanel}
                            title={t("explore.result")}
                            range={
                              moving && live.at !== undefined && live.at > submitted.to
                                ? { from: live.at - length, to: live.at }
                                : { from: submitted.from, to: submitted.to }
                            }
                            pending={result.isPending}
                            reading={
                              submittedKind !== undefined && GRAPH_STREAM_KINDS.has(submittedKind)
                                ? exploreReadingKey(orgId)
                                : undefined
                            }
                            error={result.error}
                            onRetry={() => void result.refetch()}
                            fetching={result.isFetching}
                            outcomes={outcomes}
                            revision={`${submitted.run}:${current.pages.length}:${result.dataUpdatedAt}`}
                            onFilter={
                              isMongoQuery(submitted.query) &&
                              submitted.datasourceId === datasource.id
                                ? (_refId, path, value) => {
                                    // The filter joins the query in the editor (the one that gave this
                                    // result, or the draft typed since) as a visible $match stage, and runs.
                                    // Text that does not parse, in the query or still in a field, is never
                                    // replaced: the filter waits for it.
                                    if (pendingText[datasource.id] === true) {
                                      setFilterError(t("documents.filter.refused.draft"));
                                      return;
                                    }
                                    const added = addMatch(parseMongoQuery(query), path, value);
                                    if ("refused" in added) {
                                      setFilterError(
                                        t(`documents.filter.refused.${added.refused}`),
                                      );
                                      return;
                                    }
                                    setFilterError(null);
                                    setQueries((current) => ({
                                      ...current,
                                      [datasource.id]: added.query,
                                    }));
                                    run(range, added.query);
                                  }
                                : undefined
                            }
                            distribution={{
                              // Over the whole result of the run shown, in the database; each run
                              // asks again, loading more pages does not.
                              identity: JSON.stringify([
                                submitted.datasourceId,
                                submitted.query,
                                submitted.range,
                              ]),
                              manual: submitted.run,
                              run: (_refId, ask, signal) => {
                                const timeRange = { from: submitted.from, to: submitted.to };
                                return fetchDistribution(
                                  orgId,
                                  {
                                    datasourceId: submitted.datasourceId,
                                    query: submitted.query,
                                    timeRange,
                                    intervalMs: intervalFor(timeRange),
                                    variables: submitted.variables,
                                    ...ask,
                                  },
                                  signal,
                                );
                              },
                            }}
                            stepsRun={viewPanel === panel ? stepsRun : undefined}
                            kindOf={(id) => list.find((source) => source.id === id)?.kind}
                          />
                        </PanelHostContext>
                      )}
                    </div>
                  ))}
                <div
                  className="explore__panel"
                  role="tabpanel"
                  id={`${tabsId}-inspect`}
                  aria-labelledby={`${tabsId}-inspect-tab`}
                  hidden={view !== "inspect"}
                >
                  {view === "inspect" ? (
                    <Inspect
                      outcomes={
                        logsVolume.outcome === undefined
                          ? outcomes
                          : [...outcomes, logsVolume.outcome]
                      }
                    />
                  ) : null}
                </div>
              </div>
              {nextCursor === undefined ? null : (
                <div className="explore__more">
                  <Button disabled={current.loading} onClick={() => void loadMore(nextCursor)}>
                    {current.loading ? t("common.loading") : t("documents.more.load")}
                  </Button>
                </div>
              )}
              {current.error === null ? null : <FormAlert>{current.error}</FormAlert>}
              {hint === null ? null : (
                <ErrorHelp
                  hint={hint}
                  onCheatSheet={(topic) => openCheatSheet(topic)}
                  // A graph source has no flat schema list: its schema is the Schema tab.
                  onSchema={() =>
                    graphTabs ? setTab("graphSchema") : schemaSearch.current?.focus()
                  }
                />
              )}
            </section>
          )}
        </div>
        {/* The steps and what to do with the result, beside it as on the blueprint. */}
        <div className="explore__rail">
          {helpOpen ? (
            <ExploreCheatSheet
              state={guide}
              focus={helpFocus}
              onInsert={(value) => applyGuideQuery(value, "insert")}
              onClose={() => setHelpOpen(false)}
            />
          ) : null}
          {historyOpen ? (
            <HistoryPanel
              orgId={orgId}
              sources={list}
              onClose={() => setHistoryOpen(false)}
              onLoad={(entry) => {
                loadEntry(entry);
              }}
              onRun={(entry) => {
                const target = loadEntry(entry);
                run(range, entry.query, target, true);
              }}
            />
          ) : null}
          {/* A graph source shows its schema per label in the Schema tab and the builder instead
              of the flat list (board Graph083, notes). */}
          {familyOf(datasource.kind) === "cypher" || familyOf(datasource.kind) === "gsql" ? null : (
            <SchemaList
              state={guide}
              onUse={(value) => applyGuideQuery(value, "run")}
              searchRef={schemaSearch}
            />
          )}
          <aside className="explore__aside" aria-label={t("explore.aside")} ref={asideRef}>
            <StepsEditor
              compact
              steps={steps}
              onChange={setSteps}
              refIds={[REF_ID]}
              inputs={namedInputs(outcomes)}
              run={stepsRun}
              kindOf={() =>
                submitted === null
                  ? undefined
                  : list.find((source) => source.id === submitted.datasourceId)?.kind
              }
            />
            <StepsQuery
              kind={datasource.kind}
              steps={steps}
              query={submitted?.query ?? query}
              onTakeOver={(value, stepId) => {
                const kept = steps;
                setSteps((all) => all.filter((step) => step.id !== stepId));
                applyGuideQuery(value, "run", false, () => setSteps(kept));
              }}
            />
            <div className="explore__aside-actions">
              {permissions.has("data:export") ? (
                <Button
                  onClick={() => setExporting(true)}
                  disabled={result.data === undefined || blocked}
                  aria-describedby={blocked ? `${tabsId}-blocked` : undefined}
                >
                  {t("analysis.export.button")}
                </Button>
              ) : null}
              {permissions.has("dashboards:write") ? (
                <Button
                  onClick={() => setAdding(true)}
                  disabled={result.data === undefined || blocked}
                  aria-describedby={blocked ? `${tabsId}-blocked` : undefined}
                >
                  {t("explore.addToDashboard")}
                </Button>
              ) : null}
            </div>
          </aside>
        </div>
      </div>
      {exporting && submitted !== null ? (
        <ExportDialog
          results={exportResults(stepsRun)}
          run={(choice, signal) => {
            const timeRange = { from: submitted.from, to: submitted.to };
            return exportQuery(
              orgId,
              {
                queries: [
                  { refId: REF_ID, datasourceId: submitted.datasourceId, query: submitted.query },
                ],
                timeRange,
                maxDataPoints: MAX_DATA_POINTS,
                intervalMs: intervalFor(timeRange),
                variables: submitted.variables,
                // As stored: without the columns that still wait for a path.
                steps: storableTransformations(steps),
                format: choice.format,
                language: choice.language,
                ...(choice.frame === undefined ? {} : { frame: choice.frame }),
                title: datasource.name,
              },
              signal,
            );
          }}
          onClose={() => setExporting(false)}
        />
      ) : null}
      {adding && submitted !== null ? (
        <AddToDashboardDialog
          orgId={orgId}
          panel={
            // A saved analysis without changes goes in linked, so the panel follows its saves.
            saved !== null && !dirty
              ? {
                  ...panel,
                  title: saved.analysis.title,
                  transformations: [],
                  targets: [],
                  analysisId: saved.analysis.id,
                }
              : {
                  ...panel,
                  title: saved?.analysis.title ?? datasource.name,
                  transformations: storableTransformations(steps),
                }
          }
          range={submitted.range}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {opening ? (
        <OpenDialog
          orgId={orgId}
          onOpen={(analysis) => {
            setOpening(false);
            if (analysis.id === saved?.analysis.id) {
              return;
            }
            // Unsaved changes are not dropped by opening another analysis without asking.
            if (dirty) {
              setSwitchTo(analysis);
              return;
            }
            void navigate({ to: "/explore", search: { analysis: analysis.id } });
          }}
          onClose={() => setOpening(false)}
        />
      ) : null}
      {saveDialog === null ? null : (
        <SaveAnalysisDialog
          mode={saveDialog}
          initial={{
            title:
              saved === null
                ? ""
                : saveDialog === "saveAs"
                  ? t("analyses.list.copyOf", { title: saved.analysis.title })
                  : saved.analysis.title,
            description: saved?.analysis.model.description ?? "",
            folderId: saved === null ? firstPlace : saved.analysis.folderId,
            keepRange: saved !== null && saved.analysis.model.timeRange !== null,
          }}
          folders={allFolders}
          canTop={permissions.has("analyses:write")}
          summary={{
            sourceName: datasource.name,
            sourceKind: datasource.kind,
            queries: saved?.analysis.model.targets.length ?? 1,
            steps: asSteps(storableTransformations(steps)).length,
            visualization: visualizationName(t, type),
          }}
          rangeLabel={rangeLabel(t, dateLocale, range, timeZone)}
          busy={persist.isPending}
          error={persist.isError ? errorMessage(t, persist.error) : undefined}
          query={savingHandoff && saveDialog === "save" ? query : undefined}
          template={
            saveDialog === "save" || saveDialog === "saveAs"
              ? templateOf(query, datasource)
              : undefined
          }
          exploration={
            (saveDialog === "save" || saveDialog === "saveAs") && explorationDraft !== null
              ? explorationSaving(explorationDraft)
              : undefined
          }
          onSubmit={(values) => submitDialog(saveDialog, values)}
          onClose={() => setSaveDialog(null)}
        />
      )}
      {conflict === null || saved === null || mine === null ? null : (
        <ConflictDialog
          base={saved.analysis.model}
          mine={mine}
          newer={conflict.newer}
          openedAt={saved.openedAt}
          compareOnly={conflict.compareOnly}
          busy={persist.isPending}
          onOverwrite={() => {
            const version = conflict.newer.analysis.version;
            if (conflict.retry === undefined) {
              saveCurrent(version);
            } else {
              conflict.retry(version);
            }
          }}
          onLoad={() => {
            const target = conflict.newer.analysis;
            setConflict(null);
            if (dirty) {
              setConfirmLoad(target);
            } else {
              load(target);
            }
          }}
          onSaveCopy={() => {
            setConflict(null);
            persist.reset();
            setSaveDialog("saveAs");
          }}
          onClose={() => setConflict(null)}
        />
      )}
      {switchTo === null ? null : (
        <ConfirmDialog
          title={t("analyses.leave.title")}
          confirmLabel={t("analyses.leave.discard")}
          cancelLabel={t("analyses.leave.stay")}
          onCancel={() => setSwitchTo(null)}
          onConfirm={() => {
            const target = switchTo;
            setSwitchTo(null);
            void navigate({ to: "/explore", search: { analysis: target.id } });
          }}
        >
          {t("analyses.leave.text", { title: saved?.analysis.title ?? "" })}
        </ConfirmDialog>
      )}
      {confirmLoad === null ? null : (
        <ConfirmDialog
          title={
            confirmLoad.version === saved?.analysis.version
              ? t("analyses.discard.title")
              : t("analyses.discard.loadTitle", { version: confirmLoad.version })
          }
          confirmLabel={
            confirmLoad.version === saved?.analysis.version
              ? t("analyses.discard.confirm")
              : t("analyses.discard.loadConfirm", { version: confirmLoad.version })
          }
          onCancel={() => setConfirmLoad(null)}
          onConfirm={() => {
            const target = confirmLoad;
            setConfirmLoad(null);
            load(target);
          }}
        >
          {t("analyses.discard.text")}
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Asks before leaving Explore (a link, the browser's back button) with unsaved changes. */
function LeaveGuard({ dirty, title }: { dirty: boolean; title: string }) {
  const { t } = useI18n();
  const leave = useLeaveGuard(dirty, t("analyses.leave.text", { title }), {
    title: t("analyses.leave.title"),
    confirm: t("analyses.leave.discard"),
    cancel: t("analyses.leave.stay"),
  });
  return leave.dialog;
}

type ResultTab = "logs" | "documents" | "schema" | "result" | "graphSchema" | "plan" | "inspect";

/** The time field an Elasticsearch or OpenSearch query names, for the logs view. */
function timeFieldOf(query: unknown): string | undefined {
  return typeof query === "object" &&
    query !== null &&
    typeof (query as { timeField?: unknown }).timeField === "string"
    ? (query as { timeField: string }).timeField
    : undefined;
}

/** How big the query's answer is, in words: documents, rows, or nodes and edges. */
/** `more`: further pages exist, so the documents counted are those loaded so far. */
function resultSize(
  t: ReturnType<typeof useI18n>["t"],
  language: string,
  outcomes: readonly TargetOutcome[],
  more: boolean,
) {
  const n = (value: number) => value.toLocaleString(language);
  let documents = 0;
  let rows = 0;
  let nodes = 0;
  let edges = 0;
  let spans = 0;
  const shapes = new Set<string>();
  for (const outcome of outcomes) {
    if (!("result" in outcome)) continue;
    const result = outcome.result;
    shapes.add(result.shape);
    if (result.shape === "documents") documents += result.documents.documents.length;
    else if (result.shape === "frame") rows += result.frame.fields[0]?.values.length ?? 0;
    else if (result.shape === "graph") {
      nodes += result.graph.nodes.length;
      edges += result.graph.edges.length;
    } else if (result.shape === "trace") spans += result.trace.spans.length;
  }
  if (shapes.size !== 1) return null;
  if (shapes.has("documents")) {
    if (more) {
      return t("explore.size.documentsLoaded", { count: n(documents) });
    }
    return t(documents === 1 ? "explore.size.documentsOne" : "explore.size.documentsMany", {
      count: n(documents),
    });
  }
  if (shapes.has("graph")) return t("explore.size.graph", { nodes: n(nodes), edges: n(edges) });
  if (shapes.has("trace")) {
    return t(spans === 1 ? "explore.size.spansOne" : "explore.size.spansMany", { count: n(spans) });
  }
  return t(rows === 1 ? "explore.size.rowsOne" : "explore.size.rowsMany", { count: n(rows) });
}

/** The result's tabs; Left and Right switch, as in the WAI-ARIA tabs pattern. */
function Tabs({
  idPrefix,
  tabs,
  tab,
  label,
  onTab,
}: {
  idPrefix: string;
  tabs: readonly ResultTab[];
  tab: ResultTab;
  label: (tab: ResultTab) => string;
  onTab: (tab: ResultTab) => void;
}) {
  const { t } = useI18n();
  const listRef = useRef<HTMLDivElement>(null);
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const next = tabForKey(tabs, tab, event.key);
    if (next === undefined) {
      return;
    }
    event.preventDefault();
    onTab(next);
    document.getElementById(`${idPrefix}-${next}-tab`)?.focus();
  }
  return (
    <div
      className="tabs"
      role="tablist"
      aria-label={t("explore.result")}
      ref={listRef}
      onKeyDown={onKeyDown}
    >
      {tabs.map((name) => (
        <button
          key={name}
          type="button"
          role="tab"
          id={`${idPrefix}-${name}-tab`}
          className="tabs__tab"
          aria-selected={tab === name}
          aria-controls={`${idPrefix}-${name}`}
          tabIndex={tab === name ? 0 : -1}
          onClick={() => onTab(name)}
        >
          {label(name)}
        </button>
      ))}
    </div>
  );
}
