import type { Me, OrgMembership } from "../api/auth";
import { Button } from "../components/Button";
import { Notice } from "../components/Notice";
import { useI18n } from "../i18n/i18n";
import { switchOrg } from "../org/useOrg";
import "./shellUx.css";

/**
 * The calm band under the top bar while a server admin works in an organization they are no
 * member of (board Access084, frame 5, D14): a quiet fill, no accent, no bar on the left. It says
 * where they are and that their changes appear in the organization's audit log; it folds into a
 * field in the top bar (`ServerAdminField`, serverAdminFold.tsx) and never goes away completely.
 */
export interface ServerAdminBandProps {
  me: Me;
  org: OrgMembership;
  onFold: () => void;
}

export function ServerAdminBand({ me, org, onFold }: ServerAdminBandProps) {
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
