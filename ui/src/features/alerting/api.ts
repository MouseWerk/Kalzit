import { queryOptions } from "@tanstack/react-query";
import { isApiError, isRecord } from "../../api/client";
import type { CertificateOffer } from "../../api/generated/shapes";
import { orgPath, send } from "../datasources/api";
import { parseCertificateOffer } from "../datasources/tlsTrust";
import type { PolicyLimits } from "./policyModel";

/**
 * Alerting of an organization (docs/api/alerting.md): rules with their instances, contact points,
 * silences, the history and the per source opt-in. The server checks every right; the UI only
 * hides what a person may not do.
 */

export const ALERT_STATES = ["firing", "error", "no_data", "pending", "ok"] as const;
export type AlertState = (typeof ALERT_STATES)[number];

export const FRAME_FUNCTIONS = ["last", "min", "max", "mean", "sum", "count"] as const;
export type FrameFunction = (typeof FRAME_FUNCTIONS)[number];
export const FIELD_FUNCTIONS = ["first", "min", "max", "mean", "sum"] as const;
export type FieldFunction = (typeof FIELD_FUNCTIONS)[number];
export const GRAPH_COUNTS = ["nodes", "edges", "paths"] as const;
export type GraphCount = (typeof GRAPH_COUNTS)[number];

/**
 * The measures of a graph rule (board Graph088, frame 4), in the order of the "Messgröße" list:
 * counts, then those that read a step. The measures against a baseline come with it.
 */
export const GRAPH_MEASURES = [
  "count",
  "countPerLabel",
  "communities",
  "largestCommunityNodes",
  "nodeValue",
  "nodesBeyond",
  "cycles",
  "bridges",
  "articulationPoints",
] as const;
export type GraphMeasure = (typeof GRAPH_MEASURES)[number];
export const NODE_FUNCTIONS = ["max", "min", "mean", "sum"] as const;
export type NodeFunction = (typeof NODE_FUNCTIONS)[number];
export type Beyond = "above" | "below";

/**
 * A graph rule's reduce step. Without `measure` it counts (`count`, as in 0.7.0); the measures
 * that read a step name it by its id (`step`). For a caller who may not read the source only the
 * shape is sent.
 */
export interface GraphReduce {
  shape: "graph";
  measure?: GraphMeasure;
  count?: GraphCount;
  label?: string;
  step?: string;
  property?: string;
  function?: NodeFunction;
  beyond?: Beyond;
  threshold?: number;
}

export type Reduce =
  | { shape: "frame"; function: FrameFunction }
  | { shape: "documents"; mode: "count" }
  | { shape: "documents"; mode: "field"; path: string; function: FieldFunction }
  | GraphReduce;

export const COMPARISONS = ["gt", "gte", "lt", "lte", "eq", "ne"] as const;
export type Comparison = (typeof COMPARISONS)[number];
export const RANGES = ["outside", "inside"] as const;
export type RangeOp = (typeof RANGES)[number];
export type ConditionOp = Comparison | RangeOp;

export type RangeCondition = { op: RangeOp; low: number; high: number };
export type Condition = { op: Comparison; value: number } | RangeCondition;

/** Whether a condition has two bounds (`outside`, `inside`) rather than one value. */
export function isRange(condition: Condition): condition is RangeCondition {
  return condition.op === "outside" || condition.op === "inside";
}

export type NoDataState = "no_data" | "ok" | "firing";
export type ErrorState = "error" | "keep";

/** Why an evaluation failed, as a code with parameters the UI translates. */
export interface AlertError {
  code: string;
  params?: Record<string, string>;
}

export interface RuleQuery {
  query: unknown;
  steps: unknown[];
  variables: Record<string, unknown>;
}

export interface RuleInput {
  name: string;
  description: string;
  runbookUrl: string | null;
  datasourceId: string;
  query: RuleQuery;
  rangeSecs: number;
  reduce: Reduce;
  condition: Condition;
  intervalSecs: number;
  forSecs: number;
  noDataState: NoDataState;
  errorState: ErrorState;
  labels: Record<string, string>;
  reminderSecs: number;
  contactPointIds: string[];
  dashboardId: string | null;
  panelId: string | null;
  /**
   * `policies` (through the policy tree) or `direct` (to the rule's own contact points, as in
   * 0.7.0). Left out for a server without policies.
   */
  routing?: RuleRouting;
}

export type RuleRouting = "policies" | "direct";

export interface Instance {
  fingerprint: string;
  labels: Record<string, string>;
  state: AlertState;
  stateSince: number;
  pendingSince: number | null;
  pendingTarget?: AlertState | null;
  lastEvaluatedAt: number | null;
  lastValue: number | null;
  lastError: AlertError | null;
  lastNotifiedAt: number | null;
  lastNotifiedState: string | null;
  silencedBy: string[];
}

export interface Rule extends Omit<RuleInput, "query"> {
  id: string;
  query: RuleQuery | null;
  queryHidden: boolean;
  /** The caller may neither read nor query the source: no instance labels, values or error details. */
  dataHidden: boolean;
  paused: boolean;
  version: number;
  createdBy: string;
  createdAt: number;
  updatedBy: string;
  updatedByName?: string | null;
  updatedAt: number;
  lastEvaluatedAt: number | null;
  lastDurationMs: number | null;
  lastError: AlertError | null;
  skippedEvaluations: number;
  state: AlertState | null;
  instanceCounts: Partial<Record<AlertState, number>>;
  instances?: Instance[];
  /** The ways of a rule routed through policies, for the column "Weg"; empty for direct ones. */
  routes?: RuleRoute[];
}

/** One way a rule's instances take now (docs/api/alerting.md, "Rules", `routes`). */
export interface RuleRoute {
  policyId: string;
  path: { id: string; name: string }[];
  contactPointIds: string[];
  /** False when the way has no contact point: "Wird nicht zugestellt". */
  delivers: boolean;
  instances: number;
}

function parseRuleRoute(value: unknown): RuleRoute | null {
  if (!isRecord(value) || typeof value.policyId !== "string") return null;
  return {
    policyId: value.policyId,
    path: Array.isArray(value.path)
      ? value.path.flatMap((step) =>
          isRecord(step) && typeof step.id === "string"
            ? [{ id: step.id, name: str(step.name) }]
            : [],
        )
      : [],
    contactPointIds: Array.isArray(value.contactPointIds)
      ? value.contactPointIds.filter((id): id is string => typeof id === "string")
      : [],
    delivers: value.delivers !== false,
    instances: num(value.instances) ?? 0,
  };
}

export interface AlertingLimits {
  minIntervalSecs: number;
  evaluationTimeoutSecs: number;
  maxRulesPerOrg: number;
  maxInstancesPerRule: number;
  maxContactPointsPerRule: number;
  maxSilencesPerOrg: number;
  historyRetentionDays: number;
  maxActiveGroupsPerOrg: number;
}

export interface AlertingStatus {
  enabled: boolean;
  serverEnabled: boolean;
  orgEnabled: boolean;
  limits: AlertingLimits;
  mailConfigured: boolean;
  rules: number;
  pausedRules: number;
  instances: Partial<Record<AlertState, number>>;
  /** Whether the server has notification policies (0.7.2); false for an older one. */
  routing: boolean;
  /** The policy limits in force for the organization, when the server has policies. */
  policyLimits?: Partial<PolicyLimits>;
}

export type ContactKind = "mail" | "webhook" | "slack" | "teams" | "jira";
export const CONTACT_KINDS: readonly ContactKind[] = ["mail", "webhook", "slack", "teams", "jira"];

export type JiraOnResolve = "comment" | "transition" | "nothing";
export type JiraFieldKind = "text" | "textarea" | "number" | "option" | "labels" | "components";

/** A label value and the Jira priority it picks; the first match in the list wins. */
export interface JiraPriorityMap {
  value: string;
  id: string;
  name: string;
}

/** A fixed value for a field the project requires (D20). */
export interface JiraFixedField {
  id: string;
  name: string;
  kind: JiraFieldKind;
  value: string;
}

/** What a Jira contact point stores besides its token (docs/api/alerting.md). */
export interface JiraContactSettings {
  deployment: "cloud" | "datacenter";
  url: string;
  email?: string;
  caCert?: string;
  project: string;
  issueType: string;
  issueTypeName?: string;
  summary: string;
  intro?: string;
  labels?: string[];
  priorityLabel?: string;
  priorities?: JiraPriorityMap[];
  onResolve?: JiraOnResolve;
  resolveStatus?: { id: string; name: string };
  fields?: JiraFixedField[];
}

export interface JiraChoice {
  id: string;
  name: string;
}

export interface JiraRequiredField {
  id: string;
  name: string;
  /** The kind of fixed value it takes; `null` when Kalzit cannot fill it. */
  kind: JiraFieldKind | null;
  options: string[];
  filled: boolean;
}

export interface JiraProblem {
  reason: string;
  message: string;
  params: Record<string, string>;
}

export interface JiraCheck {
  ok: boolean;
  problems: JiraProblem[];
  requiredFields: JiraRequiredField[];
  durationMs: number | null;
}

export interface JiraLookup {
  projects: JiraChoice[];
  issueTypes: JiraChoice[];
  priorities: JiraChoice[];
  statuses: JiraChoice[];
  requiredFields: JiraRequiredField[];
}

/** What the check and the lists send: the settings, a typed token or the stored one's owner. */
export interface JiraProbe {
  jira: JiraContactSettings;
  token?: string;
  contactPointId?: string;
  /** "Don't verify certificate" as the form has it; the stored token needs the same. */
  tlsSkipVerify?: boolean;
  /** The network profile the form has; left out, the contact point follows Alerting. */
  networkProfile?: string;
  /** The trusted certificate the form has (D12). */
  tlsPinSha256?: string;
}

export interface ContactPoint {
  id: string;
  name: string;
  kind: ContactKind;
  language: "de" | "en";
  /** True when the caller may see the full recipients and URL (`alerts:contacts`). */
  details: boolean;
  recipients?: string[];
  host?: string;
  url?: string;
  /** Slack and Teams: the last four characters of the URL, which is never answered again. */
  urlEnd?: string;
  insecure?: boolean;
  /** The receiver's certificate is not checked ("Don't verify certificate"). */
  tlsSkipVerify?: boolean;
  /** The network profile it goes out through; left out, it follows Alerting (board Network086). */
  networkProfile?: string;
  /** The one certificate of the receiver it trusts (D12), with `alerts:contacts` only. */
  tlsPinSha256?: string;
  previousSecretUntil?: number | null;
  /** Jira: its settings, with `alerts:contacts` only. */
  jira?: JiraContactSettings;
  lastDelivery: { at: number; ok: boolean; error?: string | null } | null;
  rules: number;
  /** Policies and escalation steps that use it (0.7.2). */
  policies: number;
  version: number;
  updatedAt: number;
}

export interface ContactPointInput {
  name: string;
  kind: ContactKind;
  language: "de" | "en";
  recipients?: string[];
  url?: string;
  /** Webhook, Slack and Teams: accept any certificate of the receiver. */
  tlsSkipVerify?: boolean;
  /** Not for mail: the network profile; empty follows Alerting. */
  networkProfile?: string;
  /** Not for mail: the one certificate of the receiver to trust; left out or null, none. */
  tlsPinSha256?: string | null;
  jira?: JiraContactSettings;
  /** Jira: the token, write-only; left out it keeps the stored one. */
  token?: string;
  version?: number;
}

export type MatcherOp = "=" | "!=" | "=~";
export interface Matcher {
  label: string;
  op: MatcherOp;
  value: string;
}

export type SilenceStatus = "pending" | "active" | "expired";

export interface Silence {
  id: string;
  matchers: Matcher[];
  startsAt: number;
  endsAt: number;
  comment: string;
  status: SilenceStatus;
  createdBy: string;
  createdByName: string | null;
  createdAt: number;
  endedBy: string | null;
  endedByName: string | null;
  endedAt: number | null;
}

export interface SilenceInput {
  matchers: Matcher[];
  startsAt?: number;
  endsAt: number;
  comment: string;
}

export interface AffectedInstance {
  ruleId: string;
  ruleName: string;
  fingerprint: string;
  labels: Record<string, string>;
  /** Matched by the rule's name only; the labels are hidden from the caller. */
  dataHidden?: boolean;
  state: AlertState;
}

export interface HistoryEntry {
  id: string;
  ruleId: string;
  ruleName: string;
  fingerprint: string | null;
  labels: Record<string, string>;
  /** Labels, value and error details are hidden from the caller. */
  dataHidden?: boolean;
  kind: "transition" | "delivery";
  fromState: AlertState | null;
  toState: AlertState | null;
  pendingTarget?: AlertState | null;
  value: number | null;
  error: AlertError | null;
  silenceId: string | null;
  /** A group's delivery (0.7.2): its policy, group and stage (`0`, a repeat's number, `e1`..`e3`, `r`). */
  policyId?: string | null;
  groupId?: string | null;
  stage?: string | null;
  reason?: string | null;
  contactPointId: string | null;
  event: string | null;
  attempt: number | null;
  result: string | null;
  /** A Jira delivery: the issue and its address; never for hidden data (D22). */
  issueKey?: string | null;
  issueUrl?: string | null;
  /** What a delivery noted besides its result (`jira.transition_failed`). */
  note?: string | null;
  at: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface SourceAlerting {
  datasourceId: string;
  enabled: boolean;
  maxConcurrent: number | null;
  rules: number;
  firingRules: number;
}

export interface AlertingSource {
  datasourceId: string;
  name: string;
  kind: string;
}

/** One instance the preview would have now, in the rule's own words. */
export interface PreviewInstance {
  labels: Record<string, string>;
  value: number | null;
  state: AlertState;
  pendingTarget: AlertState | null;
  error: AlertError | null;
}

/** One series after the reduce step: its value and whether the condition holds for it. */
export interface PreviewSeries {
  labels: Record<string, string>;
  field: string | null;
  value: number | null;
  conditionMet: boolean | null;
}

/** A source's own error, as `POST /query` answers it; shown only to the person previewing. */
export interface QueryErrorBody {
  code: string;
  message: string;
  reason?: string;
  params?: Record<string, string>;
}

/**
 * What "Jetzt auswerten" answers (`POST /alerting/rules/preview`): the shape the query answered
 * in, the series after the reduce step, the state each instance would have now, and the message
 * that would be sent.
 */
export interface Preview {
  evaluatedAt: number;
  datasourceOptedIn: boolean;
  shape: string | null;
  queryError: QueryErrorBody | null;
  error: AlertError | null;
  truncated: AlertError | null;
  series: PreviewSeries[];
  valueFields: string[];
  labelFields: string[];
  skippedDocuments: number;
  /** The size of a graph the query answered, after its steps; null for other shapes. */
  graph: { nodes: number; edges: number } | null;
  /** Where each graph step ran, with what it found (as the query's answer says it). */
  steps: PreviewStep[];
  /** The step a graph measure read, its place in the list (from 1) and where it ran. */
  measureStep: { id: string; position: number; ranIn: "database" | "server" | null } | null;
  instances: PreviewInstance[];
  message: { subject: string; text: string; webhook: unknown } | null;
}

/** Where a step of the rule's query ran in the preview, and what it found. */
export interface PreviewStep {
  id: string;
  ranIn: "database" | "server";
  summary?: { key: string; values: Record<string, unknown> };
  reason?: string;
}

// ---- parsing ----------------------------------------------------------------------------------

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function labelsOf(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, v]) => (typeof v === "string" ? [[key, v]] : [])),
  );
}

export function isAlertState(value: unknown): value is AlertState {
  return typeof value === "string" && (ALERT_STATES as readonly string[]).includes(value);
}

export function evalErrorOf(value: unknown): AlertError | null {
  if (!isRecord(value) || typeof value.code !== "string") return null;
  const params = labelsOf(value.params);
  // Numbers in params are written as text, as the catalogs fill them.
  if (isRecord(value.params)) {
    for (const [key, v] of Object.entries(value.params)) {
      if (typeof v === "number") params[key] = String(v);
    }
  }
  return { code: value.code, params };
}

function countsOf(value: unknown): Partial<Record<AlertState, number>> {
  const out: Partial<Record<AlertState, number>> = {};
  if (!isRecord(value)) return out;
  for (const state of ALERT_STATES) {
    const n = num(value[state]);
    if (n !== null) out[state] = n;
  }
  return out;
}

function parseInstance(value: unknown): Instance | null {
  if (!isRecord(value) || !isAlertState(value.state)) return null;
  return {
    fingerprint: str(value.fingerprint),
    labels: labelsOf(value.labels),
    state: value.state,
    stateSince: num(value.stateSince) ?? 0,
    pendingSince: num(value.pendingSince),
    pendingTarget: isAlertState(value.pendingTarget) ? value.pendingTarget : null,
    lastEvaluatedAt: num(value.lastEvaluatedAt),
    lastValue: num(value.lastValue),
    lastError: evalErrorOf(value.lastError),
    lastNotifiedAt: num(value.lastNotifiedAt),
    lastNotifiedState: typeof value.lastNotifiedState === "string" ? value.lastNotifiedState : null,
    silencedBy: Array.isArray(value.silencedBy)
      ? value.silencedBy.filter((id): id is string => typeof id === "string")
      : [],
  };
}

export function parseRule(value: unknown): Rule {
  if (!isRecord(value) || typeof value.id !== "string") {
    throw new TypeError("not a rule");
  }
  const query = isRecord(value.query)
    ? {
        query: value.query.query,
        steps: Array.isArray(value.query.steps) ? value.query.steps : [],
        variables: isRecord(value.query.variables) ? value.query.variables : {},
      }
    : null;
  const rule: Rule = {
    id: value.id,
    name: str(value.name),
    description: str(value.description),
    runbookUrl: typeof value.runbookUrl === "string" ? value.runbookUrl : null,
    datasourceId: str(value.datasourceId),
    query,
    queryHidden: value.queryHidden === true,
    dataHidden: value.dataHidden === true,
    rangeSecs: num(value.rangeSecs) ?? 600,
    reduce: (isRecord(value.reduce)
      ? value.reduce
      : { shape: "frame", function: "last" }) as Reduce,
    condition: (isRecord(value.condition) ? value.condition : { op: "gt", value: 0 }) as Condition,
    intervalSecs: num(value.intervalSecs) ?? 60,
    forSecs: num(value.forSecs) ?? 0,
    noDataState: (value.noDataState as NoDataState) ?? "no_data",
    errorState: (value.errorState as ErrorState) ?? "error",
    labels: labelsOf(value.labels),
    reminderSecs: num(value.reminderSecs) ?? 0,
    paused: value.paused === true,
    contactPointIds: Array.isArray(value.contactPointIds)
      ? value.contactPointIds.filter((id): id is string => typeof id === "string")
      : [],
    dashboardId: typeof value.dashboardId === "string" ? value.dashboardId : null,
    panelId: typeof value.panelId === "string" ? value.panelId : null,
    ...(value.routing === "policies" || value.routing === "direct"
      ? { routing: value.routing }
      : {}),
    version: num(value.version) ?? 1,
    createdBy: str(value.createdBy),
    createdAt: num(value.createdAt) ?? 0,
    updatedBy: str(value.updatedBy),
    updatedByName: typeof value.updatedByName === "string" ? value.updatedByName : null,
    updatedAt: num(value.updatedAt) ?? 0,
    lastEvaluatedAt: num(value.lastEvaluatedAt),
    lastDurationMs: num(value.lastDurationMs),
    lastError: evalErrorOf(value.lastError),
    skippedEvaluations: num(value.skippedEvaluations) ?? 0,
    state: isAlertState(value.state) ? value.state : null,
    instanceCounts: countsOf(value.instanceCounts),
  };
  if (Array.isArray(value.instances)) {
    rule.instances = value.instances.flatMap((item) => {
      const instance = parseInstance(item);
      return instance === null ? [] : [instance];
    });
  }
  if (Array.isArray(value.routes)) {
    rule.routes = value.routes.flatMap((item) => {
      const route = parseRuleRoute(item);
      return route === null ? [] : [route];
    });
  }
  return rule;
}

function parsePage<T>(value: unknown, item: (value: unknown) => T | null): Page<T> {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new TypeError("not a page");
  }
  return {
    items: value.items.flatMap((entry) => {
      const parsed = item(entry);
      return parsed === null ? [] : [parsed];
    }),
    nextCursor: typeof value.nextCursor === "string" ? value.nextCursor : null,
  };
}

function parseStatus(value: unknown): AlertingStatus {
  if (!isRecord(value)) throw new TypeError("not a status");
  const limits = isRecord(value.limits) ? value.limits : {};
  return {
    enabled: value.enabled === true,
    serverEnabled: value.serverEnabled !== false,
    orgEnabled: value.orgEnabled !== false,
    limits: {
      minIntervalSecs: num(limits.minIntervalSecs) ?? 30,
      evaluationTimeoutSecs: num(limits.evaluationTimeoutSecs) ?? 30,
      maxRulesPerOrg: num(limits.maxRulesPerOrg) ?? 500,
      maxInstancesPerRule: num(limits.maxInstancesPerRule) ?? 100,
      maxContactPointsPerRule: num(limits.maxContactPointsPerRule) ?? 5,
      maxSilencesPerOrg: num(limits.maxSilencesPerOrg) ?? 200,
      historyRetentionDays: num(limits.historyRetentionDays) ?? 90,
      maxActiveGroupsPerOrg: num(limits.maxActiveGroupsPerOrg) ?? 1000,
    },
    mailConfigured: value.mailConfigured === true,
    rules: num(value.rules) ?? 0,
    pausedRules: num(value.pausedRules) ?? 0,
    instances: countsOf(value.instances),
    // A server with policies (0.7.2) names their limits; an older one does not.
    routing: num(limits.maxPoliciesPerOrg) !== null,
    policyLimits: {
      ...(num(limits.maxPoliciesPerOrg) === null
        ? {}
        : { maxPolicies: num(limits.maxPoliciesPerOrg) as number }),
      ...(num(limits.maxPolicyDepth) === null
        ? {}
        : { maxDepth: num(limits.maxPolicyDepth) as number }),
    },
  };
}

function parseContactPoint(value: unknown): ContactPoint | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  const delivery = isRecord(value.lastDelivery) ? value.lastDelivery : null;
  const point: ContactPoint = {
    id: value.id,
    name: str(value.name),
    kind: (CONTACT_KINDS as readonly unknown[]).includes(value.kind)
      ? (value.kind as ContactKind)
      : "webhook",
    language: value.language === "en" ? "en" : "de",
    details: value.details === true,
    lastDelivery:
      delivery === null
        ? null
        : {
            at: num(delivery.at) ?? 0,
            ok: delivery.ok === true,
            error: typeof delivery.error === "string" ? delivery.error : null,
          },
    rules: num(value.rules) ?? 0,
    policies: num(value.policies) ?? 0,
    version: num(value.version) ?? 1,
    updatedAt: num(value.updatedAt) ?? 0,
  };
  if (typeof value.urlEnd === "string") point.urlEnd = value.urlEnd;
  if (Array.isArray(value.recipients)) {
    point.recipients = value.recipients.filter((r): r is string => typeof r === "string");
  }
  if (typeof value.host === "string") point.host = value.host;
  if (typeof value.url === "string") point.url = value.url;
  if (typeof value.insecure === "boolean") point.insecure = value.insecure;
  if (value.tlsSkipVerify === true) point.tlsSkipVerify = true;
  if (typeof value.networkProfile === "string" && value.networkProfile !== "") {
    point.networkProfile = value.networkProfile;
  }
  if (typeof value.tlsPinSha256 === "string" && value.tlsPinSha256 !== "") {
    point.tlsPinSha256 = value.tlsPinSha256;
  }
  if (value.previousSecretUntil !== undefined) {
    point.previousSecretUntil = num(value.previousSecretUntil);
  }
  if (isRecord(value.jira)) point.jira = value.jira as unknown as JiraContactSettings;
  return point;
}

function parseChoices(value: unknown): JiraChoice[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRecord)
    .map((c) => ({ id: str(c.id), name: str(c.name) }))
    .filter((c) => c.id !== "");
}

function parseRequiredFields(value: unknown): JiraRequiredField[] {
  if (!Array.isArray(value)) return [];
  const kinds: readonly string[] = ["text", "textarea", "number", "option", "labels", "components"];
  return value.filter(isRecord).map((f) => ({
    id: str(f.id),
    name: str(f.name),
    kind: typeof f.kind === "string" && kinds.includes(f.kind) ? (f.kind as JiraFieldKind) : null,
    options: Array.isArray(f.options)
      ? f.options.filter((o): o is string => typeof o === "string")
      : [],
    filled: f.filled === true,
  }));
}

function paramsOf(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, String(v)]));
}

/** "Check" (D19): reads Jira, writes nothing; at most 5 a minute per organization. */
export async function checkJira(orgId: string, probe: JiraProbe): Promise<JiraCheck> {
  const body = await send("POST", path(orgId, "contact-points", "jira", "check"), probe);
  const value = isRecord(body) ? body : {};
  return {
    ok: value.ok === true,
    problems: Array.isArray(value.problems)
      ? value.problems.filter(isRecord).map((p) => ({
          reason: str(p.reason),
          message: str(p.message),
          params: paramsOf(p.params),
        }))
      : [],
    requiredFields: parseRequiredFields(value.requiredFields),
    durationMs: num(value.durationMs),
  };
}

/** The lists of the Jira form, read from Jira with the typed or stored access. */
export async function lookupJira(orgId: string, probe: JiraProbe): Promise<JiraLookup> {
  const body = await send("POST", path(orgId, "contact-points", "jira", "lookup"), probe);
  const value = isRecord(body) ? body : {};
  return {
    projects: parseChoices(value.projects),
    issueTypes: parseChoices(value.issueTypes),
    priorities: parseChoices(value.priorities),
    statuses: parseChoices(value.statuses),
    requiredFields: parseRequiredFields(value.requiredFields),
  };
}

function parseMatcher(value: unknown): Matcher | null {
  if (!isRecord(value)) return null;
  const op = value.op === "!=" || value.op === "=~" ? value.op : "=";
  return { label: str(value.label), op, value: str(value.value) };
}

function parseSilence(value: unknown): Silence | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  const status = value.status === "pending" || value.status === "expired" ? value.status : "active";
  return {
    id: value.id,
    matchers: Array.isArray(value.matchers)
      ? value.matchers.flatMap((m) => {
          const matcher = parseMatcher(m);
          return matcher === null ? [] : [matcher];
        })
      : [],
    startsAt: num(value.startsAt) ?? 0,
    endsAt: num(value.endsAt) ?? 0,
    comment: str(value.comment),
    status,
    createdBy: str(value.createdBy),
    createdByName: typeof value.createdByName === "string" ? value.createdByName : null,
    createdAt: num(value.createdAt) ?? 0,
    endedBy: typeof value.endedBy === "string" ? value.endedBy : null,
    endedByName: typeof value.endedByName === "string" ? value.endedByName : null,
    endedAt: num(value.endedAt),
  };
}

function parseAffected(value: unknown): AffectedInstance | null {
  if (!isRecord(value) || !isAlertState(value.state)) return null;
  return {
    ruleId: str(value.ruleId),
    ruleName: str(value.ruleName),
    fingerprint: str(value.fingerprint),
    labels: labelsOf(value.labels),
    dataHidden: value.dataHidden === true,
    state: value.state,
  };
}

function parseHistory(value: unknown): HistoryEntry | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    ruleId: str(value.ruleId),
    ruleName: str(value.ruleName),
    fingerprint: typeof value.fingerprint === "string" ? value.fingerprint : null,
    labels: labelsOf(value.labels),
    dataHidden: value.dataHidden === true,
    kind: value.kind === "delivery" ? "delivery" : "transition",
    fromState: isAlertState(value.fromState) ? value.fromState : null,
    toState: isAlertState(value.toState) ? value.toState : null,
    pendingTarget: isAlertState(value.pendingTarget) ? value.pendingTarget : null,
    value: num(value.value),
    error: evalErrorOf(value.error),
    silenceId: typeof value.silenceId === "string" ? value.silenceId : null,
    policyId: typeof value.policyId === "string" ? value.policyId : null,
    groupId: typeof value.groupId === "string" ? value.groupId : null,
    stage: typeof value.stage === "string" ? value.stage : null,
    reason: typeof value.reason === "string" ? value.reason : null,
    contactPointId: typeof value.contactPointId === "string" ? value.contactPointId : null,
    event: typeof value.event === "string" ? value.event : null,
    attempt: num(value.attempt),
    result: typeof value.result === "string" ? value.result : null,
    issueKey: typeof value.issueKey === "string" ? value.issueKey : null,
    issueUrl: typeof value.issueUrl === "string" ? value.issueUrl : null,
    note: typeof value.note === "string" ? value.note : null,
    at: num(value.at) ?? 0,
  };
}

function parseSourceAlerting(value: unknown): SourceAlerting {
  if (!isRecord(value)) throw new TypeError("not a source opt-in");
  return {
    datasourceId: str(value.datasourceId),
    enabled: value.enabled === true,
    maxConcurrent: num(value.maxConcurrent),
    rules: num(value.rules) ?? 0,
    firingRules: num(value.firingRules) ?? 0,
  };
}

function parseAlertingSource(value: unknown): AlertingSource | null {
  if (!isRecord(value) || typeof value.datasourceId !== "string") return null;
  return { datasourceId: value.datasourceId, name: str(value.name), kind: str(value.kind) };
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function ranInOf(value: unknown): "database" | "server" | null {
  return value === "database" || value === "server" ? value : null;
}

function previewStepOf(value: unknown): PreviewStep[] {
  if (!isRecord(value) || typeof value.id !== "string") return [];
  const ranIn = ranInOf(value.ranIn);
  if (ranIn === null) return [];
  const summary =
    isRecord(value.summary) && typeof value.summary.key === "string"
      ? {
          key: value.summary.key,
          values: isRecord(value.summary.values) ? value.summary.values : {},
        }
      : undefined;
  return [
    {
      id: value.id,
      ranIn,
      ...(summary === undefined ? {} : { summary }),
      ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
    },
  ];
}

/** The preview as the server answers it; lenient, so a field added later does not break it. */
export function parsePreview(value: unknown): Preview {
  if (!isRecord(value)) throw new TypeError("not a preview");
  const queryError =
    isRecord(value.queryError) && typeof value.queryError.code === "string"
      ? {
          code: value.queryError.code,
          message: str(value.queryError.message),
          ...(typeof value.queryError.reason === "string"
            ? { reason: value.queryError.reason }
            : {}),
          params: labelsOf(value.queryError.params),
        }
      : null;
  const message = isRecord(value.message)
    ? {
        subject: str(value.message.subject),
        text: str(value.message.text),
        webhook: value.message.webhook,
      }
    : null;
  return {
    evaluatedAt: num(value.evaluatedAt) ?? Date.now(),
    datasourceOptedIn: value.datasourceOptedIn !== false,
    shape: typeof value.shape === "string" ? value.shape : null,
    queryError,
    error: evalErrorOf(value.error),
    truncated: evalErrorOf(value.truncated),
    series: Array.isArray(value.series)
      ? value.series.flatMap((item) =>
          isRecord(item)
            ? [
                {
                  labels: labelsOf(item.labels),
                  field: typeof item.field === "string" && item.field !== "" ? item.field : null,
                  value: num(item.value),
                  conditionMet: typeof item.conditionMet === "boolean" ? item.conditionMet : null,
                },
              ]
            : [],
        )
      : [],
    valueFields: strings(value.valueFields),
    labelFields: strings(value.labelFields),
    skippedDocuments: num(value.skippedDocuments) ?? 0,
    graph:
      isRecord(value.graph) && num(value.graph.nodes) !== null
        ? { nodes: num(value.graph.nodes) ?? 0, edges: num(value.graph.edges) ?? 0 }
        : null,
    steps: Array.isArray(value.steps) ? value.steps.flatMap(previewStepOf) : [],
    measureStep:
      isRecord(value.measureStep) && typeof value.measureStep.id === "string"
        ? {
            id: value.measureStep.id,
            position: num(value.measureStep.position) ?? 0,
            ranIn: ranInOf(value.measureStep.ranIn),
          }
        : null,
    instances: Array.isArray(value.instances)
      ? value.instances.flatMap((item) => {
          if (!isRecord(item) || !isAlertState(item.state)) return [];
          return [
            {
              labels: labelsOf(item.labels),
              value: num(item.value),
              state: item.state,
              pendingTarget: isAlertState(item.pendingTarget) ? item.pendingTarget : null,
              error: evalErrorOf(item.error),
            },
          ];
        })
      : [],
    message,
  };
}

// ---- requests ---------------------------------------------------------------------------------

const path = (orgId: string, ...segments: string[]) => orgPath(orgId, "alerting", ...segments);

function withQuery(base: string, params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const text = query.toString();
  return text === "" ? base : `${base}?${text}`;
}

export async function fetchStatus(orgId: string, signal?: AbortSignal): Promise<AlertingStatus> {
  return parseStatus(await send("GET", path(orgId, "status"), undefined, signal));
}

export interface RuleFilter {
  datasourceId?: string;
  dashboardId?: string;
  panelId?: string;
}

export async function fetchRules(
  orgId: string,
  filter: RuleFilter = {},
  signal?: AbortSignal,
): Promise<Rule[]> {
  const page = parsePage(
    await send("GET", withQuery(path(orgId, "rules"), { ...filter }), undefined, signal),
    (item) => {
      try {
        return parseRule(item);
      } catch {
        return null;
      }
    },
  );
  return page.items;
}

export async function fetchRule(orgId: string, id: string, signal?: AbortSignal): Promise<Rule> {
  return parseRule(await send("GET", path(orgId, "rules", id), undefined, signal));
}

export async function createRule(orgId: string, input: RuleInput): Promise<Rule> {
  return parseRule(await send("POST", path(orgId, "rules"), input));
}

export async function updateRule(
  orgId: string,
  id: string,
  input: RuleInput,
  version: number,
): Promise<Rule> {
  return parseRule(await send("PUT", path(orgId, "rules", id), { ...input, version }));
}

export async function deleteRule(orgId: string, id: string): Promise<void> {
  await send("DELETE", path(orgId, "rules", id));
}

export async function setRulePaused(orgId: string, id: string, paused: boolean): Promise<Rule> {
  return parseRule(await send("POST", path(orgId, "rules", id, paused ? "pause" : "resume")));
}

/** "Jetzt auswerten": the rule as edited, run with the editing person's rights, nothing stored. */
export async function previewRule(
  orgId: string,
  input: RuleInput,
  language: "de" | "en",
  signal?: AbortSignal,
): Promise<Preview> {
  return parsePreview(
    await send("POST", path(orgId, "rules", "preview"), { ...input, language }, signal),
  );
}

/** A route this server does not have yet (an older server): the page says so instead. */
export function routeMissing(error: unknown): boolean {
  return isApiError(error) && (error.status === 404 || error.status === 405);
}

export async function fetchContactPoints(
  orgId: string,
  signal?: AbortSignal,
): Promise<ContactPoint[]> {
  return parsePage(
    await send("GET", path(orgId, "contact-points"), undefined, signal),
    parseContactPoint,
  ).items;
}

export async function createContactPoint(
  orgId: string,
  input: ContactPointInput,
): Promise<{ point: ContactPoint; secret: string | null }> {
  const body = await send("POST", path(orgId, "contact-points"), input);
  const point = parseContactPoint(body);
  if (point === null) throw new TypeError("not a contact point");
  return { point, secret: isRecord(body) && typeof body.secret === "string" ? body.secret : null };
}

export async function updateContactPoint(
  orgId: string,
  id: string,
  input: ContactPointInput,
): Promise<ContactPoint> {
  const point = parseContactPoint(await send("PUT", path(orgId, "contact-points", id), input));
  if (point === null) throw new TypeError("not a contact point");
  return point;
}

export async function deleteContactPoint(orgId: string, id: string): Promise<void> {
  await send("DELETE", path(orgId, "contact-points", id));
}

export async function rotateSecret(
  orgId: string,
  id: string,
): Promise<{ secret: string; previousSecretUntil: number | null }> {
  const body = await send("POST", path(orgId, "contact-points", id, "secret"));
  return {
    secret: isRecord(body) ? str(body.secret) : "",
    previousSecretUntil: isRecord(body) ? num(body.previousSecretUntil) : null,
  };
}

export interface TestResult {
  ok: boolean;
  /** `ok`, the receiver's HTTP status (`503`), or why there was none (`timeout`, `blocked`, ...). */
  result: string;
  durationMs: number | null;
  /** The receiver's `Retry-After` of a 429 (Slack, Teams and Jira). */
  retryAfterSecs: number | null;
  /** Jira: the test issue's key and address. */
  issueKey: string | null;
  issueUrl: string | null;
  /** After a failure caused by the receiver's certificate: that certificate to trust (D12). */
  certificate: CertificateOffer | null;
}

/** Sends the sample message ("Testsenden"); at most 5 a minute per contact point. */
export async function testContactPoint(orgId: string, id: string): Promise<TestResult> {
  const body = await send("POST", path(orgId, "contact-points", id, "test"));
  const value = isRecord(body) ? body : {};
  return {
    ok: value.ok === true,
    result: typeof value.result === "string" ? value.result : value.ok === true ? "ok" : "failed",
    durationMs: num(value.durationMs),
    retryAfterSecs: num(value.retryAfterSecs),
    issueKey: typeof value.issueKey === "string" ? value.issueKey : null,
    issueUrl: typeof value.issueUrl === "string" ? value.issueUrl : null,
    certificate: value.ok === true ? null : (parseCertificateOffer(value.certificate) ?? null),
  };
}

export async function fetchSilences(
  orgId: string,
  status: SilenceStatus | undefined,
  signal?: AbortSignal,
): Promise<Silence[]> {
  return parsePage(
    await send(
      "GET",
      withQuery(path(orgId, "silences"), { status, limit: 200 }),
      undefined,
      signal,
    ),
    parseSilence,
  ).items;
}

export async function createSilence(orgId: string, input: SilenceInput): Promise<Silence> {
  const silence = parseSilence(await send("POST", path(orgId, "silences"), input));
  if (silence === null) throw new TypeError("not a silence");
  return silence;
}

export async function previewSilence(
  orgId: string,
  matchers: Matcher[],
  signal?: AbortSignal,
): Promise<AffectedInstance[]> {
  return parsePage(
    await send("POST", path(orgId, "silences", "preview"), { matchers }, signal),
    parseAffected,
  ).items;
}

export async function expireSilence(orgId: string, id: string): Promise<Silence> {
  const silence = parseSilence(await send("POST", path(orgId, "silences", id, "expire")));
  if (silence === null) throw new TypeError("not a silence");
  return silence;
}

export interface HistoryFilter {
  ruleId?: string;
  state?: AlertState;
  label?: string;
  kind?: "transition" | "delivery";
  from?: number;
  to?: number;
  limit?: number;
  cursor?: string;
}

export async function fetchHistory(
  orgId: string,
  filter: HistoryFilter,
  signal?: AbortSignal,
): Promise<Page<HistoryEntry>> {
  return parsePage(
    await send("GET", withQuery(path(orgId, "history"), { ...filter }), undefined, signal),
    parseHistory,
  );
}

export async function fetchSourceAlerting(
  orgId: string,
  datasourceId: string,
  signal?: AbortSignal,
): Promise<SourceAlerting> {
  return parseSourceAlerting(
    await send("GET", orgPath(orgId, "datasources", datasourceId, "alerting"), undefined, signal),
  );
}

export async function saveSourceAlerting(
  orgId: string,
  datasourceId: string,
  input: { enabled: boolean; maxConcurrent?: number | null },
): Promise<SourceAlerting> {
  return parseSourceAlerting(
    await send("PUT", orgPath(orgId, "datasources", datasourceId, "alerting"), input),
  );
}

export async function fetchAlertingSources(
  orgId: string,
  signal?: AbortSignal,
): Promise<AlertingSource[]> {
  return parsePage(
    await send("GET", path(orgId, "datasources"), undefined, signal),
    parseAlertingSource,
  ).items;
}

/** One instance of a rule as the panel badge shows it: the ones that are not OK. */
export interface BadgeInstance {
  fingerprint: string | null;
  labels: Record<string, string>;
  state: AlertState;
  stateSince: number;
  lastValue: number | null;
  silenced: boolean;
  error: AlertError | null;
}

/** A rule made from a panel, for its badge, the dashed limit and the firing range. */
export interface BadgeRule {
  id: string;
  name: string;
  state: AlertState | null;
  paused: boolean;
  condition: Condition;
  /** The rule's reduce step; a limit is drawn only for a value on the panel's own axis. */
  reduce: Reduce | null;
  silenced: boolean;
  /** The instances carry no labels or values for the caller. */
  dataHidden: boolean;
  /** Absent when the server did not send them (an older server); the badge asks for the rule. */
  instances?: BadgeInstance[];
}

function parseBadgeInstance(value: unknown): BadgeInstance | null {
  if (!isRecord(value) || !isAlertState(value.state)) return null;
  return {
    fingerprint: typeof value.fingerprint === "string" ? value.fingerprint : null,
    labels: labelsOf(value.labels),
    state: value.state,
    stateSince: num(value.stateSince) ?? 0,
    lastValue: num(value.lastValue),
    silenced: value.silenced === true,
    error: evalErrorOf(value.lastError ?? value.error),
  };
}

function parseBadgeRule(value: unknown, reduce: Reduce | null): BadgeRule | null {
  if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.condition)) return null;
  const rule: BadgeRule = {
    id: value.id,
    name: str(value.name),
    state: isAlertState(value.state) ? value.state : null,
    paused: value.paused === true,
    condition: value.condition as Condition,
    reduce,
    silenced: value.silenced === true,
    dataHidden: value.dataHidden === true,
  };
  if (Array.isArray(value.instances)) {
    rule.instances = value.instances.flatMap((item) => {
      const instance = parseBadgeInstance(item);
      return instance === null ? [] : [instance];
    });
  }
  return rule;
}

/** Forgets what was learned about the panel route; for tests, which change the server. */
export function forgetPanelsRoute(): void {
  panelsRoute = undefined;
}

/**
 * Whether this server has `GET /alerting/panels` (#288). Learned from the first answer of this
 * page load, so a server without it is asked only once, not for every dashboard.
 */
let panelsRoute: boolean | undefined;

async function fetchPanelsRoute(
  orgId: string,
  dashboardId: string,
  signal?: AbortSignal,
): Promise<unknown[] | null> {
  if (panelsRoute === false) return null;
  try {
    const body = await send(
      "GET",
      withQuery(path(orgId, "panels"), { dashboardId }),
      undefined,
      signal,
    );
    panelsRoute = true;
    return isRecord(body) && Array.isArray(body.items) ? body.items : [];
  } catch (error) {
    // The route answers 404 for a dashboard the caller may not read, too; only a server that
    // never answered it before counts as one without it.
    if (panelsRoute === undefined && routeMissing(error)) {
      panelsRoute = false;
      return null;
    }
    throw error;
  }
}

/**
 * The rules of a dashboard's panels, by panel: `GET /alerting/panels` with each rule's state,
 * instances and silence, and the rules list for their reduce steps. A server without the panel
 * route reads the details of the rules that are not OK instead.
 */
export async function fetchPanelBadges(
  orgId: string,
  dashboardId: string,
  signal?: AbortSignal,
): Promise<Map<string, BadgeRule[]>> {
  const [panels, rules] = await Promise.all([
    fetchPanelsRoute(orgId, dashboardId, signal),
    fetchRules(orgId, { dashboardId }, signal),
  ]);
  const reduceOf = new Map(rules.map((rule) => [rule.id, rule.reduce]));
  const byPanel = new Map<string, BadgeRule[]>();
  if (panels !== null) {
    for (const item of panels) {
      if (!isRecord(item) || typeof item.panelId !== "string" || !Array.isArray(item.rules)) {
        continue;
      }
      byPanel.set(
        item.panelId,
        item.rules.flatMap((rule) => {
          const id = isRecord(rule) && typeof rule.id === "string" ? rule.id : "";
          const parsed = parseBadgeRule(rule, reduceOf.get(id) ?? null);
          return parsed === null ? [] : [parsed];
        }),
      );
    }
    return byPanel;
  }
  const linked = rules.filter((rule) => rule.panelId !== null);
  const badges = await Promise.all(
    linked.map(async (rule): Promise<BadgeRule> => {
      const badge: BadgeRule = {
        id: rule.id,
        name: rule.name,
        state: rule.state,
        paused: rule.paused,
        condition: rule.condition,
        reduce: rule.reduce,
        silenced: false,
        dataHidden: rule.dataHidden,
      };
      if (rule.paused || rule.state === null || rule.state === "ok") {
        return badge;
      }
      const detail = await fetchRule(orgId, rule.id, signal);
      const instances = (detail.instances ?? [])
        .filter((instance) => instance.state !== "ok")
        .map((instance) => ({
          fingerprint: instance.fingerprint,
          labels: instance.labels,
          state: instance.state,
          stateSince: instance.stateSince,
          lastValue: instance.lastValue,
          silenced: instance.silencedBy.length > 0,
          error: instance.lastError,
        }));
      badge.instances = instances;
      badge.silenced = instances.length > 0 && instances.every((instance) => instance.silenced);
      return badge;
    }),
  );
  linked.forEach((rule, index) => {
    const panelId = rule.panelId as string;
    const list = byPanel.get(panelId) ?? [];
    list.push(badges[index] as BadgeRule);
    byPanel.set(panelId, list);
  });
  return byPanel;
}

// ---- query options ----------------------------------------------------------------------------

export const ALERTING_KEY = "alerting";

export const alertingKeys = {
  all: (orgId: string) => [ALERTING_KEY, orgId] as const,
  status: (orgId: string) => [ALERTING_KEY, orgId, "status"] as const,
  rules: (orgId: string, filter: RuleFilter = {}) =>
    [ALERTING_KEY, orgId, "rules", filter] as const,
  rule: (orgId: string, id: string) => [ALERTING_KEY, orgId, "rule", id] as const,
  contactPoints: (orgId: string) => [ALERTING_KEY, orgId, "contact-points"] as const,
  silences: (orgId: string, status?: SilenceStatus) =>
    [ALERTING_KEY, orgId, "silences", status ?? "all"] as const,
  history: (orgId: string, filter: HistoryFilter) =>
    [ALERTING_KEY, orgId, "history", filter] as const,
  sources: (orgId: string) => [ALERTING_KEY, orgId, "sources"] as const,
  source: (orgId: string, datasourceId: string) =>
    [ALERTING_KEY, orgId, "source", datasourceId] as const,
};

/** States change with every evaluation; lists refresh about as often as the shortest interval. */
const REFRESH_MS = 30_000;

export function statusQuery(orgId: string) {
  return queryOptions({
    queryKey: alertingKeys.status(orgId),
    queryFn: ({ signal }) => fetchStatus(orgId, signal),
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
  });
}

export function rulesQuery(orgId: string, filter: RuleFilter = {}) {
  return queryOptions({
    queryKey: alertingKeys.rules(orgId, filter),
    queryFn: ({ signal }) => fetchRules(orgId, filter, signal),
    staleTime: 10_000,
    refetchInterval: REFRESH_MS,
  });
}

export function ruleQuery(orgId: string, id: string) {
  return queryOptions({
    queryKey: alertingKeys.rule(orgId, id),
    queryFn: ({ signal }) => fetchRule(orgId, id, signal),
  });
}

export function contactPointsQuery(orgId: string) {
  return queryOptions({
    queryKey: alertingKeys.contactPoints(orgId),
    queryFn: ({ signal }) => fetchContactPoints(orgId, signal),
    staleTime: 10_000,
  });
}

export function silencesQuery(orgId: string, status?: SilenceStatus) {
  return queryOptions({
    queryKey: alertingKeys.silences(orgId, status),
    queryFn: ({ signal }) => fetchSilences(orgId, status, signal),
    staleTime: 10_000,
  });
}

export function historyQuery(orgId: string, filter: HistoryFilter) {
  return queryOptions({
    queryKey: alertingKeys.history(orgId, filter),
    queryFn: ({ signal }) => fetchHistory(orgId, filter, signal),
    staleTime: 10_000,
  });
}

export function alertingSourcesQuery(orgId: string) {
  return queryOptions({
    queryKey: alertingKeys.sources(orgId),
    queryFn: ({ signal }) => fetchAlertingSources(orgId, signal),
    staleTime: 60_000,
  });
}

export function sourceAlertingQuery(orgId: string, datasourceId: string) {
  return queryOptions({
    queryKey: alertingKeys.source(orgId, datasourceId),
    queryFn: ({ signal }) => fetchSourceAlerting(orgId, datasourceId, signal),
  });
}
