import { type ComponentProps, useId, useState } from "react";
import type { PatternParameter } from "../../api/generated/shapes";
import { FormAlert } from "../../components/FormAlert";
import { LazyPiece, pieceSource } from "../../components/LazyPiece";
import { QueryPreview } from "../../components/QueryPreview";
import { TextField } from "../../components/TextField";
import { loadArea, useI18n } from "../../i18n/i18n";
import { SAVE_KEYS } from "../../panels/explorationKeys";
import type { SaveKeysProps } from "../../panels/graph/exploration/SaveKeys";
import { Keys } from "../../shortcuts/Keys";
import type { Folder } from "../dashboards/api";
import { Dialog } from "../dashboards/ui/Dialog";
import { KindMark } from "../datasources/kindMarks";
import type { TemplateInputsEditor } from "../graphPatterns/TemplateInputs";
import { MAX_DESCRIPTION_CHARS, MAX_TITLE_CHARS } from "./api";
import { placeGroups, visibilityHint } from "./places";
import "./analyses.css";
import { Select } from "../../components/Select";

/**
 * Save: a new analysis (name, location, description, the range); Save as: the same for a copy;
 * Rename: name and description; Move: the location alone.
 */
export type SaveMode = "save" | "saveAs" | "rename" | "move";

export interface SaveValues {
  title: string;
  description: string;
  folderId: string | null;
  /** Keep the time range in use; off follows whatever range is in use when it is opened. */
  keepRange: boolean;
  /** A search template's inputs, as the dialog set their labels and choices. */
  parameters?: PatternParameter[] | undefined;
  /** "Speichern als…" of an exploration: its notes come along (board Graph084, frame 17). */
  withNotes?: boolean | undefined;
}

/** The inputs of a query saved as a search template (board Graph083, frame 11). */
export interface SaveTemplate {
  orgId: string;
  datasourceId: string;
  parameters: PatternParameter[];
  /** A template from typed text: each input's type is set here. */
  typesEditable: boolean;
  refId: string;
}

/** An exploration's keys per label and what is kept (board Graph084, frames 11 and 13). */
export interface SaveExploration {
  keys: SaveKeysProps["keys"];
  suggestions: SaveKeysProps["suggestions"];
  counts: SaveKeysProps["counts"];
  onKeys: (keys: Record<string, string | null>) => void;
  /** How many notes the exploration being copied carries; 0 asks nothing. */
  notes: number;
}

const TEMPLATE_EDITOR = pieceSource<ComponentProps<typeof TemplateInputsEditor>>(() =>
  loadArea("graphPatterns")
    .then(() => import("../graphPatterns/TemplateInputs"))
    .then((module) => ({ default: module.TemplateInputsEditor })),
);

/** What goes into the analysis, shown under the fields. */
export interface SaveSummary {
  sourceName: string;
  sourceKind: string;
  queries: number;
  steps: number;
  /** The visualization's name, translated. */
  visualization: string;
}

interface SaveAnalysisDialogProps {
  mode: SaveMode;
  initial: SaveValues;
  folders: readonly Folder[];
  /** Whether the top level of the organization may hold it (the org-wide write). */
  canTop: boolean;
  summary?: SaveSummary | undefined;
  /** The range in use, as the time picker names it ("Last 7 days"). */
  rangeLabel?: string | undefined;
  busy?: boolean;
  /** From a failed attempt. */
  error?: string | undefined;
  /** The query being saved, shown in full and read-only (a query handed over from Fragen). */
  query?: unknown;
  /** The query has parameters: it is saved as a search template with these inputs. */
  template?: SaveTemplate | undefined;
  /** The result is saved as an exploration ("Erkundung speichern"). */
  exploration?: SaveExploration | undefined;
  onSubmit: (values: SaveValues) => void;
  onClose: () => void;
}

const TITLES: Record<
  SaveMode,
  "analyses.save.title" | "analyses.saveAs.title" | "analyses.rename.title" | "analyses.move.title"
> = {
  save: "analyses.save.title",
  saveAs: "analyses.saveAs.title",
  rename: "analyses.rename.title",
  move: "analyses.move.title",
};

export function SaveAnalysisDialog({
  mode,
  initial,
  folders,
  canTop,
  summary,
  rangeLabel,
  busy = false,
  error,
  query,
  template,
  exploration,
  onSubmit,
  onClose,
}: SaveAnalysisDialogProps) {
  const { t } = useI18n();
  const formId = useId();
  const [values, setValues] = useState<SaveValues>(() =>
    template === undefined ? initial : { ...initial, parameters: template.parameters },
  );
  const [titleError, setTitleError] = useState<string | undefined>(undefined);
  const groups = placeGroups(t, folders, canTop);
  // The current place stays choosable even where the caller may not save anew (a move keeps it).
  const known = groups.some((group) => group.places.some((place) => place.id === values.folderId));
  const naming = mode !== "move";
  const placing = mode !== "rename";
  const full = mode === "save" || mode === "saveAs";
  const set = (patch: Partial<SaveValues>) => setValues((current) => ({ ...current, ...patch }));

  function submit() {
    const title = values.title.trim();
    if (naming && title === "") {
      setTitleError(t("analyses.save.nameRequired"));
      return;
    }
    onSubmit({ ...values, title, description: values.description.trim() });
  }

  return (
    <Dialog
      title={
        exploration !== undefined && mode === "save"
          ? t("analyses.save.explorationTitle")
          : t(TITLES[mode])
      }
      onClose={onClose}
      actions={
        <>
          {full ? (
            <Keys
              id={mode === "save" ? "explore.save" : "explore.saveAs"}
              className="analysis-save__keys"
            />
          ) : null}
          <button type="button" className="button button--secondary" onClick={onClose}>
            {t("analyses.dialog.cancel")}
          </button>
          <button type="submit" form={formId} className="button button--primary" disabled={busy}>
            {mode === "move"
              ? t("analyses.move.submit")
              : mode === "rename"
                ? t("analyses.rename.submit")
                : t("analyses.save.submit")}
          </button>
        </>
      }
    >
      <form
        id={formId}
        className="form analysis-save"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {mode === "save" ? <p className="analysis-save__lead">{t("analyses.save.lead")}</p> : null}
        <FormAlert>{error}</FormAlert>
        {naming ? (
          <TextField
            label={t("analyses.save.name")}
            value={values.title}
            maxLength={MAX_TITLE_CHARS}
            onValueChange={(title) => {
              set({ title });
              setTitleError(undefined);
            }}
            error={titleError}
            data-autofocus
            autoComplete="off"
          />
        ) : null}
        {placing ? (
          <div className="field">
            <label className="field__label" htmlFor={`${formId}-place`}>
              {t("analyses.save.place")}
            </label>
            <Select
              id={`${formId}-place`}
              value={values.folderId ?? ""}
              aria-describedby={`${formId}-visible`}
              onChange={(next) =>
                set({
                  folderId: next === "" ? null : next,
                })
              }
              data-autofocus={naming ? undefined : true}
            >
              {known ? null : (
                <option value={values.folderId ?? ""}>
                  {values.folderId === null
                    ? t("analyses.place.top")
                    : (folders.find((f) => f.id === values.folderId)?.name ?? "")}
                </option>
              )}
              {groups.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.places.map((place) => (
                    <option key={place.id ?? ""} value={place.id ?? ""}>
                      {place.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
            <p className="field__hint" id={`${formId}-visible`}>
              {visibilityHint(t, folders, values.folderId)}
              {summary === undefined
                ? null
                : ` ${t("analyses.place.queryRight", { source: summary.sourceName })}`}
            </p>
          </div>
        ) : null}
        {naming ? (
          <div className="field">
            <label className="field__label" htmlFor={`${formId}-description`}>
              {t("analyses.save.description")}{" "}
              <span className="analysis-save__optional">{t("analyses.save.optional")}</span>
            </label>
            <textarea
              id={`${formId}-description`}
              className="input analysis-save__description"
              rows={2}
              value={values.description}
              maxLength={MAX_DESCRIPTION_CHARS}
              placeholder={t("analyses.save.descriptionPlaceholder")}
              onChange={(event) => set({ description: event.currentTarget.value })}
            />
          </div>
        ) : null}
        {full && query !== undefined && query !== null ? (
          <QueryPreview label={t("analyses.save.query")} query={query} />
        ) : null}
        {full && template !== undefined ? (
          <LazyPiece
            source={TEMPLATE_EDITOR}
            props={{
              orgId: template.orgId,
              datasourceId: template.datasourceId,
              parameters: values.parameters ?? template.parameters,
              typesEditable: template.typesEditable,
              refId: template.refId,
              onChange: (parameters) => set({ parameters }),
            }}
          />
        ) : null}
        {full && exploration !== undefined ? (
          <LazyPiece
            source={SAVE_KEYS}
            props={{
              keys: exploration.keys,
              suggestions: exploration.suggestions,
              counts: exploration.counts,
              onChange: exploration.onKeys,
            }}
          />
        ) : null}
        {mode === "saveAs" && exploration !== undefined && exploration.notes > 0 ? (
          <label className="checkbox">
            <input
              type="checkbox"
              checked={values.withNotes === true}
              onChange={(event) => set({ withNotes: event.currentTarget.checked })}
            />
            {t("analyses.saveAs.withNotes", { count: exploration.notes })}
          </label>
        ) : null}
        {full && summary !== undefined ? (
          <div className="analysis-save__summary">
            <span className="analysis-save__caption">{t("analyses.save.summary")}</span>
            <span className="analysis-save__parts">
              <span className="analysis-save__source">
                <KindMark kind={summary.sourceKind} small />
                {summary.sourceName}
              </span>
              <span>
                {t(summary.queries === 1 ? "analyses.queriesOne" : "analyses.queriesMany", {
                  count: summary.queries,
                })}
              </span>
              <span>
                {t(summary.steps === 1 ? "analyses.stepsOne" : "analyses.stepsMany", {
                  count: summary.steps,
                })}
              </span>
              <span>{t("analyses.save.visualization", { name: summary.visualization })}</span>
            </span>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={values.keepRange}
                onChange={(event) => set({ keepRange: event.currentTarget.checked })}
              />
              {t("analyses.save.keepRange")}
              {rangeLabel === undefined ? null : (
                <span className="analysis-save__muted">
                  {t("analyses.save.keepRangeValue", { range: rangeLabel })}
                </span>
              )}
            </label>
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}
