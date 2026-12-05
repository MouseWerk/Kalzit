import { useId } from "react";
import { NativeSelect } from "../../../components/Field";
import { Notice } from "../../../components/Notice";
import { useI18n } from "../../../i18n/i18n";
import type { KeySuggestion } from "./model";
import "./exploration.css";

/** What the save dialog says is kept with an exploration (frame 11, "Was gespeichert wird"). */
export interface ExplorationCounts {
  steps: number;
  nodes: number;
  pinned: number;
  selected: number;
  hidden: number;
}

export interface SaveKeysProps {
  suggestions: readonly KeySuggestion[];
  keys: Readonly<Record<string, string | null>>;
  counts: ExplorationCounts;
  onChange: (keys: Record<string, string | null>) => void;
}

const ID = "\u0000id";

/**
 * "Wiederfinden über" in the save dialog (frame 13): per label, the property its nodes are found
 * by when the exploration opens, from those set and unique for every loaded node; the internal id
 * where there is none, with the warning that it can change.
 */
export function SaveKeys({ suggestions, keys, counts, onChange }: SaveKeysProps) {
  const { t, language } = useI18n();
  const id = useId();
  const number = new Intl.NumberFormat(language);
  const unstable = suggestions.filter((s) => (keys[s.label] ?? s.key) === null).map((s) => s.label);
  return (
    <section className="exploration-keys" aria-labelledby={`${id}-title`}>
      <h3 className="exploration-keys__title" id={`${id}-title`}>
        {t("graphCanvas.exploration.save.kept")}
      </h3>
      <ul className="exploration-keys__kept">
        <li>{t("graphCanvas.exploration.save.steps", { count: number.format(counts.steps) })}</li>
        <li>
          {t("graphCanvas.exploration.save.nodes", {
            count: number.format(counts.nodes),
            pinned: number.format(counts.pinned),
          })}
        </li>
        <li>
          {t("graphCanvas.exploration.save.selected", { count: number.format(counts.selected) })}
        </li>
        <li>{t("graphCanvas.exploration.save.hidden", { count: number.format(counts.hidden) })}</li>
      </ul>
      <p className="exploration-keys__lead">{t("graphCanvas.exploration.save.lead")}</p>
      {suggestions.length === 0 ? null : (
        <table className="exploration-keys__table">
          <caption className="exploration-keys__title">
            {t("graphCanvas.exploration.save.keys")}
          </caption>
          <thead>
            <tr>
              <th scope="col">{t("graphCanvas.exploration.save.label")}</th>
              <th scope="col">{t("graphCanvas.exploration.save.key")}</th>
              <th scope="col">{t("graphCanvas.exploration.save.unique")}</th>
            </tr>
          </thead>
          <tbody>
            {suggestions.map((s) => {
              const key = s.label in keys ? (keys[s.label] ?? null) : s.key;
              return (
                <tr key={s.label}>
                  <th scope="row">{s.label}</th>
                  <td>
                    <NativeSelect
                      aria-label={t("graphCanvas.exploration.save.keyOf", { label: s.label })}
                      value={key ?? ID}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        onChange({ ...keys, [s.label]: value === ID ? null : value });
                      }}
                    >
                      {s.unique.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                      <option value={ID}>{t("graphCanvas.exploration.save.internalId")}</option>
                    </NativeSelect>
                  </td>
                  <td>
                    {key === null
                      ? t("graphCanvas.exploration.save.notStable")
                      : t("graphCanvas.exploration.save.uniqueCount", {
                          count: number.format(s.nodes),
                        })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {unstable.length === 0 ? null : (
        <Notice tone="danger">
          {t("graphCanvas.exploration.save.unstable", { labels: unstable.join(", ") })}
        </Notice>
      )}
      <p className="exploration-keys__lead">{t("graphCanvas.exploration.save.way")}</p>
    </section>
  );
}
