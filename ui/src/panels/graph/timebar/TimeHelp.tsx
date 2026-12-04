import { QueryClientContext } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useContext } from "react";
import { HandbookLink } from "../../../help/handbook";
import { useI18n } from "../../../i18n/i18n";

/**
 * "Time in the graph": the handbook's page about the time bar (board Graph084, frames 7 and 25).
 * Only inside the app, where the router and the server's settings are at hand; a panel drawn on
 * its own (a test, a page without the app around it) shows no link.
 */
export function TimeHelp() {
  const { t } = useI18n();
  const router: unknown = useRouter({ warn: false });
  const client = useContext(QueryClientContext);
  if (router === undefined || router === null || client === undefined) return null;
  return (
    <HandbookLink target={{ page: "graph-time" }} className="graph-filterbar__help">
      {t("graphCanvas.time.help")}
    </HandbookLink>
  );
}
