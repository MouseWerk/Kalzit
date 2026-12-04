import type { ReactNode } from "react";
import { Icon } from "../../components/Icon";
import { useI18n } from "../../i18n/i18n";
import type { TipState } from "../tips";
import "../help.css";

/**
 * A tip from `useTip`: one calm line beside the work, never in the way. It does not take the
 * focus or move what is around it; closing it, or turning all tips off, is one click. With
 * `words` both are worded buttons ("Verstanden", "Keine Tipps mehr") instead of a close icon.
 */
export function Tip({
  tip,
  words,
  children,
}: {
  tip: TipState;
  words?: { dismiss: string; turnOff: string };
  children: ReactNode;
}) {
  const { t } = useI18n();
  if (!tip.visible) {
    return null;
  }
  return (
    // A note, not a landmark: it belongs to the work beside it.
    <div className="help-tip" role="note" aria-label={t("help.tip.label")}>
      <Icon name="help" />
      <p className="help-tip__text">
        <span className="help-tip__lead">{t("help.tip.lead")}</span> {children}
      </p>
      <div className="help-tip__actions">
        {/* Worded, "Verstanden" comes first (board Graph084, frame 25). */}
        {words === undefined ? null : (
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={tip.dismiss}
          >
            {words.dismiss}
          </button>
        )}
        <button type="button" className="button button--ghost button--small" onClick={tip.turnOff}>
          {words?.turnOff ?? t("help.tip.turnOff")}
        </button>
        {words !== undefined ? null : (
          <button
            type="button"
            className="button button--ghost button--small help-tip__close"
            onClick={tip.dismiss}
            aria-label={t("help.tip.dismiss")}
            title={t("help.tip.dismiss")}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
    </div>
  );
}
