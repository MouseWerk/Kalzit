import { Icon } from "../../components/Icon";
import { useI18n } from "../../i18n/i18n";
import { useEscapeLayer } from "../../lib/layers";
import { useInterplayStore, useSharedSelection } from "./store";
import "./interplay.css";

/**
 * The chip in the dashboard's bar (Graph084 board, frame 18): where the shared selection comes
 * from and how much it holds, with the cross that lifts it. Escape lifts it too, after every
 * layer above (a menu, a card, a panel's own selection). Nothing shows without a selection.
 */
export function InterplayChip() {
  const { t, language } = useI18n();
  const store = useInterplayStore();
  const selection = useSharedSelection();
  useEscapeLayer(selection !== null, () => store?.clear(), { blocking: false, base: true });
  const count = new Intl.NumberFormat(language).format(selection?.count ?? 0);
  const form =
    new Intl.PluralRules(language).select(selection?.count ?? 0) === "one" ? "one" : "other";
  return (
    <div className="interplay-chip__region" role="status">
      {selection === null ? null : (
        <div className="interplay-chip">
          <span className="interplay-chip__text">
            {t("panels.interplay.chip", {
              title: selection.title,
              what: t(`panels.interplay.what.${selection.what}.${form}`, { count }),
            })}
          </span>
          <button
            type="button"
            className="interplay-chip__clear"
            aria-label={t("panels.interplay.clearFrom", { title: selection.title })}
            title={t("panels.interplay.clear")}
            onClick={() => store?.clear()}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
    </div>
  );
}
