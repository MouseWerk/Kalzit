import type { MessageKey } from "../../i18n/i18n";
import type { SettingSpec } from "./api";
import { kindFamily } from "./kindFamilies";

/**
 * The sections of the settings form, in their order on the page. Each setting the server offers
 * belongs to one by its name; a setting this UI does not know yet lands in "behavior", so a new
 * server option shows without a UI change.
 */
export const SECTIONS = ["connection", "auth", "tls", "limits", "cache", "behavior"] as const;
export type Section = (typeof SECTIONS)[number];

const SECTION_OF: Readonly<Record<string, Section>> = {
  host: "connection",
  hosts: "connection",
  port: "connection",
  srv: "connection",
  replicaSet: "connection",
  database: "connection",
  serviceName: "connection",
  path: "connection",
  url: "connection",
  deployment: "connection",
  restppUrl: "connection",
  graph: "connection",
  version: "connection",
  organization: "connection",
  tenantId: "connection",
  traversalSource: "connection",
  bucket: "connection",
  project: "connection",
  location: "connection",
  dataset: "connection",
  account: "connection",
  warehouse: "connection",
  warehouseId: "connection",
  role: "connection",
  catalog: "connection",
  schema: "connection",
  networkProfile: "connection",
  user: "auth",
  password: "auth",
  authSource: "auth",
  basicAuthUser: "auth",
  basicAuthPassword: "auth",
  bearerToken: "auth",
  token: "auth",
  apiKeyHeader: "auth",
  apiKey: "auth",
  email: "auth",
  apiToken: "auth",
  scopedToken: "auth",
  personalAccessToken: "auth",
  secret: "auth",
  allowWriteCapableUser: "auth",
  authType: "auth",
  serviceAccountKey: "auth",
  credentialConfig: "auth",
  privateKey: "auth",
  clientId: "auth",
  clientSecret: "auth",
  sslMode: "tls",
  encrypt: "tls",
  tls: "tls",
  trustServerCertificate: "tls",
  tlsSkipVerify: "tls",
  tlsPinSha256: "tls",
  caCert: "tls",
  maxRows: "limits",
  queryTimeoutSecs: "limits",
  maxResponseBytes: "limits",
  maxNodes: "limits",
  maxEdges: "limits",
  maxIssues: "limits",
  maximumBytesBilled: "limits",
  cacheEnabled: "cache",
  cacheTtlSecs: "cache",
};

/** Whether a field is shown with the form's values (`showWhen`). */
export function settingShown(
  spec: SettingSpec,
  values: Readonly<Record<string, string | boolean>>,
): boolean {
  if (spec.showWhen === undefined) {
    return true;
  }
  return String(values[spec.showWhen.field] ?? "") === spec.showWhen.value;
}

export function sectionOf(name: string): Section {
  return Object.hasOwn(SECTION_OF, name) ? (SECTION_OF[name] as Section) : "behavior";
}

/**
 * The section of one field. A plugin's own field (one with a label from its manifest and a name
 * this UI does not know) is part of the connection, or of the sign-in when it is a secret: the
 * plugin's form is what its source needs, not options for later.
 */
function sectionOfSpec(spec: SettingSpec): Section {
  if (spec.labels !== undefined && !Object.hasOwn(SECTION_OF, spec.name)) {
    return spec.secret ? "auth" : "connection";
  }
  return sectionOf(spec.name);
}

/** The kind's settings per section, each in the kind's own order; empty sections are left out. */
export function groupSettings(
  settings: readonly SettingSpec[],
): { section: Section; specs: SettingSpec[] }[] {
  return SECTIONS.map((section) => ({
    section,
    specs: settings.filter((spec) => sectionOfSpec(spec) === section),
  })).filter((group) => group.specs.length > 0);
}

/**
 * Open at first: where the source is and who signs in, and any section with a required field.
 * The others are options and start closed, with their values summed up in the header.
 */
export function openAtFirst(section: Section, specs: readonly SettingSpec[]): boolean {
  return section === "connection" || section === "auth" || specs.some((spec) => spec.required);
}

/**
 * Switches whose label is a sentence: the closed section's chip shows this short text instead, so
 * it is not cut off; the full label stays the chip's name and tooltip.
 */
export const CHIP_TEXT_KEYS: Readonly<Record<string, MessageKey>> = {
  cacheEnabled: "datasources.section.chip.cacheEnabled",
};

/** One short piece of a closed section's summary. */
export type SummaryPart =
  | { type: "value"; text: string; mono: boolean }
  | { type: "on"; name: string }
  | { type: "secret"; name: string };

/**
 * What a closed section shows in its header: the values set, in order. Empty values are left
 * out; a switched-on option shows by its name, a stored or entered secret as "set".
 */
export function summarize(
  specs: readonly SettingSpec[],
  values: Readonly<Record<string, string | boolean>>,
  secretSet: (name: string) => boolean,
  /** Leave out values equal to the kind's default (Behavior: only what was changed). */
  skipDefaults = false,
): SummaryPart[] {
  const parts: SummaryPart[] = [];
  for (const spec of specs) {
    if (spec.secret) {
      if (secretSet(spec.name)) {
        parts.push({ type: "secret", name: spec.name });
      }
      continue;
    }
    const value = values[spec.name];
    if (skipDefaults && spec.default !== undefined) {
      const isDefault =
        spec.type === "bool"
          ? value === (spec.default === true)
          : String(value) === String(spec.default);
      if (isDefault) {
        continue;
      }
    }
    if (spec.type === "bool") {
      if (value === true) {
        parts.push({ type: "on", name: spec.name });
      }
      continue;
    }
    const text = String(value ?? "").trim();
    if (text === "") {
      continue;
    }
    if (spec.name === "tlsPinSha256") {
      // A trusted certificate: the start of its fingerprint says which one.
      parts.push({ type: "value", text: `${text.slice(0, 16)}…`, mono: true });
      continue;
    }
    if (spec.type === "text") {
      // A certificate or a list: its first line says enough.
      const first = text.split(/\r?\n/u)[0] ?? "";
      parts.push({
        type: "value",
        text: first.length > 32 ? `${first.slice(0, 32)}…` : first,
        mono: true,
      });
      continue;
    }
    parts.push({ type: "value", text, mono: spec.type !== "number" });
  }
  return parts;
}

/** The groups of the kind picker, in their order on the page. */
export const KIND_PICKER_GROUPS = [
  "tables",
  "metricsSearch",
  "docsGraphs",
  "filesApis",
  "issuesOps",
  "other",
  "plugins",
] as const;
export type KindPickerGroup = (typeof KIND_PICKER_GROUPS)[number];

export function pickerGroup(kind: string): KindPickerGroup {
  // Issues and operations (board Jira, D2): Jira, and Zabbix's light source.
  if (kind === "zabbix") {
    return "issuesOps";
  }
  switch (kindFamily(kind)) {
    case "issues":
      return "issuesOps";
    case "sql":
    case "sqlFile":
      return "tables";
    case "metrics":
    case "search":
      return "metricsSearch";
    case "documents":
    case "graph":
      return "docsGraphs";
    case "file":
    case "http":
      return "filesApis";
    case "plugin":
      return "plugins";
    default:
      return "other";
  }
}
