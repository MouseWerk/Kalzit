import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { isApiError } from "../../api/client";
import { Breadcrumbs, folderTrail } from "../../components/Breadcrumbs";
import { EmptyState } from "../../components/EmptyState";
import { FormAlert } from "../../components/FormAlert";
import { Icon } from "../../components/Icon";
import { Page } from "../../components/Page";
import { STACK_ROLES } from "../../components/stackTable";
import { useI18n } from "../../i18n/i18n";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { useCurrentOrg, useOrgPermissions } from "../../org/useOrg";
import {
  DASHBOARDS_KEY,
  type DashboardVersion,
  dashboardQuery,
  fetchVersionModel,
  fetchVersions,
  foldersQuery,
  restoreVersion,
} from "./api";
import "./dashboards.css";
import { dateTimeFormat } from "../../lib/regionalFormat";
import { zoneOption } from "../../lib/timeSettings";
import { type Change, diffModels } from "./diff";
import type { DashboardModel } from "./model";
import { changeText } from "./SaveDialogs";
import { ConfirmDialog } from "./ui/Dialog";
import { errorMessage } from "./ui/errors";

const versionsRoute = getRouteApi("/_app/dashboards/$dashboardId/versions");

export function VersionsPage() {
  const { t } = useI18n();
  useDocumentTitle("dashboards.history.title");
  const org = useCurrentOrg();
  return (
    <Page title={t("dashboards.history.title")} lead={t("dashboards.history.lead")}>
      {org === undefined ? null : <RoutedVersions orgId={org.id} />}
    </Page>
  );
}

function RoutedVersions({ orgId }: { orgId: string }) {
  const { dashboardId } = versionsRoute.useParams();
  return <VersionHistory orgId={orgId} dashboardId={dashboardId} />;
}

/**
 * Every saved version of a dashboard with compare and restore: the history page, and inline in
 * the dashboard's settings (`embedded`, without the page's way back).
 */
export function VersionHistory({
  orgId,
  dashboardId,
  embedded = false,
  unsaved = false,
}: {
  orgId: string;
  dashboardId: string;
  embedded?: boolean;
  /** The dashboard has unsaved changes here; restoring drops them, so the question says so. */
  unsaved?: boolean;
}) {
  const { t, dateLocale, timeZone } = useI18n();
  const permissions = useOrgPermissions();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const dashboard = useQuery(dashboardQuery(orgId, dashboardId));
  // For the breadcrumbs, as on the dashboard; without folders:read the trail starts at the list.
  const folders = useQuery({
    ...foldersQuery(orgId),
    enabled: !embedded && permissions.has("folders:read"),
  });
  const versions = useInfiniteQuery({
    queryKey: [DASHBOARDS_KEY, orgId, "versions", dashboardId],
    queryFn: ({ pageParam, signal }) => fetchVersions(orgId, dashboardId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const [confirm, setConfirm] = useState<DashboardVersion | null>(null);
  const [compare, setCompare] = useState<number | null>(null);
  const restore = useMutation({
    // Always names the version the user saw; restore is only offered once it is known.
    mutationFn: ({ version, seen }: { version: number; seen: number }) =>
      restoreVersion(orgId, dashboardId, version, seen),
    onSuccess: async () => {
      setConfirm(null);
      await queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] });
      await navigate({ to: "/dashboards/$dashboardId", params: { dashboardId }, search: {} });
    },
    // Saved by someone else meanwhile: the dialog says so, and the list shows the new version.
    onError: () => void queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] }),
  });
  const format = dateTimeFormat(dateLocale, {
    dateStyle: "medium",
    timeStyle: "short",
    ...zoneOption(timeZone),
  });
  // Only once the dashboard (and so its current version) has loaded: the restore names it.
  const seenVersion = dashboard.data?.version;
  const canRestore =
    seenVersion !== undefined &&
    (dashboard.data?.access?.write ?? permissions.has("dashboards:write")) &&
    dashboard.data?.deletedAt === null;

  if (versions.isPending) {
    return <p className="loading">{t("common.loading")}</p>;
  }
  if (versions.isError) {
    return <FormAlert>{errorMessage(t, versions.error)}</FormAlert>;
  }
  const items = versions.data.pages.flatMap((page) => page.items);
  const currentVersion = dashboard.data?.version;
  return (
    <div className="versions">
      {embedded || dashboard.data === undefined ? null : (
        <Breadcrumbs
          crumbs={[
            { label: t("dashboards.title"), link: { to: "/dashboards", search: {} } },
            ...folderTrail(folders.data ?? [], dashboard.data.folderId).map((step) => ({
              label: step.name,
              link: { to: "/dashboards" as const, search: { folder: step.id } },
            })),
            {
              label: dashboard.data.title === "" ? t("dashboards.untitled") : dashboard.data.title,
              link: { to: "/dashboards/$dashboardId", params: { dashboardId }, search: {} },
            },
            { label: t("dashboards.history.title") },
          ]}
        />
      )}
      {embedded ? null : (
        <Link
          to="/dashboards/$dashboardId"
          params={{ dashboardId }}
          search={{}}
          className="back-link"
        >
          <Icon name="back" />
          {t("dashboards.history.back", { title: dashboard.data?.title ?? "" })}
        </Link>
      )}
      {items.length === 0 ? (
        <EmptyState icon="history" title={t("dashboards.history.empty")}>
          {t("dashboards.history.emptyText")}
        </EmptyState>
      ) : (
        <table className="data-table data-table--stack" {...STACK_ROLES.table}>
          <thead {...STACK_ROLES.rowgroup}>
            <tr {...STACK_ROLES.row}>
              <th scope="col" {...STACK_ROLES.columnheader}>
                {t("dashboards.history.version")}
              </th>
              <th scope="col" {...STACK_ROLES.columnheader}>
                {t("dashboards.history.saved")}
              </th>
              <th scope="col" {...STACK_ROLES.columnheader}>
                {t("dashboards.history.message")}
              </th>
              <th scope="col" {...STACK_ROLES.columnheader}>
                <span className="visually-hidden">{t("dashboards.history.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody {...STACK_ROLES.rowgroup}>
            {items.map((item) => (
              <tr key={item.version} {...STACK_ROLES.row}>
                <td {...STACK_ROLES.cell} data-label={t("dashboards.history.version")}>
                  {item.version}
                  {item.version === currentVersion ? (
                    <span className="data-table__muted"> {t("dashboards.history.current")}</span>
                  ) : null}
                </td>
                <td {...STACK_ROLES.cell} data-label={t("dashboards.history.saved")}>
                  {format.format(item.createdAt)}
                  {item.authorName === null ? null : (
                    <span className="data-table__muted">
                      {" "}
                      {t("dashboards.updatedBy", { name: item.authorName })}
                    </span>
                  )}
                  {item.restoredFrom === null ? null : (
                    <span className="data-table__muted">
                      {" "}
                      {t("dashboards.history.restoredFrom", { version: item.restoredFrom })}
                    </span>
                  )}
                </td>
                <td {...STACK_ROLES.cell} data-label={t("dashboards.history.message")}>
                  {item.message === "" ? (
                    <span className="data-table__muted">{t("dashboards.history.noMessage")}</span>
                  ) : (
                    item.message
                  )}
                </td>
                <td {...STACK_ROLES.cell} className="data-table__actions">
                  {item.version === currentVersion ? null : (
                    <>
                      <button
                        type="button"
                        className="button button--ghost button--small"
                        aria-expanded={compare === item.version}
                        aria-label={t("dashboards.history.compareNamed", { version: item.version })}
                        onClick={() => setCompare(compare === item.version ? null : item.version)}
                      >
                        {t("dashboards.history.compare")}
                      </button>
                      {canRestore ? (
                        <button
                          type="button"
                          className="button button--secondary button--small"
                          aria-label={t("dashboards.history.restoreNamed", {
                            version: item.version,
                          })}
                          onClick={() => setConfirm(item)}
                        >
                          {t("dashboards.history.restore")}
                        </button>
                      ) : null}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {compare === null || dashboard.data === undefined ? null : (
        <VersionCompare
          orgId={orgId}
          dashboardId={dashboardId}
          version={compare}
          current={dashboard.data.model}
          embedded={embedded}
        />
      )}
      {versions.hasNextPage ? (
        <button
          type="button"
          className="button button--secondary"
          onClick={() => void versions.fetchNextPage()}
        >
          {t("dashboards.loadMore")}
        </button>
      ) : null}
      {confirm === null ? null : (
        <ConfirmDialog
          title={t("dashboards.history.restoreTitle")}
          confirmLabel={t("dashboards.history.restoreConfirm")}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            if (seenVersion !== undefined) {
              restore.mutate({ version: confirm.version, seen: seenVersion });
            }
          }}
          busy={restore.isPending || seenVersion === undefined}
          error={
            !restore.isError
              ? undefined
              : isApiError(restore.error, "version_conflict")
                ? t("dashboards.history.restoreConflict")
                : errorMessage(t, restore.error)
          }
        >
          {t("dashboards.history.restoreText", { version: confirm.version })}
          {unsaved ? <> {t("dashboards.history.restoreUnsaved")}</> : null}
        </ConfirmDialog>
      )}
    </div>
  );
}

function VersionCompare({
  orgId,
  dashboardId,
  version,
  current,
  embedded,
}: {
  orgId: string;
  dashboardId: string;
  version: number;
  current: DashboardModel;
  /** Inside the settings page, under its section heading. */
  embedded: boolean;
}) {
  const Heading = embedded ? "h3" : "h2";
  const { t } = useI18n();
  const old = useQuery({
    queryKey: [DASHBOARDS_KEY, orgId, "version", dashboardId, version],
    queryFn: ({ signal }) => fetchVersionModel(orgId, dashboardId, version, signal),
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (old.isPending) {
    return <p className="loading">{t("common.loading")}</p>;
  }
  if (old.isError) {
    return <FormAlert>{errorMessage(t, old.error)}</FormAlert>;
  }
  const changes: Change[] = diffModels(old.data, current);
  return (
    <section
      className="versions__compare"
      aria-label={t("dashboards.history.compareTitle", { version })}
    >
      <Heading className="section-title">
        {t("dashboards.history.compareTitle", { version })}
      </Heading>
      {changes.length === 0 ? (
        <p className="field__hint">{t("dashboards.diff.none")}</p>
      ) : (
        <ul className="conflict__list">
          {changes.map((change, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
            <li key={index}>{changeText(t, change)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
