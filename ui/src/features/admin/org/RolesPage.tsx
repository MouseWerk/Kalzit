import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Badge } from "../../../components/Badge";
import { Button, buttonClass } from "../../../components/Button";
import { List, Row } from "../../../components/List";
import { useI18n } from "../../../i18n/i18n";
import { isLocked, ManagedBadge, useManagedOf } from "../../provisioning/Managed";
import { adminKeys, deleteRole, MAX_CUSTOM_ROLES, type Role } from "../api";
import { holdsAll, roleLabel } from "../catalog";
import { ConfirmDialog } from "../components/Dialog";
import { Notice, useNotice } from "../components/Notice";
import { useRowKeys } from "../components/rows";
import { LoadState, Section } from "../components/Section";
import { errorText } from "../errors";
import { allowedWhen, useAdminAccess } from "../sections";
import { useRoles } from "./shared";

/** Built-in roles (read only) and the organization's own roles. */
export function RolesPage() {
  const { t } = useI18n();
  const access = useAdminAccess();
  const orgId = access.orgId ?? "";
  const queryClient = useQueryClient();
  const canRead = access.has("roles:read");
  const canWrite = access.has("roles:write");
  const roles = useRoles(access.orgId, canRead);
  const notice = useNotice();
  const [deleting, setDeleting] = useState<Role | null>(null);
  const list = roles.data ?? [];
  const atLimit = list.filter((role) => !role.builtin).length >= MAX_CUSTOM_ROLES;
  const keys = useRowKeys(list.length);
  // Roles a provisioning set manages: marked, and changed through their files.
  const managed = useManagedOf("role");

  const remove = useMutation({
    mutationFn: (role: Role) => deleteRole(orgId, role.id),
    onSuccess: async (_, role) => {
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: adminKeys.org(orgId) });
      notice.show({ message: t("admin.roles.deleted", { name: role.name }) });
    },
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
          <Link
            to="/admin/roles/$roleId"
            params={{ roleId: "new" }}
            className={buttonClass({ variant: "primary" })}
          >
            {t("admin.roles.create")}
          </Link>
        )
      }
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      {roles.data === undefined ? (
        <LoadState error={roles.error} onRetry={() => void roles.refetch()} />
      ) : (
        <List label={t("admin.roles.title")} {...keys.listProps}>
          {list.map((role, index) => (
            <Row
              key={role.id}
              {...keys.rowProps(index)}
              title={
                <Link to="/admin/roles/$roleId" params={{ roleId: role.id }}>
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
                  ) : isLocked(managed.get(role.id)) ? null : canWrite &&
                    holdsAll(access.has, role.permissions) ? (
                    <Button
                      aria-label={t("admin.roles.deleteNamed", { name: role.name })}
                      onClick={() => {
                        remove.reset();
                        setDeleting(role);
                      }}
                    >
                      {t("admin.common.deleteAsk")}
                    </Button>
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
        onConfirm={() => {
          if (deleting !== null) {
            remove.mutate(deleting);
          }
        }}
      >
        {t("admin.roles.deleteText", { name: deleting?.name ?? "" })}
      </ConfirmDialog>
    </Section>
  );
}
