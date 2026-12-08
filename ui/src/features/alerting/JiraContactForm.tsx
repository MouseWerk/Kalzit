import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../../components/Button";
import { Field, Input, Textarea } from "../../components/Field";
import { IconButton } from "../../components/IconButton";
import { Notice } from "../../components/Notice";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { hasMessage, type Translate, useI18n } from "../../i18n/i18n";
import { datasourceQuery, datasourcesQuery } from "../datasources/api";
import {
  checkJira,
  type JiraCheck,
  type JiraContactSettings,
  type JiraLookup,
  type JiraOnResolve,
  type JiraProbe,
  type JiraProblem,
  type JiraRequiredField,
  lookupJira,
} from "./api";
import { alertingErrorText } from "./reasons";
import { Segmented } from "./shared";

/** The placeholders of the summary and the introduction (D18): a fixed list, no logic. */
export const JIRA_PLACEHOLDERS = [
  "{state}",
  "{group}",
  "{rule}",
  "{count}",
  "{label.NAME}",
  "{org}",
];
const MAX_SUMMARY = 255;
const MAX_PRIORITIES = 10;
const ON_RESOLVE: readonly JiraOnResolve[] = ["comment", "transition", "nothing"];

/** A new Jira contact point, in the language of its messages. */
export function newJiraSettings(language: "de" | "en"): JiraContactSettings {
  return {
    deployment: "cloud",
    url: "",
    email: "",
    project: "",
    issueType: "",
    summary:
      language === "de" ? "[Kalzit] {group}: {count} feuern" : "[Kalzit] {group}: {count} firing",
    intro: "",
    labels: ["kalzit"],
    priorityLabel: "severity",
    priorities: [],
    onResolve: "comment",
    fields: [],
  };
}

/** Labels as typed ("kalzit, betrieb"): trimmed, without empty or repeated entries. */
export function splitLabels(text: string): string[] {
  const out: string[] = [];
  for (const label of text.split(/[,\s]+/).map((part) => part.trim())) {
    if (label !== "" && !out.includes(label)) out.push(label);
  }
  return out;
}

/** Placeholders a template uses that are not on the list, for a hint at the field. */
export function unknownPlaceholders(template: string): string[] {
  const out: string[] = [];
  for (const match of template.matchAll(/\{([^{}]*)\}/g)) {
    const name = match[1] ?? "";
    const known =
      ["state", "group", "rule", "count", "org"].includes(name) ||
      /^label\.[A-Za-z_][A-Za-z0-9_]*$/.test(name);
    if (!known && !out.includes(`{${name}}`)) out.push(`{${name}}`);
  }
  return out;
}

/** What the server would send: the settings cleaned of empty optional parts. */
export function cleanJiraSettings(value: JiraContactSettings): JiraContactSettings {
  const out: JiraContactSettings = {
    deployment: value.deployment,
    url: value.url.trim(),
    project: value.project.trim().toUpperCase(),
    issueType: value.issueType.trim(),
    summary: value.summary.trim(),
  };
  if (value.deployment === "cloud" && (value.email ?? "").trim() !== "") {
    out.email = (value.email ?? "").trim();
  }
  if ((value.caCert ?? "").trim() !== "") out.caCert = (value.caCert ?? "").trim();
  if ((value.issueTypeName ?? "") !== "") out.issueTypeName = value.issueTypeName ?? "";
  if ((value.intro ?? "").trim() !== "") out.intro = (value.intro ?? "").trim();
  if ((value.labels ?? []).length > 0) out.labels = value.labels ?? [];
  out.priorityLabel = (value.priorityLabel ?? "").trim() || "severity";
  const priorities = (value.priorities ?? []).filter((p) => p.value.trim() !== "" && p.id !== "");
  if (priorities.length > 0) out.priorities = priorities;
  out.onResolve = value.onResolve ?? "comment";
  if (out.onResolve === "transition" && value.resolveStatus !== undefined) {
    out.resolveStatus = value.resolveStatus;
  }
  const fields = (value.fields ?? []).filter((f) => f.value.trim() !== "");
  if (fields.length > 0) out.fields = fields;
  return out;
}

/** A finding of the check or a failed list, in the UI's language. */
export function jiraProblemText(t: Translate, problem: JiraProblem): string {
  const key = `alerting.reason.${problem.reason}`;
  return hasMessage(key) ? t(key, problem.params) : t("alerting.jira.problemUnknown");
}

/**
 * The Jira part of a contact point (board Jira, frame 8): its own access to write (D13), the
 * issue it opens, the priority from a label, what a resolve does (D15) and fixed values for
 * required fields (D20). The lists come from Jira once the access stands; without a connection
 * the stored values stay and can be changed as text. "Check" writes nothing (D19).
 */
export function JiraContactForm({
  orgId,
  pointId,
  value,
  onChange,
  token,
  onToken,
  tokenStored,
}: {
  orgId: string;
  /** The stored contact point, whose token the lists and the check may use. */
  pointId: string | null;
  value: JiraContactSettings;
  onChange: (next: JiraContactSettings) => void;
  token: string;
  onToken: (token: string) => void;
  /** A token is stored and no new one was typed. */
  tokenStored: boolean;
}) {
  const { t } = useI18n();
  const [replacing, setReplacing] = useState(!tokenStored);
  const [labelsText, setLabelsText] = useState((value.labels ?? []).join(", "));
  const [lists, setLists] = useState<JiraLookup | null>(null);
  const [check, setCheck] = useState<JiraCheck | null>(null);
  const queryClient = useQueryClient();
  const sources = useQuery({ ...datasourcesQuery(orgId), enabled: orgId !== "" });
  const jiraSources = (sources.data ?? []).filter((source) => source.kind === "jira");
  const set = (patch: Partial<JiraContactSettings>) => onChange({ ...value, ...patch });
  const cloud = value.deployment === "cloud";

  const probe = (): JiraProbe => ({
    jira: cleanJiraSettings(value),
    ...(token.trim() === "" ? {} : { token: token.trim() }),
    ...(pointId === null ? {} : { contactPointId: pointId }),
  });
  const load = useMutation({
    gcTime: 0,
    mutationFn: () => lookupJira(orgId, probe()),
    onSuccess: (answer) => setLists(answer),
  });
  const run = useMutation({
    gcTime: 0,
    mutationFn: () => checkJira(orgId, probe()),
    onSuccess: (answer) => setCheck(answer),
  });
  const required: JiraRequiredField[] = check?.requiredFields ?? lists?.requiredFields ?? [];
  const summaryUnknown = unknownPlaceholders(value.summary);
  const introUnknown = unknownPlaceholders(value.intro ?? "");
  const priorities = value.priorities ?? [];

  function fieldValue(id: string): string {
    return (value.fields ?? []).find((f) => f.id === id)?.value ?? "";
  }
  function setFieldValue(field: JiraRequiredField, text: string) {
    if (field.kind === null) return;
    const rest = (value.fields ?? []).filter((f) => f.id !== field.id);
    set({ fields: [...rest, { id: field.id, name: field.name, kind: field.kind, value: text }] });
  }

  return (
    <>
      <fieldset className="alert-jira__section">
        <legend className="alert-jira__legend">{t("alerting.jira.access")}</legend>
        <Segmented
          label={t("alerting.jira.deployment")}
          value={value.deployment}
          options={[
            { value: "cloud", label: t("alerting.jira.deployment.cloud") },
            { value: "datacenter", label: t("alerting.jira.deployment.datacenter") },
          ]}
          onChange={(next) => set({ deployment: next === "datacenter" ? "datacenter" : "cloud" })}
        />
        <TextField
          label={t("alerting.jira.url")}
          value={value.url}
          mono
          type="url"
          placeholder="https://"
          autoComplete="off"
          spellCheck={false}
          onValueChange={(url) => set({ url })}
        />
        {jiraSources.length === 0 ? null : (
          <Field label={t("alerting.jira.fromSource")} hint={t("alerting.jira.fromSourceHint")}>
            <Select
              value=""
              onChange={async (id) => {
                if (id === "") return;
                // Address, deployment and CA certificate only, never a token (D13).
                const source = await queryClient
                  .fetchQuery(datasourceQuery(orgId, id))
                  .catch(() => null);
                if (source === null) return;
                const settings = source.settings;
                const deployment = settings.deployment === "datacenter" ? "datacenter" : "cloud";
                const caCert = typeof settings.caCert === "string" ? settings.caCert : "";
                set({
                  deployment,
                  url: typeof settings.url === "string" ? settings.url : value.url,
                  ...(caCert === "" ? {} : { caCert }),
                });
              }}
            >
              <option value="">{t("alerting.jira.fromSourceChoose")}</option>
              {jiraSources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {cloud ? (
          <TextField
            label={t("alerting.jira.email")}
            value={value.email ?? ""}
            type="email"
            autoComplete="off"
            onValueChange={(email) => set({ email })}
          />
        ) : null}
        <Field
          label={t(cloud ? "alerting.jira.apiToken" : "alerting.jira.pat")}
          hint={t("alerting.jira.tokenHint")}
        >
          {replacing ? (
            <Input
              type="password"
              value={token}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) => onToken(event.target.value)}
            />
          ) : (
            <div className="alert-row-actions">
              <span className="alert-chip alert-chip--mono">{t("alerting.jira.tokenStored")}</span>
              <Button size="small" onClick={() => setReplacing(true)}>
                {t("alerting.contact.replace")}
              </Button>
            </div>
          )}
        </Field>
        {cloud ? null : (
          <Field label={t("alerting.jira.caCert")} hint={t("alerting.jira.caCertHint")}>
            <Textarea
              mono
              rows={3}
              value={value.caCert ?? ""}
              spellCheck={false}
              placeholder="-----BEGIN CERTIFICATE-----"
              onChange={(event) => set({ caCert: event.target.value })}
            />
          </Field>
        )}
        <div className="alert-row-actions">
          <Button
            size="small"
            loading={load.isPending}
            onClick={() => !load.isPending && load.mutate()}
          >
            {t("alerting.jira.load")}
          </Button>
          <span className="alert-sub">{t("alerting.jira.loadHint")}</span>
        </div>
        {load.isError ? (
          <Notice tone="danger" role="alert">
            {alertingErrorText(t, load.error)}
          </Notice>
        ) : null}
      </fieldset>

      <fieldset className="alert-jira__section">
        <legend className="alert-jira__legend">{t("alerting.jira.issue")}</legend>
        <div className="alert-jira__pair">
          {lists !== null && lists.projects.length > 0 ? (
            <Field label={t("alerting.jira.project")}>
              <Select
                value={value.project}
                searchable
                onChange={(project) => set({ project, issueType: "", issueTypeName: "" })}
              >
                <option value="">{t("alerting.jira.choose")}</option>
                {lists.projects.map((p) => (
                  <option key={p.id} value={p.id}>{`${p.name} (${p.id})`}</option>
                ))}
              </Select>
            </Field>
          ) : (
            <TextField
              label={t("alerting.jira.projectKey")}
              value={value.project}
              mono
              autoComplete="off"
              onValueChange={(project) => set({ project: project.toUpperCase() })}
            />
          )}
          {lists !== null && lists.issueTypes.length > 0 ? (
            <Field label={t("alerting.jira.issueType")}>
              <Select
                value={value.issueType}
                onChange={(id) =>
                  set({
                    issueType: id,
                    issueTypeName: lists.issueTypes.find((type) => type.id === id)?.name ?? "",
                  })
                }
              >
                <option value="">{t("alerting.jira.choose")}</option>
                {lists.issueTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <TextField
              label={t("alerting.jira.issueTypeId")}
              value={value.issueType}
              mono
              inputMode="numeric"
              autoComplete="off"
              hint={
                value.issueTypeName === undefined || value.issueTypeName === ""
                  ? undefined
                  : value.issueTypeName
              }
              onValueChange={(issueType) => set({ issueType: issueType.trim() })}
            />
          )}
        </div>
        <TextField
          label={t("alerting.jira.summary")}
          value={value.summary}
          maxLength={MAX_SUMMARY}
          autoComplete="off"
          hint={t("alerting.jira.summaryHint", { placeholders: JIRA_PLACEHOLDERS.join(" ") })}
          error={
            summaryUnknown.length === 0
              ? undefined
              : t("alerting.jira.placeholderUnknown", { names: summaryUnknown.join(" ") })
          }
          onValueChange={(summary) => set({ summary })}
        />
        <Field
          label={t("alerting.jira.intro")}
          hint={t("alerting.jira.introHint")}
          error={
            introUnknown.length === 0
              ? undefined
              : t("alerting.jira.placeholderUnknown", { names: introUnknown.join(" ") })
          }
        >
          <Textarea
            rows={2}
            value={value.intro ?? ""}
            onChange={(event) => set({ intro: event.target.value })}
          />
        </Field>
        <TextField
          label={t("alerting.jira.labels")}
          value={labelsText}
          autoComplete="off"
          hint={t("alerting.jira.labelsHint", { example: "kalzit-a41f09c2" })}
          onValueChange={(text) => {
            setLabelsText(text);
            set({ labels: splitLabels(text) });
          }}
        />
      </fieldset>

      <fieldset className="alert-jira__section">
        <legend className="alert-jira__legend">{t("alerting.jira.priority")}</legend>
        <TextField
          label={t("alerting.jira.priorityLabel")}
          value={value.priorityLabel ?? "severity"}
          mono
          autoComplete="off"
          onValueChange={(priorityLabel) => set({ priorityLabel })}
        />
        {priorities.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place by position
          <div className="alert-jira__pair" key={index}>
            <TextField
              label={t("alerting.jira.priorityValue")}
              value={row.value}
              mono
              autoComplete="off"
              onValueChange={(text) =>
                set({
                  priorities: priorities.map((p, i) => (i === index ? { ...p, value: text } : p)),
                })
              }
            />
            {lists !== null && lists.priorities.length > 0 ? (
              <Field label={t("alerting.jira.priorityJira")}>
                <Select
                  value={row.id}
                  onChange={(id) =>
                    set({
                      priorities: priorities.map((p, i) =>
                        i === index
                          ? {
                              ...p,
                              id,
                              name: lists.priorities.find((x) => x.id === id)?.name ?? "",
                            }
                          : p,
                      ),
                    })
                  }
                >
                  <option value="">{t("alerting.jira.choose")}</option>
                  {lists.priorities.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <TextField
                label={t("alerting.jira.priorityId")}
                value={row.id}
                mono
                inputMode="numeric"
                autoComplete="off"
                hint={row.name === "" ? undefined : row.name}
                onValueChange={(id) =>
                  set({
                    priorities: priorities.map((p, i) =>
                      i === index ? { ...p, id: id.trim() } : p,
                    ),
                  })
                }
              />
            )}
            <IconButton
              icon="trash"
              label={t("alerting.jira.priorityRemove", { value: row.value })}
              onClick={() => set({ priorities: priorities.filter((_, i) => i !== index) })}
            />
          </div>
        ))}
        {priorities.length < MAX_PRIORITIES ? (
          <div>
            <Button
              size="small"
              icon="plus"
              onClick={() => set({ priorities: [...priorities, { value: "", id: "", name: "" }] })}
            >
              {t("alerting.jira.priorityAdd")}
            </Button>
          </div>
        ) : null}
        <p className="alert-sub">{t("alerting.jira.priorityHint")}</p>
      </fieldset>

      <fieldset className="alert-jira__section">
        <legend className="alert-jira__legend">{t("alerting.jira.onResolve")}</legend>
        <Segmented
          label={t("alerting.jira.onResolve")}
          value={value.onResolve ?? "comment"}
          options={ON_RESOLVE.map((option) => ({
            value: option,
            label: t(`alerting.jira.onResolve.${option}`),
          }))}
          onChange={(next) => set({ onResolve: next as JiraOnResolve })}
        />
        <p className="alert-sub">
          {t(`alerting.jira.onResolve.${value.onResolve ?? "comment"}Hint`)}
        </p>
        {value.onResolve === "transition" ? (
          lists !== null && lists.statuses.length > 0 ? (
            <Field label={t("alerting.jira.status")} hint={t("alerting.jira.statusHint")}>
              <Select
                value={value.resolveStatus?.id ?? ""}
                onChange={(id) =>
                  set({
                    resolveStatus: {
                      id,
                      name: lists.statuses.find((s) => s.id === id)?.name ?? "",
                    },
                  })
                }
              >
                <option value="">{t("alerting.jira.choose")}</option>
                {lists.statuses.map((status) => (
                  <option key={status.id} value={status.id}>
                    {status.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <TextField
              label={t("alerting.jira.statusId")}
              value={value.resolveStatus?.id ?? ""}
              mono
              inputMode="numeric"
              autoComplete="off"
              hint={value.resolveStatus?.name || t("alerting.jira.statusHint")}
              onValueChange={(id) =>
                set({ resolveStatus: { id: id.trim(), name: value.resolveStatus?.name ?? "" } })
              }
            />
          )
        ) : null}
        <p className="alert-sub">{t("alerting.jira.dedup")}</p>
      </fieldset>

      {required.length === 0 ? null : (
        <fieldset className="alert-jira__section">
          <legend className="alert-jira__legend">{t("alerting.jira.required")}</legend>
          <p className="alert-sub">{t("alerting.jira.requiredHint")}</p>
          {required.map((field) =>
            field.kind === null ? (
              <p key={field.id} className="alert-sub">
                <strong>{field.name}</strong>: {t("alerting.jira.fieldUnsupported")}
              </p>
            ) : field.kind === "option" && field.options.length > 0 ? (
              <Field key={field.id} label={field.name}>
                <Select
                  value={fieldValue(field.id)}
                  onChange={(text) => setFieldValue(field, text)}
                >
                  <option value="">{t("alerting.jira.choose")}</option>
                  {field.options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <TextField
                key={field.id}
                label={field.name}
                value={fieldValue(field.id)}
                autoComplete="off"
                inputMode={field.kind === "number" ? "decimal" : undefined}
                hint={t(`alerting.jira.fieldKind.${field.kind}`)}
                onValueChange={(text) => setFieldValue(field, text)}
              />
            ),
          )}
        </fieldset>
      )}

      <div className="alert-row-actions">
        <Button loading={run.isPending} onClick={() => !run.isPending && run.mutate()}>
          {t("alerting.jira.check")}
        </Button>
        <span className="alert-sub">{t("alerting.jira.checkHint")}</span>
      </div>
      <div role="status" aria-live="polite">
        {run.isError ? <Notice tone="danger">{alertingErrorText(t, run.error)}</Notice> : null}
        {check === null || run.isPending ? null : check.ok ? (
          <Notice>
            {t(
              value.onResolve === "transition"
                ? "alerting.jira.checkOkTransition"
                : "alerting.jira.checkOk",
              { ms: check.durationMs ?? 0 },
            )}
          </Notice>
        ) : (
          <Notice tone="danger">
            <span>{t("alerting.jira.checkFailed")}</span>
            <ul className="alert-message__lines">
              {check.problems.map((problem) => (
                <li key={`${problem.reason}-${JSON.stringify(problem.params)}`}>
                  {jiraProblemText(t, problem)}
                </li>
              ))}
            </ul>
          </Notice>
        )}
      </div>
    </>
  );
}
