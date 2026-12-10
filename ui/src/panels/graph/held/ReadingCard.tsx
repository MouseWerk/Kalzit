import { type KeyboardEvent, useEffect, useState } from "react";
import { Button } from "../../../components/Button";
import { Card, CardBody } from "../../../components/Card";
import { Skeleton } from "../../../components/Skeleton";
import { type Reading, useReading } from "../../../features/datasources/reading";
import { useI18n } from "../../../i18n/i18n";
import { isComposingKey } from "../../../lib/ime";
import "../../panels.css";
import "./held.css";

/** Nothing shows in the first 400 ms: small results appear as before, without a card (frame 3). */
export const CARD_DELAY_MS = 400;
/**
 * Without a line for this long a proxy is holding the answer back (frame 4, "Ohne Zwischenstand"):
 * longer than the server's keep-alive of 5 s, so a quiet but working read never shows it.
 */
export const QUIET_MS = 6_000;
/** The live region says the counts this often, not with every number (frame 25). */
export const ANNOUNCE_EVERY_MS = 10_000;
/** The card's clock ticks this often while it is shown. */
const TICK_MS = 250;
/** How many label groups the card lists while they grow. */
const SHOWN_GROUPS = 4;

/** A clock for the card: the time now, while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setNow(performance.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

/**
 * The card a graph panel and Explore show while a query reads as a stream (board Graph087,
 * frames 3 and 4): where it stands in counts and seconds, the label groups as they grow, a bar
 * that moves without filling (nobody knows the end, so no percentage), and Abbrechen, also with
 * Esc while the focus is in it. The live region says it began and then the counts every 10 s.
 */
export function ReadingCard({ readingKey }: { readingKey: string }) {
  const reading = useReading(readingKey);
  const now = useNow(reading !== null);
  if (reading === null || now - reading.started < CARD_DELAY_MS) {
    return <Skeleton variant="panel" className="panel-skeleton" />;
  }
  return <ReadingCardBody reading={reading} now={now} />;
}

export function ReadingCardBody({ reading, now }: { reading: Reading; now: number }) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const seconds = new Intl.NumberFormat(language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const progress = reading.progress;
  const elapsed = now - reading.started;
  const quiet = now - reading.lastLine >= QUIET_MS;
  // What the live region says: that the read began, then the counts at each 10 s step, so a
  // screen reader hears the progress without hearing every number.
  const step = Math.floor(elapsed / ANNOUNCE_EVERY_MS);
  // The region is there empty first, so the start is announced as a change.
  const [announced, setAnnounced] = useState({ step: -1, text: "" });
  useEffect(() => {
    if (announced.step === -1) {
      setAnnounced({ step: 0, text: t("graphCanvas.reading.started") });
      return;
    }
    if (step === announced.step || progress === null) return;
    setAnnounced({
      step,
      text: t("graphCanvas.reading.announce", {
        nodes: number.format(progress.nodes),
        edges: number.format(progress.edges),
      }),
    });
  }, [step, announced.step, progress, t, number]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !reading.stopped && !isComposingKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      reading.stop();
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc from the focused card or Abbrechen
    <div className="graph-reading" onKeyDown={onKeyDown}>
      {/* The card takes the focus too (a click or Tab), so Esc stops the read from there. */}
      <Card
        className="graph-reading__card"
        aria-label={t("graphCanvas.reading.label")}
        tabIndex={0}
      >
        <CardBody>
          <p className="graph-reading__title">{t("graphCanvas.reading.title")}</p>
          <p className="graph-reading__counts">
            {t("graphCanvas.reading.counts", {
              nodes: number.format(progress?.nodes ?? 0),
              edges: number.format(progress?.edges ?? 0),
              seconds: seconds.format(Math.max(progress?.ms ?? 0, elapsed) / 1000),
            })}
          </p>
          <span className="graph-reading__bar" aria-hidden="true">
            <span className="graph-reading__runner" />
          </span>
          {progress !== null && progress.groups.length > 0 ? (
            <ul className="graph-reading__groups">
              {progress.groups.slice(0, SHOWN_GROUPS).map((group) => (
                <li key={group.caption}>
                  <span className="graph-reading__group">
                    {group.caption === "" ? t("graphCanvas.held.noLabel") : group.caption}
                  </span>{" "}
                  <span className="graph-reading__group-count">{number.format(group.nodes)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {quiet && !reading.stopped ? (
            <p className="graph-reading__quiet">{t("graphCanvas.reading.quiet")}</p>
          ) : null}
          <div className="graph-reading__actions">
            <Button size="small" onClick={reading.stop} disabled={reading.stopped}>
              {reading.stopped ? t("graphCanvas.reading.stopping") : t("graphCanvas.reading.stop")}
            </Button>
          </div>
        </CardBody>
      </Card>
      <p className="visually-hidden" role="status">
        {announced.text}
      </p>
    </div>
  );
}
