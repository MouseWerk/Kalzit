import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "../../../components/Button";
import {
  fetchHeldStatus,
  goneCauseOf,
  type HeldRef,
  releaseHeld,
  HELD_STATUS_KEY as STATUS_KEY,
} from "../../../features/datasources/heldResults";
import { errorReason, reasonText } from "../../../features/datasources/reasons";
import { useI18n } from "../../../i18n/i18n";
import { dateTimeFormat } from "../../../lib/regionalFormat";
import { countText } from "../plural";
import { rereadHeld } from "./HeldGraphPanel";
import { useHeldInspect } from "./inspectStore";
// Its facts stand in Inspect's own layout.
import "../../../features/dashboards/dashboards.css";

/** Bytes in the largest unit that keeps the number at or above 1. */
function bytesText(bytes: number, language: string): string {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;
  let value = bytes;
  let at = 0;
  while (value >= 1024 && at < units.length - 1) {
    value /= 1024;
    at += 1;
  }
  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: units[at],
    maximumFractionDigits: at === 0 ? 0 : 1,
  }).format(value);
}

/**
 * A held result under "Inspect" (board Graph087, frame 17): its size, when it was read and how
 * long that took, its memory on the server, when it expires, how the view groups it and what is
 * drawn; "Neu lesen" reads it again, "Freigeben" lets it go on the server.
 */
export function HeldInspect({ held }: { held: HeldRef }) {
  const { t, language, dateLocale } = useI18n();
  const client = useQueryClient();
  const view = useHeldInspect(held.resultId);
  const status = useQuery({
    queryKey: [STATUS_KEY, held.orgId, held.resultId],
    queryFn: ({ signal }) => fetchHeldStatus(held, signal),
    retry: false,
  });
  const release = useMutation({
    mutationFn: () => releaseHeld(held),
    onSettled: () =>
      client.invalidateQueries({ queryKey: [STATUS_KEY, held.orgId, held.resultId] }),
  });
  const number = new Intl.NumberFormat(language);
  const time = dateTimeFormat(dateLocale, { timeStyle: "medium" });
  const seconds = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const gone = status.error !== null && goneCauseOf(status.error) !== null;
  const data = status.data;
  return (
    <div className="inspect__held">
      <dl className="inspect__facts">
        <dt>{t("graphCanvas.held.inspect.result")}</dt>
        <dd>
          {t("graphCanvas.held.inspect.size", {
            nodes: countText(t, language, "node", data?.nodes ?? held.nodes),
            edges: number.format(data?.edges ?? held.edges),
          })}
          {(data?.complete ?? held.complete) ? null : ` · ${t("graphCanvas.held.incomplete")}`}
        </dd>
        {data === undefined ? null : (
          <>
            <dt>{t("graphCanvas.held.inspect.read")}</dt>
            <dd>
              {t("graphCanvas.held.inspect.readValue", {
                at: time.format(new Date(data.readAt)),
                took: seconds.format(data.readMs / 1000),
              })}
            </dd>
            {data.bytes === undefined ? null : (
              <>
                <dt>{t("graphCanvas.held.inspect.heldIn")}</dt>
                <dd>
                  {t("graphCanvas.held.inspect.heldValue", {
                    size: bytesText(data.bytes, language),
                  })}
                </dd>
              </>
            )}
            <dt>{t("graphCanvas.held.inspect.expires")}</dt>
            <dd>
              {t("graphCanvas.held.inspect.expiresValue", {
                minutes: number.format(Math.max(0, Math.ceil(data.expiresInS / 60))),
              })}
            </dd>
          </>
        )}
        {view === undefined ? null : (
          <>
            <dt>{t("graphCanvas.held.inspect.grouped")}</dt>
            <dd>{view.grouped}</dd>
            <dt>{t("graphCanvas.held.inspect.drawn")}</dt>
            <dd>{view.drawn}</dd>
          </>
        )}
      </dl>
      {gone ? (
        <p className="inspect__meta">{t("graphCanvas.held.inspect.gone")}</p>
      ) : status.isError ? (
        <p className="inspect__meta">
          {reasonText(t, errorReason(status.error) ?? { reason: "" }) ??
            t("graphCanvas.held.inspect.failed")}
        </p>
      ) : null}
      <p className="inspect__meta">{t("graphCanvas.held.inspect.copy")}</p>
      <div className="graph-held__actions">
        <Button size="small" onClick={() => void rereadHeld(client, held.resultId)}>
          {t("graphCanvas.held.reread")}
        </Button>
        <Button
          size="small"
          variant="ghost"
          disabled={gone || release.isPending}
          onClick={() => release.mutate()}
        >
          {t("graphCanvas.held.inspect.release")}
        </Button>
      </div>
    </div>
  );
}
