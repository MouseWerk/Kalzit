import { Link } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useState } from "react";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { Field, Input } from "../components/Field";
import { List, Row } from "../components/List";
import { adminKeys, listOrgs, MAX_PAGE_SIZE } from "../features/admin/api";
import { usePagedList } from "../features/admin/components/lists";
import { useI18n } from "../i18n/i18n";
import { SERVER_ADMIN_BAND } from "./serverAdminBandSource";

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
  // Page by page: beyond the first 200 matches "Show more" loads the next ones.
  const orgs = usePagedList(
    [...adminKeys.orgs, "all", q],
    (cursor) => listOrgs(cursor, MAX_PAGE_SIZE, q),
    true,
    true,
  );
  // Opening an organization without a membership shows the server-admin band above the page;
  // loading it now keeps the page from moving down after the switch.
  useEffect(() => {
    if (SERVER_ADMIN_BAND.loaded === undefined) {
      void SERVER_ADMIN_BAND.load().catch(() => undefined);
    }
  }, []);
  const shown = orgs.items ?? [];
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
      {orgs.query.isError ? (
        <p role="alert">{t("errors.internal")}</p>
      ) : orgs.firstPage === undefined ? (
        <p className="loading" role="status">
          {t("common.loading")}
        </p>
      ) : (
        <>
          <p role="status">
            {t("shell.org.allCount", {
              shown: orgs.firstPage.matched,
              total: orgs.firstPage.total,
            })}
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
          {orgs.hasMore ? (
            <Button
              aria-disabled={orgs.loadingMore}
              onClick={() => {
                if (!orgs.loadingMore) {
                  orgs.loadMore();
                }
              }}
            >
              {t("shell.org.allMore")}
            </Button>
          ) : null}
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
