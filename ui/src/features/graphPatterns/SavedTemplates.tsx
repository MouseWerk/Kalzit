import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { PatternParameter } from "../../api/generated/shapes";
import { Select } from "../../components/Select";
import { useI18n } from "../../i18n/i18n";
import type { PanelModel, TemplateInput, VariableModel } from "../dashboards/model";
import { isListType, typedSample } from "./pattern";
import { TYPE_TEXT } from "./sentence";
import "../analyses/analyses.css";
import "../dashboards/ui/shared.css";
import "./patterns.css";

/*
 * Search templates where people find and use them (board Graph083, frame 13): the kind filter and
 * the mark in the list "Gespeichert", and "Aus Suchvorlage" in the panel editor, whose inputs
 * come from dashboard variables or fixed values (docs/api/analyses.md, "Linked panels").
 */

/** What the kind filter of the list shows: everything, search templates or explorations. */
export type SavedKind = "" | "templates" | "explorations";

/** "Art": all analyses, search templates only, or explorations only (Graph084, frame 12). */
export function TemplateKindFilter({
  kind,
  onChange,
}: {
  kind: SavedKind;
  onChange: (kind: SavedKind) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="preference">
      <label htmlFor={id}>{t("graphPatterns.saved.kind")}</label>
      <Select
        id={id}
        value={kind}
        onChange={(next) =>
          onChange(next === "templates" || next === "explorations" ? next : "")
        }
      >
        <option value="">{t("graphPatterns.saved.kindAll")}</option>
        <option value="templates">{t("graphPatterns.saved.kindTemplates")}</option>
        <option value="explorations">{t("graphPatterns.saved.kindExplorations")}</option>
      </Select>
    </div>
  );
}

/** A template's row in the list: what kind it is, what it asks for, and running it. */
export function TemplateMark({
  analysisId,
  parameters,
}: {
  analysisId: string;
  parameters: readonly PatternParameter[];
}) {
  const { t } = useI18n();
  const asked = parameters.filter((p) => p.fixed === undefined).map((p) => p.label ?? p.name);
  return (
    <span className="analysis-row__detail pattern-saved">
      <span>
        {t("graphPatterns.saved.template")}
        {asked.length === 0
          ? ""
          : ` · ${t("graphPatterns.saved.inputs", { inputs: asked.join(", ") })}`}
      </span>
      <Link
        to="/explore/saved/$analysisId"
        params={{ analysisId }}
        className="button button--ghost button--small"
      >
        {t("graphPatterns.template.run")}
      </Link>
    </span>
  );
}

/** The value a fixed input is edited as. */
function inputText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(String).join(", ");
  return String(value);
}

/**
 * "Aus Suchvorlage" (frame 13, panel editor): per input of the linked template where its value
 * comes from. Left alone, an input takes the dashboard variable of its name; the template's own
 * fixed values are shown and not changeable here.
 */
export function TemplatePanelInputs({
  parameters,
  variables,
  inputs,
  onChange,
  afterSave = false,
}: {
  parameters: readonly PatternParameter[];
  variables: readonly VariableModel[];
  inputs: PanelModel["templateInputs"];
  onChange: (inputs: Record<string, TemplateInput> | undefined) => void;
  /** Other inputs than the stored ones only run once the panel is saved (no query rights). */
  afterSave?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const current = inputs ?? {};
  // The text of a fixed value as typed while its field has focus: "2." stays as typed on the way
  // to "2.5", though the value kept is the typed number 2.
  const [typing, setTyping] = useState<{ name: string; text: string } | null>(null);
  const set = (name: string, input: TemplateInput | undefined) => {
    const next: Record<string, TemplateInput> = { ...current };
    if (input === undefined) delete next[name];
    else next[name] = input;
    onChange(Object.keys(next).length === 0 ? undefined : next);
  };
  return (
    <section className="pattern-slot" aria-labelledby={`${id}-title`}>
      <h3 className="pattern-schema__caption" id={`${id}-title`}>
        {t("graphPatterns.slot.title")}
      </h3>
      <p className="field__hint">{t("graphPatterns.slot.lead")}</p>
      <table className="pattern-table">
        <thead>
          <tr>
            <th scope="col">{t("graphPatterns.slot.input")}</th>
            <th scope="col">{t("graphPatterns.slot.from")}</th>
          </tr>
        </thead>
        <tbody>
          {parameters.map((p) => {
            const name = p.label ?? p.name;
            if (p.fixed !== undefined) {
              return (
                <tr key={p.name}>
                  <th scope="row">{name}</th>
                  <td>{t("graphPatterns.slot.byTemplate", { value: inputText(p.fixed) })}</td>
                </tr>
              );
            }
            const input = current[p.name];
            const choice =
              input === undefined
                ? ""
                : "value" in input
                  ? "fixed"
                  : input.variable === p.name
                    ? ""
                    : `var:${input.variable}`;
            const sameName = variables.some((v) => v.name === p.name);
            const hintId = `${id}-${p.name}-hint`;
            const fixedText = input !== undefined && "value" in input ? inputText(input.value) : "";
            const wrong =
              input !== undefined &&
              "value" in input &&
              p.type !== "boolean" &&
              typedSample(p.type, fixedText) === undefined;
            return (
              <tr key={p.name}>
                <th scope="row">
                  {name}
                  <span className="visually-hidden">{` ($${p.name})`}</span>
                </th>
                <td>
                  <div className="pattern-template__input">
                    <Select
                      aria-label={t("graphPatterns.slot.fromOf", { name })}
                      aria-describedby={hintId}
                      value={choice}
                      onChange={(next) =>
                        set(
                          p.name,
                          next === ""
                            ? undefined
                            : next === "fixed"
                              ? { value: p.type === "boolean" ? false : "" }
                              : { variable: next.slice(4) },
                        )
                      }
                    >
                      <option value="">{t("graphPatterns.slot.sameName", { name: p.name })}</option>
                      {variables
                        .filter((v) => v.name !== p.name)
                        .map((v) => (
                          <option key={v.name} value={`var:${v.name}`}>
                            {t("graphPatterns.slot.variable", { name: v.name })}
                          </option>
                        ))}
                      <option value="fixed">{t("graphPatterns.slot.fixed")}</option>
                    </Select>
                    {choice !== "fixed" ? null : p.type === "boolean" ? (
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={input !== undefined && "value" in input && input.value === true}
                          onChange={(event) => set(p.name, { value: event.currentTarget.checked })}
                        />
                        {t("graphPatterns.slot.valueOf", { name })}
                      </label>
                    ) : (
                      <input
                        className="input"
                        aria-label={t("graphPatterns.slot.valueOf", { name })}
                        aria-invalid={wrong ? true : undefined}
                        aria-describedby={hintId}
                        value={typing?.name === p.name ? typing.text : fixedText}
                        onBlur={() => setTyping(null)}
                        onChange={(event) => {
                          const text = event.currentTarget.value;
                          setTyping({ name: p.name, text });
                          // A list stays the text as typed (one value per line, or separated
                          // by commas, semicolons or tabs): the server splits and types it on
                          // every run, and a draft does the same (`withTemplateInputs`).
                          const typed = isListType(p.type) ? undefined : typedSample(p.type, text);
                          set(p.name, { value: typed ?? text });
                        }}
                      />
                    )}
                  </div>
                  {wrong ? (
                    <p className="field__error" id={hintId}>
                      {t("graphPatterns.template.wrong", { name, type: t(TYPE_TEXT[p.type]) })}
                    </p>
                  ) : choice === "" && !sameName ? (
                    <p className="field__hint" id={hintId}>
                      {t("graphPatterns.slot.noVariable", { name: p.name })}
                    </p>
                  ) : (
                    <p className="field__hint" id={hintId}>
                      {t(TYPE_TEXT[p.type])}
                    </p>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {afterSave ? (
        <p className="field__hint pattern-template__note" role="status">
          {t("graphPatterns.slot.afterSave")}
        </p>
      ) : null}
    </section>
  );
}
