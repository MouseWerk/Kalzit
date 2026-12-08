import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Checkbox } from "../../../components/Checkbox";
import { Field } from "../../../components/Field";
import { Hint } from "../../../components/Hint";
import { Notice } from "../../../components/Notice";
import { SegmentedControl } from "../../../components/SegmentedControl";
import { Select } from "../../../components/Select";
import { TextField } from "../../../components/TextField";
import { useI18n } from "../../../i18n/i18n";
import { type JiraSchema, schemaQuery } from "../api";
import {
  JIRA_MAX_ISSUES,
  JIRA_VERSION_CHOICES,
  type JiraMapping,
  type JiraQuery,
  parseJiraQuery,
} from "../queryKinds";
import { CodeEditor } from "./CodeEditor";
import { editorHintKeys } from "./editorKeys";
import { cleanJiraQuery, jqlCompletions } from "./JiraQueryEditor";
import type { QueryEditorProps } from "./QueryEditor";
import "./editors.css";
import "./sourceEditors.css";

type MarkKind = "versions" | "events";

/**
 * Whether a JQL limits itself to the time range. Without `$__timeFilter` it reads issues of any
 * time, so the limit may be used up by issues outside the range the panels show.
 */
export function hasTimeFilter(jql: string): boolean {
  return /\$\{?__timeFilter\b/.test(jql);
}
const MARK_KINDS: readonly MarkKind[] = ["versions", "events"];

/** The mappings of the two templates, as the server fills them in (docs/api/datasources.md). */
/** A mapping with every part set, as it applies. */
interface FullMapping {
  time: string;
  end: string;
  openUntilNow?: boolean;
  text: string;
  tags: string[];
}

export const JIRA_MARK_DEFAULTS: Record<MarkKind, FullMapping> = {
  versions: {
    time: "releaseDate",
    end: "",
    text: "{name}: {description}",
    tags: ["release", "{project}"],
  },
  events: {
    time: "created",
    end: "resolutiondate",
    openUntilNow: true,
    text: "{key} {summary}",
    tags: ["{labels}", "{priority}"],
  },
};

/** A new Jira annotation query: the versions template. */
export const JIRA_ANNOTATION_QUERY: JiraQuery = { result: "versions", jql: "" };

/** The mapping as it applies: the query's own parts, the template's for the rest. */
export function effectiveMapping(query: JiraQuery): FullMapping {
  const kind: MarkKind = query.result === "versions" ? "versions" : "events";
  const defaults = JIRA_MARK_DEFAULTS[kind];
  const own = query.mapping ?? {};
  const ownTime = own.time !== undefined && own.time.trim() !== "";
  return {
    time: ownTime && own.time !== undefined ? own.time : defaults.time,
    // An own time without an end is a point, as on the server.
    end: own.end ?? (ownTime ? "" : defaults.end),
    ...(kind === "events" ? { openUntilNow: own.openUntilNow ?? true } : {}),
    text: own.text ?? defaults.text,
    tags: own.tags ?? defaults.tags,
  };
}

/** Tags as typed ("release, {project}"): trimmed, without empty or repeated entries. */
export function splitTags(text: string): string[] {
  const out: string[] = [];
  for (const tag of text.split(",").map((part) => part.trim())) {
    if (tag !== "" && !out.includes(tag)) {
      out.push(tag);
    }
  }
  return out;
}

/** Date and time fields an issue annotation may start or end at. */
function dateFields(schema: JiraSchema | undefined): { id: string; name: string }[] {
  const known = (schema?.fields ?? []).filter((f) => f.type === "datetime" || f.type === "date");
  if (known.length > 0) {
    return [...known].sort((a, b) => a.name.localeCompare(b.name));
  }
  return ["created", "updated", "resolutiondate", "duedate"].map((id) => ({ id, name: id }));
}

/**
 * Jira as the source of an annotation query (board Jira, frame 11, D21): two templates,
 * versions of a project and issues by JQL, with the mapping to time, end, text and tags shown
 * and changeable. Every row of the answer becomes an annotation, as with every annotation query.
 */
export function JiraAnnotationEditor({
  orgId,
  datasource,
  query,
  onChange,
  label,
}: QueryEditorProps) {
  const { t } = useI18n();
  const id = useId();
  const schemaResult = useQuery(schemaQuery(orgId, datasource.id));
  const schema = schemaResult.data?.kind === "jira" ? schemaResult.data : undefined;
  const value = parseJiraQuery(query);
  const kind: MarkKind = value.result === "versions" ? "versions" : "events";
  const mapping = effectiveMapping(value);
  const update = (next: JiraQuery) => onChange(cleanJiraQuery(next));
  const setMapping = (patch: Partial<JiraMapping>) =>
    update({ ...value, result: kind, mapping: { ...mapping, ...patch } });
  const timeOptions =
    kind === "versions"
      ? (["releaseDate", "startDate"] as const).map((field) => ({
          id: field,
          name: t(`datasources.editor.jira.mark.field.${field}`),
        }))
      : dateFields(schema);
  const limitText = value.limit === undefined ? "" : String(value.limit);
  // The tags as typed, so a comma can be typed before the next tag.
  const [tagsText, setTagsText] = useState((mapping.tags ?? []).join(", "));

  return (
    <fieldset className="query-editor source-query">
      <legend className="visually-hidden">{label ?? t("datasources.editor.label")}</legend>
      <Field id={`${id}-kind`} label={t("datasources.editor.jira.mark.kind")}>
        <SegmentedControl
          labelledBy={`${id}-kind-label`}
          value={kind}
          options={MARK_KINDS.map((k) => ({
            value: k,
            label: t(`datasources.editor.jira.mark.kind.${k}`),
          }))}
          onChange={(next) => {
            setTagsText((JIRA_MARK_DEFAULTS[next].tags ?? []).join(", "));
            update(
              next === "versions"
                ? { ...JIRA_ANNOTATION_QUERY }
                : { result: "events", jql: value.jql },
            );
          }}
        />
      </Field>
      {kind === "versions" ? (
        <div className="source-query__head">
          {schema === undefined || schema.projects.length === 0 ? (
            <TextField
              label={t("datasources.editor.jira.mark.projectKey")}
              value={value.project ?? ""}
              autoComplete="off"
              onValueChange={(text) => {
                const { project: _, ...rest } = value;
                const key = text.trim().toUpperCase();
                update(key === "" ? rest : { ...rest, project: key });
              }}
            />
          ) : (
            <Field id={`${id}-project`} label={t("datasources.editor.jira.mark.project")}>
              <Select
                value={value.project ?? ""}
                onChange={(next) => {
                  const { project: _, ...rest } = value;
                  update(next === "" ? rest : { ...rest, project: next });
                }}
              >
                <option value="">{t("datasources.editor.jira.mark.chooseProject")}</option>
                {schema.projects.map((project) => (
                  <option key={project.key} value={project.key}>
                    {`${project.name} (${project.key})`}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field id={`${id}-versions`} label={t("datasources.editor.jira.mark.versions")}>
            <SegmentedControl
              labelledBy={`${id}-versions-label`}
              value={value.versions ?? "released"}
              options={JIRA_VERSION_CHOICES.map((choice) => ({
                value: choice,
                label: t(`datasources.editor.jira.mark.versions.${choice}`),
              }))}
              onChange={(versions) => update({ ...value, versions })}
            />
          </Field>
        </div>
      ) : (
        <>
          <CodeEditor
            language="sql"
            label={t("datasources.editor.jira.jql")}
            describedBy={`${id}-hint`}
            rows={2}
            value={value.jql}
            onChange={(jql) => update({ ...value, result: "events", jql })}
            complete={(text, cursor, explicit) => jqlCompletions(text, cursor, schema, explicit)}
          />
          <Hint id={`${id}-hint`}>
            {t("datasources.editor.shortcuts", editorHintKeys())}{" "}
            {t("datasources.editor.jira.hint")}
          </Hint>
          {hasTimeFilter(value.jql) ? null : (
            <Notice>{t("datasources.editor.jira.mark.noTimeFilter")}</Notice>
          )}
        </>
      )}
      <fieldset className="source-query__choice">
        <legend className="source-query__legend">
          {t("datasources.editor.jira.mark.mapping")}
        </legend>
        <div className="source-query__head">
          <Field id={`${id}-time`} label={t("datasources.editor.jira.mark.time")}>
            <Select value={mapping.time ?? ""} onChange={(time) => setMapping({ time })}>
              {timeOptions.map((field) => (
                <option key={field.id} value={field.id}>
                  {field.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id={`${id}-end`} label={t("datasources.editor.jira.mark.end")}>
            <Select value={mapping.end ?? ""} onChange={(end) => setMapping({ end })}>
              <option value="">{t("datasources.editor.jira.mark.noEnd")}</option>
              {timeOptions.map((field) => (
                <option key={field.id} value={field.id}>
                  {field.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {kind === "events" && mapping.end !== "" ? (
          <Checkbox
            checked={mapping.openUntilNow !== false}
            onChange={(event) => setMapping({ openUntilNow: event.currentTarget.checked })}
            label={t("datasources.editor.jira.mark.openUntilNow")}
          />
        ) : null}
        <Hint>{t("datasources.editor.jira.mark.dateHint")}</Hint>
        <TextField
          label={t("datasources.editor.jira.mark.text")}
          value={mapping.text ?? ""}
          autoComplete="off"
          onValueChange={(text) => setMapping({ text })}
          hint={t("datasources.editor.jira.mark.textHint", {
            example: kind === "versions" ? "{name}: {description}" : "{key} {summary}",
          })}
        />
        <TextField
          label={t("datasources.editor.jira.mark.tags")}
          value={tagsText}
          autoComplete="off"
          onValueChange={(text) => {
            setTagsText(text);
            setMapping({ tags: splitTags(text) });
          }}
          hint={t("datasources.editor.jira.mark.tagsHint", {
            example: kind === "versions" ? "{project}" : "{labels}",
          })}
        />
      </fieldset>
      <TextField
        label={t("datasources.editor.jira.mark.limit")}
        value={limitText}
        inputMode="numeric"
        placeholder="200"
        onValueChange={(text) => {
          const n = Number(text.trim());
          const { limit: _, ...rest } = value;
          update(
            text.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= JIRA_MAX_ISSUES
              ? { ...rest, limit: n }
              : rest,
          );
        }}
        hint={t("datasources.editor.jira.mark.limitHint")}
      />
      <Hint>{t("datasources.editor.jira.mark.hint")}</Hint>
    </fieldset>
  );
}
