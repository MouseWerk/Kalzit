import { useId } from "react";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { useI18n } from "../../i18n/i18n";
import { OptionField } from "../optionFilter";
import {
  fieldKeys,
  type InterplayField,
  type InterplayKey,
  MAX_INTERPLAY_ENTRIES,
  MAX_INTERPLAY_TEXT,
  NO_INTERPLAY,
  type PanelInterplay,
} from "./model";
import "./interplay.css";
import "../../features/dashboards/dashboardTools.css";
import "../../features/dashboards/ui/shared.css";

/** Whether a name may be stored: not empty, no spaces at the ends (the server's rule). */
function nameProblem(value: string): boolean {
  return value.trim() === "" || value !== value.trim();
}

/**
 * A panel's part in the dashboard's interplay, in the panel editor (Graph084 board, frame 20):
 * the two switches "Auswahl geben" and "Auswahl annehmen"; for a graph the keys per node label
 * (label, property, key name); for other panels the fields that carry a key, with suggestions
 * for keys of the dashboard that no field carries yet. A field named like a key carries it
 * without an entry, and the status says so: nothing is connected without being shown.
 */
export function InterplayEditor({
  value = NO_INTERPLAY,
  graph,
  labels,
  fields,
  dashboardKeys,
  onChange,
}: {
  value: PanelInterplay | undefined;
  /** The panel draws a graph: keys come from node properties per label. */
  graph: boolean;
  /** The node labels of the preview (graph panels). */
  labels: readonly string[];
  /** The field names of the preview's frames (other panels). */
  fields: readonly string[];
  /** The keys the dashboard's other panels name. */
  dashboardKeys: ReadonlySet<string>;
  onChange: (value: PanelInterplay) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const set = (patch: Partial<PanelInterplay>) => onChange({ ...value, ...patch });
  const ownKeys = graph ? value.keys.map((k) => k.key) : value.fields.map((f) => f.key);
  const keys = new Set([...dashboardKeys, ...ownKeys.filter((k) => k.trim() !== "")]);
  const keyList = [...keys].sort();
  const on = value.give || value.take;

  return (
    <OptionField
      label={t("panels.interplay.editor.title")}
      value={value}
      className="interplay-editor"
    >
      <p className="field__hint">{t("panels.interplay.editor.hint")}</p>
      <label className="checkbox" htmlFor={`${id}-give`}>
        <input
          id={`${id}-give`}
          type="checkbox"
          role="switch"
          aria-checked={value.give}
          checked={value.give}
          aria-describedby={`${id}-give-hint`}
          onChange={(event) => set({ give: event.currentTarget.checked })}
        />
        {t("panels.interplay.editor.give")}
      </label>
      <p className="field__hint" id={`${id}-give-hint`}>
        {t(graph ? "panels.interplay.editor.giveHintGraph" : "panels.interplay.editor.giveHint")}
      </p>
      <label className="checkbox" htmlFor={`${id}-take`}>
        <input
          id={`${id}-take`}
          type="checkbox"
          role="switch"
          aria-checked={value.take}
          checked={value.take}
          aria-describedby={`${id}-take-hint`}
          onChange={(event) => set({ take: event.currentTarget.checked })}
        />
        {t("panels.interplay.editor.take")}
      </label>
      <p className="field__hint" id={`${id}-take-hint`}>
        {t(graph ? "panels.interplay.editor.takeHintGraph" : "panels.interplay.editor.takeHint")}
      </p>
      {!on ? null : graph ? (
        <GraphKeys value={value.keys} labels={labels} onChange={(k) => set({ keys: k })} />
      ) : (
        <FieldKeys
          value={value}
          fields={fields}
          keys={keyList}
          onChange={(f) => set({ fields: f })}
        />
      )}
    </OptionField>
  );
}

/** The keys of a graph panel: per node label the property that carries a key. */
function GraphKeys({
  value,
  labels,
  onChange,
}: {
  value: readonly InterplayKey[];
  labels: readonly string[];
  onChange: (keys: InterplayKey[]) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const change = (at: number, patch: Partial<InterplayKey>) =>
    onChange(value.map((k, i) => (i === at ? { ...k, ...patch } : k)));
  return (
    <fieldset className="interplay-editor__list">
      <legend className="field__label">{t("panels.interplay.editor.keys")}</legend>
      {value.length === 0 ? (
        <p className="field__hint">{t("panels.interplay.editor.noKeys")}</p>
      ) : null}
      {value.map((entry, at) => {
        const choices = [...new Set([...labels, ...(entry.label === "" ? [] : [entry.label])])];
        const duplicate = value.some(
          (k, i) => i < at && k.label === entry.label && k.key === entry.key,
        );
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: entries keep their order
          <div key={at} className="settings__item interplay-editor__entry">
            <div className="field">
              <label className="field__label" htmlFor={`${id}-${at}-label`}>
                {t("panels.interplay.editor.label")}
              </label>
              <Select
                id={`${id}-${at}-label`}
                value={entry.label}
                onChange={(label) => change(at, { label })}
              >
                <option value="" disabled>
                  {t("panels.interplay.editor.chooseLabel")}
                </option>
                {choices.map((label) => (
                  <option key={label} value={label}>
                    {label}
                  </option>
                ))}
              </Select>
            </div>
            <TextField
              label={t("panels.interplay.editor.property")}
              value={entry.property}
              maxLength={MAX_INTERPLAY_TEXT}
              onValueChange={(property) => change(at, { property })}
              error={
                nameProblem(entry.property) ? t("panels.interplay.editor.nameRequired") : undefined
              }
              mono
              autoComplete="off"
            />
            <TextField
              label={t("panels.interplay.editor.key")}
              hint={t("panels.interplay.editor.keyHint")}
              value={entry.key}
              maxLength={MAX_INTERPLAY_TEXT}
              onValueChange={(key) => change(at, { key })}
              error={
                nameProblem(entry.key)
                  ? t("panels.interplay.editor.nameRequired")
                  : duplicate
                    ? t("panels.interplay.editor.duplicate")
                    : undefined
              }
              mono
              autoComplete="off"
            />
            <div>
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={() => onChange(value.filter((_, i) => i !== at))}
              >
                {t("panels.interplay.editor.removeKey", { key: entry.key || entry.property })}
              </button>
            </div>
          </div>
        );
      })}
      {value.length >= MAX_INTERPLAY_ENTRIES ? (
        <p className="field__hint">
          {t("panels.interplay.editor.full", { count: MAX_INTERPLAY_ENTRIES })}
        </p>
      ) : (
        <div>
          <button
            type="button"
            className="button button--secondary button--small"
            onClick={() =>
              onChange([
                ...value,
                {
                  label: value.length === 0 && labels.length === 1 ? (labels[0] ?? "") : "",
                  property: "",
                  key: "",
                },
              ])
            }
          >
            {t("panels.interplay.editor.addKey")}
          </button>
        </div>
      )}
    </fieldset>
  );
}

/**
 * The fields of a frame panel that carry a key: per key of the dashboard where it comes from
 * (a field of the same name, a mapping, or none yet), mappings, and suggestions for fields whose
 * name is close to a key no field carries yet. A suggestion is only taken with a click.
 */
function FieldKeys({
  value,
  fields,
  keys,
  onChange,
}: {
  value: PanelInterplay;
  fields: readonly string[];
  keys: readonly string[];
  onChange: (fields: InterplayField[]) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const known = new Set(keys);
  const change = (at: number, patch: Partial<InterplayField>) =>
    onChange(value.fields.map((f, i) => (i === at ? { ...f, ...patch } : f)));
  const status = keys.map((key) => ({
    key,
    field: fields.find((field) => fieldKeys(field, value, known).includes(key)) ?? null,
  }));
  const simple = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const suggestions = status.flatMap(({ key, field }) => {
    if (field !== null) return [];
    const near = fields.find((f) => simple(f) === simple(key) || simple(f).includes(simple(key)));
    return near === undefined ? [] : [{ key, field: near }];
  });
  const full = value.fields.length >= MAX_INTERPLAY_ENTRIES;
  return (
    <fieldset className="interplay-editor__list">
      <legend className="field__label">{t("panels.interplay.editor.fields")}</legend>
      {keys.length === 0 ? (
        <p className="field__hint">{t("panels.interplay.editor.noDashboardKeys")}</p>
      ) : (
        <ul className="interplay-editor__status" aria-label={t("panels.interplay.editor.status")}>
          {status.map(({ key, field }) => (
            <li key={key}>
              <span className="interplay-editor__key">{key}</span>{" "}
              {field === null
                ? t("panels.interplay.editor.keyMissing")
                : t("panels.interplay.editor.keyFrom", { field })}
            </li>
          ))}
        </ul>
      )}
      {suggestions.length === 0 || full ? null : (
        <div className="interplay-editor__suggestions">
          {suggestions.map(({ key, field }) => (
            <button
              key={key}
              type="button"
              className="button button--ghost button--small"
              onClick={() => onChange([...value.fields, { field, key }])}
            >
              {t("panels.interplay.editor.suggest", { field, key })}
            </button>
          ))}
        </div>
      )}
      {value.fields.map((entry, at) => {
        const choices = [...new Set([...fields, ...(entry.field === "" ? [] : [entry.field])])];
        const duplicate = value.fields.some(
          (f, i) => i < at && f.field === entry.field && f.key === entry.key,
        );
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: entries keep their order
          <div key={at} className="settings__item interplay-editor__entry">
            <div className="field">
              <label className="field__label" htmlFor={`${id}-${at}-field`}>
                {t("panels.interplay.editor.field")}
              </label>
              <Select
                id={`${id}-${at}-field`}
                value={entry.field}
                onChange={(field) => change(at, { field })}
              >
                <option value="" disabled>
                  {t("panels.interplay.editor.chooseField")}
                </option>
                {choices.map((field) => (
                  <option key={field} value={field}>
                    {field}
                  </option>
                ))}
              </Select>
            </div>
            <TextField
              label={t("panels.interplay.editor.key")}
              hint={t("panels.interplay.editor.keyHint")}
              value={entry.key}
              maxLength={MAX_INTERPLAY_TEXT}
              onValueChange={(key) => change(at, { key })}
              error={
                nameProblem(entry.key)
                  ? t("panels.interplay.editor.nameRequired")
                  : duplicate
                    ? t("panels.interplay.editor.duplicate")
                    : undefined
              }
              mono
              autoComplete="off"
            />
            <div>
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={() => onChange(value.fields.filter((_, i) => i !== at))}
              >
                {t("panels.interplay.editor.removeField", { field: entry.field || entry.key })}
              </button>
            </div>
          </div>
        );
      })}
      {full ? (
        <p className="field__hint">
          {t("panels.interplay.editor.full", { count: MAX_INTERPLAY_ENTRIES })}
        </p>
      ) : (
        <div>
          <button
            type="button"
            className="button button--secondary button--small"
            onClick={() => onChange([...value.fields, { field: "", key: "" }])}
          >
            {t("panels.interplay.editor.addField")}
          </button>
        </div>
      )}
    </fieldset>
  );
}
