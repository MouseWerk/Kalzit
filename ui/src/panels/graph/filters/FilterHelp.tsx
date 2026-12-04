import { QueryClientContext } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useContext } from "react";
import { HandbookLink } from "../../../help/handbook";
import { useI18n } from "../../../i18n/i18n";
import "./filters.css";

/**
 * "How filters work": the handbook's page about the filter bar (board Graph084, frame 25). Only
 * inside the app, where the router and the server's settings are at hand; a panel drawn on its
 * own (a test, a page without the app around it) shows no link.
 */
export function FilterHelp() {
  const { t } = useI18n();
  const router: unknown = useRouter({ warn: false });
  const client = useContext(QueryClientContext);
  if (router === undefined || router === null || client === undefined) return null;
  return (
    <HandbookLink target={{ page: "graph-filters" }} className="graph-filterbar__help">
      {t("graphCanvas.filter.help")}
    </HandbookLink>
  );
}
