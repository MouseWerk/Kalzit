import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useMemo } from "react";
import { isApiError } from "../../api/client";
import type { PublicPanel } from "../../api/generated/shapes";
import { Icon } from "../../components/Icon";
import { Notice } from "../../components/Notice";
import { useI18n } from "../../i18n/i18n";
import { PanelHostContext } from "../../panels/host";
import { fetchPublicExploration, type PublicExplorationPage, SHARING_KEY } from "./api";
import { dateText, dateTimeText } from "./model";
import { Busy, Loading, Shell, Unavailable, useTitle } from "./PublicPages";
import { panelModel, SharedPanelBody } from "./SharedBoard";
import "./sharing.css";

/*
 * An exploration for people without an account (board Graph084, frame 15): the graph as its
 * panel draws it, with the saved view and the notes given along, without their authors. Visitors
 * zoom, move, select, filter and play the time bar in their browser; nothing loads more. No
 * source name, query or error text.
 */

type Kind = "link" | "snapshot";

function usePublicExploration(kind: Kind) {
  const { token } = useParams({ strict: false }) as { token: string };
  return useQuery({
    queryKey: [SHARING_KEY, "public-exploration", kind, token],
    queryFn: ({ signal }) => fetchPublicExploration(kind, token, signal),
    retry: false,
    // One page load is one view; coming back to the tab does not count again.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

function PublicExplorationRoute({ kind }: { kind: Kind }) {
  const page = usePublicExploration(kind);
  useTitle(page.data?.title);
  if (page.data !== undefined) return <ExplorationView kind={kind} page={page.data} />;
  if (page.isError) {
    return isApiError(page.error, "rate_limited") ? (
      <Busy onRetry={() => void page.refetch()} />
    ) : (
      <Unavailable />
    );
  }
  return <Loading />;
}

export function PublicExplorationLinkPage() {
  return <PublicExplorationRoute kind="link" />;
}

export function PublicExplorationSnapshotPage() {
  return <PublicExplorationRoute kind="snapshot" />;
}

/** The range the drawing is given: the hours up to when the answer was loaded. */
const RANGE_MS = 6 * 3_600_000;

export function ExplorationView({ kind, page }: { kind: Kind; page: PublicExplorationPage }) {
  const { dateLocale, t, language, timeZone } = useI18n();
  const model = useMemo(() => panelModel(page.panel as PublicPanel), [page.panel]);
  // The view as the server resolved it, by the ids of this answer; the graph panel reads it.
  const host = useMemo(
    () => ({ shownExploration: { view: page.view, notes: page.notes } }),
    [page.view, page.notes],
  );
  const range = { from: page.loadedAt - RANGE_MS, to: page.loadedAt };
  const number = new Intl.NumberFormat(language);
  return (
    <Shell
      title={page.title}
      footer={t("sharing.viewer.explorationFooter")}
      tools={
        <span className="share-page__kind">
          <Icon name={kind === "link" ? "link" : "lock"} />
          {t(kind === "link" ? "sharing.tab.public" : "sharing.tab.snapshot")}
        </span>
      }
      strip={
        <span className="share-page__note">
          {t(kind === "link" ? "sharing.viewer.explorationAsOf" : "sharing.viewer.snapshotOf", {
            time: dateTimeText(page.loadedAt, dateLocale, timeZone),
            date: dateTimeText(page.loadedAt, dateLocale, timeZone),
            expires: dateText(page.expiresAt, dateLocale, timeZone),
          })}
        </span>
      }
    >
      {page.complete ? null : (
        <div className="share-exploration__notice">
          <Notice>
            {page.found < page.named
              ? t("sharing.viewer.incompleteCount", {
                  found: number.format(page.found),
                  named: number.format(page.named),
                })
              : t("sharing.viewer.incomplete")}
          </Notice>
        </div>
      )}
      <article className="panel-card share-exploration" aria-label={page.title}>
        <div className="panel-card__body">
          <PanelHostContext value={host}>
            <SharedPanelBody
              model={model}
              range={range}
              response={page.response}
              pending={false}
              failed={false}
              variables={{}}
              unavailable={t("sharing.viewer.panelUnavailable")}
            />
          </PanelHostContext>
        </div>
      </article>
    </Shell>
  );
}
