import { useState } from "react";
import { Button } from "../components/Button";
import { useI18n } from "../i18n/i18n";
import "./shellUx.css";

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
