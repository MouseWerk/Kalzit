import type { JiraContactSettings } from "./api";

// The settings of a Jira contact point without its form: the contact point page builds and cleans
// them; the form, with its texts, loads only when a Jira contact point is edited.

/** The placeholders of the summary and the introduction (D18): a fixed list, no logic. */
export const JIRA_PLACEHOLDERS = [
  "{state}",
  "{group}",
  "{rule}",
  "{count}",
  "{label.NAME}",
  "{org}",
];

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
