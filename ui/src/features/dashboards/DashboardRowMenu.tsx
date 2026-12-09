import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import type { MenuEntry } from "../../components/Menu";
import { Select } from "../../components/Select";
import { useI18n } from "../../i18n/i18n";
import { withBase } from "../../lib/basePath";
import { writeClipboard } from "../../lib/clipboard";
import { showErrorToast, showToast } from "../../lib/toasts";
import { useOrgPermissions } from "../../org/useOrg";
import { pinsQuery, setPinned } from "../../shell/homeApi";
import { isLocked, useManagedOf } from "../provisioning/Managed";
import {
  createDashboard,
  DASHBOARDS_KEY,
  type Dashboard,
  type DashboardSummary,
  deleteDashboard,
  type Folder,
  fetchDashboard,
  restoreDashboard,
  saveDashboard,
} from "./api";
import { SaveAsDialog } from "./ToolDialogs";
import { Dialog } from "./ui/Dialog";
import { errorMessage } from "./ui/errors";

/** What a row's menu opened: moving it to a folder or a copy under a new name. */
type RowDialog =
  | { kind: "move"; item: DashboardSummary }
  | { kind: "saveAs"; dashboard: Dashboard };

/**
 * The menu of a dashboard in the list (board ContextMenus086, frame 6, D5): its "…" and its
 * context menu. Every action exists elsewhere already (the star, the dashboard's More, the trash);
 * the menu only gathers them: open, new tab, copy link · favorite, pin · edit, move, save as ·
 * trash. What the person may not do is left out (frame 9). Its words are the ones the saved
 * analyses' rows and the dashboard's tools use for the same actions, so the language catalog
 * holds them once.
 */
export function useDashboardRowMenu({
  orgId,
  folders,
  titleOf,
  onStar,
}: {
  orgId: string;
  folders: readonly Folder[];
  titleOf: (item: DashboardSummary) => string;
  onStar: (item: DashboardSummary) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const permissions = useOrgPermissions();
  const pins = useQuery(pinsQuery(orgId));
  const managed = useManagedOf("dashboard");
  const [dialog, setDialog] = useState<RowDialog | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [DASHBOARDS_KEY, orgId] });
  const pin = useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) => setPinned(orgId, id, pinned),
    onError: (error) => showErrorToast(errorMessage(t, error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: pinsQuery(orgId).queryKey }),
  });
  const saveAs = useMutation({
    mutationFn: (item: DashboardSummary) => fetchDashboard(orgId, item.id),
    onSuccess: (dashboard) => setDialog({ kind: "saveAs", dashboard }),
    onError: (error) => showErrorToast(errorMessage(t, error)),
  });
  const trash = useMutation({
    mutationFn: (item: DashboardSummary) => deleteDashboard(orgId, item.id),
    onSuccess: async (_, item) => {
      await refresh();
      showToast({
        message: t("analyses.list.trashed", { title: titleOf(item) }),
        undo: () => {
          restoreDashboard(orgId, item.id)
            .then(refresh)
            .catch((error: unknown) => showErrorToast(errorMessage(t, error)));
        },
      });
    },
    onError: (error) => showErrorToast(errorMessage(t, error)),
  });

  function entries(item: DashboardSummary): MenuEntry[] {
    const path = withBase(`/dashboards/${encodeURIComponent(item.id)}`);
    const out: MenuEntry[] = [
      {
        key: "open",
        label: t("dashboards.panel.group.open"),
        icon: "arrowRight",
        shortcut: "lists.open",
        onSelect: () =>
          void navigate({
            to: "/dashboards/$dashboardId",
            params: { dashboardId: item.id },
            search: {},
          }),
      },
      {
        kind: "link",
        key: "newTab",
        label: t("dashboardTools.links.newTab"),
        href: path,
        newTab: true,
      },
      {
        key: "copyLink",
        label: t("analyses.row.copyLink"),
        icon: "link",
        onSelect: () => {
          const url = new URL(path, window.location.origin);
          void writeClipboard(url.toString()).then((done) =>
            showToast({
              message: done ? t("analyses.row.linkCopied") : t("analyses.row.linkFailed"),
            }),
          );
        },
      },
      { kind: "separator", key: "personal-sep" },
      {
        key: "star",
        kind: "checkbox",
        label: t("dashboards.column.star"),
        checked: item.starred === true,
        onSelect: () => onStar(item),
      },
    ];
    if (pins.data !== undefined) {
      out.push({
        key: "pin",
        kind: "checkbox",
        label: t("shell.pins.pinHere"),
        checked: pins.data.items.some((entry) => entry.id === item.id),
        onSelect: () =>
          pin.mutate({
            id: item.id,
            pinned: !(pins.data?.items.some((entry) => entry.id === item.id) ?? false),
          }),
      });
    }
    const canWrite = item.access?.write ?? permissions.has("dashboards:write");
    // Edit and Move stay, greyed with the word why, while a save of it is refused (frame 9,
    // D10): it is managed in files, or live public links need a right the person lacks.
    const blocked = isLocked(managed.get(item.id))
      ? t("dashboards.panel.managed")
      : item.publicLinksBlockSave === true
        ? t("dashboards.panel.publicShared")
        : undefined;
    const canCopy = permissions.has("dashboards:write") || canWrite;
    const change: MenuEntry[] = [];
    if (canWrite) {
      change.push(
        {
          key: "edit",
          label: t("dashboards.edit"),
          icon: "edit",
          reason: blocked,
          note: blocked,
          onSelect: () =>
            void navigate({
              to: "/dashboards/$dashboardId",
              params: { dashboardId: item.id },
              search: { edit: true },
            }),
        },
        {
          key: "move",
          label: t("analyses.row.move"),
          icon: "folder",
          reason: blocked,
          note: blocked,
          onSelect: () => setDialog({ kind: "move", item }),
        },
      );
    }
    if (canCopy) {
      change.push({
        key: "saveAs",
        label: t("dashboardTools.saveAs.button"),
        icon: "copy",
        disabled: saveAs.isPending,
        onSelect: () => saveAs.mutate(item),
      });
    }
    if (change.length > 0) {
      out.push({ kind: "separator", key: "change-sep" }, ...change);
    }
    if (item.access?.delete ?? permissions.has("dashboards:delete")) {
      out.push(
        { kind: "separator", key: "trash-sep" },
        {
          key: "trash",
          label: t("analyses.row.trash"),
          icon: "trash",
          danger: true,
          onSelect: () => trash.mutate(item),
        },
      );
    }
    return out;
  }

  const dialogs =
    dialog === null ? null : dialog.kind === "move" ? (
      <MoveDialog
        orgId={orgId}
        item={dialog.item}
        title={titleOf(dialog.item)}
        folders={folders}
        onClose={() => setDialog(null)}
        onMoved={async () => {
          setDialog(null);
          await refresh();
        }}
      />
    ) : (
      <SaveAsDialog
        orgId={orgId}
        model={dialog.dashboard.model}
        folderId={dialog.dashboard.folderId}
        onSave={async ({ title, folderId }) => {
          const created = await createDashboard(orgId, {
            folderId,
            model: { ...dialog.dashboard.model, title },
          });
          setDialog(null);
          await refresh();
          await navigate({ to: "/dashboards/$dashboardId", params: { dashboardId: created.id } });
        }}
        onClose={() => setDialog(null)}
      />
    );

  return { entries, dialogs };
}

/**
 * Moves a dashboard to another folder: a new version with the same model in the chosen folder,
 * as the dashboard's settings do.
 */
function MoveDialog({
  orgId,
  item,
  title,
  folders,
  onClose,
  onMoved,
}: {
  orgId: string;
  item: DashboardSummary;
  title: string;
  folders: readonly Folder[];
  onClose: () => void;
  onMoved: () => Promise<void>;
}) {
  const { t } = useI18n();
  const permissions = useOrgPermissions();
  const [folder, setFolder] = useState(item.folderId);
  // Only folders the person may write into, and the one it is in now.
  const mayWrite = (each: Folder) => each.access?.write ?? permissions.has("dashboards:write");
  const targets = folders.filter((each) => each.id === item.folderId || mayWrite(each));
  // The top level takes the organization-wide right.
  const topLevel = item.folderId === null || permissions.has("dashboards:write");
  const move = useMutation({
    mutationFn: async () => {
      const current = await fetchDashboard(orgId, item.id);
      await saveDashboard(orgId, item.id, {
        model: current.model,
        version: current.version,
        message: "",
        folderId: folder,
      });
    },
    onSuccess: onMoved,
  });
  return (
    <Dialog
      title={t("dashboards.row.moveTitle", { title })}
      onClose={onClose}
      actions={
        <Button
          variant="primary"
          loading={move.isPending}
          disabled={folder === item.folderId}
          onClick={() => move.mutate()}
        >
          {t("analyses.move.submit")}
        </Button>
      }
    >
      <Field
        label={t("dashboards.column.folder")}
        error={move.isError ? errorMessage(t, move.error) : undefined}
      >
        <Select value={folder ?? ""} onChange={(next) => setFolder(next === "" ? null : next)}>
          {topLevel ? <option value="">{t("dashboards.folders.none")}</option> : null}
          {targets.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </Select>
      </Field>
    </Dialog>
  );
}
