import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { Checkbox } from "../../../components/Checkbox";
import { Field } from "../../../components/Field";
import { Hint } from "../../../components/Hint";
import { IconButton } from "../../../components/IconButton";
import { SegmentedControl } from "../../../components/SegmentedControl";
import { Select } from "../../../components/Select";
import { TextField } from "../../../components/TextField";
import { useI18n } from "../../../i18n/i18n";
import { type JiraSchema, schemaQuery } from "../api";
import {
  JIRA_INTERVALS,
  JIRA_MAX_ISSUES,
  JIRA_MAX_LINK_ISSUES,
  JIRA_RESULTS,
  JIRA_SERIES,
  JIRA_SPRINT_STATES,
  type JiraQuery,
  type JiraSeries,
  parseJiraQuery,
} from "../queryKinds";
import { CodeEditor } from "./CodeEditor";
import { type Completion, type CompletionResult, matching } from "./completion";
import { editorHintKeys } from "./editorKeys";
import type { QueryEditorProps } from "./QueryEditor";
import "./editors.css";
import "./sourceEditors.css";

/** The columns an issue table shows when the query names none (as the server does). */
export const JIRA_DEFAULT_FIELDS = ["summary", "status", "priority", "assignee", "created"];

const JQL_MACROS = ["$__timeFilter(created)", "$__from", "$__to"];
const JQL_KEYWORDS = [
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "EMPTY",
  "ORDER BY",
  "ASC",
  "DESC",
  "currentUser()",
  "openSprints()",
  "closedSprints()",
];

/**
 * Completions in JQL: macros after `$`, otherwise the fields of the source's Jira (system fields
 * by id, custom fields as `cf[10016]` with their name) and the JQL words.
 */
export function jqlCompletions(
  text: string,
  cursor: number,
  schema: JiraSchema | undefined,
  explicit = false,
): CompletionResult | null {
  const before = text.slice(0, cursor);
  const word = /[\w$[\]]*$/.exec(before)?.[0] ?? "";
  if (word === "" && !explicit) {
    return null;
  }
  const options: Completion[] = word.startsWith("$")
    ? JQL_MACROS.map((label) => ({ label, kind: "macro" as const }))
    : [
        ...(schema?.fields ?? []).map((field) => {
          const custom = /^customfield_(\d+)$/.exec(field.id);
          return {
            label: custom === null ? field.id : `cf[${custom[1]}]`,
            kind: "column" as const,
            detail: field.name,
          };
        }),
        ...JQL_KEYWORDS.map((label) => ({ label, kind: "keyword" as const })),
      ];
  const found = matching(options, word);
  return found.length === 0 ? null : { from: cursor - word.length, to: cursor, options: found };
}

/** The query without options that do not belong to its result kind, as it is sent. */
export function cleanJiraQuery(next: JiraQuery): JiraQuery {
  const clean: JiraQuery = { result: next.result, jql: next.jql };
  switch (next.result) {
    case "issues":
      if (next.fields !== undefined && next.fields.length > 0) {
        clean.fields = next.fields;
      }
      if (next.limit !== undefined) {
        clean.limit = next.limit;
      }
      break;
    case "worklogs":
      if (next.limit !== undefined) {
        clean.limit = next.limit;
      }
      break;
    case "timeseries":
      if (next.series !== undefined && next.series.length > 0) {
        clean.series = next.series;
      }
      if (next.interval !== undefined && next.interval !== "day") {
        clean.interval = next.interval;
      }
      break;
    case "sprints":
      if (next.board !== undefined) {
        clean.board = next.board;
      }
      if (next.sprintState !== undefined && next.sprintState !== "all") {
        clean.sprintState = next.sprintState;
      }
      break;
    case "links":
      if (next.fields !== undefined && next.fields.length > 0) {
        clean.fields = next.fields;
      }
      if (next.limit !== undefined && next.limit <= JIRA_MAX_LINK_ISSUES) {
        clean.limit = next.limit;
      }
      // Each kind of edge is on unless turned off.
      for (const key of ["linkEdges", "hierarchy", "neighbours"] as const) {
        if (next[key] === false) {
          clean[key] = false;
        }
      }
      break;
    case "versions":
      if (next.project !== undefined) {
        clean.project = next.project;
      }
      if (next.versions === "all") {
        clean.versions = "all";
      }
      if (next.mapping !== undefined) {
        clean.mapping = next.mapping;
      }
      if (next.limit !== undefined) {
        clean.limit = next.limit;
      }
      break;
    case "events":
      if (next.mapping !== undefined) {
        clean.mapping = next.mapping;
      }
      if (next.limit !== undefined) {
        clean.limit = next.limit;
      }
      break;
  }
  return clean;
}

/**
 * Jira (board Jira, frames 4 to 6): one result kind with one shape, the JQL, and the options of
 * that kind. Fields, boards and completions come from the source's Jira; without a connection the
 * JQL is typed freely and the editor stays usable.
 */
export function JiraQueryEditor({
  orgId,
  datasource,
  query,
  onChange,
  onRun,
  label,
}: QueryEditorProps) {
  const { t } = useI18n();
  const id = useId();
  const schemaResult = useQuery(schemaQuery(orgId, datasource.id));
  const schema = schemaResult.data?.kind === "jira" ? schemaResult.data : undefined;
  const value = parseJiraQuery(query);
  const update = (next: JiraQuery) => onChange(cleanJiraQuery(next));
  const fields = value.fields ?? JIRA_DEFAULT_FIELDS;
  const nameOf = (fieldId: string) =>
    schema?.fields.find((field) => field.id === fieldId)?.name ?? fieldId;
  const addable = (schema?.fields ?? [])
    .filter((field) => !fields.includes(field.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const series = value.series ?? ["created", "resolved"];
  const toggleSeries = (one: JiraSeries, on: boolean) => {
    const next = on ? [...series, one] : series.filter((s) => s !== one);
    update({ ...value, series: JIRA_SERIES.filter((s) => next.includes(s)) });
  };
  const limitText = value.limit === undefined ? "" : String(value.limit);
  const isGraph = value.result === "links";
  const maxLimit = isGraph ? JIRA_MAX_LINK_ISSUES : JIRA_MAX_ISSUES;
  const setLimit = (text: string) => {
    const n = Number(text.trim());
    const { limit: _, ...rest } = value;
    update(
      text.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= maxLimit
        ? { ...rest, limit: n }
        : rest,
    );
  };

  return (
    <fieldset className="query-editor source-query">
      <legend className="visually-hidden">{label ?? t("datasources.editor.label")}</legend>
      <div className="source-query__head">
        <Field id={`${id}-result`} label={t("datasources.editor.jira.result")}>
          <SegmentedControl
            labelledBy={`${id}-result-label`}
            value={value.result}
            options={JIRA_RESULTS.map((result) => ({
              value: result,
              label: t(`datasources.editor.jira.result.${result}`),
            }))}
            onChange={(result) => update({ ...value, result })}
          />
        </Field>
        <p className="source-query__shape">
          {t("datasources.editor.jira.shape", { shape: isGraph ? "graph" : "frame" })}
        </p>
      </div>
      {value.result === "sprints" ? (
        <div className="source-query__head">
          {schema === undefined || schema.boards.length === 0 ? (
            <TextField
              label={t("datasources.editor.jira.boardId")}
              value={value.board === undefined ? "" : String(value.board)}
              inputMode="numeric"
              onValueChange={(text) => {
                const n = Number(text.trim());
                const { board: _, ...rest } = value;
                update(Number.isInteger(n) && n > 0 ? { ...rest, board: n } : rest);
              }}
              hint={schema !== undefined ? t("datasources.editor.jira.noBoards") : undefined}
            />
          ) : (
            <Field id={`${id}-board`} label={t("datasources.editor.jira.board")}>
              <Select
                value={value.board === undefined ? "" : String(value.board)}
                onChange={(next) => {
                  const { board: _, ...rest } = value;
                  update(next === "" ? rest : { ...rest, board: Number(next) });
                }}
              >
                <option value="">{t("datasources.editor.jira.chooseBoard")}</option>
                {schema.boards.map((board) => (
                  <option key={board.id} value={String(board.id)}>
                    {board.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field id={`${id}-state`} label={t("datasources.editor.jira.sprintState")}>
            <SegmentedControl
              labelledBy={`${id}-state-label`}
              value={value.sprintState ?? "all"}
              options={JIRA_SPRINT_STATES.map((state) => ({
                value: state,
                label: t(`datasources.editor.jira.sprintState.${state}`),
              }))}
              onChange={(sprintState) => update({ ...value, sprintState })}
            />
          </Field>
        </div>
      ) : null}
      <CodeEditor
        language="sql"
        label={t("datasources.editor.jira.jql")}
        describedBy={`${id}-hint`}
        rows={3}
        value={value.jql}
        onChange={(jql) => update({ ...value, jql })}
        complete={(text, cursor, explicit) => jqlCompletions(text, cursor, schema, explicit)}
        {...(onRun === undefined ? {} : { onRun })}
      />
      <Hint id={`${id}-hint`}>
        {t("datasources.editor.shortcuts", editorHintKeys())} {t("datasources.editor.jira.hint")}
        {schemaResult.isError ? ` ${t("datasources.editor.schemaFailed")}` : ""}
      </Hint>
      {value.result === "links" ? (
        <fieldset className="source-query__choice">
          <legend className="source-query__legend">{t("datasources.editor.jira.edges")}</legend>
          {(["linkEdges", "hierarchy", "neighbours"] as const).map((key) => (
            <Checkbox
              key={key}
              checked={value[key] !== false}
              onChange={(event) => update({ ...value, [key]: event.currentTarget.checked })}
              label={t(`datasources.editor.jira.edges.${key}`)}
            />
          ))}
          <Hint>{t("datasources.editor.jira.edgesHint")}</Hint>
        </fieldset>
      ) : null}
      {value.result === "issues" || value.result === "links" ? (
        <fieldset className="source-query__choice">
          <legend className="source-query__legend">{t("datasources.editor.jira.fields")}</legend>
          <ul className="source-query__param-list" aria-label={t("datasources.editor.jira.fields")}>
            {fields.map((fieldId) => (
              <li key={fieldId} className="source-query__param">
                <span title={fieldId}>{nameOf(fieldId)}</span>
                <IconButton
                  icon="close"
                  label={t("datasources.editor.jira.removeField", { field: nameOf(fieldId) })}
                  onClick={() => update({ ...value, fields: fields.filter((f) => f !== fieldId) })}
                />
              </li>
            ))}
          </ul>
          {addable.length > 0 ? (
            <Select
              aria-label={t("datasources.editor.jira.addField")}
              value=""
              onChange={(next) => {
                if (next !== "") {
                  update({ ...value, fields: [...fields, next] });
                }
              }}
            >
              <option value="">{t("datasources.editor.jira.addField")}</option>
              {addable.map((field) => (
                <option key={field.id} value={field.id}>
                  {field.name}
                </option>
              ))}
            </Select>
          ) : null}
        </fieldset>
      ) : null}
      {value.result === "timeseries" ? (
        <div className="source-query__head">
          <fieldset className="source-query__choice">
            <legend className="source-query__legend">{t("datasources.editor.jira.count")}</legend>
            {JIRA_SERIES.map((one) => (
              <Checkbox
                key={one}
                checked={series.includes(one)}
                onChange={(event) => toggleSeries(one, event.currentTarget.checked)}
                label={t(`datasources.editor.jira.series.${one}`)}
              />
            ))}
          </fieldset>
          <Field id={`${id}-interval`} label={t("datasources.editor.jira.interval")}>
            <Select
              value={value.interval ?? "day"}
              onChange={(next) =>
                update({ ...value, interval: next as (typeof JIRA_INTERVALS)[number] })
              }
            >
              {JIRA_INTERVALS.map((interval) => (
                <option key={interval} value={interval}>
                  {t(`datasources.editor.jira.interval.${interval}`)}
                </option>
              ))}
            </Select>
          </Field>
          <p className="source-query__shape">{t("datasources.editor.jira.seriesHint")}</p>
        </div>
      ) : null}
      {value.result === "issues" || value.result === "worklogs" || isGraph ? (
        <TextField
          label={t("datasources.editor.jira.limit")}
          value={limitText}
          inputMode="numeric"
          placeholder={isGraph ? String(JIRA_MAX_LINK_ISSUES) : "1000"}
          onValueChange={setLimit}
          hint={
            isGraph
              ? t("datasources.editor.jira.linkLimitHint", { max: JIRA_MAX_LINK_ISSUES })
              : t("datasources.editor.jira.limitHint", { max: JIRA_MAX_ISSUES })
          }
        />
      ) : null}
    </fieldset>
  );
}
