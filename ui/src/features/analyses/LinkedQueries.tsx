import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import type { PatternParameter } from "../../api/generated/shapes";
import { LazyPiece, pieceSource } from "../../components/LazyPiece";
import { loadArea, useI18n } from "../../i18n/i18n";
import type { PanelModel, VariableModel } from "../dashboards/model";
import { datasourcesQuery } from "../datasources/api";
import { KindMark, kindSummary } from "../datasources/kindMarks";
import type { TemplatePanelInputs } from "../graphPatterns/SavedTemplates";
import "./analyses.css";

// The queries tab of a panel linked to a saved analysis, loaded by the panel editor only for such
// a panel: the panel editor's page carries none of it for other panels.

// "Aus Suchvorlage" (board Graph083 frame 13): a linked search template's inputs load with the
// texts of graph patterns.
const TEMPLATE_INPUTS = pieceSource<ComponentProps<typeof TemplatePanelInputs>>(() =>
  loadArea("graphPatterns")
    .then(() => import("../graphPatterns/SavedTemplates"))
    .then((module) => ({ default: module.TemplatePanelInputs })),
);

/** The queries tab of a linked panel, with a linked search template's inputs under it. */
export function LinkedQueries({
  parameters,
  variables,
  inputs,
  onInputs,
  inputsAfterSave,
  ...header
}: ComponentProps<typeof LinkedQueryHeader> & {
  /** The linked search template's parameters; none for another analysis. */
  parameters: readonly PatternParameter[] | undefined;
  variables: readonly VariableModel[];
  inputs: PanelModel["templateInputs"];
  onInputs: (inputs: PanelModel["templateInputs"]) => void;
  /** Other inputs than the stored ones only run once the panel is saved (no query rights). */
  inputsAfterSave: boolean;
}) {
  return (
    <>
      <LinkedQueryHeader {...header} />
      {parameters === undefined ? null : (
        <LazyPiece
          source={TEMPLATE_INPUTS}
          props={{ parameters, variables, inputs, onChange: onInputs, afterSave: inputsAfterSave }}
        />
      )}
    </>
  );
}

/**
 * The queries tab of a linked panel: the analysis named, its queries read-only, and the ways to
 * change them (in Explore, or by unlinking into a copy).
 */
export function LinkedQueryHeader({
  orgId,
  analysisId,
  title,
  version,
  refIds,
  datasourceId,
  onUnlink,
  onRemove,
}: {
  orgId: string;
  analysisId: string;
  title: string;
  version: number | undefined;
  refIds: readonly string[];
  datasourceId: string | undefined;
  onUnlink: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const sources = useQuery(datasourcesQuery(orgId));
  const source = sources.data?.find((s) => s.id === datasourceId);
  const sourceText =
    source === undefined ? "" : `${source.name} (${kindSummary(t, source.kind) ?? source.kind})`;
  return (
    <article className="linked-query" aria-label={t("analyses.linked.label", { title })}>
      <header className="linked-query__head">
        <span className="linked-query__refs">{refIds.join(", ")}</span>
        {source === undefined ? null : <KindMark kind={source.kind} small />}
        <span className="analysis-row__title">
          <span className="linked-query__title">{title}</span>
          <span className="analysis-row__detail">
            {version === undefined
              ? sourceText
              : t("analyses.linked.detail", { source: sourceText, version })}
          </span>
        </span>
        <span className="linked-query__actions">
          <Link
            to="/explore"
            search={{ analysis: analysisId }}
            className="button button--secondary button--small"
          >
            {t("analyses.linked.edit")}
          </Link>
          <button
            type="button"
            className="button button--secondary button--small"
            onClick={onUnlink}
          >
            {t("analyses.linked.unlink")}
          </button>
          <button type="button" className="button button--ghost button--small" onClick={onRemove}>
            {t("analyses.linked.remove")}
          </button>
        </span>
      </header>
      <p className="linked-query__note">{t("analyses.linked.note")}</p>
    </article>
  );
}
