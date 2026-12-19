import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { kindLabel, StepsEditor } from "../../analysis/StepsEditor";
import { asSteps, type StepsRun } from "../../analysis/steps";
import { isApiError } from "../../api/client";
import { Breadcrumbs } from "../../components/Breadcrumbs";
import { Button, buttonClass } from "../../components/Button";
import { Card } from "../../components/Card";
import { Checkbox } from "../../components/Checkbox";
import { EmptyState } from "../../components/EmptyState";
import { Field, FieldError, FieldGroup, Input } from "../../components/Field";
import { FormAlert } from "../../components/FormAlert";
import { Icon } from "../../components/Icon";
import { Notice } from "../../components/Notice";
import { Page, PageActions } from "../../components/Page";
import { SaveBar } from "../../components/SaveBar";
import { Select } from "../../components/Select";
import { Switch } from "../../components/Switch";
import { Tag } from "../../components/Tag";
import { type MessageKey, useI18n } from "../../i18n/i18n";
import { fill } from "../../lib/sentence";
import { switchOn } from "../../lib/switches";
import { showToast } from "../../lib/toasts";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { unsavedText, useLeaveGuard } from "../../shell/useLeaveGuard";
import { dashboardQuery } from "../dashboards/api";
import { datasourcesQuery } from "../datasources/api";
import { QueryEditor } from "../datasources/editors/QueryEditor";
import { isLocked, ManagedBadge, useManaged } from "../provisioning/Managed";
import {
  ALERTING_KEY,
  type AlertingSource,
  alertingSourcesQuery,
  COMPARISONS,
  type ConditionOp,
  type ContactPoint,
  contactPointsQuery,
  createRule,
  FIELD_FUNCTIONS,
  FRAME_FUNCTIONS,
  GRAPH_COUNTS,
  GRAPH_MEASURES,
  type GraphMeasure,
  NODE_FUNCTIONS,
  type Preview,
  type PreviewInstance,
  parseRule,
  RANGES,
  type Rule,
  ruleQuery,
  setRulePaused,
  updateRule,
} from "./api";
import { ConditionChart } from "./ConditionChart";
import { routingAvailable } from "./policies";
import { RulePreview } from "./RulePreview";
import { DirectNote, PolicyRoutes } from "./RuleRouting";
import { alertingErrorText, reasonField } from "./reasons";
import type { NewRuleSearch } from "./routes";
import { changedRuleParts, functionKey, PART_LABELS } from "./ruleEditorModel";
import {
  conditionOf,
  type DraftErrors,
  type DraftField,
  draftFromPanel,
  draftFromRule,
  durationText,
  emptyDraft,
  fittingSteps,
  forChoices,
  inputOf,
  intervalChoices,
  MAX_LABELS,
  MAX_RULE_STEPS,
  measureReadsStep,
  type PanelSource,
  panelChanged,
  panelQuery,
  RANGE_CHOICES,
  REMINDER_CHOICES,
  type RuleDraft,
  reduceOf,
  type Shape,
  shapeForKind,
  stepProperties,
  stepTypeFor,
  validateDraft,
  withInterval,
  withMeasure,
  withStepFor,
} from "./ruleModel";
import {
  CHECK_SENTENCE_STRONG,
  checkSentenceParts,
  RULE_SENTENCE_STRONG,
  ruleSentenceParts,
} from "./sentence";
import { Segmented, useAlerting, useAlertTime } from "./shared";
import "./ruleEditor.css";

/** "Neue Regel": empty, from a panel, or a copy of another rule. */
export function NewRulePage() {
  const search = useSearch({ from: "/_app/alerting/rules/new" }) as NewRuleSearch;
  const { orgId } = useAlerting();
  const panel = usePanelSource(orgId, search.dashboard, search.panel);
  const from = useQuery({
    ...ruleQuery(orgId, search.from ?? ""),
    enabled: search.from !== undefined,
  });
  const { t } = useI18n();
  if (
    (search.dashboard !== undefined && panel.pending) ||
    (search.from !== undefined && from.isPending)
  ) {
    return <p className="loading">{t("common.loading")}</p>;
  }
  let initial = emptyDraft();
  if (from.data !== undefined) {
    initial = {
      ...draftFromRule(from.data),
      name: t("alerting.editor.copyName", { name: from.data.name }),
    };
  } else if (panel.source !== undefined) {
    initial = draftFromPanel(panel.source);
  }
  return (
    <RuleEditor
      key={`${search.dashboard}:${search.panel}:${search.from}`}
      initial={initial}
      panel={panel.source}
    />
  );
}

/**
 * An existing rule: its fields, version and the panel it was made from. With the alerting switch
 * on it stands under `/alerting/rules/$ruleId/edit` (board Redesign089, D9), and without
 * `alerts:write` that address leads to the rule's overview.
 */
export function EditRulePage() {
  const { ruleId = "" } = useParams({ strict: false });
  const { orgId, permissions, canWrite } = useAlerting();
  const { t } = useI18n();
  const rule = useQuery({ ...ruleQuery(orgId, ruleId), enabled: orgId !== "" });
  const panel = usePanelSource(
    orgId,
    rule.data?.dashboardId ?? undefined,
    rule.data?.panelId ?? undefined,
  );
  if (switchOn("alerting") && permissions.loaded && !canWrite) {
    return <Navigate to="/alerting/rules/$ruleId" params={{ ruleId }} replace />;
  }
  if (rule.isPending) {
    return <p className="loading">{t("common.loading")}</p>;
  }
  if (rule.isError) {
    return (
      <Page title={t("alerting.editor.title")}>
        <EmptyState icon="alert" title={t("alerting.editor.notFound")}>
          {alertingErrorText(t, rule.error)}
        </EmptyState>
      </Page>
    );
  }
  return (
    <RuleEditor
      key={`${rule.data.id}:${rule.data.version}`}
      stored={rule.data}
      initial={draftFromRule(rule.data)}
      panel={panel.source}
    />
  );
}

/** The panel a rule was made from (or is made from now), read with the person's rights. */
function usePanelSource(
  orgId: string,
  dashboardId: string | undefined,
  panelId: string | undefined,
): { source: PanelSource | undefined; pending: boolean } {
  const dashboard = useQuery({
    ...dashboardQuery(orgId, dashboardId ?? ""),
    enabled: orgId !== "" && dashboardId !== undefined,
  });
  if (dashboardId === undefined || panelId === undefined) {
    return { source: undefined, pending: false };
  }
  const model = dashboard.data?.model;
  const panel = model?.panels.find((p) => p.id === panelId);
  if (model === undefined || panel === undefined) {
    return { source: undefined, pending: dashboard.isPending };
  }
  const target = panel.targets.find((item) => item.hide !== true) ?? panel.targets[0];
  return {
    pending: false,
    source: {
      dashboardId,
      panelId,
      title: panel.title,
      dashboardTitle: model.title,
      timeFrom: panel.timeFrom === undefined ? model.timeRange.from : `now-${panel.timeFrom}`,
      target:
        target === undefined
          ? undefined
          : { datasourceId: target.datasourceId, query: target.query },
      variables: model.variables,
    },
  };
}

const COMPARISON_KEYS: Record<ConditionOp, MessageKey> = {
  gt: "alerting.condition.gt",
  gte: "alerting.condition.gte",
  lt: "alerting.condition.lt",
  lte: "alerting.condition.lte",
  eq: "alerting.condition.eq",
  ne: "alerting.condition.ne",
  outside: "alerting.condition.outside",
  inside: "alerting.condition.inside",
};

/**
 * The rule editor (board Alerting.dc.html, frames 4 to 7): five steps under each other (query,
 * reduce, condition, evaluation, labels and notification), the preview of the evaluation and the
 * message on the right, and one explicit save. A save on an older version shows the stored one.
 *
 * With the alerting switch on it is rebuilt (board Redesign089, frames 12 and 13, D3, D10 to
 * D12): the rule as a sentence on top, three questions instead of five numbers (only query,
 * reduce and condition are numbered steps, in the first), functions in words with their
 * technical name, the shape read from the source and the evaluation instead of chosen, the
 * values of the last evaluation with the limit as a small chart, and the bar to save at the
 * lower edge with the question before leaving. The fields are the same in both.
 */
function RuleEditor({
  initial,
  stored,
  panel,
}: {
  initial: RuleDraft;
  stored?: Rule;
  panel: PanelSource | undefined;
}) {
  const { t, language } = useI18n();
  const ids = useId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { orgId, status, canWrite, canContacts } = useAlerting();
  const routingOn = routingAvailable(status);
  const [previewed, setPreviewed] = useState<readonly PreviewInstance[] | undefined>(undefined);
  // Where the steps ran in the last preview, for the badges and sentences on their cards.
  const [ranSteps, setRanSteps] = useState<Preview["steps"]>([]);
  // The whole last preview, for the chart of the condition (D12).
  const [lastPreview, setLastPreview] = useState<Preview | undefined>(undefined);
  const redesign = switchOn("alerting");
  useDocumentTitle(stored === undefined ? "alerting.editor.newTitle" : "alerting.editor.title");
  const [draft, setDraft] = useState(initial);
  const [shown, setShown] = useState<DraftErrors>({});
  const [conflict, setConflict] = useState<Rule | null>(null);
  const [paused, setPaused] = useState(stored?.paused ?? false);
  // Pausing and resuming raise the stored version; a later Save sends the one they answered, so
  // it does not conflict with the person's own change. The draft stays as it is.
  const [version, setVersion] = useState(stored?.version ?? 0);
  const sources = useQuery({ ...alertingSourcesQuery(orgId), enabled: orgId !== "" });
  const allSources = useQuery({ ...datasourcesQuery(orgId), enabled: orgId !== "" });
  const points = useQuery({ ...contactPointsQuery(orgId), enabled: orgId !== "" });
  const time = useAlertTime();
  const bounds = {
    minIntervalSecs: status?.limits.minIntervalSecs ?? 30,
    maxContactPointsPerRule: status?.limits.maxContactPointsPerRule ?? 5,
  };
  // A rule a provisioning set manages is changed through its file, unless unlocked.
  const managed = useManaged("alertRule", stored?.id);
  const readOnly = !canWrite || stored?.queryHidden === true || isLocked(managed);
  const source: AlertingSource | undefined =
    sources.data?.find((item) => item.datasourceId === draft.datasourceId) ??
    (() => {
      const any = allSources.data?.find((item) => item.id === draft.datasourceId);
      return any === undefined
        ? undefined
        : { datasourceId: any.id, name: any.name, kind: any.kind };
    })();
  const sourceOptedIn =
    sources.data?.some((item) => item.datasourceId === draft.datasourceId) ?? true;
  const changes = changedRuleParts(initial, draft);
  const leave = useLeaveGuard(
    redesign && !readOnly && changes.length > 0,
    unsavedText(t, changes.length),
  );

  const save = useMutation({
    mutationFn: async (overwrite: Rule | null) => {
      const input = inputOf(draft, routingOn);
      if (stored === undefined) return createRule(orgId, input);
      return updateRule(orgId, stored.id, input, overwrite?.version ?? version);
    },
    onSuccess: async (saved) => {
      setConflict(null);
      showToast({ message: t("alerting.editor.saved", { name: saved.name }) });
      queryClient.setQueryData([ALERTING_KEY, orgId, "rule", saved.id], saved);
      await queryClient.invalidateQueries({ queryKey: [ALERTING_KEY, orgId] });
      if (stored === undefined) {
        // Saved: nothing is lost on the way to the new rule.
        leave.release();
        void navigate({ to: "/alerting/rules/$ruleId", params: { ruleId: saved.id } });
      }
    },
    onError: (error) => {
      if (isApiError(error, "version_conflict") && error.current !== undefined) {
        try {
          setConflict(parseRule(error.current));
        } catch {
          setConflict(null);
        }
      }
    },
  });
  const pause = useMutation({
    mutationFn: (next: boolean) => setRulePaused(orgId, stored?.id ?? "", next),
    onSuccess: async (saved) => {
      setPaused(saved.paused);
      setVersion(saved.version);
      showToast({
        message: t(saved.paused ? "alerting.rules.paused" : "alerting.rules.resumed", {
          name: saved.name,
        }),
      });
      await queryClient.invalidateQueries({ queryKey: [ALERTING_KEY, orgId, "rules"] });
    },
    onError: (error) => showToast({ message: alertingErrorText(t, error), error: true }),
  });

  function update(patch: Partial<RuleDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function onPreview(preview: Preview) {
    setPreviewed(preview.instances);
    setRanSteps(preview.steps);
    setLastPreview(preview);
    // The shape follows the answer, not a choice (D11): what the query gave is what is reduced.
    const answered = preview.shape;
    if (
      redesign &&
      !readOnly &&
      (answered === "frame" || answered === "documents" || answered === "graph") &&
      answered !== draft.shape
    ) {
      update({ shape: answered });
    }
  }

  function submit() {
    const errors = validateDraft(draft, bounds);
    setShown(errors);
    if (Object.keys(errors).length > 0) {
      const first = Object.keys(errors)[0];
      document.getElementById(`${ids}-${first}`)?.focus();
      return;
    }
    save.mutate(null);
  }

  // A server reason that belongs to a field shows there; the others above the form.
  const serverField = save.isError && conflict === null ? reasonField(save.error) : undefined;
  const fieldError = (field: DraftField): string | undefined => {
    const own = shown[field];
    if (own !== undefined) return t(own.key, own.params ?? {});
    if (serverField === field) return alertingErrorText(t, save.error);
    return undefined;
  };
  const formError =
    save.isError && conflict === null && serverField === undefined
      ? alertingErrorText(t, save.error)
      : null;

  const title = stored === undefined ? t("alerting.editor.newTitle") : stored.name;
  // With the alerting switch on a rule has its overview (board Redesign089, D9): the way back.
  const overview = switchOn("alerting");
  const shapeLabel = draft.shape;
  const panelTitle = panel?.dashboardTitle;

  const queryFields = (
    <>
      {panel === undefined ? null : (
        <p className="alert-muted">
          {t("alerting.editor.fromPanel", {
            panel: panel.title,
            dashboard: panelTitle ?? "",
          })}
        </p>
      )}
      {panel !== undefined && stored !== undefined && !readOnly && panelChanged(draft, panel) ? (
        <div className="alert-note alert-note--row">
          <span>{t("alerting.editor.panelChanged")}</span>
          <Button size="small" onClick={() => update(panelQuery(panel))}>
            {t("alerting.editor.takeQuery")}
          </Button>
        </div>
      ) : null}
      <div className="alert-grid2">
        <Field
          id={`${ids}-datasourceId`}
          label={t("alerting.editor.source")}
          error={fieldError("datasourceId")}
        >
          <Select
            id={`${ids}-datasourceId`}
            value={draft.datasourceId}
            disabled={readOnly}
            aria-invalid={fieldError("datasourceId") === undefined ? undefined : true}
            onChange={(id) => {
              const kind = sources.data?.find((item) => item.datasourceId === id)?.kind ?? "";
              update({ datasourceId: id, query: undefined, shape: shapeForKind(kind) });
            }}
          >
            <option value="" hidden>
              {t("alerting.editor.sourcePick")}
            </option>
            {(sources.data ?? []).map((item) => (
              <option key={item.datasourceId} value={item.datasourceId}>
                {item.name}
              </option>
            ))}
            {source !== undefined && !sourceOptedIn ? (
              <option value={source.datasourceId}>{source.name}</option>
            ) : null}
          </Select>
        </Field>
        <Field id={`${ids}-range`} label={t("alerting.editor.range")}>
          <Select
            id={`${ids}-range`}
            value={String(draft.rangeSecs)}
            disabled={readOnly}
            onChange={(value) => update({ rangeSecs: Number(value) })}
          >
            {withCurrent(RANGE_CHOICES, draft.rangeSecs).map((secs) => (
              <option key={secs} value={String(secs)}>
                {t("alerting.editor.rangeLast", { duration: durationText(t, secs) })}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {sources.data !== undefined && sources.data.length === 0 ? (
        <p className="alert-note">{t("alerting.editor.noSources")}</p>
      ) : null}
      {Object.keys(draft.variables).length === 0 ? null : (
        <p className="alert-muted">
          {t("alerting.editor.variables")}{" "}
          {Object.entries(draft.variables).map(([name, value]) => (
            <Tag key={name} mono>
              ${name} = {Array.isArray(value) ? value.join(", ") : String(value)}
            </Tag>
          ))}
        </p>
      )}
      {source === undefined ? null : (
        <div className={fieldError("query") === undefined ? undefined : "alert-invalid"}>
          {readOnly ? (
            <pre className="alert-code">{JSON.stringify(draft.query, null, 2)}</pre>
          ) : (
            <QueryEditor
              orgId={orgId}
              datasource={{ id: source.datasourceId, kind: source.kind }}
              query={draft.query}
              onChange={(query) => update({ query })}
              label={t("alerting.editor.query")}
            />
          )}
          {fieldError("query") === undefined ? null : (
            <FieldError id={`${ids}-query`}>{fieldError("query")}</FieldError>
          )}
        </div>
      )}
      {draft.shape === "graph" && !readOnly && source !== undefined ? (
        // Board Graph088, frame 3: the same catalog and cards as in Explore, at most 20
        // steps; each says where it ran in the last preview (database library or server).
        <StepsEditor
          steps={asSteps(draft.steps)}
          onChange={(steps) => update({ steps })}
          refIds={["A"]}
          inputs={[]}
          run={stepsRunOf(ranSteps)}
          kindOf={() => source.kind}
          compact
          ruleShape="graph"
          maxSteps={MAX_RULE_STEPS}
        />
      ) : draft.steps.length === 0 ? null : (
        <div className="alert-steps">
          <span className="alert-muted">
            {t("alerting.editor.steps", { count: draft.steps.length })}
          </span>
          {draft.steps.map((step, index) => {
            const remove = readOnly
              ? {}
              : {
                  removeLabel: t("alerting.editor.removeStep", { name: stepName(step) }),
                  onRemove: () => update({ steps: draft.steps.filter((_, i) => i !== index) }),
                };
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: steps are in order and only removed
              <Tag key={index} mono {...remove}>
                {stepName(step)}
              </Tag>
            );
          })}
        </div>
      )}
      {source === undefined ? null : (
        <p className="alert-hint">
          {sourceOptedIn ? t("alerting.editor.optedIn") : t("alerting.editor.notOptedIn")}
        </p>
      )}
    </>
  );

  const reduceFields = (
    <>
      {draft.shape === "frame" ? (
        <>
          {redesign ? (
            <Field id={`${ids}-frameFunction`} label={t("alerting.editor.fromEach")}>
              <Select
                id={`${ids}-frameFunction`}
                value={draft.frameFunction}
                disabled={readOnly}
                onChange={(fn) => update({ frameFunction: fn as RuleDraft["frameFunction"] })}
              >
                {FRAME_FUNCTIONS.map((fn) => (
                  <option key={fn} value={fn}>
                    {t("alerting.editor.fnWithName", { word: t(functionKey(fn)), fn })}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Segmented
              label={t("alerting.editor.function")}
              value={draft.frameFunction}
              disabled={readOnly}
              options={FRAME_FUNCTIONS.map((fn) => ({ value: fn, label: fn, mono: true }))}
              onChange={(fn) => update({ frameFunction: fn as RuleDraft["frameFunction"] })}
            />
          )}
          <p className="alert-hint">{t(`alerting.editor.frameHint.${draft.frameFunction}`)}</p>
        </>
      ) : null}
      {draft.shape === "documents" ? (
        <>
          <Segmented
            label={t("alerting.editor.documentsMode")}
            value={draft.documentsMode}
            disabled={readOnly}
            options={[
              { value: "count", label: t("alerting.editor.documentsCount") },
              { value: "field", label: t("alerting.editor.documentsField") },
            ]}
            onChange={(mode) => update({ documentsMode: mode as "count" | "field" })}
          />
          {draft.documentsMode === "field" ? (
            <div className="alert-grid2">
              <Field
                id={`${ids}-documentsPath`}
                label={t("alerting.editor.path")}
                error={fieldError("documentsPath")}
              >
                <Input
                  id={`${ids}-documentsPath`}
                  mono
                  value={draft.documentsPath}
                  placeholder="$.queue.depth"
                  spellCheck={false}
                  readOnly={readOnly}
                  aria-invalid={fieldError("documentsPath") === undefined ? undefined : true}
                  onChange={(event) => update({ documentsPath: event.target.value })}
                />
              </Field>
              <Field id={`${ids}-fieldFunction`} label={t("alerting.editor.function")}>
                <Select
                  id={`${ids}-fieldFunction`}
                  value={draft.documentsFunction}
                  disabled={readOnly}
                  onChange={(fn) =>
                    update({ documentsFunction: fn as RuleDraft["documentsFunction"] })
                  }
                >
                  {FIELD_FUNCTIONS.map((fn) => (
                    <option key={fn} value={fn}>
                      {redesign
                        ? t("alerting.editor.fnWithName", { word: t(functionKey(fn)), fn })
                        : fn}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          ) : null}
          <p className="alert-hint">
            {t(
              draft.documentsMode === "count"
                ? "alerting.editor.countHint"
                : "alerting.editor.fieldHint",
            )}
          </p>
        </>
      ) : null}
      {draft.shape === "graph" ? (
        <GraphMeasureFields
          ids={ids}
          draft={draft}
          readOnly={readOnly}
          fieldError={fieldError}
          onChange={(next) => setDraft(next)}
        />
      ) : null}
      {draft.shape === "graph" && draft.graphMeasure === "count" ? (
        <>
          <Segmented
            label={t("alerting.editor.graphCount")}
            value={draft.graphCount}
            disabled={readOnly}
            options={GRAPH_COUNTS.map((count) => ({
              value: count,
              label: t(`alerting.reduce.graph.${count}`),
            }))}
            onChange={(count) => update({ graphCount: count as RuleDraft["graphCount"] })}
          />
          {draft.graphCount === "paths" ? null : (
            <Field
              id={`${ids}-graphLabel`}
              label={t("alerting.editor.graphLabel")}
              error={fieldError("graphLabel")}
            >
              <Input
                id={`${ids}-graphLabel`}
                mono
                value={draft.graphLabel}
                placeholder={t("alerting.editor.graphLabelAll")}
                readOnly={readOnly}
                onChange={(event) => update({ graphLabel: event.target.value })}
              />
            </Field>
          )}
          <p className="alert-hint">{t("alerting.editor.graphHint")}</p>
        </>
      ) : null}
    </>
  );

  const conditionFields = (
    <>
      <p className="alert-muted">{t("alerting.editor.firesWhen")}</p>
      <div className="alert-grid3">
        <Field id={`${ids}-op`} label={t("alerting.editor.comparison")}>
          <Select
            id={`${ids}-op`}
            value={draft.op}
            disabled={readOnly}
            onChange={(op) => update({ op: op as ConditionOp })}
          >
            {[...COMPARISONS, ...RANGES].map((op) => (
              <option key={op} value={op}>
                {t(COMPARISON_KEYS[op])}
              </option>
            ))}
          </Select>
        </Field>
        {draft.op === "outside" || draft.op === "inside" ? (
          <>
            <NumberField
              id={`${ids}-low`}
              label={t("alerting.editor.low")}
              value={draft.low}
              error={fieldError("low")}
              readOnly={readOnly}
              onChange={(low) => update({ low })}
            />
            <NumberField
              id={`${ids}-high`}
              label={t("alerting.editor.high")}
              value={draft.high}
              error={fieldError("high")}
              readOnly={readOnly}
              onChange={(high) => update({ high })}
            />
          </>
        ) : (
          <NumberField
            id={`${ids}-value`}
            label={t("alerting.editor.threshold")}
            value={draft.value}
            error={fieldError("value")}
            readOnly={readOnly}
            onChange={(value) => update({ value })}
          />
        )}
      </div>
      <p className="alert-hint">{t("alerting.editor.conditionHint")}</p>
    </>
  );

  const evaluationFields = (
    <>
      <div className="alert-grid2">
        <Field
          id={`${ids}-intervalSecs`}
          label={t("alerting.editor.interval")}
          hint={t("alerting.editor.intervalHint", {
            min: durationText(t, bounds.minIntervalSecs),
          })}
          error={fieldError("intervalSecs")}
        >
          <Select
            id={`${ids}-intervalSecs`}
            value={String(draft.intervalSecs)}
            disabled={readOnly}
            onChange={(value) => setDraft((current) => withInterval(current, Number(value)))}
          >
            {intervalChoices(bounds.minIntervalSecs, draft.intervalSecs).map((secs) => (
              <option key={secs} value={String(secs)}>
                {durationText(t, secs)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id={`${ids}-forSecs`}
          label={t(redesign ? "alerting.editor.notifyAfter" : "alerting.editor.for")}
          hint={t(redesign ? "alerting.editor.notifyAfterHint" : "alerting.editor.forHint")}
          error={fieldError("forSecs")}
        >
          <Select
            id={`${ids}-forSecs`}
            value={String(draft.forSecs)}
            disabled={readOnly}
            onChange={(value) => update({ forSecs: Number(value) })}
          >
            {forChoices(draft.intervalSecs, draft.forSecs).map((secs) => (
              <option key={secs} value={String(secs)}>
                {secs === 0 ? t("alerting.editor.forNow") : durationText(t, secs)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={`${ids}-noData`} label={t("alerting.editor.noData")}>
          <Select
            id={`${ids}-noData`}
            value={draft.noDataState}
            disabled={readOnly}
            onChange={(value) => update({ noDataState: value as RuleDraft["noDataState"] })}
          >
            <option value="no_data">{t("alerting.editor.noDataState")}</option>
            <option value="ok">{t("alerting.editor.noDataOk")}</option>
            <option value="firing">{t("alerting.editor.noDataFiring")}</option>
          </Select>
        </Field>
        <Field id={`${ids}-error`} label={t("alerting.editor.onError")}>
          <Select
            id={`${ids}-error`}
            value={draft.errorState}
            disabled={readOnly}
            onChange={(value) => update({ errorState: value as RuleDraft["errorState"] })}
          >
            <option value="error">{t("alerting.editor.errorState")}</option>
            <option value="keep">{t("alerting.editor.errorKeep")}</option>
          </Select>
        </Field>
      </div>
    </>
  );

  const notifyFields = (
    <>
      <FieldGroup
        id={`${ids}-labels`}
        label={t("alerting.editor.labels")}
        error={fieldError("labels")}
      >
        {draft.labels.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place
          <div key={index} className="alert-label-row">
            <Input
              mono
              value={row.key}
              placeholder={t("alerting.editor.labelKey")}
              aria-label={t("alerting.editor.labelKeyNamed", { index: index + 1 })}
              readOnly={readOnly}
              onChange={(event) =>
                update({
                  labels: draft.labels.map((r, i) =>
                    i === index ? { ...r, key: event.target.value } : r,
                  ),
                })
              }
            />
            <Input
              mono
              value={row.value}
              placeholder={t("alerting.editor.labelValue")}
              aria-label={t("alerting.editor.labelValueNamed", { index: index + 1 })}
              readOnly={readOnly}
              onChange={(event) =>
                update({
                  labels: draft.labels.map((r, i) =>
                    i === index ? { ...r, value: event.target.value } : r,
                  ),
                })
              }
            />
            {readOnly ? null : (
              <Button
                variant="ghost"
                size="small"
                aria-label={t("alerting.editor.removeLabel", {
                  name: row.key || String(index + 1),
                })}
                title={t("alerting.editor.removeLabelShort")}
                onClick={() => update({ labels: draft.labels.filter((_, i) => i !== index) })}
              >
                <Icon name="close" />
              </Button>
            )}
          </div>
        ))}
        {readOnly || draft.labels.length >= MAX_LABELS ? null : (
          <Button
            size="small"
            onClick={() => update({ labels: [...draft.labels, { key: "", value: "" }] })}
          >
            <Icon name="plus" />
            {t("alerting.editor.addLabel")}
          </Button>
        )}
      </FieldGroup>
      {routingOn ? (
        <Field
          readOnlyValue
          id={`${ids}-routing`}
          label={t("alerting.routing.label")}
          hint={t("alerting.routing.hint")}
        >
          <Segmented
            label={t("alerting.routing.label")}
            value={draft.routing}
            disabled={readOnly}
            options={[
              { value: "policies", label: t("alerting.routing.policies") },
              { value: "direct", label: t("alerting.routing.directLabel") },
            ]}
            onChange={(value) => update({ routing: value === "direct" ? "direct" : "policies" })}
          />
        </Field>
      ) : null}
      {routingOn && draft.routing === "policies" ? (
        <PolicyRoutes
          orgId={orgId}
          draft={draft}
          instances={previewed}
          points={points.data ?? []}
          canContacts={canContacts}
        />
      ) : (
        <>
          <FieldGroup
            id={`${ids}-contactPointIds-group`}
            label={t("alerting.editor.contactPoints", {
              max: bounds.maxContactPointsPerRule,
            })}
            hint={t("alerting.editor.contactPointsHint")}
            error={fieldError("contactPointIds")}
          >
            {(points.data ?? []).length === 0 ? (
              <p className="alert-muted">{t("alerting.editor.noContactPoints")}</p>
            ) : (
              <ul className="alert-pick-list" id={`${ids}-contactPointIds`} tabIndex={-1}>
                {(points.data ?? []).map((point) => (
                  <li key={point.id}>
                    <Checkbox
                      className="alert-pick"
                      label={
                        <>
                          <span className="alert-pick__name">{point.name}</span>
                          <span className="alert-muted">{contactSummary(t, point)}</span>
                        </>
                      }
                      checked={draft.contactPointIds.includes(point.id)}
                      disabled={readOnly}
                      onChange={(event) =>
                        update({
                          contactPointIds: event.target.checked
                            ? [...draft.contactPointIds, point.id]
                            : draft.contactPointIds.filter((id) => id !== point.id),
                        })
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </FieldGroup>
          {routingOn ? (
            <DirectNote
              orgId={orgId}
              draft={draft}
              points={points.data ?? []}
              readOnly={readOnly}
              onSwitch={() => update({ routing: "policies" })}
            />
          ) : null}
        </>
      )}
      <div className="alert-grid2">
        {routingOn && draft.routing === "policies" ? null : (
          <Field id={`${ids}-reminder`} label={t("alerting.editor.reminder")}>
            <Select
              id={`${ids}-reminder`}
              value={String(draft.reminderSecs)}
              disabled={readOnly}
              onChange={(value) => update({ reminderSecs: Number(value) })}
            >
              {withCurrent(REMINDER_CHOICES, draft.reminderSecs).map((secs) => (
                <option key={secs} value={String(secs)}>
                  {secs === 0
                    ? t("alerting.editor.reminderOff")
                    : t("alerting.editor.reminderEvery", { duration: durationText(t, secs) })}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field
          id={`${ids}-runbookUrl`}
          label={t("alerting.editor.runbook")}
          error={fieldError("runbookUrl")}
        >
          <Input
            id={`${ids}-runbookUrl`}
            type="url"
            value={draft.runbookUrl}
            placeholder="https://"
            readOnly={readOnly}
            aria-invalid={fieldError("runbookUrl") === undefined ? undefined : true}
            onChange={(event) => update({ runbookUrl: event.target.value })}
          />
        </Field>
      </div>
    </>
  );

  if (redesign) {
    const fires = ruleSentenceParts(t, language, {
      reduce: reduceOf(draft),
      condition: conditionOf(draft),
      forSecs: draft.forSecs,
    });
    const checks = checkSentenceParts(t, {
      intervalSecs: draft.intervalSecs,
      rangeSecs: draft.rangeSecs,
      source: source?.name ?? t("alerting.editor.noSourceYet"),
      forSecs: draft.forSecs,
    });
    const answered = lastPreview?.shape ?? null;
    const lead =
      stored === undefined
        ? t("alerting.editor.newLead")
        : `${t("alerting.editor.editing")} · ${t("alerting.editor.version", {
            version,
            name: stored.updatedByName ?? "",
            at: time(stored.updatedAt),
          })}`;
    return (
      <Page title={title} lead={lead}>
        <Breadcrumbs
          crumbs={[
            { label: t("alerting.title"), link: { to: "/alerting" } },
            { label: t("alerting.tab.rules"), link: { to: "/alerting" } },
            ...(stored === undefined
              ? [{ label: title }]
              : [
                  {
                    label: title,
                    link: { to: "/alerting/rules/$ruleId" as const, params: { ruleId: stored.id } },
                  },
                  { label: t("alerting.overview.edit") },
                ]),
          ]}
        />
        {stored === undefined ? null : (
          <PageActions>
            {/* Acts at once, as everything in the header (D3); saving is the bar below. */}
            <label className="alert-switch-row">
              <Switch
                checked={!paused}
                disabled={readOnly}
                onChange={(event) => !pause.isPending && pause.mutate(!event.currentTarget.checked)}
              />
              {t("alerting.editor.active")}
            </label>
          </PageActions>
        )}
        <div className="rule-editor__top">
          <p className="rule-editor__sentence" aria-live="polite">
            {fill(fires.template, fires.values, RULE_SENTENCE_STRONG)}{" "}
            {fill(checks.template, checks.values, CHECK_SENTENCE_STRONG)}
          </p>
          <FormAlert>{formError}</FormAlert>
          {conflict === null ? null : (
            <Notice
              tone="danger"
              role="alert"
              actions={
                <>
                  <Button
                    size="small"
                    onClick={() => {
                      setDraft(draftFromRule(conflict));
                      setConflict(null);
                      save.reset();
                    }}
                  >
                    {t("alerting.editor.conflictLoad")}
                  </Button>
                  <Button variant="danger" size="small" onClick={() => save.mutate(conflict)}>
                    {t("alerting.editor.conflictOverwrite")}
                  </Button>
                </>
              }
            >
              {t("alerting.editor.conflict", {
                name: conflict.updatedByName ?? "",
                version: conflict.version,
              })}
            </Notice>
          )}
          {stored?.queryHidden === true ? (
            <Notice>{t("alerting.editor.queryHidden")}</Notice>
          ) : null}
          {canWrite ? null : <Notice>{t("alerting.list.readOnly")}</Notice>}
          <ManagedBadge record={managed} name={title} />
        </div>
        <div className="rule-editor">
          <div className="rule-editor__form">
            <Card title={t("alerting.editor.generalShort")} titleAs="h2" padded>
              <div className="rule-editor__fields">
                <Field
                  id={`${ids}-name`}
                  label={t("alerting.editor.name")}
                  error={fieldError("name")}
                >
                  <Input
                    id={`${ids}-name`}
                    value={draft.name}
                    maxLength={200}
                    readOnly={readOnly}
                    aria-invalid={fieldError("name") === undefined ? undefined : true}
                    onChange={(event) => update({ name: event.target.value })}
                  />
                </Field>
                <Field id={`${ids}-description`} label={t("alerting.editor.description")}>
                  <Input
                    id={`${ids}-description`}
                    value={draft.description}
                    readOnly={readOnly}
                    onChange={(event) => update({ description: event.target.value })}
                  />
                </Field>
              </div>
            </Card>
            <Card title={t("alerting.editor.q.when")} titleAs="h2" padded>
              <ol className="rule-editor__steps">
                <RuleStep
                  number={1}
                  title={t("alerting.editor.step.query")}
                  extra={
                    <span className="rule-editor__muted">
                      {t("alerting.editor.yields", {
                        what: t(`alerting.editor.shapeWord.${draft.shape}`),
                      })}{" "}
                      <Tag mono>{draft.shape}</Tag>
                    </span>
                  }
                >
                  {queryFields}
                  {answered === "trace" ? (
                    <Notice tone="warning">{t("alerting.evalError.trace_needs_table")}</Notice>
                  ) : null}
                </RuleStep>
                <RuleStep
                  number={2}
                  title={t("alerting.editor.step.reduce")}
                  extra={
                    <span className="rule-editor__muted">
                      {t(`alerting.editor.reduceLead.${draft.shape}`)}
                    </span>
                  }
                >
                  {reduceFields}
                </RuleStep>
                <RuleStep number={3} title={t("alerting.editor.step.condition")}>
                  {conditionFields}
                  <ConditionChart preview={lastPreview} condition={conditionOf(draft)} />
                </RuleStep>
              </ol>
            </Card>
            <Card title={t("alerting.editor.q.often")} titleAs="h2" padded>
              {evaluationFields}
            </Card>
            <Card title={t("alerting.editor.q.where")} titleAs="h2" padded>
              <div className="rule-editor__fields">{notifyFields}</div>
            </Card>
          </div>
          <RulePreview
            orgId={orgId}
            draft={draft}
            canRun={source !== undefined && !readOnly}
            contactPoints={points.data ?? []}
            routing={routingOn ? draft.routing : "direct"}
            onPreview={onPreview}
          />
        </div>
        {readOnly ? null : (
          <SaveBar
            changes={changes.map((part) => t(PART_LABELS[part]))}
            always={stored === undefined}
            saveLabel={stored === undefined ? t("alerting.editor.create") : undefined}
            saving={save.isPending}
            onSave={() => !save.isPending && submit()}
            onDiscard={
              stored === undefined
                ? undefined
                : () => {
                    setDraft(initial);
                    setShown({});
                    setConflict(null);
                    save.reset();
                  }
            }
          />
        )}
        {leave.dialog}
      </Page>
    );
  }

  return (
    <Page title={title}>
      <Breadcrumbs
        crumbs={[
          { label: t("alerting.title"), link: { to: "/alerting" } },
          { label: t("alerting.tab.rules"), link: { to: "/alerting" } },
          ...(overview && stored !== undefined
            ? [
                {
                  label: title,
                  link: { to: "/alerting/rules/$ruleId" as const, params: { ruleId: stored.id } },
                },
                { label: t("alerting.overview.edit") },
              ]
            : [{ label: title }]),
        ]}
      />
      <PageActions>
        <Link
          {...(overview && stored !== undefined
            ? { to: "/alerting/rules/$ruleId", params: { ruleId: stored.id } }
            : { to: "/alerting" })}
          className={buttonClass()}
        >
          {t(readOnly ? "alerting.editor.back" : "alerting.editor.cancel")}
        </Link>
        {readOnly ? null : (
          <Button
            variant="primary"
            aria-disabled={save.isPending || undefined}
            onClick={() => !save.isPending && submit()}
          >
            {t("alerting.editor.save")}
          </Button>
        )}
      </PageActions>
      <div className="alert-editor">
        <div className="alert-editor__form">
          <FormAlert>{formError}</FormAlert>
          {conflict === null ? null : (
            <Notice tone="danger" role="alert">
              <p>
                {t("alerting.editor.conflict", {
                  name: conflict.updatedByName ?? "",
                  version: conflict.version,
                })}
              </p>
              <div className="alert-row-actions">
                <Button
                  size="small"
                  onClick={() => {
                    setDraft(draftFromRule(conflict));
                    setConflict(null);
                    save.reset();
                  }}
                >
                  {t("alerting.editor.conflictLoad")}
                </Button>
                <Button variant="danger" size="small" onClick={() => save.mutate(conflict)}>
                  {t("alerting.editor.conflictOverwrite")}
                </Button>
              </div>
            </Notice>
          )}
          {stored?.queryHidden === true ? (
            <p className="alert-note">{t("alerting.editor.queryHidden")}</p>
          ) : null}
          <ManagedBadge record={managed} name={title} />
          <section
            className="alert-card alert-pad alert-head-fields"
            aria-label={t("alerting.editor.general")}
          >
            <Field id={`${ids}-name`} label={t("alerting.editor.name")} error={fieldError("name")}>
              <Input
                id={`${ids}-name`}
                value={draft.name}
                maxLength={200}
                readOnly={readOnly}
                aria-invalid={fieldError("name") === undefined ? undefined : true}
                onChange={(event) => update({ name: event.target.value })}
              />
            </Field>
            <Field id={`${ids}-description`} label={t("alerting.editor.description")}>
              <Input
                id={`${ids}-description`}
                value={draft.description}
                readOnly={readOnly}
                onChange={(event) => update({ description: event.target.value })}
              />
            </Field>
            {stored === undefined ? null : (
              <div className="alert-head-fields__meta">
                <label className="alert-switch-row">
                  <Switch
                    checked={!paused}
                    disabled={readOnly}
                    onChange={(event) =>
                      !pause.isPending && pause.mutate(!event.currentTarget.checked)
                    }
                  />
                  {t("alerting.editor.active")}
                </label>
                <span className="alert-muted">
                  {t("alerting.editor.version", {
                    version,
                    name: stored.updatedByName ?? "",
                    at: time(stored.updatedAt),
                  })}
                </span>
              </div>
            )}
          </section>

          <Step
            number={1}
            title={t("alerting.editor.step.query")}
            extra={<Tag mono>{shapeLabel}</Tag>}
          >
            {queryFields}
          </Step>

          <Step
            number={2}
            title={t("alerting.editor.step.reduce")}
            extra={
              <span className="alert-muted">{t(`alerting.editor.reduceLead.${draft.shape}`)}</span>
            }
          >
            <Segmented
              label={t("alerting.editor.shape")}
              value={draft.shape}
              disabled={readOnly}
              options={(["frame", "documents", "graph"] as const).map((shape) => ({
                value: shape,
                label: shape,
                mono: true,
              }))}
              onChange={(shape) => update({ shape: shape as Shape })}
            />
            {reduceFields}
          </Step>

          <Step number={3} title={t("alerting.editor.step.condition")}>
            {conditionFields}
          </Step>

          <Step number={4} title={t("alerting.editor.step.evaluation")}>
            {evaluationFields}
          </Step>

          <Step number={5} title={t("alerting.editor.step.notify")}>
            {notifyFields}
          </Step>
        </div>
        <RulePreview
          orgId={orgId}
          draft={draft}
          canRun={source !== undefined && !readOnly}
          contactPoints={points.data ?? []}
          routing={routingOn ? draft.routing : "direct"}
          onPreview={onPreview}
        />
      </div>
    </Page>
  );
}

/** The steps of the last preview as a run of the steps editor: where each ran, what it found. */
function stepsRunOf(places: Preview["steps"]): StepsRun {
  return {
    frames: [],
    graphs: [],
    documents: [],
    traces: [],
    steps: places.map((place) => ({
      id: place.id,
      ranIn: place.ranIn,
      ...(place.summary === undefined
        ? {}
        : { summary: place.summary as NonNullable<StepsRun["steps"][number]["summary"]> }),
      ...(place.reason === undefined ? {} : { reason: place.reason }),
      skipped: false,
    })),
  };
}

/** The "Messgröße" list in its groups (board Graph088, frame 4). */
const MEASURE_GROUPS: readonly { key: MessageKey; measures: readonly GraphMeasure[] }[] = [
  { key: "alerting.measure.group.counts", measures: ["count", "countPerLabel"] },
  {
    key: "alerting.measure.group.structure",
    measures: ["communities", "largestCommunityNodes", "cycles", "bridges", "articulationPoints"],
  },
  { key: "alerting.measure.group.values", measures: ["nodeValue", "nodesBeyond"] },
];

/**
 * Step 2 of a graph rule: the measure, the step it reads, and what it needs besides. A measure
 * whose step the list lacks offers to add one ("Schritt einfügen").
 */
function GraphMeasureFields({
  ids,
  draft,
  readOnly,
  fieldError,
  onChange,
}: {
  ids: string;
  draft: RuleDraft;
  readOnly: boolean;
  fieldError: (field: DraftField) => string | undefined;
  onChange: (draft: RuleDraft) => void;
}) {
  const { t } = useI18n();
  const measure = draft.graphMeasure;
  const fitting = fittingSteps(measure, draft.steps);
  const chosen = fitting.find((s) => s.step.id === draft.graphStep);
  const properties = chosen === undefined ? [] : stepProperties(chosen.step);
  const stepLabel = (step: unknown, position: number) =>
    t("alerting.measure.stepOption", {
      n: position,
      name: kindLabel(t, step as Parameters<typeof kindLabel>[1]),
    });
  return (
    <>
      <Field
        id={`${ids}-graphMeasure`}
        label={t("alerting.measure.label")}
        hint={t(`alerting.measure.hint.${measure}`)}
      >
        <Select
          id={`${ids}-graphMeasure`}
          value={measure}
          disabled={readOnly}
          onChange={(value) => onChange(withMeasure(draft, value as GraphMeasure))}
        >
          {MEASURE_GROUPS.map((group) => (
            <optgroup key={group.key} label={t(group.key)}>
              {group.measures
                .filter((m) => GRAPH_MEASURES.includes(m))
                .map((m) => (
                  <option key={m} value={m}>
                    {t(`alerting.measure.name.${m}`)}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      {measure === "countPerLabel" ? (
        <Segmented
          label={t("alerting.measure.perWhat")}
          value={draft.graphCount === "edges" ? "edges" : "nodes"}
          disabled={readOnly}
          options={[
            { value: "nodes", label: t("alerting.measure.perLabel") },
            { value: "edges", label: t("alerting.measure.perType") },
          ]}
          onChange={(count) => onChange({ ...draft, graphCount: count as RuleDraft["graphCount"] })}
        />
      ) : null}
      {measureReadsStep(measure) ? (
        <div className="alert-grid2">
          <Field
            id={`${ids}-graphStep`}
            label={t("alerting.measure.step")}
            error={fieldError("graphStep")}
          >
            <Select
              id={`${ids}-graphStep`}
              value={chosen === undefined ? "" : chosen.step.id}
              disabled={readOnly || fitting.length === 0}
              aria-invalid={fieldError("graphStep") === undefined ? undefined : true}
              onChange={(id) => onChange({ ...draft, graphStep: id, graphProperty: "" })}
            >
              <option value="" hidden>
                {t("alerting.measure.stepNone")}
              </option>
              {fitting.map(({ step, position }) => (
                <option key={step.id} value={step.id}>
                  {stepLabel(step, position)}
                </option>
              ))}
            </Select>
          </Field>
          {properties.length > 1 ? (
            <Field id={`${ids}-graphProperty`} label={t("alerting.measure.property")}>
              <Select
                id={`${ids}-graphProperty`}
                value={draft.graphProperty === "" ? (properties[0] ?? "") : draft.graphProperty}
                disabled={readOnly}
                onChange={(property) =>
                  onChange({
                    ...draft,
                    graphProperty: property === properties[0] ? "" : property,
                  })
                }
              >
                {properties.map((property) => (
                  <option key={property} value={property}>
                    {property}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
        </div>
      ) : null}
      {measureReadsStep(measure) && fitting.length === 0 && !readOnly ? (
        <div className="alert-note">
          <p>
            {t("alerting.measure.missing", {
              name: t(`alerting.measure.stepType.${stepTypeFor(measure)}` as MessageKey),
            })}
          </p>
          <Button
            size="small"
            disabled={draft.steps.length >= MAX_RULE_STEPS}
            onClick={() => onChange(withStepFor(draft, MAX_RULE_STEPS))}
          >
            {t("alerting.measure.insert", {
              name: t(`alerting.measure.stepType.${stepTypeFor(measure)}` as MessageKey),
            })}
          </Button>
        </div>
      ) : null}
      {measure === "nodeValue" ? (
        <Segmented
          label={t("alerting.measure.function")}
          value={draft.graphFunction}
          disabled={readOnly}
          options={NODE_FUNCTIONS.map((fn) => ({
            value: fn,
            label: t(`alerting.measure.functionName.${fn}`),
          }))}
          onChange={(fn) => onChange({ ...draft, graphFunction: fn as RuleDraft["graphFunction"] })}
        />
      ) : null}
      {measure === "nodesBeyond" ? (
        <div className="alert-grid2">
          <Segmented
            label={t("alerting.measure.beyond")}
            value={draft.graphBeyond}
            disabled={readOnly}
            options={[
              { value: "above", label: t("alerting.measure.above") },
              { value: "below", label: t("alerting.measure.below") },
            ]}
            onChange={(beyond) =>
              onChange({ ...draft, graphBeyond: beyond as RuleDraft["graphBeyond"] })
            }
          />
          <Field
            id={`${ids}-graphThreshold`}
            label={t("alerting.measure.threshold")}
            error={fieldError("graphThreshold")}
          >
            <Input
              id={`${ids}-graphThreshold`}
              inputMode="decimal"
              value={draft.graphThreshold}
              readOnly={readOnly}
              aria-invalid={fieldError("graphThreshold") === undefined ? undefined : true}
              onChange={(event) => onChange({ ...draft, graphThreshold: event.target.value })}
            />
          </Field>
        </div>
      ) : null}
      {measure === "count" ? null : <p className="alert-hint">{t("alerting.measure.truncated")}</p>}
    </>
  );
}

function withCurrent(choices: readonly number[], current: number): number[] {
  return choices.includes(current) ? [...choices] : [...choices, current].sort((a, b) => a - b);
}

function stepName(step: unknown): string {
  if (typeof step === "object" && step !== null) {
    const record = step as Record<string, unknown>;
    for (const key of ["type", "op", "kind", "name"]) {
      if (typeof record[key] === "string") return record[key] as string;
    }
  }
  return "step";
}

/** A Slack or Teams URL as it is shown after saving: the host and its last four characters. */
export function chatUrlText(point: Pick<ContactPoint, "host" | "urlEnd"> | null): string {
  if (point === null) return "";
  return `${point.host ?? ""}/…/…${point.urlEnd ?? ""}`;
}

export function contactSummary(t: ReturnType<typeof useI18n>["t"], point: ContactPoint): string {
  if (point.kind === "slack" || point.kind === "teams") {
    return t("alerting.contact.chatSummary", {
      host: point.host ?? "",
      language: t(point.language === "de" ? "alerting.contact.german" : "alerting.contact.english"),
    });
  }
  if (point.kind === "mail") {
    const count = point.recipients?.length ?? 0;
    return t("alerting.contact.mailSummary", {
      count,
      language: t(point.language === "de" ? "alerting.contact.german" : "alerting.contact.english"),
    });
  }
  if (point.kind === "jira") {
    // Project and issue type with `alerts:contacts` only; others see the host.
    const parts = [point.host ?? ""];
    if (point.jira !== undefined) {
      parts.push(point.jira.project);
      if ((point.jira.issueTypeName ?? "") !== "") parts.push(point.jira.issueTypeName ?? "");
    }
    return parts.filter((part) => part !== "").join(" · ");
  }
  return t("alerting.contact.webhookSummary", { host: point.host ?? "" });
}

function Step({
  number,
  title,
  extra,
  children,
}: {
  number: number;
  title: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="alert-step" aria-labelledby={id}>
      <header className="alert-step__head">
        <span className="alert-step__num" aria-hidden="true">
          {number}
        </span>
        <h2 id={id} className="alert-step__title">
          {title}
        </h2>
        {extra}
      </header>
      <div className="alert-step__body">{children}</div>
    </section>
  );
}

/**
 * One of the three steps of the rule inside "Wann feuert die Regel?" (frame 12): the only parts
 * of the editor with a number, as they are the steps of the plan. A list item, so the numbers are
 * also said.
 */
function RuleStep({
  number,
  title,
  extra,
  children,
}: {
  number: number;
  title: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <li className="rule-editor__step" aria-labelledby={id}>
      <div className="rule-editor__step-head">
        <span className="rule-editor__num" aria-hidden="true">
          {number}
        </span>
        <h3 id={id} className="rule-editor__step-title">
          {title}
        </h3>
        {extra}
      </div>
      <div className="rule-editor__step-body">{children}</div>
    </li>
  );
}

function NumberField({
  id,
  label,
  value,
  error,
  readOnly,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  error: string | undefined;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field id={id} label={label} error={error}>
      <Input
        id={id}
        inputMode="decimal"
        value={value}
        readOnly={readOnly}
        aria-invalid={error === undefined ? undefined : true}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
