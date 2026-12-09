import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Badge } from "../../../components/Badge";
import { buttonClass } from "../../../components/Button";
import { ContextMenu, useRowContextMenu, withTrigger } from "../../../components/ContextMenu";
import { Field } from "../../../components/Field";
import { List, Row } from "../../../components/List";
import { Select } from "../../../components/Select";
import { ToolbarMenu, type ToolbarMenuEntry } from "../../../components/ToolbarMenu";
import { useI18n } from "../../../i18n/i18n";
import { isLocked, ManagedBadge, useManagedOf } from "../../provisioning/Managed";
import { adminKeys, deleteRole, getRoleHolders, MAX_CUSTOM_ROLES, type Role } from "../api";
import { holdsAll, roleLabel } from "../catalog";
import { ConfirmDialog } from "../components/Dialog";
import { Notice, useNotice } from "../components/Notice";
import { useRowKeys } from "../components/rows";
import { LoadState, Section } from "../components/Section";
import { errorText } from "../errors";
import { allowedWhen, useAdminAccess, useAdminLinks } from "../sections";
import { useRoles } from "./shared";
import "../components/titleLink.css";

/** Built-in roles (read only) and the organization's own roles. */
export function RolesPage() {
  const { t } = useI18n();
  const access = useAdminAccess();
  const links = useAdminLinks();
  const orgId = access.orgId ?? "";
  const queryClient = useQueryClient();
  const canRead = access.has("roles:read");
  const canWrite = access.has("roles:write");
  const roles = useRoles(access.orgId, canRead);
  const notice = useNotice();
  const [deleting, setDeleting] = useState<Role | null>(null);
  // Who still holds the role being deleted, and the role they move to (RG-43).
  const holders = useQuery({
    queryKey: [...adminKeys.org(orgId), "role-holders", deleting?.id ?? ""],
    queryFn: () => getRoleHolders(orgId, deleting?.id ?? ""),
    enabled: deleting !== null,
  });
  const [moveTo, setMoveTo] = useState("viewer");
  const list = roles.data ?? [];
  const atLimit = list.filter((role) => !role.builtin).length >= MAX_CUSTOM_ROLES;
  const keys = useRowKeys(list.length);
  // Roles a provisioning set manages: marked, and changed through their files.
  const managed = useManagedOf("role");

  const remove = useMutation({
    mutationFn: (input: { role: Role; moveTo: string | undefined }) =>
      deleteRole(orgId, input.role.id, input.moveTo),
    onSuccess: async (_, { role }) => {
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: adminKeys.org(orgId) });
      notice.show({ message: t("admin.roles.deleted", { name: role.name }) });
    },
  });

  const held =
    holders.data !== undefined &&
    holders.data.memberCount + holders.data.teams.length + holders.data.serviceAccounts.length > 0;

  /** A role's "…": delete, for custom roles the person holds in full and files do not manage. */
  const entriesOf = (role: (typeof list)[number]): ToolbarMenuEntry[] =>
    role.builtin ||
    isLocked(managed.get(role.id)) ||
    !canWrite ||
    !holdsAll(access.has, role.permissions)
      ? []
      : [
          {
            key: "delete",
            label: t("admin.common.deleteAsk"),
            danger: true,
            onSelect: () => {
              remove.reset();
              setMoveTo("viewer");
              setDeleting(role);
            },
          },
        ];
  // A row's "…" on a right click, a long press or the menu key (board ContextMenus086, frame 6).
  const rowMenu = useRowContextMenu((id) => {
    const role = list.find((each) => each.id === id);
    return role === undefined
      ? null
      : { title: roleLabel(t, role.id, list), entries: entriesOf(role) };
  });

  return (
    <Section
      title="admin.roles.title"
      lead="admin.roles.lead"
      allowed={allowedWhen(access, canRead)}
      actions={
        !canWrite ? undefined : atLimit ? (
          <p className="admin-section__lead">
            {t("admin.roles.limitReached", { count: MAX_CUSTOM_ROLES })}
          </p>
        ) : (
          <Link to={links.role("new")} className={buttonClass({ variant: "primary" })}>
            {t("admin.roles.create")}
          </Link>
        )
      }
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      <ContextMenu {...rowMenu.props} />
      {roles.data === undefined ? (
        <LoadState error={roles.error} onRetry={() => void roles.refetch()} />
      ) : (
        <List label={t("admin.roles.title")} {...withTrigger(keys.listProps, rowMenu.trigger)}>
          {list.map((role, index) => (
            <Row
              key={role.id}
              {...keys.rowProps(index)}
              {...rowMenu.row(role.id)}
              title={
                <Link className="admin-title-link" to={links.role(role.id)}>
                  {roleLabel(t, role.id, list)}
                </Link>
              }
              meta={role.builtin ? t("admin.roles.builtinText") : role.description}
              detail={t(
                role.permissions.length === 1
                  ? "admin.roles.permissionOne"
                  : "admin.roles.permissionMany",
                {
                  count: role.permissions.length,
                },
              )}
              actions={
                <>
                  <ManagedBadge record={managed.get(role.id)} name={role.name} compact />
                  {role.builtin ? (
                    <Badge>{t("admin.roles.builtin")}</Badge>
                  ) : entriesOf(role).length > 0 ? (
                    <ToolbarMenu
                      label={t("admin.roles.moreFor", { name: role.name })}
                      icon="more"
                      entries={entriesOf(role)}
                    />
                  ) : null}
                </>
              }
            />
          ))}
        </List>
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t("admin.roles.deleteTitle")}
        confirmLabel={t("admin.common.delete")}
        busy={remove.isPending}
        error={
          remove.error === null
            ? null
            : errorText(t, remove.error, { conflict: "admin.roles.inUse" })
        }
        onClose={() => setDeleting(null)}
        confirmBlocked={deleting !== null && holders.data === undefined}
        onConfirm={() => {
          if (deleting !== null && holders.data !== undefined) {
            remove.mutate({ role: deleting, moveTo: held ? moveTo : undefined });
          }
        }}
      >
        {t("admin.roles.deleteText", { name: deleting?.name ?? "" })}
        {holders.data === undefined || !held ? null : (
          <>
            <p>
              {t("admin.roles.heldBy", {
                members: holders.data.memberCount + holders.data.serviceAccounts.length,
                teams: holders.data.teams.length,
              })}
            </p>
            {holders.data.members === null ? null : (
              <p className="admin-table__muted">
                {[...holders.data.members, ...holders.data.teams, ...holders.data.serviceAccounts]
                  .map((holder) => holder.name)
                  .join(", ")}
              </p>
            )}
            <Field label={t("admin.roles.moveTo")}>
              <Select value={moveTo} onChange={setMoveTo}>
                {list
                  .filter(
                    (role) =>
                      role.id !== deleting?.id &&
                      role.id !== "owner" &&
                      holdsAll(access.has, role.permissions),
                  )
                  .map((role) => (
                    <option key={role.id} value={role.id}>
                      {roleLabel(t, role.id, list)}
                    </option>
                  ))}
              </Select>
            </Field>
          </>
        )}
      </ConfirmDialog>
    </Section>
  );
}
