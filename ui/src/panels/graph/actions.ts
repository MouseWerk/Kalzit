import { isRecord } from "../../api/client";
import { fillVariables } from "../../features/dashboards/links";
import type { VariableValues } from "../../features/dashboards/model";
import type { Translate } from "../../i18n/i18n";
import { clipChars } from "../../lib/chars";
import {
  type DataLink,
  MAX_DATA_LINK_TITLE,
  MAX_DATA_LINK_URL,
  MAX_DATA_LINKS,
  parseDataLinks,
  VALUE_PLACEHOLDER,
} from "../dataLinks";
import { isSafeHref } from "../fieldConfig/fieldConfig";
import { keyText } from "../interplay/model";

/**
 * Actions on nodes (Graph084 board, frame 21): a dashboard, a page of Kalzit or an address,
 * opened for a node with its properties as parameters. They build on the data links and replace
 * them on the graph panels: links stored before are shown as actions and keep working; the
 * server reads both (`server/src/dashboards/panel_options.rs`, `check_actions`).
 */

export const ACTION_TARGETS = ["dashboard", "page", "url"] as const;
export type ActionTarget = (typeof ACTION_TARGETS)[number];
export const PARAM_SOURCES = ["property", "caption", "label", "id", "variable"] as const;
export type ParamSource = (typeof PARAM_SOURCES)[number];

export interface ActionParam {
  /** The name the target reads: a dashboard variable, or `${name}` in the address. */
  name: string;
  from: ParamSource;
  /** The node property a `property` parameter reads. */
  property?: string;
  /** The dashboard variable a `variable` parameter passes on. */
  variable?: string;
}

export interface NodeAction {
  title: string;
  /** The node label the action is offered for; empty: every node (and edges, see below). */
  label: string;
  target: ActionTarget;
  /** The dashboard a `dashboard` action opens. */
  dashboardId?: string;
  /** The address of a `page` (a path) or `url` action, with `${name}` placeholders. */
  url?: string;
  params: ActionParam[];
  /** Passes the dashboard's time range on (dashboard and page actions). */
  keepTime: boolean;
  newTab: boolean;
  /** Offered on public links too (only addresses that leave Kalzit). */
  public: boolean;
}

/** Parameters per action, and the longest name or property (the server's limits). */
export const MAX_ACTION_PARAMS = 10;
export const MAX_ACTIONS = MAX_DATA_LINKS;
const MAX_NAME = 100;
const MAX_DASHBOARD_ID = 64;

/** A name a parameter can have: an identifier, as variables. */
export function isParamName(name: string): boolean {
  return /^[A-Za-z_]\w*$/.test(name) && name.length <= MAX_NAME;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? clipChars(value.replace(/\p{Cc}/gu, ""), max) : "";
}

/**
 * Whether a page's path has a `.` or `..` segment, written out or percent-encoded (`%2e`): the
 * browser resolves them, and `/..//host` would leave Kalzit. Refused before and after filling in,
 * so no node value makes one either.
 */
function hasDotSegment(url: string): boolean {
  const path = url.split(/[?#]/)[0] ?? "";
  return path.split("/").some((segment) => {
    const plain = segment.toLowerCase().replaceAll("%2e", ".");
    return plain === "." || plain === "..";
  });
}

/**
 * The address rule of an action, before filling in: a path of this server for a page; for an
 * address `http://` or `https://` with the host written out (no `$` in it), or `mailto:` with
 * the address written out. No backslash, no control character, no spaces at the ends.
 */
export function isActionUrl(target: ActionTarget, url: string): boolean {
  if (url === "" || url !== url.trim() || url.includes("\\") || /\p{Cc}/u.test(url)) return false;
  if (target === "page") return url.startsWith("/") && !url.startsWith("//") && !hasDotSegment(url);
  if (target !== "url") return false;
  const lower = url.toLowerCase();
  if (lower.startsWith("mailto:")) {
    const address = url.slice("mailto:".length).split("?")[0] ?? "";
    return address !== "" && !address.includes("$");
  }
  for (const scheme of ["https://", "http://"]) {
    if (lower.startsWith(scheme)) {
      const host = url.slice(scheme.length).split(/[/?#]/)[0] ?? "";
      return host !== "" && !host.includes("$");
    }
  }
  return false;
}

function parseParam(value: unknown): ActionParam | null {
  if (!isRecord(value)) return null;
  const from = PARAM_SOURCES.find((s) => s === value.from);
  if (from === undefined) return null;
  const param: ActionParam = { name: text(value.name, MAX_NAME).trim(), from };
  if (from === "property") param.property = text(value.property, MAX_NAME).trim();
  if (from === "variable")
    param.variable = text(value.variable, MAX_NAME).trim().replace(/^\$/, "");
  return param;
}

function parseAction(value: unknown): NodeAction | null {
  if (!isRecord(value)) return null;
  const target = ACTION_TARGETS.find((t) => t === value.target);
  if (target === undefined) return null;
  const action: NodeAction = {
    title: text(value.title, MAX_DATA_LINK_TITLE),
    label: text(value.label, MAX_NAME).trim(),
    target,
    params: (Array.isArray(value.params) ? value.params : [])
      .map(parseParam)
      .filter((p) => p !== null)
      .slice(0, MAX_ACTION_PARAMS),
    keepTime: value.keepTime === true,
    newTab: value.newTab === true,
    public: value.public === true,
  };
  if (target === "dashboard") action.dashboardId = text(value.dashboardId, MAX_DASHBOARD_ID).trim();
  else action.url = text(value.url, MAX_DATA_LINK_URL);
  return action;
}

/**
 * A data link stored before actions as an action: an address, or a page when it is a path.
 * `${__value}` stays the placeholder, now of a parameter that reads the link's property;
 * `${__field}` becomes the property's name, written into the address.
 */
export function actionFromLink(link: DataLink): NodeAction {
  const field = link.field.trim();
  const url = link.url
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder data links knew
    .replaceAll("${__field}", encodeURIComponent(field))
    .replace(/\$__field(?!\w)/g, encodeURIComponent(field));
  return {
    title: link.title,
    label: "",
    target: url.startsWith("/") ? "page" : "url",
    url,
    params: [{ name: "__value", from: "property", property: field }],
    keepTime: false,
    newTab: link.newTab,
    public: false,
  };
}

/**
 * The actions of a graph panel as stored: `actions` when the panel has them, else its data
 * links as actions (nothing a panel saved before is lost; it is stored as actions with the
 * next save).
 */
export function parseActions(options: Record<string, unknown>): NodeAction[] {
  if (Array.isArray(options.actions)) {
    return options.actions
      .map(parseAction)
      .filter((a) => a !== null)
      .slice(0, MAX_ACTIONS);
  }
  return parseDataLinks(options.dataLinks, MAX_NAME).map(actionFromLink);
}

/** Why an action is not complete yet, for the editor; null when it is. */
export function actionProblem(
  action: NodeAction,
): "title" | "dashboard" | "url" | "param" | "paramName" | null {
  if (action.title.trim() === "") return "title";
  if (action.target === "dashboard") {
    if ((action.dashboardId ?? "") === "") return "dashboard";
  } else if (
    !isActionUrl(action.target, action.url ?? "") ||
    // A data link's `${__field}` written out may have made its address longer than allowed.
    [...(action.url ?? "")].length > MAX_DATA_LINK_URL
  ) {
    return "url";
  }
  const names = new Set<string>();
  for (const param of action.params) {
    if (!isParamName(param.name) || names.has(param.name)) return "paramName";
    names.add(param.name);
    if (param.from === "property" && (param.property ?? "") === "") return "param";
    if (param.from === "variable" && (param.variable ?? "") === "") return "param";
  }
  return null;
}

/** The actions as the server stores them: only complete ones, without empty fields. */
export function storedActions(actions: readonly NodeAction[]): NodeAction[] {
  return actions.filter((a) => actionProblem(a) === null);
}

/** What an action reads from a node. */
export interface ActionNode {
  id: string;
  labels: readonly string[];
  caption: string;
  properties: Readonly<Record<string, unknown>>;
}

/** What an action may pass besides the node: the dashboard's variables and time range. */
export interface ActionContext {
  values: VariableValues;
  range?: { from: string; to: string } | undefined;
}

/** An action ready for one node: where it goes, or why it cannot go there. */
export type OpenAction =
  | {
      title: string;
      href: string;
      newTab: boolean;
      /** The host or address an action leaving Kalzit opens; null for one inside Kalzit. */
      leaves: string | null;
    }
  | { title: string; missing: MissingParam };

/** What a node lacks for an action: a property, a variable's value, or its name, label or id. */
export interface MissingParam {
  from: ParamSource;
  /** The property or variable; empty for the other sources. */
  name: string;
}

/** What a node lacks for an action, in words: the property, the variable or the source. */
export function missingText(t: Translate, missing: MissingParam): string {
  switch (missing.from) {
    case "property":
      return t("graph.actions.missing", { property: missing.name });
    case "variable":
      return t("graph.actions.missingVariable", { name: missing.name });
    default:
      return t("graph.actions.missingFrom", { what: t(`graph.actions.from.${missing.from}`) });
  }
}
/** Whether an action is offered for a node: every node, or those with its label. */
export function offeredFor(action: NodeAction, labels: readonly string[]): boolean {
  return action.label === "" || labels.includes(action.label);
}

/** The value of one parameter for a node, as text; null when the node has none. */
function paramValue(param: ActionParam, node: ActionNode, context: ActionContext): string | null {
  switch (param.from) {
    case "property": {
      const key = param.property ?? "";
      if (Object.hasOwn(node.properties, key)) return keyText(node.properties[key]);
      // A link stored before actions named the node by `id` without such a property.
      return key === "id" && node.labels !== EDGE_LABELS ? node.id : null;
    }
    case "caption":
      return node.caption;
    case "label":
      return node.labels[0] ?? null;
    case "id":
      return node.id;
    case "variable": {
      const value = context.values[param.variable ?? ""];
      if (value === undefined) return null;
      return Array.isArray(value) ? value.join(",") : String(value);
    }
  }
}

/** Marks an edge read like a node: it has no labels and no id fallback for `id`. */
const EDGE_LABELS: readonly string[] = [];

function hostOf(url: string): string | null {
  const lower = url.toLowerCase();
  if (lower.startsWith("mailto:")) return url.slice("mailto:".length).split("?")[0] ?? null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/**
 * The address of an action for a node, or the parameter the node lacks. Values are filled in
 * URL-encoded and the result is checked again: a value never chooses the scheme or the host.
 */
export function openAction(
  action: NodeAction,
  node: ActionNode,
  context: ActionContext,
): OpenAction | null {
  if (actionProblem(action) !== null) return null;
  const values: Record<string, string> = {};
  for (const param of action.params) {
    const value = paramValue(param, node, context);
    if (value === null || value === "") {
      const name =
        param.from === "variable"
          ? (param.variable ?? "")
          : param.from === "property"
            ? (param.property ?? "")
            : "";
      return { title: action.title, missing: { from: param.from, name } };
    }
    values[param.name] = value;
  }
  const time: [string, string][] =
    action.keepTime && context.range !== undefined
      ? [
          ["from", context.range.from],
          ["to", context.range.to],
        ]
      : [];
  if (action.target === "dashboard") {
    const search = new URLSearchParams([
      ...Object.entries(values).map(([name, value]) => [`var-${name}`, value]),
      ...time,
    ]).toString();
    const href = `/dashboards/${encodeURIComponent(action.dashboardId ?? "")}${search === "" ? "" : `?${search}`}`;
    return { title: action.title, href, newTab: action.newTab, leaves: null };
  }
  const template = action.url ?? "";
  let filled = fillVariables(template, context.values, values);
  if (!isActionUrl(action.target, filled) || (action.target === "url" && !isSafeHref(filled))) {
    return null;
  }
  if (action.target === "page" && time.length > 0) {
    // Into the query, never after a `#fragment`; a time range already there is replaced. The
    // path stays as written: nothing here resolves or rewrites it.
    const hashAt = filled.indexOf("#");
    const beforeHash = hashAt < 0 ? filled : filled.slice(0, hashAt);
    const hash = hashAt < 0 ? "" : filled.slice(hashAt);
    const queryAt = beforeHash.indexOf("?");
    const path = queryAt < 0 ? beforeHash : beforeHash.slice(0, queryAt);
    const query = new URLSearchParams(queryAt < 0 ? "" : beforeHash.slice(queryAt + 1));
    for (const [name, value] of time) query.set(name, value);
    filled = `${path}?${query.toString()}${hash}`;
    if (!isActionUrl("page", filled)) return null;
  }
  if (action.target === "page") {
    return { title: action.title, href: filled, newTab: action.newTab, leaves: null };
  }
  const host = hostOf(filled);
  // The site stays the one the action names.
  if (host === null || host !== hostOf(template)) return null;
  // Addresses outside Kalzit open in a new tab, without a way back.
  return { title: action.title, href: filled, newTab: true, leaves: host };
}

/** The actions offered for a node, in their order. */
export function nodeActions(
  actions: readonly NodeAction[],
  node: ActionNode,
  context: ActionContext,
): OpenAction[] {
  return actions.flatMap((action) => {
    if (!offeredFor(action, node.labels)) return [];
    const open = openAction(action, node, context);
    return open === null ? [] : [open];
  });
}

/**
 * The actions an edge offers: those for every node that read only properties (what data links
 * did on edges), and only where the edge has the values; nothing is greyed out there.
 */
export function edgeActions(
  actions: readonly NodeAction[],
  edge: { id: string; type: string; properties: Readonly<Record<string, unknown>> },
  context: ActionContext,
): OpenAction[] {
  return actions.flatMap((action) => {
    if (
      action.label !== "" ||
      action.params.some((p) => p.from !== "property" && p.from !== "variable")
    ) {
      return [];
    }
    const open = openAction(
      action,
      { id: edge.id, labels: EDGE_LABELS, caption: edge.type, properties: edge.properties },
      context,
    );
    return open === null || "missing" in open ? [] : [open];
  });
}

/** Opens an action: inside Kalzit as the link would, an outside address in a new tab. */
export function runAction(action: Extract<OpenAction, { href: string }>): void {
  if (action.newTab) {
    window.open(action.href, "_blank", "noopener,noreferrer");
  } else {
    window.location.assign(action.href);
  }
}

// biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder users type
export const PARAM_PLACEHOLDER = "${name}";
export { VALUE_PLACEHOLDER };
