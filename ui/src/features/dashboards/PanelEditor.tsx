import { useQuery } from "@tanstack/react-query";
import {
  type ComponentProps,
  type FocusEvent,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { ResultUse } from "../../analysis/AlgoOutcome";
import { namedInputs, runPanelSteps, useAnalysisCalendar } from "../../analysis/panel";
import { StepsEditor } from "../../analysis/StepsEditor";
import { asSteps, type StepKind, stepFrames, withUnknown } from "../../analysis/steps";
import { ApiError, isRecord } from "../../api/client";
import type { FieldType, Shape, TimeRange } from "../../api/generated/shapes";
import { Breadcrumbs, type Crumb } from "../../components/Breadcrumbs";
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { LazyPiece, type PieceSource, pieceSource } from "../../components/LazyPiece";
import { Notice } from "../../components/Notice";
import { Splitter } from "../../components/Splitter";
import { Switch } from "../../components/Switch";
import { ToolbarMenu } from "../../components/ToolbarMenu";
import { useEllipsisTitle } from "../../components/useEllipsisTitle";
import { ProjectionEditor } from "../../documents/ProjectionEditor";
import {
  type FrameProjection,
  hasProjectionProblems,
  projectionApplies,
  projectionFor,
  projectionPaths,
  storableTransformations,
  withProjection,
} from "../../documents/projection";
import { schemaOf } from "../../documents/schema";
import { loadArea, useI18n } from "../../i18n/i18n";
import { openLayerCount } from "../../lib/layers";
import { tabForKey } from "../../lib/tabKeys";
import { useOrgPermissions } from "../../org/useOrg";
import { FieldConfigEditor } from "../../panels/fieldConfig/FieldConfigEditor";
import {
  displayNameOf,
  fieldOptionsFor,
  parseFieldConfig,
} from "../../panels/fieldConfig/fieldConfig";
import { upgradePanel } from "../../panels/fieldConfig/upgrade";
import { isNumeric, seriesName } from "../../panels/frame";
import { withResultRule } from "../../panels/graph/style/fromResult";
import { parseGraphStyle, ruleCount } from "../../panels/graph/style/schema";
import { PanelHostContext, usePanelHost } from "../../panels/host";
import type { InterplayEditor } from "../../panels/interplay/InterplayEditor";
import { dashboardKeys } from "../../panels/interplay/model";
import {
  DefaultsCollector,
  isFiltering,
  matchesQuery,
  NO_FILTER,
  OptionField,
  type OptionFilter,
  OptionFilterContext,
  useOptionScope,
} from "../../panels/optionFilter";
import { PanelPicker } from "../../panels/picker/PanelPicker";
import { getPanel, panelName, useExternalPanels } from "../../panels/registry";
import { type StyleSources, StyleSourcesContext } from "../../panels/styleSources";
import { useStyleVars } from "../../panels/styleVars";
import type { PanelField, TableColumn } from "../../panels/types";
import { useElementSize } from "../../panels/useElementSize";
import { KEYS_SLOT, KeysInText } from "../../shortcuts/Keys";
import { matchesShortcut, shortcutAria, shortcutText } from "../../shortcuts/registry";
import { errorText } from "../admin/errors";
import { AnalysisPicker, type ApplyMode } from "../analyses/AnalysisPicker";
import { type Analysis, templateParameters } from "../analyses/api";
import type { LinkedQueries } from "../analyses/LinkedQueries";
import { PanelCopyPicker, type PanelStart, PanelStartChoice } from "../analyses/PanelSources";
import { datasourcesQuery, kindsQuery, preferredSource, sourceAccess } from "../datasources/api";
import type { PreviewRun } from "../datasources/editors/MongoQueryEditor";
import { QueryEditor } from "../datasources/editors/QueryEditor";
import { heldOf } from "../datasources/heldResults";
import { addMatch, isMongoQuery, parseMongoQuery } from "../datasources/mongoQuery";
import { emptyQuery, familyOf, queryText } from "../datasources/queryKinds";
import type { LinkedAnalysis } from "./api";
import { type EditorLayout, readEditorLayout, writeEditorLayout } from "./editorLayout";
import {
  MAX_DESCRIPTION_CHARS,
  nextRefId,
  type PanelModel,
  type RowModel,
  type Target,
  type VariableModel,
  type VariableValues,
  variableTexts,
} from "./model";
import { PanelBody } from "./PanelCard";
import { PanelExtras, type PanelExtrasPart, panelExtrasProblem } from "./PanelExtras";
import { mayRunDraft, previewRoute, storedSide } from "./previewRoute";
import { QueryOptions } from "./QueryOptions";
import { queryStats } from "./queryStats";
import { documentsOf, type TargetOutcome } from "./results";
import { usePanelPages } from "./usePanelPages";
import {
  firstLoad,
  type PanelQueryInput,
  panelDistribution,
  usePanelResults,
} from "./usePanelResults";
import "./panelEditor.css";
import { isInsideSelectPopup, Select } from "../../components/Select";

/** What the dashboard reads from the open editor when it is left another way than Discard. */
export interface EditorSnapshot {
  id: string;
  /** The panel as edited: look, queries and steps together. */
  panel: () => PanelModel;
  /** Whether anything differs from the panel the editor opened with. */
  changed: () => boolean;
}

/**
 * The editor opened from the dashboard's normal view (board ContextMenus086, frames 10 and 11):
 * its bar leads back to the dashboard and Save stores the panel at once as a new version; there
 * is no Apply and no draft. Continue in edit mode (in More) puts the change into a draft instead.
 */
export interface ViewEditing {
  /** The dashboard's name, for the way back ("← Lieferkette"). */
  dashboardTitle: string;
  /** "Speichern", or "Bibliothekspanel speichern" for a library panel. */
  saveLabel: string;
  saving: boolean;
  /** Why the last save failed, at the top of the editor; nothing typed is lost. */
  error?: string | null | undefined;
  onSave: (panel: PanelModel) => void;
  onContinueInEdit: (panel: PanelModel) => void;
  /** Copies the panel as edited (JSON), offered with a save that cannot go through. */
  onCopy?: ((panel: PanelModel) => void) | undefined;
}

interface PanelEditorProps {
  orgId: string;
  dashboardId: string;
  /** Splits are remembered per account. */
  userId: string;
  /** A panel being added: the visualization picker opens first and a first query is ready. */
  isNew?: boolean;
  /** The panel to start from: the dashboard's, or the one kept from a reload. */
  panel: PanelModel;
  /** The dashboard's panel, when `panel` was kept from a reload; changes count against it. */
  original?: PanelModel | undefined;
  /** Bumped by the dashboard's Refresh: the preview runs again. */
  refresh?: number;
  /** The dashboard's time range and refresh controls, shown in the editor's bar. */
  toolbar?: ReactNode;
  /**
   * The dashboard's variable bar, above the preview: a value chosen here is the dashboard's
   * value too, and the preview runs with it.
   */
  variablesBar?: ReactNode;
  range: TimeRange;
  variables: VariableValues;
  /** The panel as saved, absent for a new one; unchanged targets preview through its route. */
  stored?: PanelModel | undefined;
  /** The saved dashboard's variables, for the panel route. */
  savedVariables?: readonly VariableModel[];
  /** The trail up to the dashboard; the editor adds itself as the last crumb. */
  crumbs: readonly Crumb[];
  /** Called with the editor's state as it changes, so leaving by any route keeps the change. */
  onSnapshot: (snapshot: EditorSnapshot) => void;
  /** Back to the dashboard with the change in the draft (Back, Apply and Esc). */
  onApply: () => void;
  /** Back to the dashboard with the panel as it was. */
  onDiscard: () => void;
  /** Puts the change into the draft and asks for the save message. */
  onSave: (panel: PanelModel) => void;
  /** Opened from the normal view: Save stores the panel at once (`ViewEditing`). */
  fromView?: ViewEditing | undefined;
  /** The dashboard's rows and variables, for the panel's place and repeat. */
  rows?: readonly RowModel[];
  dashboardVariables?: readonly VariableModel[];
  /** The library panel this one shows, by name. */
  libraryName?: string | undefined;
  /** Turns the edited panel into a library panel. */
  onMakeLibrary?: ((panel: PanelModel) => void) | undefined;
  /** The saved analyses the dashboard links, by id. */
  analyses?: Record<string, LinkedAnalysis> | undefined;
  /** The dashboard's other panels, for "From another panel". */
  otherPanels?: readonly PanelModel[] | undefined;
  /** The dashboard's owner team, offered as a scope in the analysis picker. */
  dashboardTeam?: { id: string; name: string } | null | undefined;
  /** A saved analysis was linked here; the dashboard draws the panel from it until saved. */
  onLinkAnalysis?: ((linked: LinkedAnalysis) => void) | undefined;
}

/** The panel without the link to a saved analysis (and a template's inputs with it). */
const PHONE = "(max-width: 48rem)";

/** True on a phone-width window: the editor from the view keeps only Save beside More there. */
function usePhone(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia?.(PHONE);
      query?.addEventListener("change", notify);
      return () => query?.removeEventListener("change", notify);
    },
    () => window.matchMedia?.(PHONE).matches ?? false,
  );
}

function unlinked(panel: PanelModel): PanelModel {
  const {
    analysisId: _analysisId,
    templateInputs: _inputs,
    templateParameters: _parameters,
    ...rest
  } = panel;
  return rest;
}

// The queries tab of a panel linked to a saved analysis, and a search template's inputs.
const LINKED_QUERIES = pieceSource<ComponentProps<typeof LinkedQueries>>(() =>
  import("../analyses/LinkedQueries").then((module) => ({ default: module.LinkedQueries })),
);

/**
 * The queries tab of a linked panel as it loads: a calm line meanwhile, and in its place, when its
 * code did not arrive, the connection error with a way to try again.
 */
export function LinkedQueriesPiece({
  source = LINKED_QUERIES,
  ...props
}: ComponentProps<typeof LinkedQueries> & {
  source?: PieceSource<ComponentProps<typeof LinkedQueries>>;
}) {
  const { t } = useI18n();
  return (
    <LazyPiece
      source={source}
      props={props}
      pending={
        <p className="loading" role="status">
          {t("common.loading")}
        </p>
      }
      failed={(retry) => (
        <div className="notice notice--danger" role="alert">
          <p>{errorText(t, new ApiError("network", 0, "chunk failed to load"))}</p>
          <button type="button" className="button button--secondary button--small" onClick={retry}>
            {t("common.retry")}
          </button>
        </div>
      )}
    />
  );
}

// The editor of the interplay group, loaded apart from the dashboard page with its texts (area
// interplay): only the panel editor shows it. Once loaded it is drawn directly, so a group
// opened later never waits.
type InterplayEditorProps = ComponentProps<typeof InterplayEditor>;
let loadedInterplayEditor: typeof InterplayEditor | undefined;
const INTERPLAY_EDITOR = pieceSource<InterplayEditorProps>(() =>
  loadArea("interplay").then(() =>
    import("../../panels/interplay/InterplayEditor").then((module) => {
      loadedInterplayEditor = module.InterplayEditor;
      return { default: module.InterplayEditor };
    }),
  ),
);

/**
 * The interplay editor, drawn directly when its code is here (the panel editor fetches it as it
 * opens, together with the panel's own plugin) and through a lazy piece otherwise. The choice is
 * made once per mount, so the editor's own state survives the code arriving.
 */
function InterplayEditorPiece(props: InterplayEditorProps) {
  const { t } = useI18n();
  const [Loaded] = useState(() => loadedInterplayEditor);
  return Loaded === undefined ? (
    <LazyPiece
      source={INTERPLAY_EDITOR}
      props={props}
      failed={(retry) => (
        <div className="notice notice--danger" role="alert">
          <p>{errorText(t, new ApiError("network", 0, "chunk failed to load"))}</p>
          <button type="button" className="button button--secondary button--small" onClick={retry}>
            {t("common.retry")}
          </button>
        </div>
      )}
    />
  ) : (
    <Loaded {...props} />
  );
}

type LowerTab = "queries" | "steps";
const LOWER_TABS: readonly LowerTab[] = ["queries", "steps"];

/** The panels whose drawing takes graph style rules: a step's result may become one of them. */
const STYLED_GRAPH_PANELS: ReadonlySet<string> = new Set(["network", "hierarchy"]);

/** The default of `savedVariables`: one array, so the memos that read it stay put. */
const NO_VARIABLES: readonly VariableModel[] = [];

/**
 * Edits one panel on a page of its own: the preview on top, its queries and steps in tabs below,
 * the options on the right. State is split so typing stays cheap (docs/design/feel.md section
 * 10): the look (title, type, options and the rest), the queries and the steps are kept apart;
 * the preview draws a memoized panel made of the look and the queries last run; each query
 * editor gets callbacks that never change, so a key press renders that editor only. Queries run
 * on Ctrl+Enter, the run button, or when focus leaves a changed query.
 */
export function PanelEditor({
  orgId,
  dashboardId,
  userId,
  isNew = false,
  panel: initial,
  original,
  refresh = 0,
  toolbar,
  variablesBar,
  range,
  variables,
  stored,
  savedVariables = NO_VARIABLES,
  crumbs,
  onSnapshot,
  onApply,
  onDiscard,
  onSave,
  fromView,
  rows = [],
  dashboardVariables = [],
  libraryName,
  onMakeLibrary,
  analyses,
  otherPanels = [],
  dashboardTeam,
  onLinkAnalysis,
}: PanelEditorProps) {
  const { t } = useI18n();
  const titleId = useId();
  const permissions = useOrgPermissions();
  // Panels saved before the field options existed move their old options to the new place.
  const [opened] = useState(() => upgradePanel(initial));
  // What "changed" is measured against: the dashboard's panel, also after a reload.
  const [baseline] = useState(() => (original === undefined ? opened : upgradePanel(original)));
  // The preview as a plain table of what the queries return.
  const [tableView, setTableView] = useState(false);
  // The look: everything but the queries and steps, whose copies in it are not read.
  const [look, setLook] = useState(opened);
  const [targets, setTargets] = useState(opened.targets);
  const [steps, setSteps] = useState(opened.transformations);
  // Options per panel type seen in this editor, so arrowing through the picker and back to a
  // type keeps what was set for it.
  const optionsByType = useRef<Record<string, unknown>>({});
  // The preview runs what was last run, not every keystroke.
  const [preview, setPreview] = useState({ targets: opened.targets, run: 0 });
  // How a new panel begins; gone once a saved analysis or another panel was taken over.
  const [start, setStart] = useState<PanelStart | null>(() =>
    isNew && opened.targets.length === 0 && opened.analysisId === undefined ? "new" : null,
  );
  // The analysis linked in this editor, until the dashboard lists it after the save.
  const [picked, setPicked] = useState<{ id: string; title: string; version: number } | null>(null);
  // Bumped when queries are replaced at once, so their editors start over with the new text.
  const [loads, setLoads] = useState(0);
  const [tab, setTab] = useState<LowerTab>("queries");
  const [problem, setProblem] = useState(false);
  // The page's heading takes focus when the editor opens, so a screen reader starts there.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  // The interplay group's code comes along while the panel's plugin loads; a failure here is
  // left to the group, which says so with a way to try again.
  useEffect(() => {
    if (loadedInterplayEditor === undefined) {
      INTERPLAY_EDITOR.load().catch(() => undefined);
    }
  }, []);
  // A click-to-filter the editor could not add, until the next run or source change.
  const [filterError, setFilterError] = useState<string | null>(null);
  // Per query: whether its editor holds text that does not parse yet.
  const pendingText = useRef<Record<string, boolean>>({});
  const targetsRef = useRef(targets);
  const previewRef = useRef(preview.targets);
  // The range and values a pipeline stage previews with, read when a preview runs.
  const runInput = useRef<PreviewRun>({ range, variables });
  useEffect(() => {
    runInput.current = { range, variables };
  });

  // As the dashboard stores it: projection steps that would change nothing are left out.
  const compose = useCallback(
    (): PanelModel => ({ ...look, targets, transformations: storableTransformations(steps) }),
    [look, targets, steps],
  );
  const latest = useRef(compose);
  const isChanged = useCallback(
    () =>
      JSON.stringify(compose()) !==
      JSON.stringify({
        ...baseline,
        transformations: storableTransformations(baseline.transformations),
      }),
    [compose, baseline],
  );
  useEffect(() => {
    targetsRef.current = targets;
    previewRef.current = preview.targets;
    latest.current = compose;
    onSnapshot({ id: opened.id, panel: compose, changed: isChanged });
  }, [onSnapshot, opened, isChanged, compose, targets, preview.targets]);

  const datasources = useQuery(datasourcesQuery(orgId));
  const kinds = useQuery(kindsQuery(orgId));
  // Free queries need query rights on the source (the role or a grant); without them a panel
  // can still be renamed, rearranged and restyled, and its saved queries preview as viewers see
  // them, through the panel route.
  const queryable = useMemo(
    () =>
      (datasources.data ?? []).filter((source) => sourceAccess(source.access, permissions).query),
    [datasources.data, permissions],
  );
  const mayQuery = permissions.has("datasources:query") || queryable.length > 0;
  // The steps run a moment behind typing; the preview and the steps editor share one run.
  const deferredSteps = useDeferredValue(steps);
  // The stored panel's route runs its stored queries and the stored steps that run with them
  // (graph, trace and algorithm steps); another query or another such step runs as a draft,
  // which needs query rights on every source (previewRoute.ts).
  const storedPanel = useMemo(() => storedSide(stored), [stored]);
  const mayDraft = useMemo(
    () =>
      mayRunDraft(preview.targets, datasources.data, permissions, {
        values: variables,
        saved: savedVariables,
      }),
    [preview.targets, datasources.data, permissions, variables, savedVariables],
  );
  const route = useMemo(
    () =>
      previewRoute(
        storedPanel,
        { targets: preview.targets, steps: deferredSteps, inputs: look.templateInputs },
        mayDraft,
      ),
    [storedPanel, preview.targets, deferredSteps, look.templateInputs, mayDraft],
  );
  const unchanged = route.source === "stored";
  const stepsAfterSave = route.afterSave && route.stepsAfterSave !== false;
  // Only what the drawing reads: typing a title or a link leaves the preview alone.
  const { id, type, options, fieldConfig, grid, maxDataPoints, minInterval } = look;
  // A linked search template's inputs go with the preview: a draft binds them as the server binds
  // them for the stored panel (usePanelResults).
  const { templateInputs, templateParameters: parameters } = look;
  const previewPanel = useMemo(
    (): PanelModel => ({
      id,
      type: tableView ? "table" : type,
      title: "",
      grid,
      targets: preview.targets,
      transformations: deferredSteps,
      options: tableView ? {} : options,
      fieldConfig: tableView ? {} : fieldConfig,
      // The query options shape the preview's runs as they shape the dashboard's.
      ...(maxDataPoints === undefined ? {} : { maxDataPoints }),
      ...(minInterval === undefined ? {} : { minInterval }),
      ...(parameters === undefined ? {} : { templateParameters: parameters }),
      ...(templateInputs === undefined ? {} : { templateInputs }),
    }),
    [
      parameters,
      templateInputs,
      id,
      type,
      tableView,
      grid,
      preview.targets,
      deferredSteps,
      options,
      fieldConfig,
      maxDataPoints,
      minInterval,
    ],
  );
  const previewQuery: PanelQueryInput = {
    orgId,
    dashboardId,
    panel: previewPanel,
    range,
    variables,
    saved: savedVariables,
    source: unchanged ? "stored" : "draft",
    run: preview.run + refresh,
  };
  const results = usePanelResults(previewQuery);
  // Pages loaded after the answer, as on the dashboard: the stored panel continues through the
  // panel route, a draft through the free route.
  const paged = usePanelPages(previewQuery, results);
  const outcomes = paged.outcomes;
  const calendar = useAnalysisCalendar();
  const stepsRun = useMemo(
    () => runPanelSteps(deferredSteps, outcomes, calendar, undefined, route.stale),
    [deferredSteps, outcomes, calendar, route.stale],
  );
  const inputs = useMemo(() => namedInputs(outcomes), [outcomes]);
  // Node labels of the graph results with their counts, for the graph panels' colors per label.
  const graphLabels = useMemo(() => {
    const counts = new Map<string, number>();
    const keys = new Map<string, Set<string>>();
    for (const o of outcomes) {
      if (!("result" in o) || o.result.shape !== "graph") continue;
      const graph = o.result.graph;
      // A held result has no nodes here: its groups by label count them (board Graph087).
      const held = heldOf(graph)?.summary;
      for (const group of held?.groups ?? []) {
        if (group.depth !== 0 || group.kind !== "label") continue;
        counts.set(group.caption, (counts.get(group.caption) ?? 0) + group.nodes);
      }
      for (const node of held === undefined ? graph.nodes : []) {
        const label = node.labels[0] ?? "";
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
      // The property keys per label, for the levels of large results.
      for (const [label, list] of Object.entries(graph.schema?.propertyKeys ?? {})) {
        const set = keys.get(label) ?? new Set<string>();
        for (const key of list) set.add(key);
        keys.set(label, set);
      }
    }
    return [...counts].map(([label, count]) => ({
      label,
      count,
      keys: [...(keys.get(label) ?? [])].sort(),
    }));
  }, [outcomes]);
  // The keys the other panels pass on or take, for the interplay group (Graph084, frame 20).
  const interplayKeys = useMemo(() => dashboardKeys(otherPanels), [otherPanels]);
  // The preview's graphs and the other panels' style rules, for the editor of style rules.
  const styleSources = useMemo<StyleSources>(
    () => ({
      graphs: outcomes.flatMap((o) =>
        "result" in o && o.result.shape === "graph" ? [o.result.graph] : [],
      ),
      panels: otherPanels.flatMap((panel) => {
        const options = isRecord(panel.options) ? panel.options : {};
        const style = parseGraphStyle(options.style);
        return ruleCount(style) === 0 ? [] : [{ id: panel.id, title: panel.title, style }];
      }),
    }),
    [outcomes, otherPanels],
  );
  // The fields the panel reads now, each name once, for the field choices of panel options.
  const fieldChoices = useMemo(() => {
    const seen = new Map<string, FieldType>();
    for (const { frame } of stepsRun.frames) {
      for (const field of frame.fields) {
        if (!seen.has(field.name)) seen.set(field.name, field.type);
      }
    }
    return [...seen].map(([name, type]) => ({ name, type }));
  }, [stepsRun]);
  // The columns of the tables the panel shows now (after its steps), each name once, for options
  // set per column (the table footer).
  const tableColumns = useMemo((): TableColumn[] => {
    const seen = new Map<string, TableColumn>();
    for (const { frame } of stepsRun.frames) {
      for (const field of frame.fields) {
        const name = displayNameOf(
          field,
          fieldOptionsFor(field, parseFieldConfig(look.fieldConfig)),
        );
        if (!seen.has(name)) seen.set(name, { name, type: field.type });
      }
    }
    return [...seen.values()];
  }, [stepsRun.frames, look.fieldConfig]);
  // The number series the panel shows now, for the colours editor's rows, each name once.
  const seriesNames = useMemo(
    () => [
      ...new Set(
        stepsRun.frames.flatMap(({ frame }) =>
          frame.fields.filter((field) => isNumeric(field.type)).map((field) => seriesName(field)),
        ),
      ),
    ],
    [stepsRun],
  );
  const texts = useMemo(() => variableTexts(variables), [variables]);

  // Which sources the queries use, as one string: typing a query leaves it equal.
  const sourceKey = targets.map((target) => target.datasourceId).join("\n");
  const refKey = targets.map((target) => target.refId).join("\n");
  const refIds = useMemo(() => (refKey === "" ? [] : refKey.split("\n")), [refKey]);
  const hiddenKey = targets
    .filter((target) => target.hide === true)
    .map((target) => target.refId)
    .join("\n");
  // What the preview returned decides which panels fit; before it ran, what the sources can return.
  // An applied projection step turns that query's documents into a frame.
  const shapes = useMemo((): Shape[] => {
    const projected = (refId: string) => {
      const step = projectionFor(steps, refId);
      return step !== undefined && projectionApplies(step);
    };
    const returned = outcomes.flatMap((o): Shape[] =>
      "result" in o
        ? o.result.shape === "documents" && projected(o.refId)
          ? ["documents", "frame"]
          : [o.result.shape]
        : [],
    );
    const kindOf = (datasourceId: string) =>
      datasources.data?.find((d) => d.id === datasourceId)?.kind;
    const sources = sourceKey.split("\n");
    return [
      ...new Set(
        returned.length > 0
          ? returned
          : refKey.split("\n").flatMap((refId, index): Shape[] => {
              const kindShapes =
                kinds.data?.find((k) => k.kind === kindOf(sources[index] ?? ""))?.shapes ?? [];
              return projected(refId) ? [...kindShapes, "frame"] : kindShapes;
            }),
      ),
    ];
  }, [outcomes, sourceKey, refKey, steps, datasources.data, kinds.data]);
  // Field paths per query from the last preview, suggested for its projection.
  const fieldsByRef = useMemo(() => {
    const byRef = new Map<string, string[]>();
    for (const d of documentsOf(outcomes)) {
      const paths = projectionPaths(schemaOf(d.documents));
      byRef.set(d.refId, [...new Set([...(byRef.get(d.refId) ?? []), ...paths])]);
    }
    return byRef;
  }, [outcomes]);

  // A query field holding something the server would refuse keeps the panel from running, until
  // it is fixed; a MongoDB field keeps its last valid text and runs that, as its editor says.
  // Tracked in a ref so typing renders nothing else; the run button hears only a change.
  const sourcesRef = useRef(datasources.data);
  useEffect(() => {
    sourcesRef.current = datasources.data;
  });
  const blockedRef = useRef(false);
  const [runBlocked, setRunBlocked] = useState(false);
  const updateBlocked = useCallback(() => {
    const kindOf = (id: string) => sourcesRef.current?.find((d) => d.id === id)?.kind ?? "";
    blockedRef.current = targetsRef.current.some(
      (target) =>
        pendingText.current[target.refId] === true &&
        familyOf(kindOf(target.datasourceId)) !== "mongo",
    );
    setRunBlocked(blockedRef.current);
  }, []);
  // Removing a query or changing its source can lift the block.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs again when the queries change; it reads them through targetsRef
  useEffect(() => {
    updateBlocked();
  }, [targets, updateBlocked]);
  // Whether a preview query can run is decided by its source's kind.
  const sourceKindOf = useCallback(
    (id: string) => datasources.data?.find((d) => d.id === id)?.kind,
    [datasources.data],
  );
  // Field distributions ask as the preview's queries run; kept while those stay the same, so
  // typing elsewhere leaves the preview alone.
  const distributionSource = unchanged ? "stored" : "draft";
  const distributionRuns = preview.run + refresh;
  const previewDistribution = useMemo(
    () =>
      panelDistribution(
        {
          orgId,
          dashboardId,
          panel: previewPanel,
          range,
          variables,
          saved: savedVariables,
          source: distributionSource,
          // A run in the editor, or its Refresh, asks again.
          manual: distributionRuns,
        },
        sourceKindOf,
      ),
    [
      orgId,
      dashboardId,
      previewPanel,
      range,
      variables,
      savedVariables,
      distributionSource,
      distributionRuns,
      sourceKindOf,
    ],
  );
  // A new run, or another data source, leaves an old filter refusal behind.
  const run = useCallback(() => {
    if (blockedRef.current) {
      return;
    }
    setFilterError(null);
    setPreview((current) => ({ targets: targetsRef.current, run: current.run + 1 }));
  }, []);
  const changeTarget = useCallback((refId: string, patch: Partial<Target>) => {
    if (patch.datasourceId !== undefined) {
      setFilterError(null);
    }
    setTargets((list) =>
      list.map((target) => (target.refId === refId ? { ...target, ...patch } : target)),
    );
  }, []);
  const removeTarget = useCallback((refId: string) => {
    setTargets((list) => list.filter((x) => x.refId !== refId));
    setSteps((current) => withProjection(current, refId, undefined));
  }, []);
  const changeProjection = useCallback(
    (refId: string, projection: FrameProjection | undefined) =>
      setSteps((current) => withProjection(current, refId, projection)),
    [],
  );
  const markPending = useCallback(
    (refId: string, pending: boolean) => {
      if ((pendingText.current[refId] === true) === pending) {
        return;
      }
      pendingText.current = { ...pendingText.current, [refId]: pending };
      updateBlocked();
    },
    [updateBlocked],
  );
  const previewRun = useCallback(() => runInput.current, []);

  /** Click-to-filter in the preview: a `$match` stage on that query, run at once. */
  const filterBy = useCallback(
    (refId: string, path: string, value: unknown) => {
      // The filter joins the query in the editor, the draft typed since included; text that
      // does not parse, in the query or still in a field, is never replaced.
      const draft = targetsRef.current.find((target) => target.refId === refId);
      if (draft === undefined || !isMongoQuery(draft.query)) {
        return;
      }
      if (pendingText.current[refId] === true) {
        setFilterError(t("documents.filter.refused.draft"));
        return;
      }
      const added = addMatch(parseMongoQuery(draft.query), path, value);
      if ("refused" in added) {
        setFilterError(t(`documents.filter.refused.${added.refused}`));
        return;
      }
      setFilterError(null);
      const next = targetsRef.current.map((target) =>
        target.refId === refId ? { ...target, query: added.query } : target,
      );
      targetsRef.current = next;
      setTargets(next);
      setPreview((current) => ({ targets: next, run: current.run + 1 }));
    },
    [t],
  );
  const filterable = preview.targets.some((target) => isMongoQuery(target.query));
  // A projection step the server would refuse is fixed here before the panel goes back.
  const blocked = hasProjectionProblems(steps);
  // Leaving a query that changed since the last run runs it, as Ctrl+Enter would.
  const runIfChanged = useCallback(() => {
    if (JSON.stringify(targetsRef.current) !== JSON.stringify(previewRef.current)) {
      run();
    }
  }, [run]);

  const addTarget = useCallback(() => {
    // A new query starts with the source of the one above it, else the default, else the first.
    const first = preferredSource(queryable);
    const kindOf = (datasourceId: string) =>
      datasources.data?.find((d) => d.id === datasourceId)?.kind;
    setTargets((list) => [
      ...list,
      {
        refId: nextRefId(list),
        datasourceId: list.at(-1)?.datasourceId ?? first?.id ?? "",
        query: emptyQuery(kindOf(list.at(-1)?.datasourceId ?? "") ?? first?.kind ?? ""),
      },
    ]);
  }, [queryable, datasources.data]);
  const changeSteps = useCallback(
    (next: ReturnType<typeof asSteps>) => setSteps((current) => withUnknown(current, next)),
    [],
  );
  // A panel's hint adds the step that makes the data fit; the step list shows it afterwards.
  const addStep = useCallback((step: StepKind) => {
    setSteps((current) => [...current, { id: crypto.randomUUID(), ...step }]);
    setTab("steps");
  }, []);
  // A graph step's result shown on the canvas (board Graph082, frames 5 and 6): a rule for the
  // size or the color by value, or a color per community.
  const useResult = useCallback((use: ResultUse, property: string) => {
    setLook((p) => {
      const options = p.options as Record<string, unknown>;
      const next = withResultRule(parseGraphStyle(options.style), use, property);
      return { ...p, options: { ...options, style: next.style } };
    });
  }, []);
  // Switching the type keeps the old type's options for a way back.
  const changeType = useCallback(
    (next: string) =>
      setLook((p) => {
        optionsByType.current = { ...optionsByType.current, [p.type]: p.options };
        return { ...p, type: next, options: optionsByType.current[next] ?? {} };
      }),
    [],
  );
  const duplicateTarget = useCallback(
    (refId: string) =>
      setTargets((list) => {
        const index = list.findIndex((target) => target.refId === refId);
        const source = list[index];
        if (source === undefined) {
          return list;
        }
        const { hide: _hide, ...copy } = structuredClone(source);
        return [
          ...list.slice(0, index + 1),
          { ...copy, refId: nextRefId(list) },
          ...list.slice(index + 1),
        ];
      }),
    [],
  );
  // A new panel starts with an empty query on the first source, so the preview fills as soon as
  // it runs.
  const seeded = useRef(!isNew);
  useEffect(() => {
    if (!seeded.current && queryable.length > 0) {
      seeded.current = true;
      if (targetsRef.current.length === 0) {
        addTarget();
      }
    }
  }, [queryable, addTarget]);
  const makeLibrary = useMemo(
    () => (onMakeLibrary === undefined ? undefined : () => onMakeLibrary(latest.current())),
    [onMakeLibrary],
  );
  const pending = firstLoad(results);
  // Runs the preview's queries again after a data source error, as they were last run.
  const { refetch } = results;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);

  /** Takes over another panel's or an analysis's queries, steps and look, and runs them. */
  function takeOver(next: PanelModel) {
    const nextTargets = structuredClone(next.targets);
    pendingText.current = {};
    targetsRef.current = nextTargets;
    setTargets(nextTargets);
    setSteps(structuredClone(next.transformations));
    setLook((p) => {
      const taken: PanelModel = {
        ...unlinked(p),
        type: next.type,
        title: next.title,
        options: structuredClone(next.options),
        fieldConfig: structuredClone(next.fieldConfig),
      };
      if (next.description !== undefined) taken.description = next.description;
      if (next.analysisId !== undefined) taken.analysisId = next.analysisId;
      if (next.templateParameters !== undefined) {
        taken.templateParameters = next.templateParameters;
      }
      return taken;
    });
    setStart(null);
    setLoads((n) => n + 1);
    setFilterError(null);
    setPreview((current) => ({ targets: nextTargets, run: current.run + 1 }));
  }

  // A saved analysis is about to be linked: its queries tab loads meanwhile.
  useEffect(() => {
    if (start === "analysis") {
      LINKED_QUERIES.load().catch(() => undefined);
    }
  }, [start]);

  const changeInputs = useCallback(
    (inputs: PanelModel["templateInputs"]) => {
      setLook(({ templateInputs: _old, ...panel }) =>
        inputs === undefined ? panel : { ...panel, templateInputs: inputs },
      );
      run();
    },
    [run],
  );

  function applyAnalysis(analysis: Analysis, mode: ApplyMode) {
    const model = analysis.model;
    if (model === undefined) {
      return;
    }
    const parameters = mode === "linked" ? templateParameters(model) : [];
    takeOver({
      ...unlinked(look),
      type: model.visualization.type,
      title: analysis.title,
      targets: model.targets,
      transformations: model.steps,
      options: model.visualization.options ?? {},
      fieldConfig: model.visualization.fieldConfig ?? {},
      ...(model.description === undefined ? {} : { description: model.description }),
      ...(mode === "linked" ? { analysisId: analysis.id } : {}),
      ...(parameters.length === 0 ? {} : { templateParameters: parameters }),
    });
    setPicked(
      mode === "linked"
        ? { id: analysis.id, title: analysis.title, version: analysis.version }
        : null,
    );
    if (mode === "linked") {
      onLinkAnalysis?.({
        id: analysis.id,
        title: analysis.title,
        version: analysis.version,
        model,
      });
    }
  }

  const linkedId = look.analysisId;
  const linkedInfo =
    linkedId === undefined
      ? undefined
      : (analyses?.[linkedId] ?? (picked?.id === linkedId ? picked : undefined));

  function back() {
    if (blocked || panelExtrasProblem(look) !== null) {
      setProblem(true);
      return;
    }
    onApply();
  }
  const backRef = useRef(back);
  useEffect(() => {
    backRef.current = back;
  });
  // Esc goes back, unless something inside took it first (a completion list, a menu, a dialog,
  // the chart's readout): those stop the event or hold an escape layer.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        openLayerCount() === 0
      ) {
        event.preventDefault();
        backRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Ctrl+S saves the panel when the editor came from the view (board ContextMenus086, frame 11).
  const saveFromView = useRef<(() => void) | null>(null);
  const viewMode = fromView !== undefined;
  const phone = usePhone();
  useEffect(() => {
    if (!viewMode) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut("panelEditor.save", event)) {
        return;
      }
      event.preventDefault();
      if (!event.repeat && openLayerCount() === 0) {
        saveFromView.current?.();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [viewMode]);

  const stepCount = asSteps(steps).length;
  const lower = (
    <LowerPane
      idPrefix={titleId}
      tab={tab}
      onTab={setTab}
      counts={{ queries: targets.length, steps: stepCount }}
      queryOptions={<QueryOptions panel={look} range={range} onChange={setLook} />}
      queries={
        linkedId !== undefined ? (
          <LinkedQueriesPiece
            orgId={orgId}
            analysisId={linkedId}
            title={linkedInfo?.title ?? look.title}
            version={linkedInfo?.version}
            refIds={targets.map((target) => target.refId)}
            datasourceId={targets[0]?.datasourceId}
            onUnlink={() => {
              // The queries and steps stay, now the panel's own.
              setLook(unlinked);
              setLoads((n) => n + 1);
            }}
            onRemove={() => {
              setLook(unlinked);
              targetsRef.current = [];
              setTargets([]);
              setSteps([]);
              setLoads((n) => n + 1);
              addTarget();
              if (isNew) {
                setStart("new");
              }
            }}
            parameters={parameters}
            variables={dashboardVariables}
            inputs={templateInputs}
            onInputs={changeInputs}
            inputsAfterSave={route.inputsAfterSave === true}
          />
        ) : (
          <>
            {start === null ? null : (
              <PanelStartChoice
                value={start}
                onChange={setStart}
                withPanels={otherPanels.length > 0}
              />
            )}
            {start === "analysis" ? (
              <AnalysisPicker
                orgId={orgId}
                meId={userId}
                team={dashboardTeam}
                range={range}
                onApply={applyAnalysis}
              />
            ) : start === "panel" ? (
              <PanelCopyPicker
                panels={otherPanels}
                onApply={(other) => takeOver({ ...other, id: look.id, grid: look.grid })}
              />
            ) : (
              <TargetList
                key={loads}
                orgId={orgId}
                targets={targets}
                queryable={queryable}
                mayQuery={mayQuery}
                noSources={mayQuery && datasources.data?.length === 0}
                canAdd={datasources.data !== undefined && queryable.length > 0}
                onAdd={addTarget}
                onChange={changeTarget}
                onRemove={removeTarget}
                onRun={run}
                runBlocked={runBlocked}
                onLeave={runIfChanged}
                onDuplicate={duplicateTarget}
                steps={steps}
                fields={fieldsByRef}
                onProjection={changeProjection}
                onPendingText={markPending}
                previewRun={previewRun}
                outcomes={outcomes}
              />
            )}
          </>
        )
      }
      steps={
        linkedId !== undefined ? (
          <p className="field__hint panel-editor__note">{t("analyses.linked.stepsNote")}</p>
        ) : (
          <StepsTab
            steps={steps}
            onChange={changeSteps}
            refIds={refIds}
            hidden={hiddenKey}
            inputs={inputs}
            run={stepsRun}
            afterSave={stepsAfterSave}
            onUseResult={STYLED_GRAPH_PANELS.has(look.type) ? useResult : undefined}
            kindOf={(refId) => {
              const target = preview.targets.find((x) => x.refId === refId);
              return datasources.data?.find((d) => d.id === target?.datasourceId)?.kind;
            }}
          />
        )
      }
    />
  );

  const previewSection = (
    <EditablePreview
      onOptions={(options) => setLook((p) => ({ ...p, options }))}
      onAddStep={addStep}
      onType={changeType}
    >
      <EditorPreview
        notice={filterError}
        tableView={tableView}
        onTableView={setTableView}
        revision={`${results.dataUpdatedAt}:${paged.pageCount}`}
        more={paged.more}
        onFilter={filterable ? filterBy : undefined}
        panel={previewPanel}
        title={look.title}
        range={range}
        pending={pending}
        error={results.error}
        onRetry={retry}
        fetching={results.isFetching}
        outcomes={outcomes}
        stepsRun={stepsRun}
        variables={texts}
        kindOf={sourceKindOf}
        distribution={previewDistribution}
      />
    </EditablePreview>
  );

  const optionsPane = (
    <StyleSourcesContext value={styleSources}>
      <OptionsPane
        titleId={titleId}
        isNew={isNew}
        look={look}
        shapes={shapes}
        onTraceStep={
          // A trace is drawn by the trace panel alone; the other panels need a step that makes a
          // table or a graph of it. The picker offers that step, it never adds it by itself.
          shapes.includes("trace")
            ? (type) =>
                setSteps((current) => [
                  ...current,
                  {
                    id: crypto.randomUUID(),
                    type,
                    frame:
                      outcomes.find((o) => "result" in o && o.result.shape === "trace")?.refId ??
                      refIds[0] ??
                      "A",
                  },
                ])
            : undefined
        }
        rows={rows}
        variables={dashboardVariables}
        libraryName={look.libraryPanelId === undefined ? undefined : libraryName}
        seriesNames={seriesNames}
        graphLabels={graphLabels}
        interplayKeys={interplayKeys}
        fields={fieldChoices}
        tableColumns={tableColumns}
        onLook={setLook}
        onType={changeType}
        onMakeLibrary={makeLibrary}
      />
    </StyleSourcesContext>
  );

  const editorTitle = isNew ? t("dashboards.editor.newTitle") : t("dashboards.editor.title");
  const cannotApply = blocked || panelExtrasProblem(look) !== null;
  const untouched = !isNew && !isChanged();
  const viewSaveDisabled = fromView === undefined || cannotApply || untouched;
  const saveNow =
    fromView === undefined || viewSaveDisabled || fromView.saving
      ? null
      : () => fromView.onSave(compose());
  useEffect(() => {
    saveFromView.current = saveNow;
  });
  return (
    <section className="panel-editor" aria-label={editorTitle}>
      <Breadcrumbs crumbs={[...crumbs, { label: editorTitle }]} />
      <div className="panel-editor__bar">
        <button
          type="button"
          className="button button--secondary panel-editor__back"
          onClick={back}
          title={
            fromView === undefined
              ? t("dashboards.editor.backHint", { keys: shortcutText("panelEditor.back") })
              : t("dashboards.editor.backTo", { dashboard: fromView.dashboardTitle })
          }
        >
          <Icon name="chevron" className="panel-editor__back-icon" />
          <span className="panel-editor__back-label">
            {fromView === undefined ? t("dashboards.editor.back") : fromView.dashboardTitle}
          </span>
        </button>
        <h1 className="panel-editor__title" id={titleId} ref={headingRef} tabIndex={-1}>
          <span className="panel-editor__label">{editorTitle}</span>
          <PanelName name={look.title === "" ? t("dashboards.panel.untitled") : look.title} />
        </h1>
        {/* The time range and the editor's actions at the end of the one row (PanelEditor board);
            where the row is too narrow they move below the heading together. */}
        <div className="panel-editor__end">
          <div className="panel-editor__tools">{toolbar}</div>
          {fromView === undefined ? (
            <div className="panel-editor__actions">
              <Button variant="ghost" onClick={onDiscard}>
                {t("dashboards.editor.discard")}
              </Button>
              <Button
                onClick={back}
                disabled={cannotApply}
                title={t("dashboards.editor.applyHint")}
              >
                {t("dashboards.editor.apply")}
              </Button>
              <Button
                variant="primary"
                onClick={() => onSave(compose())}
                disabled={cannotApply}
                aria-describedby={blocked ? `${titleId}-blocked` : undefined}
              >
                {t("dashboards.editor.saveDashboard")}
              </Button>
            </div>
          ) : (
            <div className="panel-editor__actions">
              {phone ? null : (
                <Button variant="ghost" onClick={onDiscard}>
                  {t("dashboards.editor.discard")}
                </Button>
              )}
              <Button
                variant="primary"
                onClick={() => fromView.onSave(compose())}
                disabled={viewSaveDisabled}
                loading={fromView.saving}
                title={
                  untouched
                    ? t("dashboards.editor.nothingChanged")
                    : t("dashboards.editor.saveFromViewHint", {
                        keys: shortcutText("panelEditor.save"),
                      })
                }
                aria-describedby={blocked ? `${titleId}-blocked` : undefined}
              >
                {fromView.saveLabel}
              </Button>
              <ToolbarMenu
                label={t("dashboards.editor.more")}
                icon="more"
                entries={[
                  // On a phone, Discard joins the menu (board ContextMenus086, frame 13).
                  ...(phone
                    ? [
                        {
                          key: "discard",
                          label: t("dashboards.editor.discard"),
                          onSelect: onDiscard,
                        },
                      ]
                    : []),
                  {
                    key: "continueInEdit",
                    label: t("dashboards.editor.continueInEdit"),
                    description: t("dashboards.editor.continueInEditHint"),
                    onSelect: () => fromView.onContinueInEdit(compose()),
                    reason: cannotApply ? t("dashboards.editor.problem") : undefined,
                  },
                ]}
              />
            </div>
          )}
        </div>
      </div>
      {variablesBar === undefined || variablesBar === null ? null : (
        <div className="panel-editor__variables">{variablesBar}</div>
      )}
      {fromView === undefined ? null : (
        // Stays mounted, so a failed save is announced.
        <div role="alert">
          {fromView.error === undefined || fromView.error === null ? null : (
            <Notice
              tone="danger"
              actions={
                fromView.onCopy === undefined ? undefined : (
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={() => fromView.onCopy?.(compose())}
                  >
                    {t("dashboards.editor.copyChange")}
                  </Button>
                )
              }
            >
              {fromView.error}
            </Notice>
          )}
        </div>
      )}
      {blocked ? (
        <p className="field__error" id={`${titleId}-blocked`}>
          {t("documents.projection.blocked")}
        </p>
      ) : null}
      {problem && panelExtrasProblem(look) !== null ? (
        <p className="field__error" role="alert">
          {t("dashboards.editor.problem")}
        </p>
      ) : null}
      <EditorSplits
        userId={userId}
        idPrefix={titleId}
        preview={previewSection}
        lower={lower}
        options={optionsPane}
      />
    </section>
  );
}

/**
 * The preview's host: what the dashboard offers its panels, plus taking the options a panel asks
 * for itself (a plugin's `setOptions`), which only the editor allows.
 */
function EditablePreview({
  onOptions,
  onAddStep,
  onType,
  children,
}: {
  onOptions: (options: Record<string, unknown>) => void;
  onAddStep: (step: StepKind) => void;
  onType: (type: string) => void;
  children: ReactNode;
}) {
  const host = usePanelHost();
  return (
    <PanelHostContext
      value={{ ...host, editOptions: onOptions, addStep: onAddStep, changeType: onType }}
    >
      {children}
    </PanelHostContext>
  );
}

/** The preview: the panel's drawing, memoized so typing a query or an option label skips it. */
function EditorPreview({
  notice,
  tableView,
  onTableView,
  ...props
}: ComponentProps<typeof PanelBody> & {
  notice: string | null;
  tableView: boolean;
  onTableView: (on: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <section className="panel-editor__preview" aria-label={t("dashboards.editor.preview")}>
      <div className="panel-editor__preview-bar">
        <button
          type="button"
          className="button button--ghost button--small"
          aria-pressed={tableView}
          onClick={() => onTableView(!tableView)}
        >
          {t("dashboards.editor.tableView")}
        </button>
      </div>
      {notice === null ? null : (
        <p className="field__error" role="alert">
          {notice}
        </p>
      )}
      <div className="panel-editor__viz">
        <PanelBody {...props} />
      </div>
    </section>
  );
}

/** The steps tab, memoized: typing a query leaves the steps and their previews alone. */
function StepsTab({
  steps,
  onChange,
  refIds,
  hidden,
  inputs,
  run,
  kindOf,
  afterSave = false,
  onUseResult,
}: {
  steps: unknown[];
  /** New server steps that only run once the panel is saved (no query rights for a draft). */
  afterSave?: boolean;
  /** The hidden queries' refIds, one per line. */
  hidden: string;
  onChange: (steps: ReturnType<typeof asSteps>) => void;
  refIds: readonly string[];
  inputs: ComponentProps<typeof StepsEditor>["inputs"];
  run: ComponentProps<typeof StepsEditor>["run"];
  kindOf: ComponentProps<typeof StepsEditor>["kindOf"];
  onUseResult?: ComponentProps<typeof StepsEditor>["onUseResult"];
}) {
  const { t } = useI18n();
  const list = useMemo(() => asSteps(steps), [steps]);
  const hiddenRefs = hidden === "" ? [] : hidden.split("\n");
  const reading = [...new Set(list.flatMap(stepFrames))].filter((ref) => hiddenRefs.includes(ref));
  return (
    <>
      {reading.length === 0 ? null : (
        <p className="field__hint panel-editor__note" role="status">
          {t("dashboards.editor.stepsReadHidden", { refIds: reading.join(", ") })}
        </p>
      )}
      {afterSave ? (
        <p className="field__hint panel-editor__note" role="status">
          {t("dashboards.editor.stepsAfterSave")}
        </p>
      ) : null}
      <StepsEditor
        steps={list}
        onChange={onChange}
        refIds={refIds}
        inputs={inputs}
        run={run}
        kindOf={kindOf}
        onUseResult={onUseResult}
      />
    </>
  );
}

/** Bounds of the splits in px. */
const OPTIONS_MIN = 240;
const OPTIONS_MAX = 640;
const OPTIONS_DEFAULT = 330;
const PREVIEW_MIN = 160;
const LOWER_MIN = 160;

/**
 * The editor's three panes with their separators. Sizes live here, apart from the editor's
 * state, so dragging a separator renders this frame only; the panes are passed in as elements
 * that keep their identity and are skipped.
 */
function EditorSplits({
  userId,
  idPrefix,
  preview,
  lower,
  options,
}: {
  userId: string;
  idPrefix: string;
  preview: ReactNode;
  lower: ReactNode;
  options: ReactNode;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<EditorLayout>(() => readEditorLayout(userId));
  const { height } = useElementSize(mainRef);
  const previewMax = Math.max(PREVIEW_MIN, height - LOWER_MIN);
  const previewHeight = Math.min(Math.max(layout.preview ?? height / 2, PREVIEW_MIN), previewMax);
  const optionsWidth = layout.options ?? OPTIONS_DEFAULT;
  const collapsed = layout.collapsed === true;
  const vars: Record<string, string> = { "--editor-options": `${optionsWidth}px` };
  if (layout.preview !== undefined) vars["--editor-preview"] = `${previewHeight}px`;
  useStyleVars(ref, vars);

  function keep(next: EditorLayout) {
    setLayout(next);
    writeEditorLayout(userId, next);
  }
  const set = (name: string, px: number) => ref.current?.style.setProperty(name, `${px}px`);

  return (
    <div
      ref={ref}
      className={collapsed ? "editor-splits editor-splits--collapsed" : "editor-splits"}
    >
      <div className="editor-splits__main" ref={mainRef}>
        <div className="editor-splits__preview" id={`${idPrefix}-preview`}>
          {preview}
        </div>
        <Splitter
          orientation="horizontal"
          label={t("dashboards.editor.resizePreview")}
          controls={`${idPrefix}-preview`}
          value={previewHeight}
          min={PREVIEW_MIN}
          max={previewMax}
          onPreview={(px) => set("--editor-preview", px)}
          onChange={(px) => keep({ ...layout, preview: px })}
        />
        <div className="editor-splits__lower">{lower}</div>
      </div>
      {collapsed ? null : (
        <Splitter
          orientation="vertical"
          label={t("dashboards.editor.resizeOptions")}
          controls={`${idPrefix}-options`}
          value={optionsWidth}
          min={OPTIONS_MIN}
          max={OPTIONS_MAX}
          direction={-1}
          onPreview={(px) => set("--editor-options", px)}
          onChange={(px) => keep({ ...layout, options: px })}
        />
      )}
      <section
        className="editor-splits__options"
        id={`${idPrefix}-options`}
        aria-labelledby={`${idPrefix}-options-heading`}
      >
        <div className="options-pane__header">
          <h2 className="options-pane__heading" id={`${idPrefix}-options-heading`}>
            {t("dashboards.editor.options")}
          </h2>
          <button
            type="button"
            className="button button--ghost button--small options-pane__toggle"
            aria-expanded={!collapsed}
            aria-controls={`${idPrefix}-options-body`}
            onClick={() => keep({ ...layout, collapsed: !collapsed })}
            title={
              collapsed ? t("dashboards.editor.showOptions") : t("dashboards.editor.hideOptions")
            }
            aria-label={
              collapsed ? t("dashboards.editor.showOptions") : t("dashboards.editor.hideOptions")
            }
          >
            <Icon name="sidebar" />
          </button>
        </div>
        <div className="options-pane__body" id={`${idPrefix}-options-body`} hidden={collapsed}>
          {options}
        </div>
      </section>
    </div>
  );
}

/** The lower pane: tabs for the queries and the steps, each with its count. */
function LowerPane({
  idPrefix,
  tab,
  onTab,
  counts,
  queryOptions,
  queries,
  steps,
}: {
  idPrefix: string;
  tab: LowerTab;
  onTab: (tab: LowerTab) => void;
  counts: Record<LowerTab, number>;
  /** The query options, a row above the queries. */
  queryOptions: ReactNode;
  queries: ReactNode;
  steps: ReactNode;
}) {
  const { t } = useI18n();
  const labels: Record<LowerTab, string> = {
    queries: t("dashboards.editor.queries"),
    steps: t("analysis.steps.title"),
  };
  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const next = tabForKey(LOWER_TABS, tab, event.key);
    if (next === undefined) {
      return;
    }
    event.preventDefault();
    onTab(next);
    document.getElementById(`${idPrefix}-${next}-tab`)?.focus();
  }
  return (
    <div className="lower-pane">
      <div
        className="tabs lower-pane__tabs"
        role="tablist"
        aria-label={t("dashboards.editor.dataTabs")}
        onKeyDown={onKeyDown}
      >
        {LOWER_TABS.map((name) => (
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
            {labels[name]} <span className="tabs__count">{counts[name]}</span>
          </button>
        ))}
      </div>
      {/* Both stay mounted, so switching tabs keeps the query editors and their undo history. */}
      <div
        className="lower-pane__panel"
        role="tabpanel"
        id={`${idPrefix}-queries`}
        aria-labelledby={`${idPrefix}-queries-tab`}
        hidden={tab !== "queries"}
      >
        {queryOptions}
        {queries}
      </div>
      <div
        className="lower-pane__panel"
        role="tabpanel"
        id={`${idPrefix}-steps`}
        aria-labelledby={`${idPrefix}-steps-tab`}
        hidden={tab !== "steps"}
      >
        {steps}
      </div>
    </div>
  );
}

/** The options pane: title, visualization, the panel's and the fields' options, the rest. */
/**
 * A collapsible group of the options pane, opened and closed by its heading. P1-1b gives every
 * option its own group and a search across them; the groups here are the coarse ones.
 */
function OptionGroup({
  id,
  title,
  summary,
  open: initiallyOpen = true,
  overrides = false,
  children,
}: {
  id: string;
  title: string;
  /** Shown next to the title while the group is closed (the chosen visualization). */
  summary?: string | undefined;
  open?: boolean;
  /** Holds the overrides: the only group the "Overrides" view shows. */
  overrides?: boolean;
  children: ReactNode;
}) {
  const [opened, setOpen] = useState(initiallyOpen);
  // While the options are searched or filtered, every group that has some stands open.
  const { filtering, titleMatches, inner } = useOptionScope(title);
  const open = opened || filtering;
  if (inner.overrides && !overrides) {
    return null;
  }
  return (
    <section
      className="option-group"
      aria-labelledby={`${id}-heading`}
      data-option={titleMatches ? "" : undefined}
    >
      <h3 className="option-group__heading" id={`${id}-heading`}>
        <button
          type="button"
          className="option-group__toggle"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => setOpen((current) => !current)}
        >
          <Icon name="chevron" className="option-group__chevron" />
          <span className="option-group__title">{title}</span>{" "}
          {summary === undefined || open ? null : (
            <span className="option-group__summary truncate" title={summary}>
              {summary}
            </span>
          )}
        </button>
      </h3>
      <div className="option-group__body" id={`${id}-body`} hidden={!open}>
        <OptionFilterContext value={inner}>{children}</OptionFilterContext>
      </div>
    </section>
  );
}

function OptionsPane({
  titleId,
  isNew,
  look,
  shapes,
  onTraceStep,
  rows,
  variables,
  libraryName,
  seriesNames,
  graphLabels,
  interplayKeys,
  fields,
  tableColumns,
  onLook,
  onType,
  onMakeLibrary,
}: {
  titleId: string;
  isNew: boolean;
  look: PanelModel;
  shapes: readonly Shape[];
  /** Adds the trace step that makes a table or a graph; present while a query answers a trace. */
  onTraceStep: ((type: "spanTable" | "serviceMap") => void) | undefined;
  rows: readonly RowModel[];
  variables: readonly VariableModel[];
  libraryName: string | undefined;
  seriesNames: readonly string[];
  graphLabels: readonly { label: string; count: number }[];
  /** The interplay keys the dashboard's other panels name. */
  interplayKeys: ReadonlySet<string>;
  fields: readonly PanelField[];
  tableColumns: readonly TableColumn[];
  onLook: (change: (panel: PanelModel) => PanelModel) => void;
  onType: (type: string) => void;
  onMakeLibrary: (() => void) | undefined;
}) {
  const { t } = useI18n();
  // Drawn again when the plugins' panels arrive.
  const plugins = useExternalPanels();
  const plugin = getPanel(look.type, plugins);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<OptionView>("all");
  // "Changed" compares with the options of a panel left at its defaults, drawn once off screen
  // per panel type (and series, which have rows of their own).
  const baselineFor = `${look.type}\n${seriesNames.join("\n")}`;
  const [collected, setCollected] = useState<{
    for: string;
    values: ReadonlyMap<string, ReadonlySet<string>>;
  } | null>(null);
  const baseline = collected?.for === baselineFor ? collected.values : null;
  const onCollected = useCallback(
    (values: ReadonlyMap<string, ReadonlySet<string>>) =>
      setCollected((current) =>
        current?.for === baselineFor && current.values === values
          ? current
          : { for: baselineFor, values },
      ),
    [baselineFor],
  );
  const [session, setSession] = useState(0);
  const [offscreen] = useState(() => document.createElement("div"));
  const query = search.trim().toLocaleLowerCase();
  const filter: OptionFilter = {
    ...NO_FILTER,
    query,
    changed: view === "changed",
    overrides: view === "overrides",
    baseline,
    session,
  };
  const filtering = isFiltering(filter);
  const vizTitle = t("dashboards.editor.visualization");
  function pickView(next: OptionView) {
    if (next === "changed") {
      setSession((n) => n + 1);
    }
    setView(next);
  }
  const defaults: PanelModel = {
    id: look.id,
    type: look.type,
    title: "",
    grid: look.grid,
    targets: [],
    transformations: [],
    options: plugin === undefined ? {} : plugin.options({}),
    fieldConfig: {},
  };
  return (
    <div className={filtering ? "options-pane options-pane--filtering" : "options-pane"}>
      {view === "changed" && baseline === null
        ? createPortal(
            <DefaultsCollector key={baselineFor} onCollected={onCollected}>
              <OptionGroups
                titleId={`${titleId}-defaults`}
                look={defaults}
                plugin={plugin}
                rows={rows}
                variables={variables}
                libraryName={undefined}
                seriesNames={seriesNames}
                graphLabels={graphLabels}
                interplayKeys={interplayKeys}
                fields={fields}
                tableColumns={tableColumns}
                onLook={ignoreChange}
                onMakeLibrary={onMakeLibrary}
              />
            </DefaultsCollector>,
            offscreen,
          )
        : null}
      {/* The visualization first: open for a new panel, folded to its name for one that has it. */}
      {filtering && (view !== "all" || !matchesQuery(vizTitle, query)) ? null : (
        <OptionGroup
          id={`${titleId}-viz`}
          title={vizTitle}
          summary={plugin === undefined ? look.type : panelName(t, plugin)}
          open={isNew}
        >
          <PanelPicker value={look.type} shapes={shapes} onChange={onType} />
          {onTraceStep === undefined ? null : (
            <div className="editor-trace-step">
              <p className="field__hint">{t("dashboards.editor.traceNeedsStep")}</p>
              {(["spanTable", "serviceMap"] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  className="button button--secondary button--small"
                  onClick={() => onTraceStep(type)}
                >
                  <Icon name="plus" />
                  {t("dashboards.editor.traceAddStep", {
                    shape: t("analysis.shape.change", {
                      from: t("analysis.shape.trace"),
                      to: t(type === "spanTable" ? "analysis.shape.frame" : "analysis.shape.graph"),
                    }),
                  })}
                </button>
              ))}
            </div>
          )}
        </OptionGroup>
      )}
      <OptionsFilterBar
        idPrefix={`${titleId}-options`}
        search={search}
        onSearch={setSearch}
        view={view}
        onView={pickView}
      />
      <div
        className="options-pane__list"
        role="tabpanel"
        id={`${titleId}-options-list`}
        aria-labelledby={`${titleId}-options-${view}`}
      >
        <OptionFilterContext value={filter}>
          <OptionGroups
            titleId={titleId}
            look={look}
            plugin={plugin}
            rows={rows}
            variables={variables}
            libraryName={libraryName}
            seriesNames={seriesNames}
            graphLabels={graphLabels}
            interplayKeys={interplayKeys}
            fields={fields}
            tableColumns={tableColumns}
            onLook={onLook}
            onMakeLibrary={onMakeLibrary}
          />
        </OptionFilterContext>
        <p className="options-pane__none">
          {view === "overrides" && !plugin?.fieldOptions?.includes("overrides")
            ? t("dashboards.editor.optionsNoOverrides")
            : t("dashboards.editor.optionsNone")}
        </p>
      </div>
    </div>
  );
}

const ignoreChange = () => {};

/** The option groups below the visualization: the panel, its own options, the field options, the rest. */
function OptionGroups({
  titleId,
  look,
  plugin,
  rows,
  variables,
  libraryName,
  seriesNames,
  graphLabels,
  interplayKeys,
  fields,
  tableColumns,
  onLook,
  onMakeLibrary,
}: {
  titleId: string;
  look: PanelModel;
  plugin: ReturnType<typeof getPanel>;
  rows: readonly RowModel[];
  variables: readonly VariableModel[];
  libraryName: string | undefined;
  seriesNames: readonly string[];
  graphLabels: readonly { label: string; count: number }[];
  interplayKeys: ReadonlySet<string>;
  fields: readonly PanelField[];
  tableColumns: readonly TableColumn[];
  onLook: (change: (panel: PanelModel) => PanelModel) => void;
  onMakeLibrary: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const Editor = plugin?.Editor;
  return (
    <>
      <OptionGroup id={`${titleId}-panel`} title={t("dashboards.editor.group.panel")}>
        <OptionField label={t("dashboards.editor.panelTitle")} value={look.title} className="field">
          <label className="field__label" htmlFor={`${titleId}-title`}>
            {t("dashboards.editor.panelTitle")}
          </label>
          <input
            id={`${titleId}-title`}
            className="input"
            value={look.title}
            onChange={(event) => {
              const title = event.currentTarget.value;
              onLook((p) => ({ ...p, title }));
            }}
          />
        </OptionField>
        <OptionField
          label={t("dashboards.editor.panelDescription")}
          value={look.description}
          className="field"
        >
          <label className="field__label" htmlFor={`${titleId}-description`}>
            {t("dashboards.editor.panelDescription")}
          </label>
          <p className="field__hint" id={`${titleId}-description-hint`}>
            {t("dashboards.editor.panelDescriptionHint")}
          </p>
          <textarea
            id={`${titleId}-description`}
            className="input panel-editor__description"
            rows={3}
            maxLength={MAX_DESCRIPTION_CHARS}
            aria-describedby={`${titleId}-description-hint`}
            value={look.description ?? ""}
            // White space alone is no description: the server refuses it, so it is left out.
            onChange={(event) => {
              const text = event.currentTarget.value;
              onLook((p) => {
                const next = { ...p };
                if (text.trim() === "") delete next.description;
                else next.description = text;
                return next;
              });
            }}
          />
        </OptionField>
        <OptionField
          label={t("dashboards.editor.panelTransparent")}
          value={look.transparent === true}
          className="field"
        >
          <label className="panel-editor__switch" htmlFor={`${titleId}-transparent`}>
            <span>{t("dashboards.editor.panelTransparent")}</span>
            <Switch
              id={`${titleId}-transparent`}
              checked={look.transparent === true}
              aria-describedby={`${titleId}-transparent-hint`}
              onChange={(event) => {
                const on = event.currentTarget.checked;
                onLook((p) => {
                  const next = { ...p };
                  if (on) next.transparent = true;
                  else delete next.transparent;
                  return next;
                });
              }}
            />
          </label>
          <p className="field__hint" id={`${titleId}-transparent-hint`}>
            {t("dashboards.editor.panelTransparentHint")}
          </p>
        </OptionField>
      </OptionGroup>
      {plugin === undefined || Editor === undefined ? null : (
        <OptionGroup id={`${titleId}-panel-options`} title={t("dashboards.editor.panelOptions")}>
          <Editor
            options={plugin.options(look.options)}
            onChange={(options: unknown) => onLook((p) => ({ ...p, options }))}
            graphLabels={graphLabels}
            fields={fields}
            tableColumns={tableColumns}
          />
        </OptionGroup>
      )}
      {plugin === undefined ||
      !(STYLED_GRAPH_PANELS.has(look.type) || plugin.shapes.includes("frame")) ? null : (
        <OptionGroup
          id={`${titleId}-interplay`}
          title={t("panels.interplay.editor.title")}
          open={look.interplay !== undefined}
        >
          <InterplayEditorPiece
            value={look.interplay}
            graph={STYLED_GRAPH_PANELS.has(look.type)}
            labels={graphLabels.map((l) => l.label).filter((l) => l !== "")}
            fields={fields.map((f) => f.name)}
            dashboardKeys={interplayKeys}
            onChange={(interplay) =>
              onLook((p) => {
                const next = { ...p };
                if (
                  !interplay.give &&
                  !interplay.take &&
                  interplay.keys.length === 0 &&
                  interplay.fields.length === 0
                ) {
                  delete next.interplay;
                } else {
                  next.interplay = interplay;
                }
                return next;
              })
            }
          />
        </OptionGroup>
      )}
      {plugin?.fieldOptions === undefined ? null : (
        <OptionGroup id={`${titleId}-fields`} title={t("panels.fieldOptions")} overrides>
          <FieldConfigEditor
            value={look.fieldConfig}
            groups={plugin.fieldOptions}
            seriesNames={seriesNames}
            onChange={(fieldConfig) => onLook((p) => ({ ...p, fieldConfig }))}
          />
        </OptionGroup>
      )}
      <OptionGroup id={`${titleId}-extras`} title={t("dashboards.editor.group.extras")}>
        {/* The own range and shift moved to the query options; this note says where, for one
            version (ParityEditors board, decision 9). */}
        <p className="field__hint">{t("dashboards.queryOptions.moved")}</p>
        <PanelExtras
          panel={look}
          parts={EDITOR_EXTRAS}
          onChange={onLook}
          rows={rows}
          variables={variables}
          libraryName={libraryName}
          onMakeLibrary={onMakeLibrary}
        />
      </OptionGroup>
    </>
  );
}

/** The panel's own options in the options pane; its range and shift are query options now. */
const EDITOR_EXTRAS: readonly PanelExtrasPart[] = ["library", "row", "repeat", "links"];

type OptionView = "all" | "changed" | "overrides";
const OPTION_VIEWS: readonly OptionView[] = ["all", "changed", "overrides"];

/** The options search and the views All, Changed and Overrides (PanelEditor board). */
function OptionsFilterBar({
  idPrefix,
  search,
  onSearch,
  view,
  onView,
}: {
  idPrefix: string;
  search: string;
  onSearch: (search: string) => void;
  view: OptionView;
  onView: (view: OptionView) => void;
}) {
  const { t } = useI18n();
  const labels: Record<OptionView, string> = {
    all: t("dashboards.editor.optionsAll"),
    changed: t("dashboards.editor.optionsChanged"),
    overrides: t("dashboards.editor.optionsOverrides"),
  };
  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const next = tabForKey(OPTION_VIEWS, view, event.key);
    if (next === undefined) {
      return;
    }
    event.preventDefault();
    onView(next);
    document.getElementById(`${idPrefix}-${next}`)?.focus();
  }
  return (
    <div className="options-pane__filter">
      <div className="options-pane__search">
        <Icon name="search" className="options-pane__search-icon" />
        <input
          type="search"
          className="input"
          value={search}
          placeholder={t("dashboards.editor.optionsSearch")}
          aria-label={t("dashboards.editor.optionsSearch")}
          aria-controls={`${idPrefix}-list`}
          onChange={(event) => onSearch(event.currentTarget.value)}
        />
      </div>
      <div
        className="options-pane__views"
        role="tablist"
        aria-label={t("dashboards.editor.optionsViews")}
        onKeyDown={onKeyDown}
      >
        {OPTION_VIEWS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`${idPrefix}-${name}`}
            className="options-pane__view"
            aria-selected={view === name}
            aria-controls={`${idPrefix}-list`}
            tabIndex={view === name ? 0 : -1}
            onClick={() => onView(name)}
          >
            {labels[name]}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The queries tab: one editor per target, the run button and adding a query. */
function TargetList({
  orgId,
  targets,
  queryable,
  mayQuery,
  noSources,
  canAdd,
  onAdd,
  onChange,
  onRemove,
  onRun,
  runBlocked,
  onLeave,
  onDuplicate,
  steps,
  fields,
  onProjection,
  onPendingText,
  previewRun,
  outcomes,
}: {
  orgId: string;
  targets: readonly Target[];
  queryable: readonly { id: string; name: string; kind: string }[];
  mayQuery: boolean;
  noSources: boolean;
  canAdd: boolean;
  onAdd: () => void;
  onChange: (refId: string, patch: Partial<Target>) => void;
  onRemove: (refId: string) => void;
  onRun: () => void;
  /** A query field holds something the server would refuse; its field says why. */
  runBlocked: boolean;
  onLeave: () => void;
  onDuplicate: (refId: string) => void;
  /** The panel's steps, for each document query's projection step. */
  steps: readonly unknown[];
  /** Field paths of the last preview per query, to suggest for its projection. */
  fields: ReadonlyMap<string, readonly string[]>;
  onProjection: (refId: string, projection: FrameProjection | undefined) => void;
  onPendingText: (refId: string, pending: boolean) => void;
  previewRun: () => PreviewRun;
  /** The last run's answers, for each query's rows and time. */
  outcomes: readonly TargetOutcome[];
}) {
  const { t } = useI18n();
  return (
    <div className="panel-editor__queries">
      {targets.map((target) => (
        <TargetEditor
          key={target.refId}
          orgId={orgId}
          target={target}
          datasources={queryable}
          readOnly={!queryable.some((source) => source.id === target.datasourceId)}
          outcome={outcomes.find((outcome) => outcome.refId === target.refId)}
          runBlocked={runBlocked}
          onChange={onChange}
          onRemove={onRemove}
          onRun={onRun}
          onLeave={onLeave}
          onDuplicate={onDuplicate}
          projection={projectionFor(steps, target.refId)}
          fields={fields.get(target.refId) ?? NO_FIELDS}
          onProjection={onProjection}
          onPendingText={onPendingText}
          previewRun={previewRun}
        />
      ))}
      {mayQuery ? (
        <button
          type="button"
          className="button button--secondary button--small target-add"
          onClick={onAdd}
          disabled={!canAdd}
        >
          <Icon name="plus" />
          {t("dashboards.editor.addQuery")}
        </button>
      ) : null}
      {noSources ? <p className="field__hint">{t("dashboards.editor.noDatasources")}</p> : null}
      {mayQuery ? null : <p className="field__hint">{t("dashboards.editor.noQueryRight")}</p>}
    </div>
  );
}

const NO_FIELDS: readonly string[] = [];

/**
 * One query. Memoized with callbacks that take the refId, so typing in one query renders that
 * query's editor and nothing else.
 */
const TargetEditor = memo(function TargetEditor({
  orgId,
  target,
  datasources,
  readOnly,
  onChange,
  onRemove,
  onRun,
  onLeave,
  onDuplicate,
  projection,
  fields,
  onProjection,
  onPendingText,
  previewRun,
  outcome,
  runBlocked,
}: {
  orgId: string;
  target: Target;
  /** This query's answer in the last run; absent before one, or for a hidden query. */
  outcome: TargetOutcome | undefined;
  /** A query field holds something the server would refuse; its field says why. */
  runBlocked: boolean;
  onDuplicate: (refId: string) => void;
  /** The projection step of this query, stored with the panel. */
  projection: FrameProjection | undefined;
  /** Field paths of the last preview, to suggest for the projection. */
  fields: readonly string[];
  onProjection: (refId: string, projection: FrameProjection | undefined) => void;
  onPendingText: (refId: string, pending: boolean) => void;
  /** The dashboard's time range and variables, for stage previews. */
  previewRun: () => PreviewRun;
  /** The sources the caller may query, to pick from. */
  datasources: readonly { id: string; name: string; kind: string }[];
  /** The target's source is not one of them: the query shows as stored and stays as it is. */
  readOnly: boolean;
  onChange: (refId: string, patch: Partial<Target>) => void;
  onRemove: (refId: string) => void;
  onRun: () => void;
  /** Focus left the query. */
  onLeave: () => void;
}) {
  const { t, language } = useI18n();
  const id = useId();
  const stats = queryStats(t, language, outcome);
  // Folded to its header; the editor stays mounted below, with its text and undo history.
  const [collapsed, setCollapsed] = useState(false);
  const datasource = datasources.find((d) => d.id === target.datasourceId);
  const { refId } = target;
  const hidden = target.hide === true;
  if (readOnly && target.datasourceId !== "") {
    return (
      <section className="target" aria-label={t("dashboards.inspect.query", { refId })}>
        <div className="target__header">
          <span className="target__ref">{refId}</span>
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => onRemove(refId)}
            aria-label={t("dashboards.editor.removeQuery", { refId })}
          >
            {t("dashboards.editor.remove")}
          </button>
        </div>
        <pre className="target__stored">{queryText(target.query)}</pre>
        <p className="field__hint">{t("dashboards.editor.readOnlyQuery")}</p>
        <div className="target__footer">
          <span className="target__shortcut" />
          {stats === null ? null : <span className="target__stats">{stats}</span>}
          <button
            type="button"
            className="button button--secondary button--small"
            onClick={onRun}
            disabled={runBlocked}
            aria-label={t("dashboards.editor.runAll")}
            title={t("dashboards.editor.runAll")}
          >
            {t("dashboards.editor.run")}
          </button>
        </div>
      </section>
    );
  }
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (
      !(next instanceof Node) ||
      (!event.currentTarget.contains(next) && !isInsideSelectPopup(next))
    ) {
      onLeave();
    }
  };
  return (
    <section
      className="target"
      aria-label={t("dashboards.inspect.query", { refId })}
      onBlur={onBlur}
    >
      <div className="target__header">
        <button
          type="button"
          className="button button--ghost button--small target__toggle"
          aria-expanded={!collapsed}
          aria-controls={`${id}-body`}
          aria-label={t("dashboards.editor.foldQuery", { refId })}
          onClick={() => setCollapsed((current) => !current)}
        >
          <Icon name="chevron" className="target__chevron" />
        </button>
        <span className="target__ref">{refId}</span>
        <label className="visually-hidden" htmlFor={id}>
          {t("dashboards.editor.datasource")}
        </label>
        <Select
          id={id}
          value={target.datasourceId}
          onChange={(choice) => {
            const next = datasources.find((d) => d.id === choice);
            // Another kind means another query form; the old text would not fit it.
            onChange(
              refId,
              next !== undefined && next.kind !== datasource?.kind
                ? { datasourceId: next.id, query: emptyQuery(next.kind) }
                : { datasourceId: choice },
            );
          }}
        >
          {datasource === undefined ? (
            <option value="">{t("dashboards.editor.pickDatasource")}</option>
          ) : null}
          {datasources.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </Select>
        {hidden ? <span className="target__badge">{t("dashboards.editor.hidden")}</span> : null}
        <span className="target__actions">
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => onDuplicate(refId)}
            aria-label={t("dashboards.editor.duplicateQuery", { refId })}
          >
            {t("dashboards.editor.duplicate")}
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            aria-pressed={hidden}
            onClick={() => onChange(refId, hidden ? { hide: undefined } : { hide: true })}
            aria-label={t("dashboards.editor.hideQuery", { refId })}
            title={t("dashboards.editor.hideHint")}
          >
            {t("dashboards.editor.hide")}
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => onRemove(refId)}
            aria-label={t("dashboards.editor.removeQuery", { refId })}
          >
            {t("dashboards.editor.remove")}
          </button>
        </span>
      </div>
      <div className="target__body" id={`${id}-body`} hidden={collapsed}>
        {datasource === undefined ? null : (
          <QueryEditor
            orgId={orgId}
            datasource={datasource}
            query={target.query}
            onChange={(query) => onChange(refId, { query })}
            onRun={onRun}
            previewRun={previewRun}
            onPendingText={(pending) => onPendingText(refId, pending)}
            label={t("dashboards.inspect.query", { refId })}
          />
        )}
        {datasource !== undefined && isMongoQuery(target.query) ? (
          <ProjectionEditor
            projection={projection}
            fields={fields}
            onChange={(next) => onProjection(refId, next)}
          />
        ) : null}
        <div className="target__footer">
          <span className="target__shortcut">
            <KeysInText
              text={t("dashboards.editor.runShortcut", { keys: KEYS_SLOT })}
              id="panelEditor.run"
            />
          </span>
          {stats === null ? null : <span className="target__stats">{stats}</span>}
          <button
            type="button"
            className="button button--secondary button--small"
            onClick={onRun}
            disabled={runBlocked}
            aria-keyshortcuts={shortcutAria("panelEditor.run")}
            aria-label={t("dashboards.editor.runAll")}
            title={t("dashboards.editor.runAll")}
          >
            {t("dashboards.editor.run")}
          </button>
        </div>
      </div>
    </section>
  );
});

/** The panel's name beside the page's title: cut where the bar is tight, whole in its tooltip. */
function PanelName({ name }: { name: string }) {
  const cut = useEllipsisTitle<HTMLSpanElement>(name);
  return (
    <span className="panel-editor__name" ref={cut.ref} title={cut.title}>
      {name}
    </span>
  );
}
