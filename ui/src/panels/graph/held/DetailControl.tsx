import { useState } from "react";
import { Button } from "../../../components/Button";
import { Notice } from "../../../components/Notice";
import { ToolbarMenu, type ToolbarMenuEntry } from "../../../components/ToolbarMenu";
import { useI18n } from "../../../i18n/i18n";
import "./held.css";
import {
  type DetailLevel,
  FULL_UP_TO,
  lowerDetail,
  markSlowHintShown,
  shownDetail,
  slowHintShown,
} from "./detail";

/** Panels narrower than this show no floating hints (board Graph087, frame 15). */
export const NARROW_STAGE_PX = 280;

/** Single edges rest while moving from this many edges on, unless the person says otherwise. */
export const REST_EDGES_FROM = 20_000;

const LEVEL_KEYS = {
  overview: "graphCanvas.detail.overview",
  dots: "graphCanvas.detail.dots",
  full: "graphCanvas.detail.full",
} as const;

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * A held result's detail levels (board Graph087, frames 9 and 10): the level the zoom gives,
 * one held by hand for the session, whether edges rest while moving, and the frame-rate hint.
 */
export function useHeldDetail(edges: number) {
  const [auto, setAuto] = useState<{ level: DetailLevel; inView: number }>({
    level: "full",
    inView: 0,
  });
  const [held, setHeld] = useState<DetailLevel | null>(null);
  const [rest, setRest] = useState<boolean | null>(null);
  const [slow, setSlow] = useState(false);
  // "Voll" by hand only up to 2,000 nodes in the picture: above that it falls back to the zoom.
  const fullBlocked = auto.inView > FULL_UP_TO;
  const chosen = held === "full" && fullBlocked ? null : held;
  const level = shownDetail(auto.level, chosen);
  return {
    level,
    auto,
    held: chosen,
    fullBlocked,
    setHeld,
    restEdges: rest ?? edges > REST_EDGES_FROM,
    setRest,
    slow,
    onDetail: (next: { level: DetailLevel; inView: number }) =>
      setAuto((now) => (now.level === next.level && now.inView === next.inView ? now : next)),
    onSlow: () => {
      const store = sessionStore();
      if (slowHintShown(store)) return;
      markSlowHintShown(store);
      setSlow(true);
    },
    dismissSlow: () => setSlow(false),
    lower: () => {
      setHeld(lowerDetail(level));
      setSlow(false);
    },
  };
}

export type HeldDetail = ReturnType<typeof useHeldDetail>;

/** The detail menu at the bottom left of the canvas: "Detail: Übersicht" (frame 10). */
export function DetailMenu({ detail }: { detail: HeldDetail }) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const entries: ToolbarMenuEntry[] = [
    {
      kind: "radio",
      key: "auto",
      label: t("graphCanvas.detail.auto"),
      checked: detail.held === null,
      onSelect: () => detail.setHeld(null),
    },
    ...(["overview", "dots", "full"] as const).map(
      (level): ToolbarMenuEntry => ({
        kind: "radio",
        key: level,
        label: t(LEVEL_KEYS[level]),
        checked: detail.held === level,
        onSelect: () => detail.setHeld(level),
        reason:
          level === "full" && detail.fullBlocked
            ? t("graphCanvas.detail.fullBlocked", { count: number.format(FULL_UP_TO) })
            : undefined,
      }),
    ),
    { kind: "separator", key: "sep" },
    {
      kind: "checkbox",
      key: "rest",
      label: t("graphCanvas.detail.rest"),
      checked: detail.restEdges,
      onSelect: () => detail.setRest(!detail.restEdges),
    },
  ];
  return (
    <div className="graph-detail">
      <ToolbarMenu
        appearance="button"
        icon="zoomIn"
        label={t("graphCanvas.detail.label")}
        text={t("graphCanvas.detail.button", { level: t(LEVEL_KEYS[detail.level]) })}
        entries={entries}
      />
    </div>
  );
}

/**
 * The frame-rate hint (frame 9), once per session: in wide panels a note over the canvas, in
 * narrow ones a line, never a box over a drawing that small.
 */
export function SlowHint({ detail, narrow }: { detail: HeldDetail; narrow: boolean }) {
  const { t } = useI18n();
  if (!detail.slow) return null;
  const actions = (
    <span className="graph-detail__actions">
      {detail.level === "overview" ? null : (
        <Button size="small" onClick={detail.lower}>
          {t("graphCanvas.detail.lower")}
        </Button>
      )}
      <Button size="small" variant="ghost" onClick={detail.dismissSlow}>
        {t("graphCanvas.detail.keep")}
      </Button>
    </span>
  );
  if (narrow) {
    return (
      <p className="graph-detail__line" role="status">
        {t("graphCanvas.detail.slow")} {actions}
      </p>
    );
  }
  return (
    <div className="graph-detail__dock">
      <Notice role="status" actions={actions}>
        <strong>{t("graphCanvas.detail.slowTitle")}</strong> {t("graphCanvas.detail.slow")}
      </Notice>
    </div>
  );
}
