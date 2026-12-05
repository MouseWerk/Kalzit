import { useState } from "react";
import type { Me, OrgMembership } from "../api/auth";
import { Button } from "../components/Button";
import { Notice } from "../components/Notice";
import { useI18n } from "../i18n/i18n";
import { switchOrg } from "../org/useOrg";

/** Kept for this tab's session per person: the band folded into the top bar's field. */
function foldKey(userId: string): string {
  return `kalzit.serverAdminBand.${userId}`;
}

function readFolded(userId: string): boolean {
  try {
    return window.sessionStorage.getItem(foldKey(userId)) === "1";
  } catch {
    return false;
  }
}

function writeFolded(userId: string, folded: boolean): void {
  try {
    if (folded) {
      window.sessionStorage.setItem(foldKey(userId), "1");
    } else {
      window.sessionStorage.removeItem(foldKey(userId));
    }
  } catch {
    // Without session storage the band simply stays open.
  }
}

/**
 * Whether the band about server-admin reach is folded, per person, for this session: a new
 * session starts with it open (board Access084, D14). It never goes away completely.
 */
export function useBandFolded(userId: string): [boolean, (folded: boolean) => void] {
  const [folded, setFolded] = useState(() => readFolded(userId));
  return [
    folded,
    (next) => {
      writeFolded(userId, next);
      setFolded(next);
    },
  ];
}

/**
 * The calm band under the top bar while a server admin works in an organization they are no
 * member of (board Access084, frame 5, D14): a quiet fill, no accent, no bar on the left. It says
 * where they are and that their changes appear in the organization's audit log; it folds into a
 * field in the top bar (`ServerAdminField`) and never goes away completely.
 */
export function ServerAdminBand({
  me,
  org,
  onFold,
}: {
  me: Me;
  org: OrgMembership;
  onFold: () => void;
}) {
  const { t } = useI18n();
  const home = me.orgs[0];
  return (
    <section className="server-admin-band" aria-label={t("shell.serverAdmin.region")}>
      <Notice
        role="status"
        icon="shieldCheck"
        className="server-admin-band__notice"
        actions={
          <span className="server-admin-band__actions">
            {home === undefined ? null : (
              <Button variant="link" onClick={() => switchOrg(me, home.id)}>
                {t("shell.serverAdmin.back", { name: home.name })}
              </Button>
            )}
            <Button variant="ghost" size="small" icon="chevronUp" onClick={onFold}>
              {t("shell.serverAdmin.fold")}
            </Button>
          </span>
        }
      >
        {t("shell.serverAdmin.text", { name: org.name })}
      </Notice>
    </section>
  );
}

/** The folded band: a field in the top bar that opens it again. */
export function ServerAdminField({ onUnfold }: { onUnfold: () => void }) {
  const { t } = useI18n();
  return (
    <Button
      variant="ghost"
      size="small"
      icon="shieldCheck"
      className="server-admin-field"
      aria-expanded={false}
      title={t("shell.serverAdmin.unfold")}
      onClick={onUnfold}
    >
      {t("shell.org.serverAdminAccess")}
    </Button>
  );
}
