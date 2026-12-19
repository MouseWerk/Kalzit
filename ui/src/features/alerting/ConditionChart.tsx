import { useI18n } from "../../i18n/i18n";
import type { Condition, Preview } from "./api";
import { chartScale, conditionHolds, conditionLimits } from "./ruleEditorModel";
import { formatNumber, labelPairs } from "./ruleModel";
import "./ruleEditor.css";

/** The series the chart draws at most; the preview's table lists them all. */
const MAX_SERIES = 20;
/** A series' row and its bar, in the units of the drawing, which are pixels in height. */
const ROW = 14;
const BAR = 8;

/**
 * The condition's values with its limit (board Redesign089, frames 12 and 13, D12): each series of
 * the last "Jetzt auswerten" as a bar, the limit as a dashed line, and in words how many meet the
 * condition as it stands now. Drawn only after an evaluation; nothing new is asked of the server.
 * The bars are neutral; the ones that meet the condition are drawn in the text color, so the
 * color says nothing the sentence below does not.
 */
export function ConditionChart({
  preview,
  condition,
}: {
  preview: Preview | undefined;
  condition: Condition;
}) {
  const { t, language } = useI18n();
  if (preview === undefined) {
    return <p className="rule-chart__note">{t("alerting.editor.chart.before")}</p>;
  }
  const series = preview.series
    .flatMap((one) => (one.value === null ? [] : [{ ...one, value: one.value }]))
    .slice(0, MAX_SERIES);
  if (series.length === 0) {
    return <p className="rule-chart__note">{t("alerting.editor.chart.none")}</p>;
  }
  const limits = conditionLimits(condition);
  const x = chartScale(
    series.map((one) => one.value),
    limits,
  );
  const met = series.filter((one) => conditionHolds(condition, one.value)).length;
  const height = series.length * ROW;
  const name = (one: (typeof series)[number]) =>
    labelPairs(one.labels).join(", ") || one.field || t("alerting.preview.wholeRule");
  // Each series once; two with the same labels (two value fields) get the field as well.
  const keys = series.map((one) => `${labelPairs(one.labels).join(",")}|${one.field ?? ""}`);
  return (
    <figure className="rule-chart">
      <svg
        className="rule-chart__plot"
        viewBox={`0 0 100 ${height}`}
        preserveAspectRatio="none"
        height={height}
        aria-hidden="true"
        focusable="false"
      >
        {series.map((one, index) => {
          const zero = x(0);
          const end = x(one.value);
          return (
            <rect
              key={keys[index]}
              className="rule-chart__bar"
              data-met={conditionHolds(condition, one.value) || undefined}
              x={Math.min(zero, end)}
              y={index * ROW + (ROW - BAR) / 2}
              width={Math.max(Math.abs(end - zero), 0.4)}
              height={BAR}
            />
          );
        })}
        {limits.map((limit) => (
          <line
            key={limit}
            className="rule-chart__limit"
            x1={x(limit)}
            x2={x(limit)}
            y1={0}
            y2={height}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <figcaption className="rule-chart__note">
        {t("alerting.editor.chart.caption")}{" "}
        {t("alerting.editor.chart.met", { met, total: series.length })}
      </figcaption>
      <ul className="visually-hidden">
        {series.map((one, index) => (
          <li key={keys[index]}>{`${name(one)}: ${formatNumber(one.value, language)}`}</li>
        ))}
      </ul>
    </figure>
  );
}
