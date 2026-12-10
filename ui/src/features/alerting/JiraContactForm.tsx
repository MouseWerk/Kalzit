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
import {
  cleanJiraSettings,
  JIRA_PLACEHOLDERS,
  newJiraSettings,
  splitLabels,
  unknownPlaceholders,
} from "./jiraSettings";
import { alertingErrorText } from "./reasons";
import { Segmented } from "./shared";

export { cleanJiraSettings, JIRA_PLACEHOLDERS, newJiraSettings, splitLabels, unknownPlaceholders };

const MAX_SUMMARY = 255;
const MAX_PRIORITIES = 10;
const ON_RESOLVE: readonly JiraOnResolve[] = ["comment", "transition", "nothing"];

/** A finding of the check or a failed list, in the UI's language. */
export function jiraProblemText(t: Translate, problem: JiraProblem): string {
  const key = `alerting.reason.${problem.reason}`;
  return hasMessage(key) ? t(key, problem.params) : t("jira.contact.problemUnknown");
}

/**
 * The Jira part of a contact point (board Jira, frame 8): its own access to write (D13), the
 * issue it opens, the priority from a label, what a resolve does (D15) and fixed values for
 * required fields (D20). The lists come from Jira once the access stands; without a connection
 * the stored values stay and can be changed as text. "Check" writes nothing (D19).
 */
export interface JiraContactFormProps {
  orgId: string;
  /** The stored contact point, whose token the lists and the check may use. */
  pointId: string | null;
  value: JiraContactSettings;
  onChange: (next: JiraContactSettings) => void;
  token: string;
  onToken: (token: string) => void;
  /** A token is stored and no new one was typed. */
  tokenStored: boolean;
  /** "Don't verify certificate" as the dialog has it (the lists and the check read with it). */
  tlsSkipVerify: boolean;
  /** The switch differs from the stored one: the stored token cannot be used, it goes again. */
  tlsChanged: boolean;
  /** The network profile the dialog has; empty follows Alerting. */
  networkProfile: string;
  /** The trusted certificate the dialog has (D12); empty for none. */
  tlsPinSha256?: string;
}

export function JiraContactForm({
  orgId,
  pointId,
  value,
  onChange,
  token,
  onToken,
  tokenStored,
  tlsSkipVerify,
  tlsChanged,
  networkProfile,
  tlsPinSha256 = "",
}: JiraContactFormProps) {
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
    ...(tlsSkipVerify ? { tlsSkipVerify } : {}),
    ...(networkProfile === "" ? {} : { networkProfile }),
    ...(tlsPinSha256 === "" ? {} : { tlsPinSha256 }),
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
        <legend className="alert-jira__legend">{t("jira.contact.access")}</legend>
        <Segmented
          label={t("jira.contact.deployment")}
          value={value.deployment}
          options={[
            { value: "cloud", label: t("jira.contact.deployment.cloud") },
            { value: "datacenter", label: t("jira.contact.deployment.datacenter") },
          ]}
          onChange={(next) => set({ deployment: next === "datacenter" ? "datacenter" : "cloud" })}
        />
        <TextField
          label={t("jira.contact.url")}
          value={value.url}
          mono
          type="url"
          placeholder="https://"
          autoComplete="off"
          spellCheck={false}
          onValueChange={(url) => set({ url })}
        />
        {jiraSources.length === 0 ? null : (
          <Field label={t("jira.contact.fromSource")} hint={t("jira.contact.fromSourceHint")}>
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
              <option value="">{t("jira.contact.fromSourceChoose")}</option>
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
            label={t("jira.contact.email")}
            value={value.email ?? ""}
            type="email"
            autoComplete="off"
            onValueChange={(email) => set({ email })}
          />
        ) : null}
        <Field
          label={t(cloud ? "jira.contact.apiToken" : "jira.contact.pat")}
          hint={t(tlsChanged ? "jira.contact.tokenForTlsSkip" : "jira.contact.tokenHint")}
        >
          {replacing || tlsChanged ? (
            <Input
              type="password"
              value={token}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) => onToken(event.target.value)}
            />
          ) : (
            <div className="alert-row-actions">
              <span className="alert-chip alert-chip--mono">{t("jira.contact.tokenStored")}</span>
              <Button size="small" onClick={() => setReplacing(true)}>
                {t("alerting.contact.replace")}
              </Button>
            </div>
          )}
        </Field>
        {cloud ? null : (
          <Field label={t("jira.contact.caCert")} hint={t("jira.contact.caCertHint")}>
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
            {t("jira.contact.load")}
          </Button>
          <span className="alert-sub">{t("jira.contact.loadHint")}</span>
        </div>
        {load.isError ? (
          <Notice tone="danger" role="alert">
            {alertingErrorText(t, load.error)}
          </Notice>
        ) : null}
      </fieldset>

      <fieldset className="alert-jira__section">
        <legend className="alert-jira__legend">{t("jira.contact.issue")}</legend>
        <div className="alert-jira__pair">
          {lists !== null && lists.projects.length > 0 ? (
            <Field label={t("jira.contact.project")}>
              <Select
                value={value.project}
                searchable
                onChange={(project) => set({ project, issueType: "", issueTypeName: "" })}
              >
                <option value="">{t("jira.contact.choose")}</option>
                {lists.projects.map((p) => (
                  <option key={p.id} value={p.id}>{`${p.name} (${p.id})`}</option>
                ))}
              </Select>
            </Field>
          ) : (
            <TextField
              label={t("jira.contact.projectKey")}
              value={value.project}
              mono
              autoComplete="off"
              onValueChange={(project) => set({ project: project.toUpperCase() })}
            />
          )}
          {lists !== null && lists.issueTypes.length > 0 ? (
            <Field label={t("jira.contact.issueType")}>
              <Select
                value={value.issueType}
                onChange={(id) =>
                  set({
                    issueType: id,
                    issueTypeName: lists.issueTypes.find((type) => type.id === id)?.name ?? "",
                  })
                }
              >
                <option value="">{t("jira.contact.choose")}</option>
                {lists.issueTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <TextField
              label={t("jira.contact.issueTypeId")}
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
          label={t("jira.contact.summary")}
          value={value.summary}
          maxLength={MAX_SUMMARY}
          autoComplete="off"
          hint={t("jira.contact.summaryHint", { placeholders: JIRA_PLACEHOLDERS.join(" ") })}
          error={
            summaryUnknown.length === 0
              ? undefined
              : t("jira.contact.placeholderUnknown", { names: summaryUnknown.join(" ") })
          }
          onValueChange={(summary) => set({ summary })}
        />
        <Field
          label={t("jira.contact.intro")}
          hint={t("jira.contact.introHint")}
          error={
            introUnknown.length === 0
              ? undefined
              : t("jira.contact.placeholderUnknown", { names: introUnknown.join(" ") })
          }
        >
          <Textarea
            rows={2}
            value={value.intro ?? ""}
            onChange={(event) => set({ intro: event.target.value })}
          />
        </Field>
        <TextField
          label={t("jira.contact.labels")}
          value={labelsText}
          autoComplete="off"
          hint={t("jira.contact.labelsHint", { example: "kalzit-a41f09c2" })}
          onValueChange={(text) => {
            setLabelsText(text);
            set({ labels: splitLabels(text) });
          }}
        />
      </fieldset>

      <fieldset className="alert-jira__section">
        <legend className="alert-jira__legend">{t("jira.contact.priority")}</legend>
        <TextField
          label={t("jira.contact.priorityLabel")}
          value={value.priorityLabel ?? "severity"}
          mono
          autoComplete="off"
          onValueChange={(priorityLabel) => set({ priorityLabel })}
        />
        {priorities.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place by position
          <div className="alert-jira__pair" key={index}>
            <TextField
              label={t("jira.contact.priorityValue")}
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
              <Field label={t("jira.contact.priorityJira")}>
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
                  <option value="">{t("jira.contact.choose")}</option>
                  {lists.priorities.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <TextField
                label={t("jira.contact.priorityId")}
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
              label={t("jira.contact.priorityRemove", { value: row.value })}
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
              {t("jira.contact.priorityAdd")}
            </Button>
          </div>
        ) : null}
        <p className="alert-sub">{t("jira.contact.priorityHint")}</p>
      </fieldset>

      <fieldset className="alert-jira__section">
        <legend className="alert-jira__legend">{t("jira.contact.onResolve")}</legend>
        <Segmented
          label={t("jira.contact.onResolve")}
          value={value.onResolve ?? "comment"}
          options={ON_RESOLVE.map((option) => ({
            value: option,
            label: t(`jira.contact.onResolve.${option}`),
          }))}
          onChange={(next) => set({ onResolve: next as JiraOnResolve })}
        />
        <p className="alert-sub">
          {t(`jira.contact.onResolve.${value.onResolve ?? "comment"}Hint`)}
        </p>
        {value.onResolve === "transition" ? (
          lists !== null && lists.statuses.length > 0 ? (
            <Field label={t("jira.contact.status")} hint={t("jira.contact.statusHint")}>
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
                <option value="">{t("jira.contact.choose")}</option>
                {lists.statuses.map((status) => (
                  <option key={status.id} value={status.id}>
                    {status.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <TextField
              label={t("jira.contact.statusId")}
              value={value.resolveStatus?.id ?? ""}
              mono
              inputMode="numeric"
              autoComplete="off"
              hint={value.resolveStatus?.name || t("jira.contact.statusHint")}
              onValueChange={(id) =>
                set({ resolveStatus: { id: id.trim(), name: value.resolveStatus?.name ?? "" } })
              }
            />
          )
        ) : null}
        <p className="alert-sub">{t("jira.contact.dedup")}</p>
      </fieldset>

      {required.length === 0 ? null : (
        <fieldset className="alert-jira__section">
          <legend className="alert-jira__legend">{t("jira.contact.required")}</legend>
          <p className="alert-sub">{t("jira.contact.requiredHint")}</p>
          {required.map((field) =>
            field.kind === null ? (
              <p key={field.id} className="alert-sub">
                <strong>{field.name}</strong>: {t("jira.contact.fieldUnsupported")}
              </p>
            ) : field.kind === "option" && field.options.length > 0 ? (
              <Field key={field.id} label={field.name}>
                <Select
                  value={fieldValue(field.id)}
                  onChange={(text) => setFieldValue(field, text)}
                >
                  <option value="">{t("jira.contact.choose")}</option>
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
                hint={t(`jira.contact.fieldKind.${field.kind}`)}
                onValueChange={(text) => setFieldValue(field, text)}
              />
            ),
          )}
        </fieldset>
      )}

      <div className="alert-row-actions">
        <Button loading={run.isPending} onClick={() => !run.isPending && run.mutate()}>
          {t("jira.contact.check")}
        </Button>
        <span className="alert-sub">{t("jira.contact.checkHint")}</span>
      </div>
      <div role="status" aria-live="polite">
        {run.isError ? <Notice tone="danger">{alertingErrorText(t, run.error)}</Notice> : null}
        {check === null || run.isPending ? null : check.ok ? (
          <Notice>
            {t(
              value.onResolve === "transition"
                ? "jira.contact.checkOkTransition"
                : "jira.contact.checkOk",
              { ms: check.durationMs ?? 0 },
            )}
          </Notice>
        ) : (
          <Notice tone="danger">
            <span>{t("jira.contact.checkFailed")}</span>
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
