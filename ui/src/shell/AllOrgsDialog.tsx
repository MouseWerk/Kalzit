import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useState } from "react";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { Field, Input } from "../components/Field";
import { List, Row } from "../components/List";
import { adminKeys, listOrgs, MAX_PAGE_SIZE } from "../features/admin/api";
import { useI18n } from "../i18n/i18n";

/**
 * "All organizations…" for server admins (board Access084, frame 6): a search over every
 * organization on the server instead of a long list in the menu. Opening one switches the
 * workspace into it, through server-admin reach where the admin is no member.
 */
export interface AllOrgsDialogProps {
  currentId: string | undefined;
  memberOf: readonly string[];
  onClose: () => void;
  onOpen: (org: { id: string; name: string }) => void;
}

export function AllOrgsDialog({ currentId, memberOf, onClose, onOpen }: AllOrgsDialogProps) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  // The server searches the names, so every organization is found, not only a first page.
  const q = useDeferredValue(search.trim());
  const orgs = useQuery({
    queryKey: [...adminKeys.orgs, "all", q],
    queryFn: () => listOrgs(undefined, MAX_PAGE_SIZE, q),
    placeholderData: (previous) => previous,
  });
  const shown = orgs.data?.items ?? [];
  return (
    <Dialog title={t("shell.org.allTitle")} onClose={onClose} size="medium">
      <Field label={t("shell.org.allSearchLabel")}>
        <Input
          type="search"
          value={search}
          autoComplete="off"
          data-autofocus
          onChange={(event) => setSearch(event.target.value)}
        />
      </Field>
      {orgs.isError ? (
        <p role="alert">{t("errors.internal")}</p>
      ) : orgs.data === undefined ? (
        <p className="loading" role="status">
          {t("common.loading")}
        </p>
      ) : (
        <>
          <p role="status">
            {t("shell.org.allCount", { shown: orgs.data.matched, total: orgs.data.total })}
          </p>
          <List label={t("shell.org.allTitle")}>
            {shown.map((org) => {
              const member = memberOf.includes(org.id);
              return (
                <Row
                  key={org.id}
                  title={org.name}
                  meta={t(member ? "shell.org.allMember" : "shell.org.allReach", {
                    count: org.memberCount,
                  })}
                  actions={
                    org.id === currentId ? (
                      <span>{t("shell.org.allCurrent")}</span>
                    ) : (
                      <Button
                        size="small"
                        aria-label={t("shell.org.openNamed", { name: org.name })}
                        onClick={() => onOpen(org)}
                      >
                        {t("shell.org.open")}
                      </Button>
                    )
                  }
                />
              );
            })}
          </List>
        </>
      )}
      <p>
        <Link to="/admin/server/organizations" onClick={onClose}>
          {t("shell.org.allDetails")}
        </Link>
      </p>
    </Dialog>
  );
}
