import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import type { Permission } from "../../../api/generated/shapes";
import { Button } from "../../../components/Button";
import { Popover } from "../../../components/Popover";
import { type Translate, useI18n } from "../../../i18n/i18n";
import { useCurrentOrg } from "../../../org/useOrg";
// Dialogs and the popover are used outside the administration too (the data areas).
import "../admin.css";
import { adminKeys, explainPermission, type GrantSource, type ResourceType } from "../api";
import { isBuiltInRole, LEVEL_TEXT, PERMISSION_TEXT, RESOURCE_TEXT, roleLabel } from "../catalog";
import { LoadState } from "../components/Section";

export interface WhyCanIProps {
  permission: Permission;
  /** The folder, dashboard or data source the question is about; the whole organization if absent. */
  resource?: { type: ResourceType; id: string } | undefined;
  /** The organization; the current one if absent. */
  orgId?: string | undefined;
  /**
   * False asks "why not": the popover names the roles that would give the permission. True (the
   * default) asks where a held permission comes from.
   */
  held?: boolean | undefined;
}

/** One reason the permission is held, in words. */
function sourceText(t: Translate, source: GrantSource, resource: WhyCanIProps["resource"]): string {
  switch (source.kind) {
    case "orgRole":
      return t("admin.why.orgRole", { role: roleLabel(t, source.role, undefined) });
    case "customRole":
      return t("admin.why.customRole", { role: source.roleName });
    case "teamRole":
      return t("admin.why.teamRole", {
        team: source.teamName,
        role: isBuiltInRole(source.role) ? roleLabel(t, source.role, undefined) : source.roleName,
      });
    case "teamOwner":
      return t("admin.why.teamOwner", { team: source.teamName });
    case "serverAdmin":
      return t(source.needed ? "admin.why.serverAdmin" : "admin.why.serverAdminAlso");
    case "grant": {
      // A grant on the resource itself, or (for folders) on a folder above it.
      const onThis = resource !== undefined && source.resourceId === resource.id;
      return t(onThis ? "admin.why.grantHere" : "admin.why.grantAbove", {
        level: t(LEVEL_TEXT[source.level]),
        subject: t(`admin.why.subject.${source.subjectType}`),
        resource: t(RESOURCE_TEXT[source.resourceType]),
      });
    }
  }
}

/**
 * A small ghost "Why?" button that opens a popover listing where a permission comes from: the
 * organization role, a custom role, a team's role or a grant (the explain route). It asks the
 * server only when opened. The popover is placed fixed to the window, so a dialog that scrolls
 * does not clip it.
 */
export function WhyCanI({ permission, resource, orgId, held = true }: WhyCanIProps) {
  const { t } = useI18n();
  const current = useCurrentOrg();
  const org = orgId ?? current?.id;
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const explain = useQuery({
    queryKey: adminKeys.explain(org ?? "", permission, resource?.type, resource?.id),
    queryFn: () => explainPermission(org ?? "", permission, resource),
    enabled: open && org !== undefined,
  });

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) {
      buttonRef.current?.focus();
    }
  }

  if (org === undefined) {
    return null;
  }
  const sources = explain.data?.sources ?? [];
  return (
    <span className="admin-why">
      <Button
        ref={buttonRef}
        variant="ghost"
        size="small"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={t(held ? "admin.why.buttonLabel" : "admin.why.notButtonLabel", {
          permission: t(PERMISSION_TEXT[permission]),
        })}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        {t(held ? "admin.why.button" : "admin.why.notButton")}
      </Button>
      <Popover
        open={open}
        onClose={close}
        anchorRef={buttonRef}
        id={popoverId}
        title={t(held ? "admin.why.title" : "admin.why.notTitle")}
      >
        <p className="admin-popover__text">
          <code>{permission}</code> {t(PERMISSION_TEXT[permission])}
        </p>
        {explain.data === undefined ? (
          <LoadState error={explain.error} onRetry={() => void explain.refetch()} />
        ) : sources.length === 0 ? (
          <>
            <p className="admin-popover__text">{t("admin.why.none")}</p>
            {(explain.data.givenBy ?? []).length === 0 ? null : (
              <p className="admin-popover__text">
                {t("admin.why.givenBy", {
                  roles: (explain.data.givenBy ?? [])
                    .map((role) =>
                      isBuiltInRole(role.role)
                        ? roleLabel(t, role.role, undefined)
                        : t("admin.why.givenByCustom", { role: role.roleName }),
                    )
                    .join(", "),
                })}
              </p>
            )}
            {(explain.data.customRolesGiving ?? 0) === 0 ? null : (
              <p className="admin-popover__text">
                {t(
                  explain.data.customRolesGiving === 1
                    ? "admin.why.givenByCustomCountOne"
                    : "admin.why.givenByCustomCount",
                  { count: explain.data.customRolesGiving ?? 0 },
                )}
              </p>
            )}
          </>
        ) : (
          <ul className="admin-popover__list">
            {sources.map((source, index) => (
              // Sources have no id of their own; their order is the server's and stable.
              // biome-ignore lint/suspicious/noArrayIndexKey: see above.
              <li key={index}>{sourceText(t, source, resource)}</li>
            ))}
          </ul>
        )}
      </Popover>
    </span>
  );
}
