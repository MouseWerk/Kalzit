import { Tip } from "../../../help/components/Tip";
import { useTipFor } from "../../../help/tips";
import { useI18n } from "../../../i18n/i18n";

/** The time bar's first-open tip (board Graph084, frame 25), once per person. */
export function TimeTip({ userId }: { userId: string }) {
  const { t } = useI18n();
  const tip = useTipFor(userId, "graph.time-bar", true);
  return (
    <Tip
      tip={tip}
      words={{ dismiss: t("graphCanvas.time.tipDismiss"), turnOff: t("graphCanvas.time.tipOff") }}
    >
      {t("graphCanvas.time.tip")}
    </Tip>
  );
}
