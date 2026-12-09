import {
  type QueryObserverResult,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Breadcrumbs } from "../../components/Breadcrumbs";
import { Checkbox } from "../../components/Checkbox";
import { ContextMenu, useRowContextMenu } from "../../components/ContextMenu";
import { CutText } from "../../components/CutText";
import { EmptyState } from "../../components/EmptyState";
import { FormAlert } from "../../components/FormAlert";
import { Icon } from "../../components/Icon";
import { IconButton } from "../../components/IconButton";
import {
  LabelledSelect,
  ListSearch,
  ListToolbar,
  ListToolbarEnd,
} from "../../components/ListToolbar";
import { Page, PageActions } from "../../components/Page";
import { SegmentedControl } from "../../components/SegmentedControl";
import { STACK_ROLES } from "../../components/stackTable";
import { useI18n } from "../../i18n/i18n";
import { isComposingKey } from "../../lib/ime";
import { zoneOption } from "../../lib/timeSettings";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { useCurrentOrg, useOrgPermissions } from "../../org/useOrg";
import { useAiReadableSources } from "../ai/source/useAiReadable";
import { ConfirmDialog } from "../dashboards/ui/Dialog";
import { errorMessage } from "../dashboards/ui/errors";
import {
  DATASOURCES_KEY,
  type DatasourceSummary,
  fetchDatasourcePage,
  type Health,
  kindsQuery,
  type PluginKindInfo,
  purgeDatasource,
  restoreDatasource,
  sourceAccess,
} from "./api";
import { DataSourceDrawer, type DrawerTab } from "./DataSourceDrawer";
import { KindLabel, KindMark } from "./kindMarks";
import { ChangedCell, StatusCell, TeamCell, UsageCell } from "./listCells";
import {
  BulkBar,
  RowMenu,
  type RowMenuActions,
  useRowMenuEntries,
  useSetDefault,
  useTrash,
} from "./SourceActions";
import {
  filterSources,
  forgetHealth,
  type HealthEntry,
  healthEntry,
  healthQuery,
  isFiltered,
  KIND_GROUPS,
  type KindGroup,
  kindGroup,
  type ListFilter,
  listedTeams,
  median,
  NO_FILTER,
  needsAllPages,
  runHealthCheck,
  runHealthChecks,
  SORTS,
  type SourceStatus,
  STATUS_FILTERS,
  statusLatency,
  statusOf,
  storedStatus,
  testableIds,
} from "./sourceStatus";
import "./datasources.css";
import { dateTimeFormat } from "../../lib/regionalFormat";

const listRoute = getRouteApi("/_app/data-sources");

export function DataSourcesPage() {
  const { t } = useI18n();
  useDocumentTitle("datasources.title");
  const org = useCurrentOrg();
  const permissions = useOrgPermissions();
  const { trash } = listRoute.useSearch();
  let body = null;
  if (org === undefined) {
    body = (
      <EmptyState icon="dataSources" title={t("datasources.noOrg.title")}>
        {t("datasources.noOrg.text")}
      </EmptyState>
    );
  } else {
    // Every member may ask: the list holds the sources the caller may read or query, and the
    // trash those they may restore, through the role or a grant on the source.
    body = (
      <DataSourceList
        key={trash === true ? "trash" : "list"}
        orgId={org.id}
        trash={trash === true}
        canCreate={permissions.has("datasources:write")}
      />
    );
  }
  return (
    <Page
      title={trash === true ? t("datasources.trash.title") : t("datasources.title")}
      lead={trash === true ? t("datasources.trash.lead") : t("datasources.lead")}
    >
      <Breadcrumbs
        crumbs={
          trash === true
            ? [
                { label: t("datasources.title"), link: { to: "/data-sources", search: {} } },
                { label: t("datasources.trash.title") },
              ]
            : [{ label: t("datasources.title") }]
        }
      />
      {body}
    </Page>
  );
}

function DataSourceList({
  orgId,
  trash,
  canCreate,
}: {
  orgId: string;
  trash: boolean;
  /** Adding a source needs the org-wide `datasources:write`; a grant is always on one source. */
  canCreate: boolean;
}) {
  const { dateLocale, t, language, timeZone } = useI18n();
  const permissions = useOrgPermissions();
  const queryClient = useQueryClient();
  const list = useInfiniteQuery({
    queryKey: [DATASOURCES_KEY, orgId, trash ? "trash" : "list"],
    queryFn: ({ pageParam, signal }) =>
      fetchDatasourcePage(orgId, { cursor: pageParam, trash }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const kinds = useQuery(kindsQuery(orgId));
  // Every kind the server offers (its registry), for the empty list's text.
  const names = (kinds.isSuccess ? kinds.data : []).map((kind) => kind.name);
  const restore = useMutation({
    mutationFn: (id: string) => restoreDatasource(orgId, id),
    onSuccess: async (_, id) => {
      forgetHealth(queryClient, orgId, id);
      await queryClient.invalidateQueries({ queryKey: [DATASOURCES_KEY, orgId] });
    },
  });
  // The source the confirmation asks about, before it is deleted for good.
  const [purging, setPurging] = useState<DatasourceSummary | null>(null);
  const purge = useMutation({
    mutationFn: (id: string) => purgeDatasource(orgId, id),
    onSuccess: async (_, id) => {
      forgetHealth(queryClient, orgId, id);
      setPurging(null);
      await queryClient.invalidateQueries({ queryKey: [DATASOURCES_KEY, orgId] });
    },
  });
  const kindName = (kind: string) => kinds.data?.find((k) => k.kind === kind)?.name ?? kind;
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const accessOf = (source: DatasourceSummary) => sourceAccess(source.access, permissions);
  // The trash lists what the caller may restore: offer it to those who may change a source.
  const canSeeTrash = canCreate || items.some((source) => accessOf(source).write);
  const dateFormat = dateTimeFormat(dateLocale, {
    dateStyle: "medium",
    ...zoneOption(timeZone),
  });

  const toolbar = trash ? (
    <div className="toolbar">
      <Link to="/data-sources" search={{}} className="back-link">
        <Icon name="back" />
        {t("datasources.trash.back")}
      </Link>
    </div>
  ) : canCreate || canSeeTrash ? (
    <div className="toolbar ds-actions">
      {/* The main action last, on the right, as on the blueprint; one row on phones too. */}
      <Link
        to="/data-sources"
        search={{ trash: true }}
        className="button button--ghost"
        title={t("datasources.trash.link")}
      >
        <Icon name="trash" />
        <span className="ds-actions__quiet">{t("datasources.trash.link")}</span>
      </Link>
      {canCreate ? (
        <Link to="/data-sources/new" search={{}} className="button button--primary">
          <Icon name="plus" />
          {t("datasources.add")}
        </Link>
      ) : null}
    </div>
  ) : null;

  if (list.isPending) {
    return <p className="loading">{t("common.loading")}</p>;
  }
  if (list.isError) {
    return <FormAlert>{errorMessage(t, list.error)}</FormAlert>;
  }
  if (items.length === 0) {
    return (
      <>
        <PageActions>{toolbar}</PageActions>
        {trash ? (
          <EmptyState icon="trash" title={t("datasources.trash.empty")}>
            {t("datasources.trash.emptyText")}
          </EmptyState>
        ) : (
          <EmptyState
            icon="dataSources"
            title={t("datasources.empty.title")}
            actions={
              canCreate ? (
                <Link to="/data-sources/new" search={{}} className="button button--secondary">
                  <Icon name="plus" />
                  {t("datasources.empty.addFirst")}
                </Link>
              ) : undefined
            }
          >
            {!canCreate
              ? t("datasources.empty.textReadOnly")
              : names.length === 0
                ? t("datasources.empty.text")
                : t("datasources.empty.textKinds", {
                    kinds: new Intl.ListFormat(language, { type: "conjunction" }).format(names),
                  })}
          </EmptyState>
        )}
      </>
    );
  }
  const more = list.hasNextPage ? (
    <button
      type="button"
      className="button button--secondary ds-list__more"
      onClick={() => void list.fetchNextPage()}
      disabled={list.isFetchingNextPage}
    >
      {t("datasources.loadMore")}
    </button>
  ) : null;
  if (trash) {
    return (
      <div className="ds-list">
        <FormAlert>{restore.isError ? errorMessage(t, restore.error) : null}</FormAlert>
        <PageActions>{toolbar}</PageActions>
        <TrashTable
          items={items}
          kindName={kindName}
          date={(source) => dateFormat.format(source.deletedAt ?? 0)}
          purgeDate={(source) =>
            source.purgeAt === undefined ? null : dateFormat.format(source.purgeAt)
          }
          onRestore={(id) => restore.mutate(id)}
          onPurge={setPurging}
        />
        {more}
        {purging === null ? null : (
          <ConfirmDialog
            title={t("datasources.purge.title")}
            confirmLabel={t("datasources.purge.confirm")}
            onCancel={() => {
              purge.reset();
              setPurging(null);
            }}
            onConfirm={() => purge.mutate(purging.id)}
            busy={purge.isPending}
            error={purge.isError ? errorMessage(t, purge.error) : undefined}
          >
            {t("datasources.purge.text", { name: purging.name })}
          </ConfirmDialog>
        )}
      </div>
    );
  }
  return (
    <div className="ds-list">
      <PageActions>{toolbar}</PageActions>
      <SourceOverview
        orgId={orgId}
        items={items}
        kindName={kindName}
        shapesOf={(kind) => kinds.data?.find((k) => k.kind === kind)?.shapes ?? []}
        pluginOf={(kind) => kinds.data?.find((k) => k.kind === kind)?.plugin}
        added={(source) => dateFormat.format(source.createdAt)}
        more={more}
        partial={list.hasNextPage}
        loadingMore={list.isFetchingNextPage}
        onNeedAll={() => {
          if (list.hasNextPage && !list.isFetchingNextPage) {
            void list.fetchNextPage();
          }
        }}
      />
    </div>
  );
}

/** The trash: name, kind, when it was deleted, and restore. */
function TrashTable({
  items,
  kindName,
  date,
  purgeDate,
  onRestore,
  onPurge,
}: {
  items: readonly DatasourceSummary[];
  kindName: (kind: string) => string;
  date: (source: DatasourceSummary) => string;
  /** When the source goes for good, from the server's trash retention. */
  purgeDate: (source: DatasourceSummary) => string | null;
  onRestore: (id: string) => void;
  onPurge: (source: DatasourceSummary) => void;
}) {
  const { t } = useI18n();
  const dateLabel = t("datasources.column.deleted");
  return (
    <table className="data-table data-table--stack" {...STACK_ROLES.table}>
      <thead {...STACK_ROLES.rowgroup}>
        <tr {...STACK_ROLES.row}>
          <th scope="col" {...STACK_ROLES.columnheader}>
            {t("datasources.column.name")}
          </th>
          <th scope="col" {...STACK_ROLES.columnheader}>
            {t("datasources.column.kind")}
          </th>
          <th scope="col" {...STACK_ROLES.columnheader}>
            {dateLabel}
          </th>
          <th scope="col" {...STACK_ROLES.columnheader}>
            <span className="visually-hidden">{t("datasources.column.actions")}</span>
          </th>
        </tr>
      </thead>
      <tbody {...STACK_ROLES.rowgroup}>
        {items.map((source) => (
          <tr key={source.id} {...STACK_ROLES.row}>
            <td {...STACK_ROLES.cell}>{source.name}</td>
            <td {...STACK_ROLES.cell} data-label={t("datasources.column.kind")}>
              <KindLabel kind={source.kind} name={kindName(source.kind)} />
            </td>
            <td {...STACK_ROLES.cell} data-label={dateLabel}>
              {date(source)}
              {purgeDate(source) === null ? null : (
                <span className="ds-trash__purge">
                  {t("datasources.trash.purgeOn", { date: purgeDate(source) ?? "" })}
                </span>
              )}
            </td>
            <td {...STACK_ROLES.cell} className="data-table__actions">
              <button
                type="button"
                className="button button--secondary button--small"
                onClick={() => onRestore(source.id)}
                aria-label={t("datasources.restoreNamed", { name: source.name })}
              >
                {t("datasources.restore")}
              </button>
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={() => onPurge(source)}
                aria-label={t("datasources.purgeNamed", { name: source.name })}
              >
                {t("datasources.purge")}
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The list as on the blueprint: status tiles, search and filters, the table with each source's
 * status and latency, and a side panel for the selected source. Status comes from connection
 * tests run on request (one row, the panel, or all at once); the server keeps no history yet.
 */
function SourceOverview({
  orgId,
  items,
  kindName,
  shapesOf,
  pluginOf,
  added,
  more,
  partial,
  loadingMore,
  onNeedAll,
}: {
  orgId: string;
  items: readonly DatasourceSummary[];
  kindName: (kind: string) => string;
  shapesOf: (kind: string) => readonly ("frame" | "documents" | "graph" | "trace")[];
  /** A plugin kind's plugin, for its neutral publisher badge. */
  pluginOf: (kind: string) => PluginKindInfo | undefined;
  added: (source: DatasourceSummary) => string;
  more: ReactNode;
  /** More pages exist: counts and filters cover the loaded rows only. */
  partial: boolean;
  loadingMore: boolean;
  /** Loads the next page; called while a filter or sort needs every source. */
  onNeedAll: () => void;
}) {
  const { dateLocale, t, language, timeZone } = useI18n();
  const permissions = useOrgPermissions();
  const queryClient = useQueryClient();
  const changedFormat = dateTimeFormat(dateLocale, {
    dateStyle: "medium",
    timeStyle: "short",
    ...zoneOption(timeZone),
  });
  const ids = {
    drawer: useId(),
    check: useId(),
  };
  // Sources open to AI carry a badge, only while AI is usable.
  const aiReadable = useAiReadableSources(orgId);
  const [filter, setFilter] = useState<ListFilter>(NO_FILTER);
  const [selected, setSelected] = useState<string | null>(null);
  // The tab the side panel opens on: "Share" in a row's menu opens it on access.
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("overview");
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [testingAll, setTestingAll] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const drawerHeading = useRef<HTMLDivElement>(null);
  const detailButtons = useRef(new Map<string, HTMLButtonElement>());
  // Aborted when the page is left: "Test all" starts no further tests then.
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => controller.abort();
  }, []);

  // A filter or a sort over a partly loaded list would leave out or misplace the rest: load
  // every page while one is set, a page at a time.
  const wantAll = needsAllPages(filter);
  useEffect(() => {
    if (wantAll && partial && !loadingMore) {
      onNeedAll();
    }
  }, [wantAll, partial, loadingMore, onNeedAll]);

  const combine = useCallback(
    (results: readonly QueryObserverResult<Health, Error>[]) =>
      new Map(
        results.map((result, index): [string, HealthEntry | undefined] => [
          items[index]?.id ?? "",
          healthEntry(result),
        ]),
      ),
    [items],
  );
  const entries = useQueries({
    queries: items.map((source) => healthQuery(orgId, source.id)),
    combine,
  });
  const byId = new Map(items.map((source) => [source.id, source]));
  const lastTestOf = (id: string) => byId.get(id)?.details?.lastTest;
  const statusById = (id: string): SourceStatus => storedStatus(entries.get(id), lastTestOf(id));
  const accessOf = (source: DatasourceSummary) => sourceAccess(source.access, permissions);
  const testable = testableIds(items, accessOf);
  const rows = filterSources(items, filter, kindName, statusById, language);
  const current = items.find((source) => source.id === selected);
  const teams = listedTeams(items, language);
  // The selection keeps to the shown rows: a filter hides nothing that stays selected.
  const chosen = rows.filter((source) => checked.has(source.id));
  const trash = useTrash(orgId);
  const setDefault = useSetDefault(orgId);
  const rowEntries = useRowMenuEntries();
  const actionsOf = (source: DatasourceSummary): RowMenuActions => ({
    onTest: () => void testOne(source),
    onShare: () => select(source.id, "access"),
    onDefault: (isDefault) => void setDefault(source, isDefault),
    onTrash: () => {
      void trash([source]).then((done) => {
        if (done && source.id === selected) {
          setSelected(null);
        }
      });
    },
  });
  // A row's "…" on a right click, a long press or the menu key (board ContextMenus086, frame 6).
  const rowMenu = useRowContextMenu((id) => {
    const source = rows.find((each) => each.id === id);
    return source === undefined
      ? null
      : { title: source.name, entries: rowEntries(source, accessOf(source), actionsOf(source)) };
  });

  async function testAll(ids: readonly string[] = testable) {
    const signal = leaving.current?.signal;
    setTestingAll(true);
    setAnnouncement("");
    await runHealthChecks(queryClient, orgId, ids, signal === undefined ? {} : { signal });
    if (signal?.aborted === true) {
      return;
    }
    setTestingAll(false);
    setAnnouncement(t("datasources.testAll.done", { count: ids.length }));
  }

  function toggle(id: string, on: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  /** One test; its outcome goes to the page's one live region. */
  async function testOne(source: DatasourceSummary) {
    setAnnouncement("");
    await runHealthCheck(queryClient, orgId, source.id);
    const state = queryClient.getQueryState(healthQuery(orgId, source.id).queryKey);
    if (state === undefined || leaving.current?.signal.aborted === true) {
      return;
    }
    const status = statusOf(healthEntry(state));
    setAnnouncement(
      t("datasources.testOne.done", {
        name: source.name,
        status: t(`datasources.status.${status}`),
      }),
    );
  }

  function select(id: string, tab: DrawerTab = "overview") {
    setSelected(id);
    setDrawerTab(tab);
    // The panel follows the table (below it on narrow screens): bring the reader along.
    requestAnimationFrame(() => {
      const panel = drawerHeading.current;
      // Not when the reader already moved on into the panel (a tab clicked before this frame).
      if (panel !== null && !panel.contains(document.activeElement)) {
        panel.querySelector("h2")?.focus();
      }
    });
  }

  function close() {
    const id = selected;
    setSelected(null);
    if (id !== null) {
      requestAnimationFrame(() => detailButtons.current.get(id)?.focus());
    }
  }

  function onRowClick(event: MouseEvent<HTMLTableRowElement>, id: string) {
    // Links, buttons and the checkbox (with the label around it) in the row do their own thing.
    if ((event.target as HTMLElement).closest("a, button, input, label") !== null) {
      return;
    }
    select(id);
  }

  const groupCounts = new Map<KindGroup, number>();
  for (const source of items) {
    const group = kindGroup(source.kind);
    groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1);
  }

  return (
    <>
      <StatusTiles
        items={items}
        statusById={statusById}
        entries={entries}
        partial={partial}
        status={filter.status}
        onStatus={(status) =>
          setFilter((prev) => ({ ...prev, status: prev.status === status ? "all" : status }))
        }
      />
      <div className="ds-filters">
        <ListToolbar className="ds-toolbar" label={t("datasources.filter.label")}>
          <ListSearch
            label={t("datasources.search")}
            value={filter.search}
            onChange={(search) => setFilter((prev) => ({ ...prev, search }))}
          />
          {teams.length > 0 ? (
            <LabelledSelect
              label={t("datasources.filter.team")}
              value={filter.team}
              onChange={(team) => setFilter((prev) => ({ ...prev, team }))}
            >
              <option value="all">{t("datasources.filter.allTeams")}</option>
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
            </LabelledSelect>
          ) : null}
          <LabelledSelect
            label={t("datasources.filter.status")}
            value={filter.status}
            onChange={(value) => {
              const status = STATUS_FILTERS.find((candidate) => candidate === value) ?? "all";
              setFilter((prev) => ({ ...prev, status }));
            }}
          >
            <option value="all">{t("datasources.filter.all")}</option>
            {STATUS_FILTERS.map((status) => (
              <option key={status} value={status}>
                {t(`datasources.status.${status}`)}
              </option>
            ))}
          </LabelledSelect>
          <LabelledSelect
            label={t("datasources.sort.label")}
            value={filter.sort}
            onChange={(value) => {
              const sort = SORTS.find((candidate) => candidate === value) ?? "name";
              setFilter((prev) => ({ ...prev, sort }));
            }}
          >
            {SORTS.map((sort) => (
              <option key={sort} value={sort}>
                {t(`datasources.sort.${sort}`)}
              </option>
            ))}
          </LabelledSelect>
          {testable.length > 0 ? (
            <ListToolbarEnd>
              <button
                type="button"
                className="button button--secondary"
                onClick={() => void testAll()}
                aria-busy={testingAll || undefined}
                disabled={testingAll}
              >
                <Icon name="refresh" />
                {testingAll ? t("datasources.health.testing") : t("datasources.testAll.label")}
              </button>
            </ListToolbarEnd>
          ) : null}
        </ListToolbar>
        <div className="ds-filters__row">
          {/* Its own cell: the control measures this cell to know when to stack. */}
          <div className="ds-groups">
            <SegmentedControl<"all" | KindGroup>
              label={t("datasources.column.kind")}
              value={filter.group}
              options={(["all", ...KIND_GROUPS] as const)
                .filter((group) => group === "all" || (groupCounts.get(group) ?? 0) > 0)
                .map((group) => ({
                  value: group,
                  label: (
                    <>
                      {t(`datasources.group.${group}`)}{" "}
                      <span className="ds-groups__count">
                        {group === "all" ? items.length : groupCounts.get(group)}
                      </span>
                    </>
                  ),
                }))}
              onChange={(group) => setFilter((prev) => ({ ...prev, group }))}
            />
          </div>
          <p className="ds-filters__count">
            <span>
              {t("datasources.filter.shown", {
                shown: rows.length,
                total: partial
                  ? t("datasources.tiles.atLeast", { count: items.length })
                  : items.length,
              })}
            </span>
            {isFiltered(filter) ? (
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={() => setFilter((prev) => ({ ...NO_FILTER, sort: prev.sort }))}
              >
                {t("datasources.filter.reset")}
              </button>
            ) : null}
          </p>
        </div>
      </div>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
      <div className={current === undefined ? "ds-layout" : "ds-layout ds-layout--drawer"}>
        <div className="ds-layout__main">
          {chosen.length > 0 ? (
            <BulkBar
              orgId={orgId}
              selected={chosen}
              total={rows.length}
              accessOf={accessOf}
              testing={testingAll}
              onTest={() => void testAll(chosen.map((source) => source.id))}
              onClear={() => setChecked(new Set())}
            />
          ) : null}
          {rows.length === 0 ? (
            <EmptyState icon="search" title={t("datasources.filter.none")}>
              {partial ? t("datasources.filter.noneLoading") : t("datasources.filter.noneText")}
            </EmptyState>
          ) : (
            <div className="ds-table-frame">
              <ContextMenu {...rowMenu.props} />
              <table
                className="data-table data-table--stack ds-table"
                {...STACK_ROLES.table}
                {...rowMenu.trigger}
              >
                {/* Fixed widths per column (datasources.css): long names and paths are cut. */}
                <colgroup>
                  <col className="ds-table__col-check" />
                  <col />
                  <col className="ds-table__col-kind" />
                  <col className="ds-table__col-team" />
                  <col className="ds-table__col-status" />
                  <col className="ds-table__col-used" />
                  <col className="ds-table__col-changed" />
                  <col className="ds-table__col-actions" />
                </colgroup>
                <thead {...STACK_ROLES.rowgroup}>
                  <tr {...STACK_ROLES.row}>
                    <th scope="col" className="ds-table__check" {...STACK_ROLES.columnheader}>
                      <label className="check-target" htmlFor={`${ids.check}-all`}>
                        <Checkbox
                          id={`${ids.check}-all`}
                          aria-label={t("datasources.select.all")}
                          checked={chosen.length > 0 && chosen.length === rows.length}
                          indeterminate={chosen.length > 0 && chosen.length < rows.length}
                          onChange={(event) => {
                            const on = event.currentTarget.checked;
                            setChecked(on ? new Set(rows.map((source) => source.id)) : new Set());
                          }}
                        />
                      </label>
                    </th>
                    <th scope="col" {...STACK_ROLES.columnheader}>
                      {t("datasources.column.name")}
                    </th>
                    <th scope="col" {...STACK_ROLES.columnheader}>
                      {t("datasources.column.kind")}
                    </th>
                    <th scope="col" {...STACK_ROLES.columnheader}>
                      {t("datasources.column.team")}
                    </th>
                    <th scope="col" {...STACK_ROLES.columnheader}>
                      {t("datasources.column.status24")}
                    </th>
                    <th scope="col" {...STACK_ROLES.columnheader}>
                      {t("datasources.column.usedIn")}
                    </th>
                    <th scope="col" {...STACK_ROLES.columnheader}>
                      {t("datasources.column.changed")}
                    </th>
                    <th scope="col" {...STACK_ROLES.columnheader}>
                      <span className="visually-hidden">{t("datasources.column.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody {...STACK_ROLES.rowgroup}>
                  {rows.map((source) => {
                    const access = accessOf(source);
                    const entry = entries.get(source.id);
                    const details = source.details;
                    const isSelected = source.id === selected;
                    return (
                      <tr
                        key={source.id}
                        {...STACK_ROLES.row}
                        {...rowMenu.row(source.id)}
                        aria-selected={isSelected}
                        onClick={(event) => onRowClick(event, source.id)}
                      >
                        <td {...STACK_ROLES.cell} className="ds-table__check">
                          <label className="check-target" htmlFor={`${ids.check}-${source.id}`}>
                            <Checkbox
                              id={`${ids.check}-${source.id}`}
                              aria-label={t("datasources.select.one", { name: source.name })}
                              checked={checked.has(source.id)}
                              onChange={(event) => toggle(source.id, event.currentTarget.checked)}
                            />
                          </label>
                        </td>
                        <td {...STACK_ROLES.cell}>
                          <span className="ds-table__name">
                            <KindMark
                              kind={source.kind}
                              small
                              name={
                                pluginOf(source.kind) === undefined
                                  ? undefined
                                  : kindName(source.kind)
                              }
                            />
                            <span className="ds-cell ds-table__name-text">
                              {access.write ? (
                                <Link
                                  to="/data-sources/$datasourceId"
                                  params={{ datasourceId: source.id }}
                                  className="ds-table__link"
                                >
                                  <CutText text={source.name} className="ds-table__cut" />
                                </Link>
                              ) : (
                                <CutText text={source.name} className="ds-table__cut" />
                              )}
                              {details?.address === undefined ? null : (
                                <CutText text={details.address} className="ds-table__address" />
                              )}
                            </span>
                          </span>
                        </td>
                        <td {...STACK_ROLES.cell} data-label={t("datasources.column.kind")}>
                          <span className="ds-table__kind">
                            <span>{kindName(source.kind)}</span>
                            <span className="ds-table__tags">
                              {pluginOf(source.kind) === undefined ? (
                                <span className="ds-tag">
                                  {t(`datasources.tag.${kindGroup(source.kind)}`)}
                                </span>
                              ) : (
                                <span className="ds-tag">
                                  {t("datasources.plugin.badge", {
                                    publisher:
                                      pluginOf(source.kind)?.publisher ??
                                      t("datasources.plugin.noPublisher"),
                                  })}
                                </span>
                              )}
                              {aiReadable.has(source.id) ? (
                                <span className="ds-tag">{t("ai.source.badge")}</span>
                              ) : null}
                              {source.isDefault === true ? (
                                <span className="ds-tag">{t("datasources.default.badge")}</span>
                              ) : null}
                              {details?.tlsSkipVerify === true ? (
                                <span
                                  className="ds-tag"
                                  title={t("datasources.tlsTrust.badgeTitle")}
                                >
                                  {t("datasources.tlsTrust.badge")}
                                </span>
                              ) : null}
                            </span>
                          </span>
                        </td>
                        <td {...STACK_ROLES.cell} data-label={t("datasources.column.team")}>
                          <TeamCell teams={details?.teams} />
                        </td>
                        <td {...STACK_ROLES.cell} data-label={t("datasources.column.status24")}>
                          {access.query || details?.lastTest !== undefined ? (
                            <StatusCell
                              status={statusById(source.id)}
                              latencyMs={statusLatency(entry, details?.lastTest)}
                              points={details?.latency ?? []}
                            />
                          ) : (
                            <span className="data-table__muted">
                              {t("datasources.status.noQuery")}
                            </span>
                          )}
                        </td>
                        <td {...STACK_ROLES.cell} data-label={t("datasources.column.usedIn")}>
                          {details === undefined ? (
                            <span className="data-table__muted">–</span>
                          ) : (
                            <UsageCell usedIn={details.usedIn} lastUsedAt={details.lastUsedAt} />
                          )}
                        </td>
                        <td
                          {...STACK_ROLES.cell}
                          className="ds-table__date"
                          data-label={t("datasources.column.changed")}
                        >
                          <ChangedCell
                            updatedAt={details?.updatedAt ?? source.createdAt}
                            updatedBy={details?.updatedBy}
                            date={(at) => changedFormat.format(at)}
                          />
                        </td>
                        <td {...STACK_ROLES.cell} className="data-table__actions">
                          <IconButton
                            icon="chevron"
                            label={t("datasources.detailsNamed", { name: source.name })}
                            className="ds-table__details"
                            aria-expanded={isSelected}
                            aria-controls={isSelected ? ids.drawer : undefined}
                            ref={(button) => {
                              if (button === null) {
                                detailButtons.current.delete(source.id);
                              } else {
                                detailButtons.current.set(source.id, button);
                              }
                            }}
                            onClick={() => (isSelected ? close() : select(source.id))}
                          />
                          <RowMenu source={source} access={access} {...actionsOf(source)} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {more}
        </div>
        {current === undefined ? null : (
          // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the panel; the controls inside take the keys
          <div
            id={ids.drawer}
            ref={drawerHeading}
            className="ds-layout__drawer"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !isComposingKey(event)) {
                event.stopPropagation();
                close();
              }
            }}
          >
            <DataSourceDrawer
              key={current.id}
              orgId={orgId}
              source={current}
              kindName={kindName(current.kind)}
              shapes={shapesOf(current.kind)}
              added={added(current)}
              access={accessOf(current)}
              entry={entries.get(current.id)}
              status={statusById(current.id)}
              latencyMs={statusLatency(entries.get(current.id), current.details?.lastTest)}
              initialTab={drawerTab}
              onTest={() => void testOne(current)}
              onClose={close}
            />
          </div>
        )}
      </div>
    </>
  );
}

/**
 * Four tiles over the list: how many sources, and how many answered, answered slowly or failed
 * in the last tests. The status tiles also filter the list by their status.
 */
function StatusTiles({
  items,
  statusById,
  entries,
  partial,
  status,
  onStatus,
}: {
  items: readonly DatasourceSummary[];
  statusById: (id: string) => SourceStatus;
  entries: ReadonlyMap<string, HealthEntry | undefined>;
  partial: boolean;
  status: ListFilter["status"];
  onStatus: (status: "connected" | "slow" | "unreachable") => void;
}) {
  const { t } = useI18n();
  const kindCount = new Set(items.map((source) => source.kind)).size;
  const of = (wanted: SourceStatus) => items.filter((source) => statusById(source.id) === wanted);
  const connected = of("connected");
  const slow = of("slow");
  const unreachable = of("unreachable");
  const tested = items.filter(
    (source) => !["untested", "testing"].includes(statusById(source.id)),
  ).length;
  const latency = (source: DatasourceSummary) =>
    statusLatency(entries.get(source.id), source.details?.lastTest) ?? 0;
  const middle = median([...connected, ...slow].map(latency));
  const firstSlow = slow[0];
  const firstDown = unreachable[0];
  const untested = t("datasources.tiles.untested");

  const tiles = [
    {
      status: "connected" as const,
      count: connected.length,
      note: middle === null ? untested : t("datasources.tiles.median", { ms: Math.round(middle) }),
    },
    {
      status: "slow" as const,
      count: slow.length,
      note:
        firstSlow === undefined
          ? tested === 0
            ? untested
            : t("datasources.tiles.slowNone")
          : t("datasources.tiles.slowFirst", {
              name: firstSlow.name,
              ms: Math.round(latency(firstSlow)),
            }),
    },
    {
      status: "unreachable" as const,
      count: unreachable.length,
      note:
        firstDown === undefined
          ? tested === 0
            ? untested
            : t("datasources.tiles.downNone")
          : firstDown.name,
    },
  ];

  return (
    <section className="ds-tiles" aria-label={t("datasources.tiles.label")}>
      <div className="ds-tile">
        <span className="ds-tile__label">{t("datasources.tiles.sources")}</span>
        <span className="ds-tile__value">
          {partial ? t("datasources.tiles.atLeast", { count: items.length }) : items.length}
        </span>
        <span className="ds-tile__note">
          {kindCount === 1
            ? t("datasources.tiles.kindOne", { count: kindCount })
            : t("datasources.tiles.kindMany", { count: kindCount })}
        </span>
      </div>
      {tiles.map((tile) => (
        <button
          key={tile.status}
          type="button"
          className="ds-tile ds-tile--button"
          aria-pressed={status === tile.status}
          onClick={() => onStatus(tile.status)}
        >
          <span className="ds-tile__label">
            <span className="ds-status" data-status={tile.status}>
              <span className="ds-status__dot" aria-hidden="true" />
              <span>{t(`datasources.status.${tile.status}`)}</span>
            </span>
          </span>
          <span className="ds-tile__value">{tested === 0 ? "–" : tile.count}</span>
          <span className="ds-tile__note">{tile.note}</span>
        </button>
      ))}
    </section>
  );
}
