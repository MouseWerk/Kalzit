import { useId, useState } from "react";
import { useI18n } from "../../i18n/i18n";
import type { PanelModel } from "../dashboards/model";
import { visualizationName } from "./visualization";
import "./analyses.css";

/** How a new panel begins: its own query, a saved analysis, or a copy of another panel. */
export type PanelStart = "new" | "analysis" | "panel";

const STARTS: readonly PanelStart[] = ["new", "analysis", "panel"];

const LABELS = {
  new: ["analyses.start.new", "analyses.start.newHint"],
  analysis: ["analyses.start.analysis", "analyses.start.analysisHint"],
  panel: ["analyses.start.panel", "analyses.start.panelHint"],
} as const;

export function PanelStartChoice({
  value,
  onChange,
  withPanels,
}: {
  value: PanelStart;
  onChange: (start: PanelStart) => void;
  /** Whether the dashboard has other panels to copy. */
  withPanels: boolean;
}) {
  const { t } = useI18n();
  const name = useId();
  return (
    <fieldset className="panel-start">
      <legend className="visually-hidden">{t("analyses.start.label")}</legend>
      {STARTS.filter((start) => start !== "panel" || withPanels).map((start) => (
        <label key={start} className="panel-start__option">
          <input
            type="radio"
            name={name}
            className="panel-start__input"
            checked={value === start}
            onChange={() => onChange(start)}
          />
          <span className="analysis-row__title">
            <span className="panel-start__label">{t(LABELS[start][0])}</span>
            <span className="analysis-row__detail">{t(LABELS[start][1])}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** "From another panel": one of the dashboard's panels, copied with its queries and look. */
export function PanelCopyPicker({
  panels,
  onApply,
}: {
  panels: readonly PanelModel[];
  onApply: (panel: PanelModel) => void;
}) {
  const { t } = useI18n();
  const name = useId();
  const [chosen, setChosen] = useState<string | undefined>(panels[0]?.id);
  const panel = panels.find((p) => p.id === chosen);
  return (
    <section className="panel-copy" aria-label={t("analyses.start.panel")}>
      <fieldset className="radio-group">
        <legend className="visually-hidden">{t("analyses.start.panelPick")}</legend>
        {panels.map((p) => (
          <label key={p.id} className="radio">
            <input
              type="radio"
              name={name}
              checked={chosen === p.id}
              onChange={() => setChosen(p.id)}
            />
            <span>
              {p.title === "" ? t("dashboards.panel.untitled") : p.title}{" "}
              <span className="analysis-row__detail">{visualizationName(t, p.type)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="analysis-picker__foot">
        <span className="analysis-row__detail">{t("analyses.start.panelCopyHint")}</span>
        <button
          type="button"
          className="button button--primary"
          disabled={panel === undefined}
          onClick={() => panel !== undefined && onApply(panel)}
        >
          {t("analyses.start.panelApply")}
        </button>
      </div>
    </section>
  );
}
