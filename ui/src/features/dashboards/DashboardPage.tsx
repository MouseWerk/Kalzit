import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getRouteApi,
  Link,
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isApiError } from "../../api/client";
import { Breadcrumbs, type Crumb, folderTrail } from "../../components/Breadcrumbs";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { FormAlert } from "../../components/FormAlert";
import { Icon } from "../../components/Icon";
import { LazyPiece, pieceSource } from "../../components/LazyPiece";
import { type Translate, useI18n } from "../../i18n/i18n";
import { useEscapeLayer } from "../../lib/layers";
import { readPreference } from "../../lib/storage";
import {
  applyTimeOverride,
  getUserTimeSettings,
  setTimeOverride,
  subscribeTimeSettings,
  type TimeOverride,
  type TimeSettings,
} from "../../lib/timeSettings";
import { showErrorToast, showToast } from "../../lib/toasts";
import { hasBackGuard } from "../../lib/useBackGuard";
import { liveClient } from "../../live/client";
import { useCurrentOrg, useOrgPermissions } from "../../org/useOrg";
import { CrosshairContext, createCrosshair } from "../../panels/crosshair";
import { addHeldParams } from "../../panels/graph/held/linkState";
import { PanelHostContext } from "../../panels/host";
import { InterplayChip } from "../../panels/interplay/InterplayChip";
import { dashboardKeys } from "../../panels/interplay/model";
import { createInterplayStore, InterplayContext } from "../../panels/interplay/store";
import { StarButton, useRecordView } from "../../shell/StarButton";
import { useWideLayout } from "../../shell/sidebarState";
import { useDashboardPin } from "../../shell/useDashboardPin";
import { shortcutText } from "../../shortcuts/registry";
import { AccessDialog } from "../admin/access";
import { datasourcesQuery } from "../datasources/api";
import { preloadCodeEditor } from "../datasources/editors/CodeEditor";
import { errorReason } from "../datasources/reasons";
import { handOffToExplore } from "../explore/handoff";
import { usePanelPluginTypes } from "../plugins/panel/types";
import { noticeKey, parseNotice } from "../provisioning/importNotice";
import { isLocked, ManagedBadge, useManaged } from "../provisioning/Managed";
import { useDashboardReports } from "../reports/nav";
import type { ShareDialogProps } from "../sharing/ShareDialog";
import { AnnotationDialog } from "./AnnotationDialog";
import { mayManageAccess } from "./accessIntegration";
import { annotationRanges, type DashboardMark, useDashboardAnnotations } from "./annotations";
import {
  createDashboard,
  DASHBOARDS_KEY,
  type Dashboard,
  dashboardFromBody,
  dashboardQuery,
  deleteDashboard,
  fetchDashboard,
  foldersQuery,
  type LinkedAnalysis,
  type LinkedPanel,
  restoreDashboard,
  saveDashboard,
  savePanel,
  storedModel,
} from "./api";
import { PanelInspector } from "./PanelInspector";
import type { LeavePanelDialog, PanelConflictDialog } from "./PanelSaveDialogs";
import { OwnerDialog } from "./TeamDialogs";
import { resultTime } from "./ui/panelProblems";
import "./dashboards.css";
import "./dashboardTools.css";
import { useHeldResults } from "../../api/resultCache";
import { withBase } from "../../lib/basePath";
import { AddButton } from "./AddPopover";
import { decodeFilters } from "./adhoc";
import { DashboardGrid, resolvePanel } from "./DashboardGrid";
import { DashboardInfo } from "./DashboardInfo";
import { DashboardLinks } from "./DashboardLinks";
import {
  DashboardSettingsPage,
  SETTINGS_SECTIONS,
  type SettingsSection,
} from "./DashboardSettingsPage";
import { DashboardToolbar } from "./DashboardToolbar";
import { readDraft, writeDraft } from "./draftStore";
import { buildExport, downloadJson, missingAnalyses } from "./exportImport";
import { createLibraryPanel, LIBRARY_PANELS_KEY, saveLibraryPanel } from "./featuresApi";
import { arrangeInSection, moveRow, panelsOf, placeInSection, sectionBottom } from "./layout";
import { fitAddressValues, variablesFromSearch, withoutVariableParams } from "./links";
import {
  BROWSER_ZONE,
  clickTargets,
  type DashboardModel,
  heldVariables,
  type LoadedOptions,
  newPanelId,
  type PanelModel,
  type RowModel,
  sentValues,
  type VariableValue,
  type VariableValues,
  valueList,
  variableTexts,
} from "./model";
import { PanelCard } from "./PanelCard";
import { type EditorSnapshot, PanelEditor } from "./PanelEditor";
import {
  copiedPanel,
  copyPanel,
  type PanelShortcut,
  usePanelShortcuts,
  usePanelViewKeys,
} from "./panelShortcuts";
import { panelRange } from "./panelTime";
import { type LiveChoice, RefreshControl } from "./RefreshControl";
import { MIN_REFRESH_SECONDS } from "./refresh";
import type { DashboardSearch } from "./routes";
import { ConflictDialog, SaveDialog } from "./SaveDialogs";
import { TimeControls } from "./TimeRangePicker";
import {
  CopyPanelDialog,
  JsonModelDialog,
  LibraryPickerDialog,
  LibrarySaveDialog,
  MakeLibraryDialog,
  RowDialog,
  SaveAsDialog,
} from "./ToolDialogs";
import { delayedNow, resolveRange, type TextRange, toStoredAbsolute } from "./timeRange";
import { ConfirmDialog } from "./ui/Dialog";
import { errorMessage } from "./ui/errors";
import { PANEL_DATA_KEY, type PanelLiveOptions } from "./usePanelResults";
import {
  initialVariables,
  VariablesBar,
  valuesDifferFromDefaults,
  withDefaults,
} from "./Variables";

/**
 * Saving checks every data source the panels and variables use: one the caller may not query is
 * 403, one that does not exist (or is not visible) is 422 on `model`. Both get their own text.
 */
function saveErrorText(t: Translate, error: unknown): string {
  // A dashboard with live public links needs `dashboards:public` to save (docs/api/sharing.md):
  // the refusal names the links, which the general "forbidden" text would hide.
  if (errorReason(error)?.reason === "sharing.public_links_active") {
    return errorMessage(t, error);
  }
  if (isApiError(error, "forbidden")) {
    return t("dashboards.save.forbidden");
  }
  if (isApiError(error, "validation") && error.field === "model") {
    // The server names the place in English ("model.panels[0].grid: ..."); only the missing
    // data source is common enough for its own text.
    return /data source .* does not exist/.test(error.message)
      ? t("dashboards.save.modelRefused")
      : t("dashboards.save.modelInvalid", { detail: error.message });
  }
  return errorMessage(t, error);
}

// The Share dialog and the line after a Grafana import load with their texts when they are
// shown: most views of a dashboard need neither. Each has a boundary of its own, so a chunk that
// fails to load never takes the dashboard with it.
const SHARE_DIALOG = pieceSource<ShareDialogProps>(() =>
  import("../sharing/ShareDialog").then((module) => ({ default: module.ShareDialog })),
);
const IMPORT_NOTICE = pieceSource<{ dashboardId: string }>(() =>
  import("../provisioning/ImportReport").then((module) => ({ default: module.ImportNoticeBar })),
);

// The two questions of the panel editor opened from the view load with their texts when that
// editor opens: most views of a dashboard never ask them.
const saveDialogs = () => import("./PanelSaveDialogs");
const LEAVE_PANEL_DIALOG = pieceSource<ComponentProps<typeof LeavePanelDialog>>(() =>
  saveDialogs().then((module) => ({ default: module.LeavePanelDialog })),
);
const PANEL_CONFLICT_DIALOG = pieceSource<ComponentProps<typeof PanelConflictDialog>>(() =>
  saveDialogs().then((module) => ({ default: module.PanelConflictDialog })),
);

const dashboardRoute = getRouteApi("/_app/dashboards/$dashboardId");
const appRoute = getRouteApi("/_app");

/** Size of a new panel: half the width, a comfortable chart height. */
const NEW_PANEL_GRID = { w: 12, h: 8 };
/** TV mode hides its controls after this long without a pointer move or key. */
const TV_IDLE_MS = 4000;

/** How the dashboard is shown: with the app around it, alone (kiosk), or alone with controls (TV). */
export type ViewMode = "normal" | "kiosk" | "tv";

/** What lives in the address, so links can share it. */
export interface DisplayState {
  from?: string | undefined;
  to?: string | undefined;
  edit?: boolean | undefined;
  mode: ViewMode;
  /** A panel shown alone, full screen. */
  viewPanel?: string | undefined;
  /** The panel open in the full-page editor (its own route), or `NEW_PANEL` for one being added. */
  editPanel?: string | undefined;
  /** Opening the editor replaces the current history entry instead of adding one. */
  replace?: boolean | undefined;
  /**
   * The editor was opened from the normal view (`?origin=view`): Save stores the panel at once
   * and leads back to the view, without edit mode (board ContextMenus086, D11).
   */
  fromView?: boolean | undefined;
}

/** No annotations: one array, so the panels' props stay the same while they are hidden. */
const NO_MARKS: DashboardMark[] = [];

/** The dashboard's own time options as an override of the viewer's preferences, or null. */
function timeOverrideOf(
  timeZone: string | undefined,
  weekStart: TimeSettings["weekStart"] | undefined,
  fiscalYearStartMonth: number | undefined,
): TimeOverride | null {
  const override: TimeOverride = {};
  if (timeZone !== undefined) {
    override.timeZone = timeZone === BROWSER_ZONE ? null : timeZone;
  }
  if (weekStart != null) {
    override.weekStart = weekStart;
  }
  if (fiscalYearStartMonth !== undefined) {
    override.fiscalYearStartMonth = fiscalYearStartMonth;
  }
  return Object.keys(override).length === 0 ? null : override;
}

/**
 * Where the page stands: next to the sidebar the main area scrolls, on a phone the document
 * (components.css).
 */
interface PagePlace {
  main: number;
  document: number;
}

function pagePlace(): PagePlace {
  return { main: document.getElementById("main")?.scrollTop ?? 0, document: window.scrollY };
}

function restorePagePlace(place: PagePlace): void {
  const main = document.getElementById("main");
  if (main !== null) {
    main.scrollTop = place.main;
  }
  // Only when the document stands elsewhere: next to the sidebar it never scrolls.
  if (window.scrollY !== place.document) {
    window.scrollTo(0, place.document);
  }
}

/** Panel types that read as a page: shown alone, they keep the reading width (decision 9). */
const READING_PANELS = new Set(["text", "stat", "documents", "document"]);

/** `editPanel` for a panel being added: the editor at `/dashboards/$id/panels/new`. */
export const NEW_PANEL = "new";

export function DashboardPage() {
  const { t } = useI18n();
  const org = useCurrentOrg();
  const { dashboardId } = dashboardRoute.useParams();
  const search = dashboardRoute.useSearch();
  const navigate = dashboardRoute.useNavigate();
  // Set on the editor's child routes only.
  const { panelId } = useParams({ strict: false });
  const adding = useLocation({ select: (location) => location.pathname.endsWith("/panels/new") });
  // Values a link brought along (`?var-customer=42`, from a data link of another dashboard). They
  // are kept here and taken out of the address, so it does not go on naming values the viewer
  // has changed since.
  // The address as the browser has it: the router's own text has already turned `007` or
  // repeated names into JSON. The address changes a moment before this page gets the new
  // dashboard's id, so it counts only once it names this dashboard (else the values would go to
  // the previous one).
  const router = useRouter();
  const searchText = useLocation({
    select: () =>
      router.history.location.pathname.endsWith(`/dashboards/${encodeURIComponent(dashboardId)}`)
        ? router.history.location.search
        : "",
  });
  const fromAddress = useMemo(() => variablesFromSearch(searchText), [searchText]);
  const [linked, setLinked] = useState({ dashboardId, values: fromAddress });
  if (Object.keys(fromAddress).length > 0 && linked.values !== fromAddress) {
    setLinked({ dashboardId, values: fromAddress });
  }
  useEffect(() => {
    if (Object.keys(fromAddress).length > 0) {
      void navigate({ search: withoutVariableParams, replace: true });
    }
  }, [fromAddress, navigate]);
  // Showing a panel alone is an entry in the history, so the browser's Back leaves it (board
  // Panels, frame 7). Set while the entry this page added is the current one: leaving then goes
  // back to the dashboard's entry instead of adding another. A range picked in the view is kept
  // by leaving in place instead, since going back would restore the one before.
  const viewEntry = useRef(false);
  useEffect(() => {
    if (search.viewPanel === undefined) {
      viewEntry.current = false;
    }
  }, [search.viewPanel]);
  if (org === undefined) {
    return (
      <EmptyState icon="dashboards" title={t("dashboards.noOrg.title")}>
        {t("dashboards.noOrg.text")}
      </EmptyState>
    );
  }
  return (
    <DashboardScreen
      orgId={org.id}
      dashboardId={dashboardId}
      linked={linked.dashboardId === dashboardId ? linked.values : undefined}
      display={{
        from: search.from,
        to: search.to,
        edit: search.edit,
        mode: search.kiosk ?? "normal",
        viewPanel: search.viewPanel,
        editPanel: panelId ?? (adding ? NEW_PANEL : undefined),
        fromView: search.origin === "view",
      }}
      onDisplay={(patch) => {
        if ("editPanel" in patch) {
          // The view's entry is no longer the one before the current: leaving the view after the
          // editor stays in place.
          viewEntry.current = false;
          // Into the editor and back are entries in the history; the browser's back button
          // leaves the editor as Discard does, after asking when something changed.
          const origin =
            patch.editPanel !== undefined && patch.fromView === true
              ? ("view" as const)
              : undefined;
          const keep = (prev: DashboardSearch) => ({ ...prev, edit: undefined, origin });
          const replace = patch.replace === true;
          void (patch.editPanel === undefined
            ? navigate({ to: "/dashboards/$dashboardId", params: { dashboardId }, search: keep })
            : patch.editPanel === NEW_PANEL
              ? navigate({
                  to: "/dashboards/$dashboardId/panels/new",
                  params: { dashboardId },
                  search: keep,
                  replace,
                })
              : navigate({
                  to: "/dashboards/$dashboardId/panels/$panelId/edit",
                  params: { dashboardId, panelId: patch.editPanel },
                  search: keep,
                  replace,
                }));
          return;
        }
        const entering =
          "viewPanel" in patch && patch.viewPanel !== undefined && search.viewPanel === undefined;
        const leaving =
          "viewPanel" in patch && patch.viewPanel === undefined && search.viewPanel !== undefined;
        if (leaving && viewEntry.current && Object.keys(patch).length === 1) {
          viewEntry.current = false;
          router.history.back();
          return;
        }
        if ("from" in patch || "to" in patch || "mode" in patch || "edit" in patch) {
          viewEntry.current = false;
        }
        if (entering) {
          viewEntry.current = true;
        }
        void navigate({
          search: (prev) => {
            const next = { ...prev };
            if ("from" in patch) next.from = patch.from;
            if ("to" in patch) next.to = patch.to;
            if ("edit" in patch) next.edit = patch.edit;
            if ("viewPanel" in patch) next.viewPanel = patch.viewPanel;
            if ("mode" in patch) next.kiosk = patch.mode === "normal" ? undefined : patch.mode;
            return next;
          },
          replace: !entering,
          // Leaving the view, the page goes back to its place itself (DashboardScreen).
          ...(leaving ? { resetScroll: false } : {}),
        });
      }}
    />
  );
}

interface ScreenProps {
  orgId: string;
  dashboardId: string;
  display: DisplayState;
  onDisplay: (patch: Partial<DisplayState>) => void;
  /** Extra controls (the playlist's), shown in the bar. */
  controls?: ReactNode;
  /** Variable values from the address (`var-name`), taken when the dashboard opens. */
  linked?: VariableValues | undefined;
}

/** Loads one dashboard and shows it; also used by the playlist player. */
export function DashboardScreen({
  orgId,
  dashboardId,
  display,
  onDisplay,
  controls,
  linked,
}: ScreenProps) {
  const { t } = useI18n();
  const dashboard = useQuery(dashboardQuery(orgId, dashboardId));
  useRecordView(orgId, dashboardId);
  // The panel types of the organization's panel plugins, for the grid and the panel editor.
  usePanelPluginTypes(orgId);
  // Variable values the viewer picked, per dashboard: a save starts a new version (and a fresh
  // view), which must not throw the picks away.
  const picked = useRef(new Map<string, VariableValues>());
  // Per dashboard, the version saved from edit mode: the view of the next version goes on
  // editing (as after a save in the toolbar), so the toolbar does not change under the pointer.
  const editAfterSave = useRef(new Map<string, number>());
  // Per dashboard, the panel saved from the editor opened in the view: the view of the new
  // version puts the focus on its menu, where the editor was opened from.
  const focusAfterSave = useRef(new Map<string, string>());
  // The address values the view has taken: each new address applies once, also over earlier
  // picks (a link back to a dashboard seen before, a link to the same dashboard), but not again
  // when a save starts a new view.
  const [applied, setApplied] = useState<VariableValues | undefined>(undefined);
  const pending =
    linked !== undefined && linked !== applied && Object.keys(linked).length > 0
      ? linked
      : undefined;

  useEffect(() => {
    if (dashboard.data !== undefined) {
      document.title = t("app.documentTitle", {
        page: dashboard.data.title === "" ? t("dashboards.untitled") : dashboard.data.title,
      });
    }
  }, [dashboard.data, t]);

  if (dashboard.isPending) {
    return <p className="loading">{t("common.loading")}</p>;
  }
  if (dashboard.isError) {
    return (
      <EmptyState
        icon="dashboards"
        title={
          isApiError(dashboard.error, "not_found")
            ? t("dashboards.notFound.title")
            : t("dashboards.loadFailed")
        }
        actions={
          <Link to="/dashboards" className="button button--secondary">
            {t("dashboards.backToList")}
          </Link>
        }
      >
        {isApiError(dashboard.error, "not_found")
          ? t("dashboards.notFound.text")
          : errorMessage(t, dashboard.error)}
      </EmptyState>
    );
  }
  // Keyed by version: a newly saved or restored version starts from a clean state.
  return (
    <DashboardView
      key={`${dashboard.data.id}:${dashboard.data.version}`}
      orgId={orgId}
      dashboard={dashboard.data}
      picked={picked.current}
      editAfterSave={editAfterSave.current}
      focusAfterSave={focusAfterSave.current}
      addressValues={pending}
      onAddressValuesTaken={setApplied}
      display={display}
      onDisplay={onDisplay}
      controls={controls}
    />
  );
}

type DialogState =
  /**
   * `base`: the version the change was made on (the settings page), else the newest. `folderId`:
   * the folder the settings page moves the dashboard to; absent, it stays where it is.
   */
  | {
      kind: "save";
      base?: number | undefined;
      folderId?: string | null | undefined;
      /** After saving: stay in edit mode (the default), or finish editing. */
      finish?: boolean | undefined;
    }
  | {
      kind: "conflict";
      current: Dashboard;
      message: string;
      folderId?: string | null | undefined;
      finish?: boolean | undefined;
    }
  | { kind: "discard" }
  | { kind: "delete" }
  | { kind: "row"; row: RowModel }
  | { kind: "removeRow"; row: RowModel }
  | { kind: "copy"; panel: PanelModel }
  | { kind: "saveAs" }
  /** `model`: what the JSON starts from when it is not the dashboard as it is (the settings page). */
  | { kind: "json"; readOnly: boolean; model?: DashboardModel | undefined }
  | { kind: "libraryPick" }
  | { kind: "makeLibrary"; panel: PanelModel }
  | { kind: "librarySave"; panel: PanelModel; isNew: boolean }
  | { kind: "annotate"; time: number; panelId: string | null }
  | { kind: "mark"; mark: DashboardMark }
  | { kind: "discardPanel"; fresh: boolean }
  | { kind: "access" }
  | { kind: "owner" }
  | { kind: "info" }
  | { kind: "share" }
  | null;

/** The dialogs that end in a panel placed into the draft (applyPanel closes them). */
const LIBRARY_DIALOGS: ReadonlySet<NonNullable<DialogState>["kind"]> = new Set([
  "libraryPick",
  "makeLibrary",
  "librarySave",
]);

/**
 * How the open panel editor is being left: with its change put into the draft (Back, Apply,
 * Esc), with the panel put back as it was (Discard; also the browser's back button or a link,
 * after asking when something changed), or as it stands because the change already went
 * elsewhere (made into a library panel, or a new panel saved and opened at its own address).
 */
type LeaveMode = "apply" | "discard" | "keep";

/** The panel the editor opened, for Discard: absent and `fresh` for a panel added just now. */
interface OpenedPanel {
  id: string;
  panel: PanelModel | undefined;
  fresh: boolean;
}

/**
 * The values the panel editor previews with: a repeated panel (or one in a repeated row) shows
 * its first copy, so the repeat's variable has one value, not the list.
 */
function editorValues(panel: PanelModel, rows: readonly RowModel[], values: VariableValues) {
  const row = rows.find((r) => r.id === panel.rowId);
  const variable = panel.repeat?.variable ?? row?.repeat?.variable;
  if (variable === undefined) {
    return values;
  }
  const first = valueList(values[variable])[0];
  return first === undefined ? values : { ...values, [variable]: first };
}

/** The panel as the dashboard stores it when it shows a library panel: its place, no queries. */
export function linkedPlace(panel: PanelModel): PanelModel {
  // Only the place, plus type and title for whoever reads the stored model; the library panel
  // holds queries, steps, options and links (the server refuses them on a slot).
  const slot: PanelModel = {
    id: panel.id,
    type: panel.type,
    title: panel.title,
    grid: panel.grid,
    targets: [],
    transformations: [],
    options: {},
    fieldConfig: {},
  };
  if (panel.rowId !== undefined) slot.rowId = panel.rowId;
  if (panel.repeat !== undefined) slot.repeat = panel.repeat;
  if (panel.libraryPanelId !== undefined) slot.libraryPanelId = panel.libraryPanelId;
  return slot;
}

/**
 * The panel as the draft and the server keep it: a panel linking a saved analysis keeps no
 * queries or steps of its own, and a search template's parameters (drawn from the template) are
 * never part of it.
 */
function storedPanel(panel: PanelModel): PanelModel {
  const { templateParameters: _parameters, ...slot } = panel;
  return slot.analysisId === undefined ? slot : { ...slot, targets: [], transformations: [] };
}

/** Whether a library panel's content changed in the editor (place and title aside). */
function contentChanged(panel: PanelModel, linked: LinkedPanel): boolean {
  const content = (p: PanelModel) => {
    const { id: _i, grid: _g, rowId: _r, repeat: _p, libraryPanelId: _l, ...rest } = p;
    return JSON.stringify(rest);
  };
  return content(panel) !== content({ ...linked.model, id: panel.id, grid: panel.grid });
}

function DashboardView({
  orgId,
  dashboard,
  picked,
  editAfterSave,
  focusAfterSave,
  addressValues,
  onAddressValuesTaken,
  display,
  onDisplay,
  controls,
}: {
  orgId: string;
  dashboard: Dashboard;
  picked: Map<string, VariableValues>;
  /** The version saved from edit mode, per dashboard: a newer one starts in edit mode. */
  editAfterSave: Map<string, number>;
  /** The panel saved from the editor opened in the view, per dashboard: its menu gets focus. */
  focusAfterSave: Map<string, string>;
  /** Values from a new address (`var-name`), taken over the picks; absent once taken. */
  addressValues: VariableValues | undefined;
  onAddressValuesTaken: (values: VariableValues) => void;
  display: DisplayState;
  onDisplay: (patch: Partial<DisplayState>) => void;
  controls?: ReactNode;
}) {
  const { t, language } = useI18n();
  const permissions = useOrgPermissions();
  const wideLayout = useWideLayout();
  // For the breadcrumbs; without folders:read the trail starts at the list.
  const folders = useQuery({
    ...foldersQuery(orgId),
    enabled: permissions.has("folders:read"),
  });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const headingId = useId();
  // The settings page is a child route of the dashboard; its section comes from the address.
  const onSettings = useLocation({
    select: (location) => location.pathname === `/dashboards/${dashboard.id}/settings`,
  });
  const sectionParam = useSearch({ strict: false, select: (search) => search.section });
  const settingsSection: SettingsSection = SETTINGS_SECTIONS.includes(
    sectionParam as SettingsSection,
  )
    ? (sectionParam as SettingsSection)
    : "general";
  // Bumped when the JSON model is applied from the settings page, so it starts from the result.
  const [settingsKey, setSettingsKey] = useState(0);
  // Changes made on the settings page and not yet taken into the dashboard; the dashboard's leave
  // guard asks for them too.
  const settingsDirty = useRef(false);
  const [settingsChanged, setSettingsChanged] = useState(false);
  // The saved version the settings page started from: a newer one saved elsewhere restarts an
  // untouched page, while a page with changes keeps them and says so.
  const [settingsVersion, setSettingsVersion] = useState(dashboard.version);
  if (settingsVersion !== dashboard.version && !settingsChanged) {
    setSettingsVersion(dashboard.version);
  }
  // Dashboards in restricted folders are hidden altogether, so whoever sees one may edit it when
  // their role allows; the server checks the folder grant on save. A trashed one is read-only.
  const inTrash = dashboard.deletedAt !== null;
  // What this caller may do here, grants included; the organization role until the server
  // answers with `access`.
  // A dashboard a provisioning set manages is changed through its file, unless unlocked.
  const managed = useManaged("dashboard", dashboard.id);
  const locked = isLocked(managed);
  const mayEdit = (dashboard.access?.write ?? permissions.has("dashboards:write")) && !inTrash;
  const canEdit = mayEdit && !locked;
  // Save as copy: a new dashboard needs the right to write dashboards, or this one to edit.
  const canSaveAs = permissions.has("dashboards:write") || canEdit;
  // The line a Grafana import left for the first visits, until it is put away.
  const [imported] = useState(() => parseNotice(readPreference(noticeKey(dashboard.id))) !== null);
  const canDelete = dashboard.access?.delete ?? permissions.has("dashboards:delete");
  // Annotations: annotations:write, or write access to this dashboard (a grant counts).
  const canAnnotate =
    !inTrash && (permissions.has("annotations:write") || (dashboard.access?.write ?? false));

  const userId = appRoute.useRouteContext().me.id;
  // Kept drafts belong to one account in one organization.
  const owner = useMemo(() => ({ userId, orgId }), [userId, orgId]);
  // What this tab kept of unsaved work on this version (a reload): the draft and the editor's
  // panel. It comes back below, once it is clear that this person may edit.
  const [kept] = useState(() => readDraft(owner, dashboard.id, dashboard.version));
  const [draft, setDraft] = useState<DashboardModel | null>(() => {
    const savedFrom = editAfterSave.get(dashboard.id);
    return savedFrom !== undefined && dashboard.version > savedFrom ? dashboard.model : null;
  });
  // Taken once: a later version (saved elsewhere) opens as usual.
  useEffect(() => {
    const savedFrom = editAfterSave.get(dashboard.id);
    if (savedFrom !== undefined && dashboard.version > savedFrom) {
      editAfterSave.delete(dashboard.id);
    }
  }, [editAfterSave, dashboard.id, dashboard.version]);
  // The editor's panel from a reload, used once when the editor opens on it again.
  const [keptEditor, setKeptEditor] = useState(kept?.editor);
  // Edit mode is where query editors appear; start loading the editor before one opens.
  useEffect(() => {
    if (draft !== null) {
      void preloadCodeEditor();
    }
  }, [draft]);
  const model = draft ?? dashboard.model;
  // The dashboard's own time zone, week start and fiscal year apply to everything on the page
  // while it is open (the draft's, so a change in the settings shows at once); the range below
  // resolves with them from the first render on.
  const userTime = useSyncExternalStore(
    subscribeTimeSettings,
    getUserTimeSettings,
    getUserTimeSettings,
  );
  const timeOverride = useMemo(
    () => timeOverrideOf(model.timeZone, model.weekStart, model.fiscalYearStartMonth),
    [model.timeZone, model.weekStart, model.fiscalYearStartMonth],
  );
  const timeSettings = useMemo(
    () => applyTimeOverride(userTime, timeOverride),
    [userTime, timeOverride],
  );
  // Whether the zone in effect is the dashboard's own: it set one the browser knows.
  const dashboardZone =
    timeOverride?.timeZone !== undefined && timeSettings.timeZone === timeOverride.timeZone;
  useLayoutEffect(() => {
    setTimeOverride(timeOverride);
    return () => setTimeOverride(null);
  }, [timeOverride]);
  const rows = model.rows ?? [];
  // Library panels added or changed in this session, on top of those the dashboard answered.
  const [extraLibrary, setExtraLibrary] = useState<Record<string, LinkedPanel>>({});
  const library = { ...dashboard.libraryPanels, ...extraLibrary };
  // Saved analyses linked in this session, on top of those the dashboard answered, so a new link
  // draws before the dashboard is saved.
  const [extraAnalyses, setExtraAnalyses] = useState<Record<string, LinkedAnalysis>>({});
  const analyses = { ...dashboard.analyses, ...extraAnalyses };
  const [values, setValues] = useState<VariableValues>(() => {
    const start = initialVariables(dashboard.model.variables);
    const kept = Object.entries(picked.get(dashboard.id) ?? {}).filter(([name]) =>
      Object.hasOwn(start, name),
    );
    // Opened from an address with values: those the variables take, over earlier picks.
    const fromAddress = fitAddressValues(dashboard.model.variables, addressValues ?? {});
    return { ...start, ...Object.fromEntries(kept), ...fromAddress };
  });
  // A new address while the view stays (a link to this same dashboard) applies its values too.
  const [seenAddress, setSeenAddress] = useState(addressValues);
  if (addressValues !== seenAddress) {
    setSeenAddress(addressValues);
    if (addressValues !== undefined) {
      const fromAddress = fitAddressValues(dashboard.model.variables, addressValues);
      setValues((v) => ({ ...v, ...fromAddress }));
    }
  }
  useEffect(() => {
    if (addressValues !== undefined) {
      onAddressValuesTaken(addressValues);
    }
  }, [addressValues, onAddressValuesTaken]);
  useEffect(() => {
    picked.set(dashboard.id, values);
  }, [picked, dashboard.id, values]);
  // The variables someone picked a value for here (the bar, a click in a panel); only those may
  // become the dashboard's defaults on save, not values the bar or an address chose.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  // The folder the settings page applied into the draft (edit mode); `undefined`: none.
  const [pendingFolder, setPendingFolder] = useState<string | null | undefined>(undefined);
  const pick = (name: string, value: VariableValue, auto = false) => {
    setValues((v) => ({ ...v, [name]: value }));
    if (!auto) setChosen((names) => (names.has(name) ? names : new Set([...names, name])));
  };
  // The values each query variable offered last, by name: what "All" stands for; or why its
  // options query failed while it has none.
  const [loadedOptions, setLoadedOptions] = useState<Record<string, LoadedOptions>>({});
  const noteOptions = (name: string, loaded: LoadedOptions) =>
    setLoadedOptions((known) =>
      JSON.stringify(known[name] ?? null) === JSON.stringify(loaded)
        ? known
        : { ...known, [name]: loaded },
    );
  // What the queries, links and repeats run with: "All" as every value or its custom value.
  const sent = useMemo(
    () => sentValues(values, model.variables, loadedOptions),
    [values, model.variables, loadedOptions],
  );
  // The query variables at "All" whose values are not there yet: what uses one waits for them
  // (or shows why they failed) instead of running with an empty list and again once they load.
  // Kept by its content, so an unrelated change (a panel moved) hands the panels the same object.
  const heldKey = JSON.stringify(heldVariables(values, model.variables, loadedOptions));
  const held = useMemo(
    (): Readonly<Record<string, string | null>> => JSON.parse(heldKey),
    [heldKey],
  );
  // Rows opened or closed while viewing; not saved.
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [refresh, setRefresh] = useState(dashboard.model.refreshSeconds ?? 0);
  // Live: the panels on screen follow pushed results instead of the automatic refresh.
  const [live, setLive] = useState<LiveChoice>("off");
  // `run` re-runs the panels (refresh, auto refresh); `manual` counts only the Refresh button,
  // which also reads variable options again.
  const [clock, setClock] = useState(() => ({ now: Date.now(), run: 0, manual: 0 }));
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The panel whose menu takes focus when the editor closes.
  const [focusAfter, setFocusAfter] = useState<string | null>(
    () => focusAfterSave.get(dashboard.id) ?? null,
  );
  useEffect(() => {
    focusAfterSave.delete(dashboard.id);
  }, [focusAfterSave, dashboard.id]);
  const editing = display.editPanel;
  const isNewPanel = editing === NEW_PANEL;
  // The panel editor opened from the normal view: no draft, Save stores the panel at once
  // (board ContextMenus086, D11). With a draft of this tab, the editor is edit mode's as today.
  const viewEditing =
    editing !== undefined && !isNewPanel && display.fromView === true && draft === null;
  // The newer version the view editor took over after a conflict (D12), with its model: the next
  // save builds on it and Undo puts back its panel. It belongs to one opening of the editor and
  // is dropped as soon as the editor closes or shows another panel, so a later opening never
  // sends a version it did not open on.
  const [viewBase, setViewBase] = useState<Dashboard | null>(null);
  const [viewBaseFor, setViewBaseFor] = useState(editing);
  if (viewBaseFor !== editing) {
    setViewBaseFor(editing);
    setViewBase(null);
  }
  // Its questions load while the editor is open, so they show at once when asked.
  useEffect(() => {
    if (viewEditing) {
      void LEAVE_PANEL_DIALOG.load().catch(() => undefined);
      void PANEL_CONFLICT_DIALOG.load().catch(() => undefined);
    }
  }, [viewEditing]);
  // While the panel editor or the settings stand in the grid's place, its panels' answers stay:
  // back on the dashboard only the edited panel asks again.
  useHeldResults(editing !== undefined || onSettings, [PANEL_DATA_KEY, orgId, dashboard.id]);
  // The open editor's state, read when it is left, and the panel as it was when it opened.
  const snapshot = useRef<EditorSnapshot | null>(null);
  const opened = useRef<OpenedPanel | null>(null);
  // Set by the editor's buttons just before they leave it; unset, leaving discards.
  const leaveMode = useRef<LeaveMode | null>(null);
  // A panel being added: it joins the dashboard only when it is applied.
  const [fresh, setFresh] = useState<PanelModel | null>(null);
  const draftRef = useRef(draft);
  const editingRef = useRef(editing);
  const viewEditingRef = useRef(viewEditing);
  useEffect(() => {
    draftRef.current = draft;
    editingRef.current = editing;
    viewEditingRef.current = viewEditing;
  });
  // The model as last drawn, for actions that look a panel or row up: reading it from a ref
  // keeps those actions the same objects while the draft changes, so cards are not drawn again.
  const modelRef = useRef(model);
  useEffect(() => {
    modelRef.current = model;
  });

  // A kept draft comes back for someone who may edit this dashboard; for anyone else it goes.
  // (Before the editor's address below, which would otherwise start from the saved model.)
  useEffect(() => {
    if (kept === null || !permissions.loaded) {
      return;
    }
    if (canEdit) {
      // The view editor's change is no draft: only the editor takes it again.
      if (kept.fromView !== true) {
        setDraft((current) => current ?? kept.model);
      }
    } else {
      setKeptEditor(undefined);
      writeDraft(owner, dashboard.id, null);
    }
  }, [kept, permissions.loaded, canEdit, owner, dashboard.id]);

  // The editor's address opens edit mode (a reload, a shared link), for those who may edit;
  // everyone else goes back to the dashboard.
  useEffect(() => {
    if (editing === undefined || !permissions.loaded) {
      return;
    }
    const fromView = display.fromView === true && !isNewPanel;
    // From the view, a save that the server would refuse (live public links) is not started.
    if (!canEdit || (fromView && dashboard.publicLinksBlockSave && draftRef.current === null)) {
      onDisplay({ editPanel: undefined });
      return;
    }
    if (!fromView) {
      setDraft((current) => current ?? dashboard.model);
    }
  }, [
    editing,
    permissions.loaded,
    canEdit,
    dashboard.model,
    dashboard.publicLinksBlockSave,
    display.fromView,
    isNewPanel,
    onDisplay,
  ]);
  useEffect(() => {
    if (editing !== undefined && !isNewPanel && draft !== null && opened.current?.id !== editing) {
      opened.current = {
        id: editing,
        panel: draft.panels.find((p) => p.id === editing),
        fresh: false,
      };
    }
  }, [editing, isNewPanel, draft]);

  // Unsaved work survives a reload of this tab: the draft, and what the open editor holds.
  function keepDraft() {
    const current = draftRef.current;
    const state = snapshot.current;
    const key = editingRef.current;
    const editor = state === null || key === undefined ? undefined : { key, panel: state.panel() };
    writeDraft(
      owner,
      dashboard.id,
      current === null
        ? // The view editor keeps only its panel, on the saved dashboard.
          viewEditingRef.current && editor !== undefined
          ? { version: dashboard.version, model: dashboard.model, editor, fromView: true }
          : null
        : { version: dashboard.version, model: current, editor },
    );
  }
  useEffect(() => {
    // Nothing is written before a kept draft had its chance to come back; the view editor
    // keeps its own change (keepDraft).
    if (draft === null && ((kept !== null && !permissions.loaded) || viewEditing)) {
      return;
    }
    writeDraft(
      owner,
      dashboard.id,
      draft === null ? null : { version: dashboard.version, model: draft },
    );
  }, [owner, dashboard.id, dashboard.version, draft, kept, permissions.loaded, viewEditing]);
  const keepTimer = useRef(0);
  // Leaving the page (a reload, closing the tab) keeps the editor's latest change at once,
  // without waiting for the pause after typing.
  const flushDraft = useEffectEvent(() => {
    window.clearTimeout(keepTimer.current);
    if (draftRef.current !== null) {
      keepDraft();
    }
  });
  useEffect(() => {
    const onPageHide = () => flushDraft();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.clearTimeout(keepTimer.current);
    };
  }, []);

  // "?edit" opens edit mode once, and only for someone who may edit; it must not reopen it after
  // a save remounts the view. Permissions arrive after the first render, so this waits for them.
  useEffect(() => {
    if (display.edit !== true || !permissions.loaded) {
      return;
    }
    if (canEdit) {
      setDraft((current) => current ?? dashboard.model);
    }
    onDisplay({ edit: undefined });
  }, [display.edit, permissions.loaded, canEdit, dashboard.model, onDisplay]);

  // The range and what the cards run with keep their identity while they stay the same, so an
  // edit of the draft (a panel moved) does not hand every card new props.
  // "Now" for this run: the clock, minus the dashboard's now delay.
  const now = useMemo(
    () => delayedNow(clock.now, model.nowDelay, timeSettings),
    [clock.now, model.nowDelay, timeSettings],
  );
  const textRange: TextRange = useMemo(
    () =>
      display.from !== undefined && display.to !== undefined
        ? { from: display.from, to: display.to }
        : model.timeRange,
    [display.from, display.to, model.timeRange],
  );
  const resolved = useMemo(
    () => resolveRange(textRange, now, timeSettings),
    [textRange, now, timeSettings],
  );
  const tick = () => setClock((c) => ({ now: Date.now(), run: c.run + 1, manual: c.manual + 1 }));
  // The refresh icon turns while the run the person asked for (button or shortcut) is loading;
  // automatic and live runs leave it still (board Icons.dc.html, loading).
  const [manualRun, setManualRun] = useState<{ manual: number; run: number | null }>({
    manual: clock.manual,
    run: null,
  });
  if (clock.manual !== manualRun.manual) {
    setManualRun({ manual: clock.manual, run: clock.run });
  }
  const refreshing =
    useIsFetching({
      predicate: (query) => {
        const key = query.queryKey;
        return (
          manualRun.run !== null &&
          key[0] === PANEL_DATA_KEY &&
          key[1] === orgId &&
          key[2] === dashboard.id &&
          key[key.length - 1] === manualRun.run
        );
      },
    }) > 0;
  // A range that ends now moves with each live run; polled sources run at the refresh interval
  // chosen (the server's default without one). Paused, the panels say so and follow nothing.
  const liveOptions: PanelLiveOptions | undefined = useMemo(
    () =>
      live === "off"
        ? undefined
        : {
            moving: textRange.to.trim() === "now",
            refreshMs: refresh > 0 ? Math.max(refresh, MIN_REFRESH_SECONDS) * 1000 : undefined,
            paused: live === "paused",
          },
    [live, textRange.to, refresh],
  );

  useEffect(() => {
    if (refresh <= 0 || live !== "off") {
      return;
    }
    // A tab in the background does not refresh; it catches up when it is shown again.
    let missed = false;
    const run = () => setClock((c) => ({ ...c, now: Date.now(), run: c.run + 1 }));
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        run();
      } else {
        missed = true;
      }
    }, refresh * 1000);
    const onVisible = () => {
      if (document.visibilityState === "visible" && missed) {
        missed = false;
        run();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, live]);

  // TV mode: the controls hide after a while without input and come back with any.
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (display.mode === "normal") {
      setIdle(false);
      return;
    }
    let timer = window.setTimeout(() => setIdle(true), TV_IDLE_MS);
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), TV_IDLE_MS);
    };
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
    };
  }, [display.mode]);
  // Leaving a panel shown alone, by any way (the row's way back, the trail, Escape, V, the
  // browser's Back), the page stands where it stood and the focus is on that panel's menu
  // (board Panels, frame 7). Opened from an address, the panel is scrolled into view instead.
  const viewReturn = useRef<{ panelId: string; place: PagePlace } | null>(null);
  const shownAlone = useRef(display.viewPanel);
  useLayoutEffect(() => {
    const before = shownAlone.current;
    shownAlone.current = display.viewPanel;
    if (before === display.viewPanel) {
      return;
    }
    if (display.viewPanel !== undefined) {
      // The view starts at its top.
      restorePagePlace({ main: 0, document: 0 });
      return;
    }
    if (before === undefined) {
      return;
    }
    const back = viewReturn.current?.panelId === before ? viewReturn.current.place : null;
    viewReturn.current = null;
    // Once the grid is drawn again.
    window.requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(`[data-panel-id="${CSS.escape(before)}"]`);
      if (back === null) {
        card?.scrollIntoView?.({ block: "nearest" });
      } else {
        restorePagePlace(back);
      }
      card?.querySelector<HTMLElement>(".panel-menu__button")?.focus({ preventScroll: true });
    });
  }, [display.viewPanel]);
  // Escape leaves a panel shown alone first, then kiosk or TV mode. These layers do not hold
  // back the global shortcuts (search, help, Escape): a panel shown alone and kiosk mode keep
  // them, and the palette opens over the dashboard.
  useEscapeLayer(
    display.viewPanel !== undefined && dialog === null,
    () => onDisplay({ viewPanel: undefined }),
    { blocking: false, base: true },
  );
  useEscapeLayer(
    display.viewPanel === undefined && display.mode !== "normal" && dialog === null,
    () => onDisplay({ mode: "normal" }),
    { blocking: false, base: true },
  );

  const annotations = useDashboardAnnotations({
    orgId,
    dashboardId: dashboard.id,
    // The dashboard's range and the own ranges of the time panels on screen, so a shifted panel
    // shows the annotations of the period it draws.
    ranges: resolved.ok
      ? annotationRanges(
          model.panels.map((p) => resolvePanel(p, library, analyses)),
          rows,
          (row) => (openRows[row.id] === undefined ? row.collapsed : !openRows[row.id]),
          resolved.range,
          now,
        )
      : [],
    saved: dashboard.model,
    values: sent,
    held,
    run: clock.run,
  });

  const save = useMutation({
    mutationFn: ({
      next,
      version,
      message,
      folderId,
    }: {
      next: DashboardModel;
      version: number;
      message: string;
      folderId?: string | null | undefined;
      finish?: boolean | undefined;
    }) => saveDashboard(orgId, dashboard.id, { model: next, version, message, folderId }),
    onSuccess: async (_saved, { finish }) => {
      setDialog(null);
      // Saved: what was picked so far is no longer a pending choice of new defaults.
      setChosen(new Set());
      if (finish === true) {
        setDraft(null);
      } else {
        // Edit mode goes on in the view of the new version, from the dashboard as stored, so
        // nothing counts as unsaved and the toolbar keeps its buttons where they were.
        editAfterSave.set(dashboard.id, dashboard.version);
      }
      await queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] });
      // Saved from the settings page: back to the dashboard with the new settings.
      if (onSettings) {
        settingsDirty.current = false;
        await navigate({
          to: "/dashboards/$dashboardId",
          params: { dashboardId: dashboard.id },
          search: (prev) => ({ ...prev, section: undefined }),
        });
      }
    },
    onError: async (error, { message, folderId, finish }) => {
      if (isApiError(error, "version_conflict")) {
        // The answer carries the stored dashboard as `current`; only when it is missing or
        // unreadable is it read again.
        const current =
          dashboardFromBody(error.current) ??
          (await fetchDashboard(orgId, dashboard.id).catch(() => null));
        if (current !== null) {
          save.reset();
          setDialog({ kind: "conflict", current, message, folderId, finish });
        }
      }
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteDashboard(orgId, dashboard.id),
    onSuccess: async () => {
      // Deleted from the settings page: their pending changes go with the dashboard.
      settingsDirty.current = false;
      await queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] });
      await navigate({ to: "/dashboards/trash" });
    },
  });

  const restore = useMutation({
    mutationFn: () => restoreDashboard(orgId, dashboard.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] }),
  });

  const librarySave = useMutation({
    mutationFn: async ({ panel }: { panel: PanelModel; isNew: boolean }) => {
      const id = panel.libraryPanelId ?? "";
      const linked = library[id];
      return saveLibraryPanel(orgId, id, {
        name: linked?.name ?? panel.title,
        panel,
        version: linked?.version ?? 0,
      });
    },
    onSuccess: async (saved, { panel, isNew }) => {
      setExtraLibrary((current) => ({
        ...current,
        [saved.id]: { id: saved.id, name: saved.name, version: saved.version, model: saved.panel },
      }));
      applyPanel(linkedPlace(panel), isNew);
      await queryClient.invalidateQueries({ queryKey: [LIBRARY_PANELS_KEY, orgId] });
    },
  });

  const changeDraft = (change: (current: DashboardModel) => DashboardModel) =>
    setDraft((current) => (current === null ? current : change(current)));

  // Saving one panel from the editor opened in the view (board ContextMenus086, frames 10-12).
  const [viewSaveError, setViewSaveError] = useState<string | null>(null);
  const [panelConflict, setPanelConflict] = useState<{
    current: Dashboard;
    mine: PanelModel;
  } | null>(null);
  // Where a navigation the leave question held goes once the panel is saved.
  const afterSave = useRef<(() => void) | null>(null);
  const viewSave = useMutation({
    mutationFn: async ({ panel, onTop }: { panel: PanelModel; onTop?: boolean }) => {
      const linked = panel.libraryPanelId === undefined ? undefined : library[panel.libraryPanelId];
      const opened = dashboard.model.panels.find((p) => p.id === panel.id);
      if (linked !== undefined && contentChanged(panel, linked)) {
        // A library panel: its content goes to the library, for every dashboard that uses it.
        const saved = await saveLibraryPanel(orgId, linked.id, {
          name: linked.name,
          panel,
          version: linked.version,
        });
        setExtraLibrary((current) => ({
          ...current,
          [saved.id]: {
            id: saved.id,
            name: saved.name,
            version: saved.version,
            model: saved.panel,
          },
        }));
        void queryClient.invalidateQueries({ queryKey: [LIBRARY_PANELS_KEY, orgId] });
        const slot = linkedPlace(panel);
        if (opened !== undefined && JSON.stringify(linkedPlace(opened)) === JSON.stringify(slot)) {
          return { panel, saved: null, library: true, before: undefined };
        }
      }
      const stored = storedPanel(linked === undefined ? panel : linkedPlace(panel));
      const saved = await savePanel(orgId, dashboard.id, {
        panel: stored,
        version: viewBase?.version ?? dashboard.version,
        message: t("dashboards.editor.message", { title: panelTitle(panel) }),
        onTop,
      });
      // What Undo puts back: the panel as it stood in the version this one went onto.
      const replaced =
        onTop === true
          ? panelConflict?.current.model.panels
          : (viewBase?.model ?? dashboard.model).panels;
      const before = replaced?.find((p) => p.id === panel.id);
      return {
        panel,
        saved,
        library: linked !== undefined,
        before: before === undefined ? undefined : storedPanel(before),
      };
    },
    onSuccess: async ({ panel, saved, library: isLibrary, before }) => {
      setPanelConflict(null);
      leaveMode.current = "keep";
      focusAfterSave.set(dashboard.id, panel.id);
      const proceed = afterSave.current;
      afterSave.current = null;
      writeDraft(owner, dashboard.id, null);
      if (proceed !== null) {
        proceed();
      } else {
        await navigate({
          to: "/dashboards/$dashboardId",
          params: { dashboardId: dashboard.id },
          search: (prev: DashboardSearch) => ({ ...prev, edit: undefined, origin: undefined }),
        });
      }
      const title = panelTitle(panel);
      const version = saved?.dashboard.version;
      showToast({
        message:
          saved === null || version === undefined
            ? t("dashboards.editor.savedLibrary", { title })
            : saved.rebasedOn !== null
              ? t("dashboards.editor.savedOnTop", {
                  version: String(saved.rebasedOn.version),
                  name: saved.rebasedOn.byName ?? t("dashboards.panelConflict.someone"),
                })
              : t("dashboards.editor.savedPanel", { title, version: String(version) }),
        // Undo stores the panel as it was, as a new version, only while nobody saved after.
        undo:
          isLibrary || before === undefined || version === undefined
            ? undefined
            : () =>
                void savePanel(orgId, dashboard.id, {
                  panel: before,
                  version,
                  message: t("dashboards.editor.undoMessage", { title }),
                  exact: true,
                })
                  .then(() => queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] }))
                  .catch(() => showErrorToast(t("dashboards.editor.undoGone"))),
      });
      await queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] });
    },
    onError: async (error, { panel }) => {
      if (isApiError(error, "version_conflict")) {
        const current =
          dashboardFromBody(error.current) ??
          (await fetchDashboard(orgId, dashboard.id).catch(() => null));
        if (current !== null) {
          setPanelConflict({ current, mine: panel });
          return;
        }
      }
      // A navigation held by the leave question stays here, with the reason in the editor.
      afterSave.current = null;
      if (blockerRef.current?.status === "blocked") {
        blockerRef.current.reset();
      }
      setViewSaveError(
        isApiError(error, "version_conflict")
          ? t("libraryPanels.changed")
          : saveErrorText(t, error),
      );
    },
  });

  /** From the view editor into edit mode: the change goes into a draft (Mehr, D11). */
  function continueInEdit(panel: PanelModel) {
    leaveMode.current = "keep";
    setDraft(dashboard.model);
    onPanelApply(panel, false);
    onDisplay({ editPanel: undefined });
  }

  /** The panel as edited, as JSON on the clipboard: kept when a save cannot go through. */
  async function copyPanelJson(panel: PanelModel) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(storedPanel(panel), null, 2));
      showToast({ message: t("dashboards.editor.changeCopied") });
    } catch {
      showErrorToast(t("dashboards.editor.copyFailed"));
    }
  }

  // Also in edit mode the range only changes the view: the save dialog asks whether it becomes
  // the dashboard's default.
  function onRangeChange(range: TextRange) {
    onDisplay({ from: range.from, to: range.to });
    setClock((c) => ({ ...c, now: Date.now() }));
  }

  // Counts the presses on the canvas' add button, which opens the rail's Add pane.
  const [addRequest, setAddRequest] = useState(0);
  // The type chosen in the rail's Add pane for the panel about to be added.
  const [pendingType, setPendingType] = useState<string | undefined>(undefined);

  function newPanel(type = "timeseries"): PanelModel {
    return {
      id: newPanelId(),
      type,
      title: "",
      grid: { x: 0, y: sectionBottom(model.panels, null, rows), ...NEW_PANEL_GRID },
      targets: [],
      transformations: [],
      options: {},
      fieldConfig: {},
    };
  }

  // Adding a panel: one made now (or the one kept from a reload), outside the draft.
  const startFresh = useEffectEvent(() => {
    const panel = keptEditor?.key === NEW_PANEL ? keptEditor.panel : newPanel(pendingType);
    setPendingType(undefined);
    setFresh(panel);
    opened.current = { id: panel.id, panel: undefined, fresh: true };
  });
  useEffect(() => {
    if (isNewPanel && draft !== null && fresh === null) {
      startFresh();
    }
  }, [isNewPanel, draft, fresh]);

  /** A new panel opens in the editor at its own address; it joins the dashboard on Apply. */
  function addPanel(type?: string) {
    setPendingType(type);
    onDisplay({ editPanel: NEW_PANEL });
  }

  /** Puts the panel the editor opened back as it was (a new one never joined the draft). */
  function restorePanel(before: OpenedPanel | null) {
    const panel = before?.panel;
    if (before === null || before.fresh || panel === undefined) {
      return;
    }
    changeDraft((m) => ({
      ...m,
      panels: m.panels.map((p) => (p.id === before.id && p !== panel ? panel : p)),
    }));
  }

  function leaveEditor(mode: LeaveMode) {
    leaveMode.current = mode;
    onDisplay({ editPanel: undefined });
  }

  function applyPanel(applied: PanelModel, isNew: boolean) {
    // Duplicates, copies, the kept draft and the JSON model never carry what the panel draws
    // from a saved analysis or a template.
    const panel = storedPanel(applied);
    changeDraft((m) => {
      let panels = isNew
        ? [...m.panels, panel]
        : m.panels.map((p) => (p.id === panel.id ? panel : p));
      // A panel moved into another row goes to the bottom of that row.
      const before = m.panels.find((p) => p.id === panel.id);
      if (!isNew && before !== undefined && before.rowId !== panel.rowId) {
        const others = panels.filter((p) => p.id !== panel.id);
        const y = sectionBottom(others, panel.rowId ?? null, m.rows ?? []);
        panels = panels.map((p) => (p.id === panel.id ? { ...p, grid: { ...p.grid, y } } : p));
      }
      return { ...m, panels };
    });
    // Only the library dialog that led here closes. Leaving the editor applies its change once
    // the navigation has settled, and a dialog opened in the meantime (Save) stays open.
    setDialog((current) =>
      current !== null && LIBRARY_DIALOGS.has(current.kind) ? null : current,
    );
  }

  /** The editor's Apply: a library panel with new content asks first, then saves it. */
  function onPanelApply(panel: PanelModel, isNew: boolean) {
    const linked = panel.libraryPanelId === undefined ? undefined : library[panel.libraryPanelId];
    if (linked !== undefined && contentChanged(panel, linked)) {
      librarySave.reset();
      setDialog({ kind: "librarySave", panel, isNew });
      return;
    }
    applyPanel(linked === undefined ? panel : linkedPlace(panel), isNew);
  }

  // Leaving the editor: Back, Apply and Esc put its change into the draft (a new panel joins
  // it); Discard, the browser's back button and links leave the panel as it was.
  const onEditorLeft = useEffectEvent((left: string) => {
    const state = snapshot.current;
    const before = opened.current;
    const mode = leaveMode.current ?? "discard";
    const wasNew = left === NEW_PANEL;
    snapshot.current = null;
    opened.current = null;
    leaveMode.current = null;
    window.clearTimeout(keepTimer.current);
    setKeptEditor(undefined);
    if (wasNew) {
      setFresh(null);
    }
    if (mode === "discard") {
      restorePanel(before);
    } else if (mode === "apply" && state !== null && (wasNew || state.id === left)) {
      if (wasNew || state.changed()) {
        onPanelApply(state.panel(), wasNew);
      }
    }
    keepDraft();
    // Focus goes back to the panel that was edited (a new one that was applied included).
    const back = wasNew ? (mode === "apply" ? state?.id : undefined) : left;
    setFocusAfter(back ?? null);
  });
  // Focus goes to that panel's menu once the dashboard is drawn again after the editor.
  useEffect(() => {
    if (editing !== undefined || focusAfter === null) {
      return;
    }
    const button = document.querySelector<HTMLElement>(
      `[data-panel-id="${CSS.escape(focusAfter)}"] .panel-menu__button`,
    );
    button?.focus();
    setFocusAfter(null);
  });
  const lastEditing = useRef(editing);
  useEffect(() => {
    const left = lastEditing.current;
    lastEditing.current = editing;
    if (left !== undefined && left !== editing) {
      onEditorLeft(left);
    }
  }, [editing]);

  function addRow() {
    changeDraft((m) => ({
      ...m,
      rows: [
        ...(m.rows ?? []),
        {
          id: newPanelId(),
          title: t("dashboardTools.rows.defaultTitle", { n: (m.rows ?? []).length + 1 }),
          collapsed: false,
        },
      ],
    }));
  }

  /** Removes a row; its panels stay, below the panels outside every row. */
  function removeRow(row: RowModel) {
    changeDraft((m) => {
      const remaining = (m.rows ?? []).filter((r) => r.id !== row.id);
      const base = sectionBottom(m.panels, null, m.rows ?? []);
      const panels = m.panels.map((p) => {
        if (p.rowId !== row.id) return p;
        const { rowId: _row, ...rest } = p;
        return { ...rest, grid: { ...p.grid, y: base + p.grid.y } };
      });
      const next = { ...m, panels };
      if (remaining.length > 0) {
        next.rows = remaining;
      } else {
        delete next.rows;
      }
      return next;
    });
    setDialog(null);
  }

  // A folder chosen in the settings and applied into the draft; Save moves the dashboard there.
  // Out of edit mode (saved or discarded) it is gone with the draft.
  if (draft === null && pendingFolder !== undefined) {
    setPendingFolder(undefined);
  }
  const movingTo = draft === null ? undefined : pendingFolder;
  const dirty =
    draft !== null &&
    (JSON.stringify(draft) !== JSON.stringify(dashboard.model) || movingTo !== undefined);
  // In edit mode, the range and values on screen may become the dashboard's defaults on save.
  const rangeChanged =
    draft !== null &&
    (textRange.from !== draft.timeRange.from || textRange.to !== draft.timeRange.to);
  const valuesChanged = draft !== null && valuesDifferFromDefaults(draft.variables, values, chosen);
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  });
  // Leaving the dashboard with nothing changed keeps no draft for later.
  const forgetUnchanged = useEffectEvent(() => {
    if (!dirtyRef.current && !(snapshot.current?.changed() ?? false)) {
      writeDraft(owner, dashboard.id, null);
    }
  });
  useEffect(() => () => forgetUnchanged(), []);
  // Leaving the dashboard with unsaved changes asks first; so does leaving the editor without
  // its buttons (the browser's back button) when that would drop a change to the panel.
  const editorChanged = () => snapshot.current?.changed() ?? false;
  const unsaved = () => dirtyRef.current || editorChanged() || settingsDirty.current;
  const here = `/dashboards/${dashboard.id}`;
  const settingsPath = `${here}/settings`;
  const staysHere = (pathname: string) =>
    pathname === here || pathname === `${here}/settings` || pathname.startsWith(`${here}/panels/`);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next, action }) => {
      // Back and Forward under an open dialog or overlay act on that layer first (its own guard
      // holds the navigation); the leave question comes with the next press.
      if ((action === "BACK" || action === "FORWARD") && hasBackGuard()) {
        return false;
      }
      // The view editor asks wherever the way goes (D13): Back, Esc, the trail, a link.
      if (viewEditingRef.current) {
        return (
          current.pathname.startsWith(`${here}/panels/`) &&
          leaveMode.current === null &&
          editorChanged()
        );
      }
      // Leaving the settings page with changes made there asks, wherever it goes. Moving between
      // its sections stays on the page.
      if (
        current.pathname === settingsPath &&
        next.pathname !== settingsPath &&
        settingsDirty.current
      ) {
        return true;
      }
      if (staysHere(next.pathname)) {
        const fromEditor = current.pathname.startsWith(`${here}/panels/`);
        return fromEditor && leaveMode.current === null && editorChanged();
      }
      return unsaved();
    },
    // A reload keeps the view editor's change in the tab; it needs no question.
    enableBeforeUnload: () => !viewEditingRef.current && unsaved(),
    withResolver: true,
    // One guard for the dashboard and its settings page, so leaving asks once.
    disabled: draft === null && !onSettings && !viewEditing,
  });
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  });
  // A change kept from a reload comes back into the view editor, and says so once.
  const toldRestored = useRef(false);
  useEffect(() => {
    if (viewEditing && keptEditor?.key === editing && !toldRestored.current) {
      toldRestored.current = true;
      showToast({ message: t("dashboards.editor.restored") });
    }
  }, [viewEditing, keptEditor, editing, t]);
  const leavingSettings =
    blocker.status === "blocked" &&
    blocker.current.pathname === settingsPath &&
    staysHere(blocker.next.pathname);
  const droppingPanel =
    blocker.status === "blocked" &&
    !viewEditing &&
    !leavingSettings &&
    staysHere(blocker.next.pathname);
  const inEditMode = draft !== null;
  // The panel the inspector shows while editing; gone with edit mode or with the panel.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedPanel =
    inEditMode && selectedId !== null ? model.panels.find((p) => p.id === selectedId) : undefined;
  if (selectedId !== null && selectedPanel === undefined) {
    setSelectedId(null);
  }
  const panelTitle = (panel: PanelModel) =>
    panel.title === "" ? t("dashboards.panel.untitled") : panel.title;

  /** A copy of the panel right below it; the toast offers to take it back. */
  function duplicatePanel(id: string) {
    const source = modelRef.current.panels.find((p) => p.id === id);
    if (source === undefined) {
      return;
    }
    const copyId = newPanelId();
    changeDraft((m) => {
      const from = m.panels.find((p) => p.id === id);
      if (from === undefined) {
        return m;
      }
      const copy = { ...structuredClone(from), id: copyId };
      copy.grid.y = from.grid.y + from.grid.h;
      return {
        ...m,
        panels: placeInSection([...m.panels, copy], copy.id, copy.grid, m.rows ?? []),
      };
    });
    setSelectedId(copyId);
    focusPanelSoon(copyId);
    showToast({
      message: t("dashboardTools.panel.duplicated", { title: panelTitle(source) }),
      undo: () => dropPanel(copyId),
    });
  }

  /** Removes the panel from the draft; the toast offers to put it back where it was. */
  function removePanel(id: string) {
    const panels = modelRef.current.panels;
    const at = panels.findIndex((p) => p.id === id);
    const removed = panels[at];
    if (removed === undefined) {
      return;
    }
    changeDraft((m) => ({ ...m, panels: m.panels.filter((p) => p.id !== id) }));
    showToast({
      message: t("dashboardTools.panel.removed", { title: panelTitle(removed) }),
      undo: () =>
        changeDraft((m) => {
          if (m.panels.some((p) => p.id === id)) {
            return m;
          }
          // Its row may be gone meanwhile; then it comes back outside every row.
          let back = removed;
          if (removed.rowId !== undefined && !(m.rows ?? []).some((r) => r.id === removed.rowId)) {
            const { rowId: _row, ...outside } = removed;
            back = outside;
          }
          const next = [...m.panels];
          next.splice(Math.min(at, next.length), 0, back);
          return { ...m, panels: placeInSection(next, back.id, back.grid, m.rows ?? []) };
        }),
    });
  }

  /** Once drawn, scrolls the panel in and moves focus to its menu button. */
  function focusPanelSoon(id: string) {
    window.requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(`[data-panel-id="${CSS.escape(id)}"]`);
      card?.scrollIntoView?.({ block: "nearest" });
      card?.querySelector<HTMLElement>(".panel-menu__button")?.focus();
    });
  }

  /** Focus after a panel is gone: the menu of the panel named, else the canvas' add button. */
  function focusAfterRemoval(nextId: string | undefined) {
    window.requestAnimationFrame(() => {
      const next =
        nextId === undefined
          ? null
          : document.querySelector<HTMLElement>(
              `[data-panel-id="${CSS.escape(nextId)}"] .panel-menu__button`,
            );
      (next ?? document.querySelector<HTMLElement>(".dash-canvas__add"))?.focus();
    });
  }

  function dropPanel(id: string) {
    changeDraft((m) => ({ ...m, panels: m.panels.filter((p) => p.id !== id) }));
  }

  /** Keeps the panel to paste here or into another dashboard, with what it links to. */
  function copyToClipboard(id: string) {
    const panel = modelRef.current.panels.find((p) => p.id === id);
    if (panel === undefined) {
      return;
    }
    copyPanel({
      orgId,
      panel,
      library: panel.libraryPanelId === undefined ? undefined : library[panel.libraryPanelId],
      analysis: panel.analysisId === undefined ? undefined : analyses[panel.analysisId],
    });
    showToast({
      message: t("dashboardTools.panel.copied", {
        title: panelTitle(panel),
        keys: shortcutText("panel.paste"),
      }),
    });
  }

  /** The copied panel as a new one at the end of the panels outside every row. */
  function pastePanel() {
    const entry = copiedPanel(orgId);
    if (entry === null) {
      return;
    }
    const { library: linked, analysis } = entry;
    if (linked !== undefined) {
      setExtraLibrary((current) => ({ ...current, [linked.id]: linked }));
    }
    if (analysis !== undefined) {
      setExtraAnalyses((current) => ({ ...current, [analysis.id]: analysis }));
    }
    const pasteId = newPanelId();
    changeDraft((m) => {
      const { rowId: _row, ...rest } = structuredClone(entry.panel);
      const grid = { ...rest.grid, x: 0, y: sectionBottom(m.panels, null, m.rows ?? []) };
      const panel = { ...rest, id: pasteId, grid };
      return {
        ...m,
        panels: placeInSection([...m.panels, panel], pasteId, grid, m.rows ?? []),
      };
    });
    setSelectedId(pasteId);
    focusPanelSoon(pasteId);
    showToast({
      message: t("dashboardTools.panel.pasted", { title: panelTitle(entry.panel) }),
      undo: () => dropPanel(pasteId),
    });
  }

  const editActions = !inEditMode
    ? undefined
    : {
        onEdit: (id: string) => onDisplay({ editPanel: id }),
        onDuplicate: (id: string) => duplicatePanel(id),
        onRemove: (id: string) => removePanel(id),
        onGrid: (id: string, grid: { x: number; y: number; w: number; h: number }) =>
          changeDraft((m) => {
            const panels = arrangeInSection(m.panels, id, grid, m.rows ?? []);
            // An arrange that leaves the panel where it is changes nothing.
            return panels === m.panels ? m : { ...m, panels: [...panels] };
          }),
        onCopy: (id: string) => {
          const panel = modelRef.current.panels.find((p) => p.id === id);
          if (panel !== undefined) setDialog({ kind: "copy", panel });
        },
        onRowMove: (from: number, to: number) =>
          changeDraft((m) => ({ ...m, rows: moveRow(m.rows ?? [], from, to) })),
        onRowEdit: (rowId: string) => {
          const row = (modelRef.current.rows ?? []).find((r) => r.id === rowId);
          if (row !== undefined) setDialog({ kind: "row", row });
        },
        onRowRemove: (rowId: string) => {
          const row = (modelRef.current.rows ?? []).find((r) => r.id === rowId);
          if (row !== undefined) setDialog({ kind: "removeRow", row });
        },
        onRowToggle: (rowId: string) =>
          changeDraft((m) => ({
            ...m,
            rows: (m.rows ?? []).map((r) =>
              r.id === rowId ? { ...r, collapsed: !r.collapsed } : r,
            ),
          })),
        selectedId,
        onSelect: (id: string) => setSelectedId(id),
      };
  /** Closes the inspector's drawer; focus goes back to the panel it showed. */
  function closeInspector() {
    const id = selectedId;
    setSelectedId(null);
    if (id !== null) {
      window.requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`[data-panel-id="${CSS.escape(id)}"] .panel-menu__button`)
          ?.focus(),
      );
    }
  }
  const inspector =
    editActions === undefined || selectedPanel === undefined ? null : (
      <PanelInspector
        key={selectedPanel.id}
        orgId={orgId}
        panel={selectedPanel}
        rows={rows}
        variables={model.variables}
        libraryName={
          selectedPanel.libraryPanelId === undefined
            ? undefined
            : library[selectedPanel.libraryPanelId]?.name
        }
        actions={{
          onChange: (change) =>
            changeDraft((m) => ({
              ...m,
              panels: m.panels.map((p) => (p.id === selectedPanel.id ? change(p) : p)),
            })),
          onGrid: (grid) => editActions.onGrid(selectedPanel.id, grid),
          onEdit: () => editActions.onEdit(selectedPanel.id),
          onDuplicate: () => editActions.onDuplicate(selectedPanel.id),
          onCopy: () => copyToClipboard(selectedPanel.id),
          onRemove: () => {
            // Focus moves on to the next card (or the one before), not to the page.
            const cards = [...document.querySelectorAll<HTMLElement>("[data-panel-id]")];
            const at = cards.findIndex((c) => c.dataset.panelId === selectedPanel.id);
            const nextId = (cards[at + 1] ?? cards[at - 1])?.dataset.panelId;
            setSelectedId(null);
            editActions.onRemove(selectedPanel.id);
            focusAfterRemoval(nextId);
          },
          onMakeLibrary: () => setDialog({ kind: "makeLibrary", panel: selectedPanel }),
          onClose: closeInspector,
        }}
      />
    );

  // The panel shortcuts while editing the dashboard itself: E, Ctrl+D, Ctrl+C, Ctrl+V, Delete.
  // They act on the panel whose card holds focus, else on the selected one; with neither, E
  // opens the panel under the pointer, one step from the dashboard to the editor.
  // V and I on the panel with the focus or the pointer, in the normal view and in edit mode; V
  // leaves a panel shown alone.
  usePanelViewKeys(
    editing === undefined && !onSettings && dialog === null,
    display.viewPanel === undefined ? undefined : () => onDisplay({ viewPanel: undefined }),
  );
  usePanelShortcuts(
    editActions !== undefined && editing === undefined && !onSettings && dialog === null,
    (shortcut: PanelShortcut, focusedId: string | null, hoveredId: string | null) => {
      if (editActions === undefined) {
        return false;
      }
      if (shortcut === "paste") {
        if (copiedPanel(orgId) === null) {
          return false;
        }
        pastePanel();
        return true;
      }
      const panels = modelRef.current.panels;
      const candidates =
        shortcut === "edit" ? [focusedId, selectedId, hoveredId] : [focusedId, selectedId];
      const id = candidates.find(
        (candidate) => candidate !== null && panels.some((p) => p.id === candidate),
      );
      if (id === undefined || id === null) {
        return false;
      }
      if (shortcut === "edit") {
        editActions.onEdit(id);
      } else if (shortcut === "duplicate") {
        duplicatePanel(id);
      } else if (shortcut === "copy") {
        copyToClipboard(id);
      } else {
        // Focus on the removed card, or in its inspector (which goes with it), goes on to the
        // next card (or the one before), else to the add button at the canvas' end.
        const cards = [...document.querySelectorAll<HTMLElement>("[data-panel-id]")];
        const at = cards.findIndex((c) => c.dataset.panelId === id);
        const active = document.activeElement;
        const hadFocus =
          cards[at]?.contains(active) === true ||
          (selectedId === id && active?.closest(".inspector") != null);
        const nextId = (cards[at + 1] ?? cards[at - 1])?.dataset.panelId;
        if (selectedId === id) {
          setSelectedId(null);
        }
        removePanel(id);
        if (hadFocus) {
          focusAfterRemoval(nextId);
        }
      }
      return true;
    },
  );

  async function exportJson() {
    const sources = await queryClient.fetchQuery(datasourcesQuery(orgId)).catch(() => []);
    downloadJson(model.title, buildExport(model, library, sources, analyses));
    const missing = missingAnalyses(model, analyses);
    if (missing > 0) {
      showToast({ message: t("analyses.export.missing", { count: missing }) });
    }
  }

  // Panels may set a variable the dashboard defines (a node click setting $customerId).
  const host = {
    orgId,
    userId,
    dashboardId: dashboard.id,
    linkValues: sent,
    linkRange: { from: textRange.from, to: textRange.to },
    openInExplore: (datasourceId: string, query: unknown) => {
      handOffToExplore({ datasourceId, query });
      void navigate({ to: "/explore", search: {} });
    },
    variables: {
      ...clickTargets(model.variables),
      set: (name: string, value: string) => pick(name, value),
      setMany: (name: string, list: readonly string[]) => pick(name, [...list]),
      loadedOptions: (name: string) => {
        if (model.variables.find((v) => v.name === name)?.type !== "query") {
          return undefined;
        }
        // The options the variable's picker loaded last, for this dashboard.
        const latest = queryClient
          .getQueryCache()
          .findAll({ queryKey: ["variable-options", orgId, dashboard.id, name] })
          .filter((q) => q.state.data !== undefined)
          .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)[0];
        const data = latest?.state.data as { options?: { value: string }[] } | undefined;
        return (data?.options ?? []).map((o) => o.value);
      },
    },
    // A plugin panel's `range` event, as the time picker sets a range; never into an open draft.
    ...(draft === null
      ? {
          setRange: (from: number, to: number) =>
            onRangeChange({ from: toStoredAbsolute(from), to: toStoredAbsolute(to) }),
        }
      : {}),
  };

  const gridQuery = useMemo(
    () => ({
      orgId,
      dashboardId: dashboard.id,
      range: resolved.ok ? resolved.range : { from: 0, to: 0 },
      variables: sent,
      held,
      saved: dashboard.model.variables,
      source: "stored" as const,
      run: clock.run,
      manual: clock.manual,
      live: liveOptions,
    }),
    [
      orgId,
      dashboard.id,
      resolved,
      sent,
      held,
      dashboard.model.variables,
      clock.run,
      clock.manual,
      liveOptions,
    ],
  );
  // The rail hides the annotations and the filter bar for this view of the dashboard.
  const [annotationsShown, setAnnotationsShown] = useState(true);
  const [filtersShown, setFiltersShown] = useState(true);
  const marks = annotationsShown ? annotations.marks : NO_MARKS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the React Compiler keeps this memo only with the setter listed
  const viewActions = useMemo(
    () => ({
      onView: (panelId: string) => {
        viewReturn.current = { panelId, place: pagePlace() };
        onDisplay({ viewPanel: panelId });
      },
      marks,
      onOpenMark: (mark: DashboardMark) => setDialog({ kind: "mark", mark }),
      onAnnotate: canAnnotate
        ? (panelId: string, time: number) => setDialog({ kind: "annotate", time, panelId })
        : undefined,
      // Kiosk and TV keep the browser's menu and offer no editing (D9).
      menus: display.mode === "normal",
      // From the view the editor saves the panel alone (D11); in edit mode it is edit mode's.
      onEditPanel:
        mayEdit && display.mode === "normal"
          ? (panelId: string) =>
              onDisplay({ editPanel: panelId, fromView: draftRef.current === null })
          : undefined,
      editBlocked: !mayEdit
        ? undefined
        : locked
          ? t("dashboards.panel.managed")
          : dashboard.publicLinksBlockSave
            ? t("dashboards.panel.publicShared")
            : undefined,
    }),
    [
      onDisplay,
      marks,
      canAnnotate,
      mayEdit,
      display.mode,
      locked,
      dashboard.publicLinksBlockSave,
      t,
      setDialog,
    ],
  );

  const alone =
    display.viewPanel === undefined
      ? undefined
      : model.panels.find((p) => p.id === display.viewPanel);
  const alonePanel = alone === undefined ? undefined : resolvePanel(alone, library, analyses);
  // The row of a panel shown alone puts the panel's title and actions in these places.
  const [viewHeading, setViewHeading] = useState<HTMLElement | null>(null);
  const [viewActionsSlot, setViewActionsSlot] = useState<HTMLElement | null>(null);
  const dashboardTitle = model.title === "" ? t("dashboards.untitled") : model.title;
  const leaveView = () => onDisplay({ viewPanel: undefined });
  const trail: Crumb[] = [
    { label: t("dashboards.title"), link: { to: "/dashboards", search: {} } },
    ...folderTrail(folders.data ?? [], dashboard.folderId).map((step) => ({
      label: step.name,
      link: { to: "/dashboards" as const, search: { folder: step.id } },
    })),
  ];
  // The editor's trail ends at the dashboard, which leads back to it.
  const editorTrail: Crumb[] = [
    ...trail,
    {
      label: dashboardTitle,
      link: { to: "/dashboards/$dashboardId", params: { dashboardId: dashboard.id }, search: {} },
    },
  ];
  const edited =
    editing === undefined
      ? undefined
      : viewEditing
        ? dashboard.model.panels.find((p) => p.id === editing)
        : draft === null
          ? undefined
          : isNewPanel
            ? (fresh ?? undefined)
            : draft.panels.find((p) => p.id === editing);
  const editorTitle = isNewPanel ? t("dashboards.editor.newTitle") : t("dashboards.editor.title");
  const editorView =
    editing === undefined ? null : (draft === null && !viewEditing) ||
      !resolved.ok ||
      (isNewPanel && fresh === null) ? (
      <p className="loading">{t("common.loading")}</p>
    ) : edited === undefined ? (
      <>
        <Breadcrumbs crumbs={[...editorTrail, { label: editorTitle }]} />
        <EmptyState
          icon="dashboards"
          title={t("dashboards.editor.notFound.title")}
          actions={
            <button
              type="button"
              className="button button--secondary"
              onClick={() => leaveEditor("keep")}
            >
              {t("dashboards.editor.back")}
            </button>
          }
        >
          {t("dashboards.editor.notFound.text")}
        </EmptyState>
      </>
    ) : (
      <PanelHostContext value={host}>
        <PanelEditor
          key={edited.id}
          orgId={orgId}
          dashboardId={dashboard.id}
          userId={userId}
          isNew={isNewPanel}
          panel={
            keptEditor !== undefined && keptEditor.key === editing
              ? keptEditor.panel
              : resolvePanel(edited, library, analyses)
          }
          original={isNewPanel ? undefined : resolvePanel(edited, library, analyses)}
          refresh={clock.run}
          toolbar={
            <>
              <TimeControls
                value={textRange}
                onChange={onRangeChange}
                userId={userId}
                dashboardZone={dashboardZone}
                nowDelay={model.nowDelay}
                shortcuts
                compact
              />
              <RefreshControl onRefresh={tick} busy={refreshing} compact />
            </>
          }
          // The dashboard's variables, its values shared: a choice here changes the dashboard's
          // value and re-runs the preview. Query variables read their options here as well, so a
          // panel using $region previews with a value when the editor is opened by its address.
          variablesBar={
            <VariablesBar
              orgId={orgId}
              dashboardId={dashboard.id}
              variables={model.variables}
              values={values}
              textRange={textRange}
              range={resolved.range}
              run={clock.manual}
              stored={dashboard.model.variables}
              onChange={pick}
              onOptions={noteOptions}
            />
          }
          range={resolved.range}
          variables={editorValues(edited, rows, sent)}
          stored={(() => {
            const saved = dashboard.model.panels.find((p) => p.id === edited.id);
            return saved === undefined
              ? undefined
              : resolvePanel(saved, dashboard.libraryPanels, dashboard.analyses);
          })()}
          savedVariables={dashboard.model.variables}
          crumbs={editorTrail}
          onSnapshot={(state) => {
            snapshot.current = state;
            // Kept for a reload a moment after the last change, not on every key.
            window.clearTimeout(keepTimer.current);
            keepTimer.current = window.setTimeout(keepDraft, 400);
          }}
          rows={rows}
          dashboardVariables={model.variables}
          libraryName={
            edited.libraryPanelId === undefined
              ? undefined
              : (library[edited.libraryPanelId]?.name ?? t("libraryPanels.missing"))
          }
          onMakeLibrary={(panel) => setDialog({ kind: "makeLibrary", panel })}
          analyses={analyses}
          onLinkAnalysis={(linked) =>
            setExtraAnalyses((current) => ({ ...current, [linked.id]: linked }))
          }
          otherPanels={model.panels
            .filter((p) => p.id !== edited.id)
            .map((p) => resolvePanel(p, library, analyses))}
          dashboardTeam={dashboard.ownerTeam}
          fromView={
            viewEditing
              ? {
                  dashboardTitle,
                  saveLabel:
                    edited.libraryPanelId === undefined
                      ? t("dashboards.editor.saveFromView")
                      : t("dashboards.editor.saveLibrary"),
                  saving: viewSave.isPending,
                  error: viewSaveError,
                  onSave: (panel) => {
                    setViewSaveError(null);
                    viewSave.mutate({ panel });
                  },
                  onContinueInEdit: continueInEdit,
                  onCopy: (panel) => void copyPanelJson(panel),
                }
              : undefined
          }
          // From the view, Back and Esc leave; the guard asks when something changed (D13).
          onApply={() => (viewEditing ? onDisplay({ editPanel: undefined }) : leaveEditor("apply"))}
          onDiscard={() => {
            if (snapshot.current?.changed() === true) {
              setDialog({ kind: "discardPanel", fresh: isNewPanel });
            } else {
              leaveEditor("discard");
            }
          }}
          onSave={(panel) => {
            const linked =
              panel.libraryPanelId === undefined ? undefined : library[panel.libraryPanelId];
            if (linked !== undefined && contentChanged(panel, linked)) {
              onPanelApply(panel, false);
              return;
            }
            applyPanel(linked === undefined ? panel : linkedPlace(panel), isNewPanel);
            if (isNewPanel) {
              // Part of the dashboard now: the editor goes on at the panel's own address.
              leaveMode.current = "keep";
              onDisplay({ editPanel: panel.id, replace: true });
            }
            setDialog({ kind: "save", folderId: movingTo });
          }}
        />
      </PanelHostContext>
    );
  const mode = display.mode;
  const className = [
    "dashboard",
    mode === "normal" ? "" : "dashboard--kiosk",
    mode === "tv" ? "dashboard--tv" : "",
    idle ? "dashboard--idle" : "",
    alone === undefined ? "" : "dashboard--alone",
    editing === undefined ? "" : "dashboard--editor",
  ]
    .filter((c) => c !== "")
    .join(" ");

  // Time panels share the pointer's time as the dashboard says; one store per setting.
  const sharedCursor = model.sharedCursor ?? "off";
  const crosshair = useMemo(() => createCrosshair(sharedCursor), [sharedCursor]);
  // The panels' interplay: one shared selection per set of keys the panels name.
  const interplayKeys = [...dashboardKeys(model.panels)].sort().join("\n");
  const interplay = useMemo(
    () => createInterplayStore(new Set(interplayKeys === "" ? [] : interplayKeys.split("\n"))),
    [interplayKeys],
  );
  const canAccess = mayManageAccess("dashboard", dashboard.access?.permissions, permissions);
  // "Bericht anlegen" takes the range and the values chosen here along (board Reports.dc.html).
  const dashboardReports = useDashboardReports(dashboard.id);
  const createReport = () =>
    void navigate({
      to: "/reports/new",
      search: {
        dashboard: dashboard.id,
        from: textRange.from,
        to: textRange.to,
        // "All" stays the marker: each run reads the values anew (`expand_all`). Ad hoc
        // filters are no text; a report runs with the dashboard's saved ones.
        vars: variableTexts(
          Object.fromEntries(
            Object.entries(values).filter(
              ([name]) => model.variables.find((v) => v.name === name)?.type !== "adhoc",
            ),
          ),
        ),
      },
    });
  const toolbarActions = {
    edit: () => setDraft(dashboard.model),
    leaveEdit: () => (dirty ? setDialog({ kind: "discard" }) : setDraft(null)),
    save: () => setDialog({ kind: "save", folderId: movingTo }),
    addPanel: () => addPanel(),
    addRow,
    addLibraryPanel: () => setDialog({ kind: "libraryPick" }),
    // The settings are a page of their own; saving there saves the dashboard.
    settings: () =>
      void navigate({
        to: "/dashboards/$dashboardId/settings",
        params: { dashboardId: dashboard.id },
        search: (prev) => ({ ...prev, section: undefined }),
      }),
    json: () => setDialog({ kind: "json", readOnly: draft === null }),
    exportJson: () => void exportJson(),
    share: () => setDialog({ kind: "share" }),
    copyLink: () => void copyLink(),
    saveAs: () => setDialog({ kind: "saveAs" }),
    history: () =>
      void navigate({
        to: "/dashboards/$dashboardId/versions",
        params: { dashboardId: dashboard.id },
      }),
    access: () => setDialog({ kind: "access" }),
    owner: () => setDialog({ kind: "owner" }),
    remove: () => setDialog({ kind: "delete" }),
    kiosk: () => onDisplay({ mode: "kiosk" }),
    tv: () => onDisplay({ mode: "tv" }),
    exitMode: () => onDisplay({ mode: "normal" }),
    info: () => setDialog({ kind: "info" }),
  };

  // The filter bar at the start of the toolbar: the variables and links. Ad hoc filters (P2-6)
  // join it there.
  const filters =
    !resolved.ok || !filtersShown ? null : (
      <div className="dash-filters">
        <VariablesBar
          orgId={orgId}
          dashboardId={dashboard.id}
          variables={model.variables}
          values={values}
          textRange={textRange}
          range={resolved.range}
          run={clock.manual}
          stored={draft === null ? undefined : dashboard.model.variables}
          onChange={pick}
          onOptions={noteOptions}
        />
        <DashboardLinks
          orgId={orgId}
          dashboardId={dashboard.id}
          links={model.links ?? []}
          values={sent}
          held={held}
        />
      </div>
    );

  // Without a filter bar on screen (kiosk mode, the bar hidden from the rail), query variables still read their options, so panels at "All" get their values or
  // the reason they have none instead of waiting for ever.
  const hiddenBar =
    resolved.ok && (mode === "kiosk" || filters === null) ? (
      <div hidden>
        <VariablesBar
          orgId={orgId}
          dashboardId={dashboard.id}
          variables={model.variables}
          values={values}
          textRange={textRange}
          range={resolved.range}
          run={clock.manual}
          stored={draft === null ? undefined : dashboard.model.variables}
          onChange={pick}
          onOptions={noteOptions}
        />
      </div>
    ) : null;

  // On wide screens outside kiosk and TV mode: Add opens its popover from the toolbar, and the
  // selected panel's inspector shows in a drawer over the canvas.
  const wideCanvas = wideLayout && mode === "normal";
  // Escape closes it, but not while the panel editor or the settings are open over the canvas.
  useEscapeLayer(
    wideCanvas && inspector !== null && editing === undefined && !onSettings && dialog === null,
    closeInspector,
    { blocking: false, base: true },
  );
  const pin = useDashboardPin(orgId, dashboard.id);

  /** The address of this dashboard with the time range on screen, for sharing. */
  async function copyLink() {
    const url = new URL(withBase(`/dashboards/${dashboard.id}`), window.location.origin);
    url.searchParams.set("from", textRange.from);
    url.searchParams.set("to", textRange.to);
    addHeldParams(url, dashboard.id);
    try {
      await navigator.clipboard.writeText(url.toString());
      showToast({ message: t("toolbar.share.linkCopied") });
    } catch {
      showErrorToast(t("toolbar.share.linkFailed"));
    }
  }

  const settingsView =
    editorView !== null || !onSettings ? null : (
      <DashboardSettingsPage
        key={`${settingsKey}:${settingsVersion}:${draft === null ? "saved" : "draft"}`}
        orgId={orgId}
        dashboardId={dashboard.id}
        model={model}
        version={dashboard.version}
        section={settingsSection}
        trail={editorTrail}
        canEdit={canEdit}
        unsaved={dirty}
        access={
          canAccess ? (
            <button
              type="button"
              className="button button--secondary"
              onClick={() => setDialog({ kind: "access" })}
            >
              {t("dashboards.access")}
            </button>
          ) : null
        }
        onDirtyChange={(changed) => {
          settingsDirty.current = changed;
          setSettingsChanged(changed);
        }}
        onSave={(next, base, folder) => {
          setDraft(next);
          setValues((v) => ({ ...initialVariables(next.variables), ...v }));
          setDialog({
            kind: "save",
            base,
            folderId: folder === dashboard.folderId ? undefined : folder,
            // Saved from the settings while viewing: the dashboard is viewed again after it.
            finish: draft === null,
          });
        }}
        folderId={movingTo === undefined ? dashboard.folderId : movingTo}
        onDelete={
          canDelete && !inTrash && !locked ? () => setDialog({ kind: "delete" }) : undefined
        }
        onApply={
          draft === null
            ? undefined
            : (next, folder) => {
                changeDraft(() => next);
                setPendingFolder(folder === dashboard.folderId ? undefined : folder);
                setValues((v) => ({ ...initialVariables(next.variables), ...v }));
                void navigate({
                  to: "/dashboards/$dashboardId",
                  params: { dashboardId: dashboard.id },
                  search: (prev) => ({ ...prev, section: undefined }),
                });
              }
        }
        onJson={(pending) =>
          setDialog({ kind: "json", readOnly: !canEdit, model: canEdit ? pending : undefined })
        }
      />
    );

  return (
    <div
      className={className}
      // Kiosk and TV keep the browser's menu, as they hide a panel's "…" (board ContextMenus086,
      // D9).
      data-browser-menu={mode === "normal" ? undefined : ""}
      // Tells the shortcuts help that the panel shortcuts apply here (board Shortcuts, frame 2).
      data-shortcuts={
        editActions !== undefined && editing === undefined ? "dashboardEdit" : undefined
      }
    >
      {editorView ?? settingsView ?? (
        <>
          {hiddenBar}
          {mode === "kiosk" ? (
            // Kiosk mode shows only this way out, while the pointer, a touch or a key was used
            // lately (as TV mode shows its bar); keyboard focus always shows it.
            <button
              type="button"
              className="dashboard__exit button button--secondary"
              onClick={() => onDisplay({ mode: "normal" })}
            >
              {t("dashboardTools.view.exit")}
            </button>
          ) : null}
          {mode === "normal" ? (
            <Breadcrumbs
              crumbs={
                alonePanel === undefined
                  ? [...trail, { label: dashboardTitle }]
                  : // A panel shown alone: the dashboard leads back to it, the panel is the page;
                    // on a phone its title is the top bar's (board Panels, frame 7).
                    [
                      ...trail,
                      {
                        label: dashboardTitle,
                        link: {
                          to: "/dashboards/$dashboardId",
                          params: { dashboardId: dashboard.id },
                          search: (prev: DashboardSearch) => ({ ...prev, viewPanel: undefined }),
                        },
                      },
                      {
                        label:
                          alonePanel.title === ""
                            ? t("dashboards.panel.untitled")
                            : alonePanel.title,
                      },
                    ]
              }
              extra={
                <>
                  <StarButton orgId={orgId} dashboardId={dashboard.id} compact />
                  {/* A live region, so entering edit mode and new changes are announced. */}
                  <span className="dashboard__tag-region" role="status">
                    {draft === null ? null : (
                      <span className="dashboard__tag">
                        {t("dashboards.editingTag")}
                        {dirty ? (
                          <span className="visually-hidden">
                            {`, ${t("dashboards.editingTagUnsaved")}`}
                          </span>
                        ) : null}
                      </span>
                    )}
                  </span>
                </>
              }
            />
          ) : null}
          {mode === "kiosk" ? null : (
            <DashboardToolbar
              title={dashboardTitle}
              headingId={headingId}
              mode={mode}
              editing={draft !== null}
              dirty={dirty}
              savable={dirty || rangeChanged || valuesChanged}
              can={{
                edit: canEdit,
                // Managed by files: the server refuses to trash it, so it is not offered.
                remove: canDelete && !inTrash && !locked,
                access: canAccess,
                owner: canAccess && canEdit,
                saveAs: canSaveAs,
              }}
              lockedReason={locked && mayEdit ? t("dashboards.managedLocked") : undefined}
              controls={controls}
              filters={
                managed === undefined ? (
                  filters
                ) : (
                  <div className="dash-toolbar__marked">
                    {filters}
                    <ManagedBadge record={managed} name={dashboardTitle} />
                  </div>
                )
              }
              panelView={
                alonePanel === undefined
                  ? undefined
                  : {
                      start: (
                        <>
                          <Button
                            variant="ghost"
                            icon="arrowLeft"
                            className="dash-view__back"
                            aria-label={t("dashboardTools.view.backTo", { title: dashboardTitle })}
                            onClick={leaveView}
                          >
                            <span className="dash-view__back-name truncate" title={dashboardTitle}>
                              {dashboardTitle}
                            </span>
                          </Button>
                          <div className="dash-view__heading" ref={setViewHeading} />
                        </>
                      ),
                      end: <div className="dash-view__actions" ref={setViewActionsSlot} />,
                    }
              }
              rangeError={resolved.ok ? undefined : t(`dashboards.time.error.${resolved.error}`)}
              range={textRange}
              onRange={onRangeChange}
              userId={userId}
              dashboardZone={dashboardZone}
              nowDelay={model.nowDelay}
              shortcuts={dialog === null}
              refreshSeconds={refresh}
              onRefreshSeconds={setRefresh}
              live={live}
              onLive={(next) => {
                // Turning live on again starts over after a stop (the session came back).
                if (next === "on") {
                  liveClient(orgId).restart();
                }
                setLive(next);
              }}
              refreshIntervals={model.refreshIntervals}
              onRefresh={tick}
              refreshing={refreshing}
              actions={toolbarActions}
              view={
                draft === null && mode === "normal"
                  ? {
                      filtersShown,
                      onFilters: () => setFiltersShown((shown) => !shown),
                      annotationsShown,
                      onAnnotations: () => setAnnotationsShown((shown) => !shown),
                      fullscreen: () => {
                        // Refused without a user gesture or by policy; nothing to tell then.
                        document.documentElement.requestFullscreen?.().catch(() => undefined);
                      },
                    }
                  : undefined
              }
              pin={inTrash ? undefined : pin}
              add={
                draft === null || !wideCanvas ? undefined : (
                  <AddButton
                    orgId={orgId}
                    openRequest={addRequest}
                    actions={{
                      addPanel,
                      addRow,
                      addLibraryPanel: toolbarActions.addLibraryPanel,
                      pastePanel,
                      settings: toolbarActions.settings,
                    }}
                  />
                )
              }
              reports={
                inTrash
                  ? undefined
                  : {
                      create: dashboardReports.create ? createReport : undefined,
                      open: () =>
                        void navigate({ to: "/reports", search: { dashboard: dashboard.id } }),
                      count: dashboardReports.count,
                    }
              }
            />
          )}
          {inTrash && mode === "normal" ? (
            <div className="dashboard__mode" role="status">
              <Icon name="alert" />
              <span>{t("dashboards.inTrash")}</span>
              {canDelete ? (
                <button
                  type="button"
                  className="button button--secondary button--small"
                  onClick={() => restore.mutate()}
                  disabled={restore.isPending}
                  aria-label={t("dashboards.trash.restoreNamed", { title: dashboardTitle })}
                >
                  {t("dashboards.trash.restore")}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="live-region" role="status">
            {notice === null ? null : <p className="dashboard__mode">{notice}</p>}
          </div>
          <InterplayContext value={interplay}>
            <InterplayChip />
          </InterplayContext>
          {imported && mode === "normal" && editorView === null ? (
            <LazyPiece source={IMPORT_NOTICE} props={{ dashboardId: dashboard.id }} />
          ) : null}
          {resolved.ok ? (
            alone !== undefined && alonePanel !== undefined ? (
              <div
                className="dashboard__alone"
                data-width={READING_PANELS.has(alonePanel.type) ? "reading" : "full"}
              >
                {mode === "kiosk" ? (
                  // Kiosk mode has no row: the way back stays above the panel, which keeps its
                  // header.
                  <Button className="dashboard__back" onClick={leaveView}>
                    {t("dashboardTools.view.back")}
                  </Button>
                ) : (
                  // The dashboard's variables stay, under the row (board Panels, frame 7).
                  filters
                )}
                {/* Alone too, a panel may set variables (a node click) and explore. */}
                <PanelHostContext value={host}>
                  <PanelCard
                    panel={alonePanel}
                    alone
                    viewSlots={
                      mode === "kiosk"
                        ? undefined
                        : { heading: viewHeading, actions: viewActionsSlot }
                    }
                    query={{
                      orgId,
                      dashboardId: dashboard.id,
                      range: panelRange(alone, resolved.range, now),
                      variables: editorValues(alone, rows, sent),
                      held,
                      saved: dashboard.model.variables,
                      source: "stored",
                      run: clock.run,
                      manual: clock.manual,
                      live: liveOptions,
                    }}
                    view={{ ...viewActions, values: editorValues(alone, rows, sent) }}
                  />
                </PanelHostContext>
              </div>
            ) : (
              <div className="dash-canvas">
                {model.panels.length === 0 && rows.length === 0 ? (
                  <EmptyState
                    icon="dashboards"
                    title={t("dashboards.noPanels.title")}
                    actions={
                      draft !== null ? (
                        <button
                          type="button"
                          className="button button--primary"
                          onClick={() => addPanel()}
                        >
                          {t("dashboards.addPanel")}
                        </button>
                      ) : canEdit ? (
                        <button
                          type="button"
                          className="button button--primary"
                          onClick={() => setDraft(dashboard.model)}
                        >
                          {t("dashboards.edit")}
                        </button>
                      ) : undefined
                    }
                  >
                    {canEdit ? t("dashboards.noPanels.text") : t("dashboards.noPanels.textViewer")}
                  </EmptyState>
                ) : (
                  <div className="dash-canvas__main">
                    <PanelHostContext value={host}>
                      <CrosshairContext value={crosshair}>
                        <InterplayContext value={interplay}>
                          <DashboardGrid
                            panels={model.panels}
                            rows={rows}
                            libraryPanels={library}
                            analyses={analyses}
                            now={now}
                            query={gridQuery}
                            storedPanels={dashboard.model.panels}
                            collapsed={(row) =>
                              openRows[row.id] === undefined ? row.collapsed : !openRows[row.id]
                            }
                            onToggleRow={(row) =>
                              setOpenRows((current) => {
                                const open = current[row.id] ?? !row.collapsed;
                                return { ...current, [row.id]: !open };
                              })
                            }
                            view={viewActions}
                            edit={editActions}
                          />
                        </InterplayContext>
                      </CrosshairContext>
                    </PanelHostContext>
                    {draft === null ? null : (
                      // At the end of the canvas: the toolbar's Add popover, or a new panel
                      // where the toolbar has no Add button (a phone).
                      <button
                        type="button"
                        className="dash-canvas__add"
                        onClick={() => (wideCanvas ? setAddRequest((n) => n + 1) : addPanel())}
                      >
                        <Icon name="plus" />
                        {wideCanvas ? t("dashboards.addPanelOrRow") : t("dashboards.addPanel")}
                      </button>
                    )}
                  </div>
                )}
                {wideCanvas && inspector !== null ? (
                  <div className="dash-inspector">{inspector}</div>
                ) : null}
              </div>
            )
          ) : null}
        </>
      )}
      {blocker.status === "blocked" && viewEditing && panelConflict === null ? (
        <LazyPiece
          source={LEAVE_PANEL_DIALOG}
          props={{
            title: edited === undefined ? "" : panelTitle(snapshot.current?.panel() ?? edited),
            busy: viewSave.isPending,
            error: viewSaveError,
            onStay: () => blocker.reset(),
            onDiscard: () => {
              leaveMode.current = "discard";
              blocker.proceed();
            },
            onSave: () => {
              const state = snapshot.current;
              if (state === null) {
                blocker.reset();
                return;
              }
              afterSave.current = () => blocker.proceed();
              viewSave.mutate({ panel: state.panel() });
            },
          }}
        />
      ) : null}
      {panelConflict !== null && edited !== undefined ? (
        <LazyPiece
          source={PANEL_CONFLICT_DIALOG}
          props={{
            title: panelTitle(panelConflict.mine),
            byName: panelConflict.current.updatedByName ?? null,
            version: panelConflict.current.version,
            time: resultTime(language, panelConflict.current.updatedAt),
            opened: storedPanel(edited),
            mine: storedPanel(panelConflict.mine),
            theirs: (() => {
              const theirs = panelConflict.current.model.panels.find((p) => p.id === edited.id);
              return theirs === undefined ? undefined : storedPanel(theirs);
            })(),
            busy: viewSave.isPending,
            error: viewSaveError,
            onStay: () => {
              // Back in the editor, on top of the newer version.
              setViewBase(panelConflict.current);
              setPanelConflict(null);
              afterSave.current = null;
              if (blocker.status === "blocked") {
                blocker.reset();
              }
            },
            onDiscardMine: () => {
              setPanelConflict(null);
              leaveMode.current = "discard";
              const proceed = afterSave.current;
              afterSave.current = null;
              if (proceed !== null) {
                proceed();
              } else {
                onDisplay({ editPanel: undefined });
              }
              void queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] });
            },
            onSaveMine: () => viewSave.mutate({ panel: panelConflict.mine, onTop: true }),
          }}
        />
      ) : null}
      {dialog?.kind === "discardPanel" ? (
        <ConfirmDialog
          title={t("dashboards.editor.discardTitle")}
          confirmLabel={t("dashboards.discard.confirm")}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            leaveEditor("discard");
          }}
        >
          {dialog.fresh
            ? t("dashboards.editor.discardNewText")
            : t("dashboards.editor.discardText")}
        </ConfirmDialog>
      ) : null}
      {blocker.status === "blocked" && droppingPanel ? (
        <ConfirmDialog
          title={t("dashboards.editor.discardTitle")}
          confirmLabel={t("dashboards.discard.confirm")}
          onCancel={() => blocker.reset()}
          onConfirm={() => blocker.proceed()}
          backGuard={false}
        >
          {isNewPanel ? t("dashboards.editor.discardNewText") : t("dashboards.editor.discardText")}
        </ConfirmDialog>
      ) : null}
      {leavingSettings ? (
        <ConfirmDialog
          title={t("dashboards.leave.title")}
          confirmLabel={t("dashboards.leave.confirm")}
          onCancel={() => blocker.reset()}
          backGuard={false}
          onConfirm={() => {
            // Back on the dashboard: its own unsaved changes stay.
            settingsDirty.current = false;
            blocker.proceed();
          }}
        >
          {t("dashboards.settingsPage.leaveText")}
        </ConfirmDialog>
      ) : null}
      {blocker.status === "blocked" && !droppingPanel && !leavingSettings && !viewEditing ? (
        <ConfirmDialog
          title={t("dashboards.leave.title")}
          confirmLabel={t("dashboards.leave.confirm")}
          onCancel={() => blocker.reset()}
          backGuard={false}
          onConfirm={() => {
            // Left on purpose: a reload of this dashboard later starts clean.
            writeDraft(owner, dashboard.id, null);
            settingsDirty.current = false;
            blocker.proceed();
          }}
        >
          {draft === null ? t("dashboards.settingsPage.leaveText") : t("dashboards.discard.text")}
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "json" ? (
        <JsonModelDialog
          orgId={orgId}
          // As the server stores it: linked panels as slots, nothing drawn from what they link.
          model={storedModel(dialog.model ?? model)}
          readOnly={dialog.readOnly || (draft === null && dialog.model === undefined)}
          onApply={(next) => {
            // From the settings page in view mode, applying the JSON starts edit mode.
            setDraft(next);
            setValues((v) => ({ ...initialVariables(next.variables), ...v }));
            setDialog(null);
            setSettingsKey((key) => key + 1);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "row" ? (
        <RowDialog
          row={dialog.row}
          variables={model.variables}
          onApply={(row) => {
            changeDraft((m) => ({
              ...m,
              rows: (m.rows ?? []).map((r) => (r.id === row.id ? row : r)),
            }));
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "removeRow" ? (
        <ConfirmDialog
          title={t("dashboardTools.rows.removeTitle")}
          confirmLabel={t("dashboardTools.rows.removeConfirm")}
          onCancel={() => setDialog(null)}
          onConfirm={() => removeRow(dialog.row)}
        >
          {t("dashboardTools.rows.removeText", {
            title: dialog.row.title === "" ? t("dashboardTools.rows.untitled") : dialog.row.title,
            count: panelsOf(model.panels, dialog.row.id, rows).length,
          })}
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "copy" ? (
        <CopyPanelDialog
          orgId={orgId}
          currentId={dashboard.id}
          panel={dialog.panel}
          onDone={(target) => {
            setDialog(null);
            setNotice(t("dashboardTools.copy.done", { title: target.title }));
            void queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "saveAs" ? (
        <SaveAsDialog
          orgId={orgId}
          model={model}
          folderId={dashboard.folderId}
          onSave={async ({ title, folderId }) => {
            const created = await createDashboard(orgId, { folderId, model: { ...model, title } });
            setDialog(null);
            // The changes went into the copy; this dashboard stays as it was saved.
            if (draft !== null) {
              setDraft(null);
              writeDraft(owner, dashboard.id, null);
            }
            await queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] });
            await navigate({ to: "/dashboards/$dashboardId", params: { dashboardId: created.id } });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "libraryPick" ? (
        <LibraryPickerDialog
          orgId={orgId}
          onPick={(lib) => {
            setExtraLibrary((current) => ({
              ...current,
              [lib.id]: { id: lib.id, name: lib.name, version: lib.version, model: lib.panel },
            }));
            const place = newPanel();
            applyPanel(
              linkedPlace({ ...lib.panel, id: place.id, grid: place.grid, libraryPanelId: lib.id }),
              true,
            );
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "makeLibrary" ? (
        <MakeLibraryDialog
          orgId={orgId}
          panel={dialog.panel}
          onCreate={async ({ name, folderId }) => {
            const created = await createLibraryPanel(orgId, {
              name,
              folderId,
              panel: dialog.panel,
            });
            setExtraLibrary((current) => ({
              ...current,
              [created.id]: {
                id: created.id,
                name: created.name,
                version: created.version,
                model: created.panel,
              },
            }));
            const isNew = !(draft?.panels ?? []).some((p) => p.id === dialog.panel.id);
            applyPanel(linkedPlace({ ...dialog.panel, libraryPanelId: created.id }), isNew);
            // Made from the editor: the panel now shows the library panel; the editor's own copy
            // of it must not overwrite that on the way out.
            if (editing !== undefined) {
              leaveEditor("keep");
            }
            await queryClient.invalidateQueries({ queryKey: [LIBRARY_PANELS_KEY, orgId] });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "librarySave" ? (
        <LibrarySaveDialog
          orgId={orgId}
          libraryId={dialog.panel.libraryPanelId ?? ""}
          name={library[dialog.panel.libraryPanelId ?? ""]?.name ?? dialog.panel.title}
          busy={librarySave.isPending}
          error={
            librarySave.isError
              ? isApiError(librarySave.error, "version_conflict")
                ? t("libraryPanels.changed")
                : errorMessage(t, librarySave.error)
              : undefined
          }
          onConfirm={() => librarySave.mutate({ panel: dialog.panel, isNew: dialog.isNew })}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "annotate" ? (
        <AnnotationDialog
          mode="add"
          orgId={orgId}
          dashboardId={dashboard.id}
          time={dialog.time}
          panelId={dialog.panelId}
          canWrite={canAnnotate}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "mark" ? (
        <AnnotationDialog
          mode="open"
          orgId={orgId}
          dashboardId={dashboard.id}
          mark={dialog.mark}
          canWrite={canAnnotate}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "save" && draft !== null ? (
        <SaveDialog
          busy={save.isPending}
          error={
            save.isError && !isApiError(save.error, "version_conflict")
              ? saveErrorText(t, save.error)
              : undefined
          }
          // The changes and the version both against the newest saved version; a settings page
          // opened on an older one ends in the conflict dialog, which compares all three.
          base={dashboard.model}
          draft={draft}
          version={dashboard.version}
          changed={dirty || dialog.folderId !== undefined}
          rangeChanged={rangeChanged}
          valuesChanged={valuesChanged}
          onSaveCopy={canSaveAs ? () => setDialog({ kind: "saveAs" }) : undefined}
          onSave={(message, keep) => {
            const next = withDefaults(draft, {
              range: keep.range ? textRange : undefined,
              values: keep.values
                ? Object.fromEntries(Object.entries(values).filter(([name]) => chosen.has(name)))
                : undefined,
            });
            // In the draft too, so a conflict's "overwrite" saves the same.
            if (keep.range || keep.values) setDraft(next);
            save.mutate({
              next,
              version: dialog.base ?? dashboard.version,
              message,
              folderId: dialog.folderId,
              finish: dialog.finish,
            });
          }}
          onClose={() => {
            save.reset();
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === "conflict" && draft !== null ? (
        <ConflictDialog
          base={dashboard.model}
          mine={draft}
          current={dialog.current}
          busy={save.isPending}
          error={save.isError ? saveErrorText(t, save.error) : undefined}
          onOverwrite={() =>
            save.mutate({
              next: draft,
              version: dialog.current.version,
              message: dialog.message,
              folderId: dialog.folderId,
              finish: dialog.finish,
            })
          }
          onSaveCopy={canSaveAs ? () => setDialog({ kind: "saveAs" }) : undefined}
          onTakeTheirs={() => {
            setDialog(null);
            setDraft(null);
            queryClient.setQueryData(dashboardQuery(orgId, dashboard.id).queryKey, dialog.current);
            // From the settings page: back to the dashboard, which now shows their version.
            if (onSettings) {
              void navigate({
                to: "/dashboards/$dashboardId",
                params: { dashboardId: dashboard.id },
                search: (prev) => ({ ...prev, section: undefined }),
              });
            }
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "discard" ? (
        <ConfirmDialog
          title={t("dashboards.finish.title")}
          confirmLabel={t("dashboards.discard.confirm")}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDraft(null);
            setDialog(null);
          }}
          // Finishing with changes: they can be saved on the way out too.
          primary={{
            label: t("dashboards.finish.save"),
            onClick: () => setDialog({ kind: "save", folderId: movingTo, finish: true }),
          }}
        >
          {t("dashboards.finish.text")}
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "delete" ? (
        <ConfirmDialog
          title={t("dashboards.delete.title")}
          confirmLabel={t("dashboards.delete.confirm")}
          onCancel={() => setDialog(null)}
          onConfirm={() => remove.mutate()}
          busy={remove.isPending}
          error={remove.isError ? errorMessage(t, remove.error) : undefined}
        >
          {t("dashboards.delete.text", { title: model.title })}
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "info" ? (
        <DashboardInfo
          dashboard={dashboard}
          folder={folders.data?.find((f) => f.id === dashboard.folderId)?.name}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "access" ? (
        <AccessDialog
          open
          onClose={() => setDialog(null)}
          resource={{ type: "dashboard", id: dashboard.id, name: dashboard.title }}
        />
      ) : null}
      {dialog?.kind === "share" ? (
        <LazyPiece
          source={SHARE_DIALOG}
          onLoadError={() => {
            // Closed again, with the reason; the next click on Share tries anew.
            setDialog(null);
            showErrorToast(t("dashboards.shareLoadFailed"));
          }}
          props={{
            orgId,
            dashboard: { id: dashboard.id, title: dashboardTitle },
            textRange,
            range: resolved.ok ? resolved.range : { from: now - 3_600_000, to: now },
            variables: model.variables
              .filter((variable) => variable.type !== "constant")
              .map((variable) => ({
                name: variable.name,
                label:
                  variable.label === undefined || variable.label === ""
                    ? variable.name
                    : variable.label,
                // "All" stays the marker, so a link or snapshot reads the values when it runs.
                value: values[variable.name],
                ...(variable.type === "adhoc"
                  ? { filters: decodeFilters(valueList(values[variable.name])) }
                  : {}),
              })),
            panels: model.panels.map((panel) => ({ id: panel.id, title: panel.title })),
            onClose: () => setDialog(null),
          }}
        />
      ) : null}
      {dialog?.kind === "owner" ? (
        <OwnerDialog
          orgId={orgId}
          kind="dashboards"
          id={dashboard.id}
          name={dashboard.title}
          owner={dashboard.ownerTeam}
          visibility={dashboard.teamOnly ? "team" : "shared"}
          version={dashboard.version}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {save.isError && dialog === null && !isApiError(save.error, "version_conflict") ? (
        <FormAlert>{saveErrorText(t, save.error)}</FormAlert>
      ) : null}
    </div>
  );
}
