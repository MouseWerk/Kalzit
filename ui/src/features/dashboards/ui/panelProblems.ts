import { isApiError, isRecord } from "../../../api/client";
import type { MessageKey, Translate } from "../../../i18n/i18n";
import { type DateLocale, dateTimeFormat } from "../../../lib/regionalFormat";
import { reasonKey } from "../../datasources/reasons";
import { errorBodyMessage, errorMessage, requestIdOf } from "./errors";

/**
 * What went wrong with a panel's query, in plain words first (docs/design/blueprint/Panels.dc.html,
 * frame 3): a short sentence for the panel's marker and body, the server's own text kept apart as
 * the technical detail. The kind comes from the server's error code and reason; the server's
 * words are never changed, only placed behind the plain sentence.
 */
export type ProblemKind =
  /** The query could not be read: a syntax error, an unclosed quote. */
  | "unreadable"
  /** The query would write, or is more than one statement: data sources are read-only. */
  | "readOnly"
  /** Kalzit's check refused the query for another reason (empty, a function not allowed). */
  | "rejected"
  /** The data source did not answer or refused the connection. */
  | "unreachable"
  /** The query or the connection took too long. */
  | "timeout"
  /** The data source did not accept the stored sign-in. */
  | "auth"
  /** The person may not run this query. */
  | "forbidden"
  /** The data source is gone, or not visible to the person. */
  | "unknownSource"
  /** The answer was larger than a limit. */
  | "tooLarge"
  /** The server was busy or asked to wait. */
  | "busy"
  /** Kalzit's own server could not be reached. */
  | "offline"
  /** Anything else: the server's text says what. */
  | "other";

/** An error as the server sends it, on a whole request or on one query of a panel. */
export interface ErrorFacts {
  code: string;
  message?: string | undefined;
  reason?: string | undefined;
  params?: Readonly<Record<string, string>> | undefined;
  requestId?: string | undefined;
}

/** One problem of a panel: which query (none for the whole request), its kind and its texts. */
export interface PanelProblem {
  refId: string | undefined;
  kind: ProblemKind;
  /** The plain-language sentence. */
  plain: string;
  /** The technical detail: the server's text, its reason and code; empty when it sent none. */
  detail: string;
  /**
   * The data source's own words were left out: the person may not read the source, so the plain
   * sentence and the request id are all they see, and there is nothing to copy.
   */
  withheld?: true;
}

/**
 * What a person may see of an error: everything, or, without read or query rights on the data
 * source, only Kalzit's plain sentence and the request id (Panels.dc.html, frame 3).
 */
export interface ProblemView {
  sourceText: boolean;
}

const FULL: ProblemView = { sourceText: true };

/**
 * The message the server puts in place of a source's own words for a person without read or query
 * rights on it (docs/api/datasources.md, panel query): the same code, no reason or params, and a
 * request id under which the server log keeps the original.
 */
const WITHHELD_MESSAGE = "the query failed";

/** Whether the server withheld this error's source text: its neutral message, no reason, an id. */
function serverWithheld(facts: ErrorFacts): boolean {
  return (
    facts.message === WITHHELD_MESSAGE &&
    (facts.reason === undefined || facts.reason === "") &&
    facts.params === undefined &&
    facts.requestId !== undefined &&
    facts.requestId !== ""
  );
}

/** The kinds whose own sentence leans on the details, which a withheld error leaves empty. */
const DETAIL_KINDS: ReadonlySet<ProblemKind> = new Set(["rejected", "other"]);

/**
 * The plain sentence of a withheld error. "Rejected" and "other" would point at technical details
 * that hold only the request id, so with one it says that the query failed and that a server
 * admin finds the cause with that id; the other kinds (a timeout, a busy server) keep their own
 * sentence, which needs no details.
 */
function withheldPlain(t: Translate, kind: ProblemKind, facts: ErrorFacts): string {
  return DETAIL_KINDS.has(kind) && facts.requestId !== undefined && facts.requestId !== ""
    ? t("dashboards.panelError.withheld")
    : t(PLAIN[kind]);
}

/** The request id alone, as the detail of a withheld error. */
function idText(t: Translate, facts: ErrorFacts): string {
  return facts.requestId === undefined ? "" : t("errors.requestId", { id: facts.requestId });
}

const READ_ONLY = new Set([
  "query.write_refused",
  "sql.not_select",
  "sql.select_into",
  "sql.multiple_statements",
  "sql.locking_clause",
  "cypher.write_clause",
  "cypher.not_read_query",
  "cypher.multiple_statements",
  "gsql.write",
  "gsql.attribute_assignment",
  "gsql.not_one_query",
  "mongodb.write_stage",
  "influxql.not_read",
  "influxql.select_into",
  "influxql.multiple_statements",
  "flux.write_refused",
  "arangodb.write_refused",
  "gremlin.write_refused",
  "gremlin.readonly_violation",
  "couchbase.write_refused",
  "couchbase.not_a_select",
  "couchbase.not_one_statement",
  "couchbase.readonly_violation",
  "bigquery.not_select",
]);

const UNREACHABLE = new Set([
  "source.no_answer",
  "source.connect_refused",
  "source.connect_failed",
  "source.connection_lost",
  "target.unreachable",
  "target.unresolvable",
  "mongodb.no_server",
  "mongodb.srv_lookup",
  "oracle.listener_refused",
  "http.failed",
  "plugin.not_running",
  "plugin.connect_failed",
]);

const TIMEOUT = new Set([
  "query.timeout",
  "query.statement_timeout",
  "source.connect_timeout",
  "source.pool_timeout",
  "http.timeout",
  "steps.timeout",
  "elasticsearch.timed_out",
  "gremlin.server_timeout",
  "algorithm.timeout",
  "steps.algorithm_timeout",
]);

const UNKNOWN_SOURCE = new Set([
  "variables.datasource_missing",
  "plugin.datasource_unknown",
  "datasource.kind_unknown",
  "datasource.kind_unavailable",
]);

/** The kind of an error, from its reason where one fits, else from its code. */
export function problemKind({ code, reason }: ErrorFacts): ProblemKind {
  if (reason !== undefined && reason !== "") {
    if (READ_ONLY.has(reason)) return "readOnly";
    if (
      /\.(parse_error|syntax|unclosed[a-z_]*|unexpected_character|number_followed_by_letters|quote_inside_word|json_invalid|dsl_not_object)$/.test(
        reason,
      )
    ) {
      return "unreadable";
    }
    if (UNREACHABLE.has(reason)) return "unreachable";
    if (TIMEOUT.has(reason) || /\.login_timeout$/.test(reason)) return "timeout";
    if (reason === "source.auth_failed" || /\.credentials_invalid$/.test(reason)) return "auth";
    if (UNKNOWN_SOURCE.has(reason)) return "unknownSource";
    if (reason === "variables.datasource_forbidden" || reason === "live.forbidden") {
      return "forbidden";
    }
    if (/\.(too_large|size_limit|reply_too_large|bytes_limit)$/.test(reason)) return "tooLarge";
  }
  switch (code) {
    case "query_timeout":
      return "timeout";
    case "forbidden":
      return "forbidden";
    case "not_found":
      return "unknownSource";
    case "payload_too_large":
      return "tooLarge";
    case "busy":
    case "rate_limited":
      return "busy";
    case "network":
      return "offline";
    case "query_rejected":
      return "rejected";
    default:
      return "other";
  }
}

const PLAIN: Record<ProblemKind, MessageKey> = {
  unreadable: "dashboards.panelError.kind.unreadable",
  readOnly: "dashboards.panelError.kind.readOnly",
  rejected: "dashboards.panelError.kind.rejected",
  unreachable: "dashboards.panelError.kind.unreachable",
  timeout: "dashboards.panelError.kind.timeout",
  auth: "dashboards.panelError.kind.auth",
  forbidden: "dashboards.panelError.kind.forbidden",
  unknownSource: "dashboards.panelError.kind.unknownSource",
  tooLarge: "dashboards.panelError.kind.tooLarge",
  busy: "dashboards.panelError.kind.busy",
  offline: "dashboards.panelError.kind.offline",
  other: "dashboards.panelError.kind.other",
};

/**
 * The plain sentence of an error. For "rejected" and "other", the translated reason when it is
 * plain words of this UI (a function that is not allowed, a missing field), else one general
 * sentence of the kind.
 */
function plainText(t: Translate, kind: ProblemKind, facts: ErrorFacts, known: string): string {
  // A full memory for large graph results says so, not only that the server is busy (Graph087,
  // frame 9): waiting a little does not help, fewer open results do.
  if (kind === "busy" && facts.reason === "graph.hold_busy" && known !== "") return known;
  if (kind !== "other" && kind !== "rejected") return t(PLAIN[kind]);
  const reason = facts.reason;
  if (
    reason !== undefined &&
    reasonKey(reason) !== undefined &&
    facts.params?.detail === undefined
  ) {
    return known;
  }
  return t(PLAIN[kind === "rejected" ? "rejected" : "other"]);
}

/** The detail lines: the server's text as this UI words it, its own words, then the ids. */
function detailText(t: Translate, facts: ErrorFacts, known: string): string {
  const lines: string[] = [];
  if (known !== "") lines.push(known);
  // The server's own words, unless a translated reason already carries them (its `detail`).
  const message = facts.message ?? "";
  const translated = facts.reason !== undefined && reasonKey(facts.reason) !== undefined;
  if (message !== "" && !translated && !known.includes(message)) lines.push(message);
  const ids = [
    facts.reason === undefined || facts.reason === "" ? null : facts.reason,
    facts.code,
    facts.requestId === undefined ? null : t("errors.requestId", { id: facts.requestId }),
  ].filter((part): part is string => part !== null && part !== "");
  if (ids.length > 0) lines.push(ids.join(" · "));
  return lines.join("\n");
}

/** The problem of one failed query of a panel. */
export function queryProblem(
  t: Translate,
  refId: string,
  facts: ErrorFacts,
  view: ProblemView = FULL,
): PanelProblem {
  const kind = problemKind(facts);
  if (!view.sourceText || serverWithheld(facts)) {
    return {
      refId,
      kind,
      plain: withheldPlain(t, kind, facts),
      detail: idText(t, facts),
      withheld: true,
    };
  }
  const known = errorBodyMessage(t, {
    code: facts.code,
    message: facts.message ?? "",
    ...(facts.reason === undefined ? {} : { reason: facts.reason }),
    ...(facts.params === undefined ? {} : { params: { ...facts.params } }),
    ...(facts.requestId === undefined ? {} : { requestId: facts.requestId }),
  });
  return {
    refId,
    kind,
    plain: plainText(t, kind, facts, known),
    detail: detailText(t, facts, known),
  };
}

/**
 * The problem of a request that failed as a whole (the server or the network). Its text can
 * still carry a source's words (a variable's options query), so it follows `view` too.
 */
export function requestProblem(
  t: Translate,
  error: unknown,
  view: ProblemView = FULL,
): PanelProblem {
  const known = errorMessage(t, error);
  const facts: ErrorFacts = isApiError(error)
    ? {
        code: error.code,
        message: error.message,
        reason: reasonOf(error.body),
        requestId: requestIdOf(error.body),
      }
    : { code: "internal", message: error instanceof Error ? error.message : "" };
  const kind = problemKind(facts);
  if (!view.sourceText || serverWithheld(facts)) {
    // Without a reason the sentence is the error code's own, Kalzit's words; a reason's text can
    // carry the source's. An answer the server withheld has only its neutral words, so it gets
    // the withheld sentence.
    const own = kind === "other" && facts.reason === undefined && !serverWithheld(facts);
    return {
      refId: undefined,
      kind,
      plain: own ? known : withheldPlain(t, kind, facts),
      detail: idText(t, facts),
      withheld: true,
    };
  }
  return {
    refId: undefined,
    kind,
    plain: kind === "other" ? known : t(PLAIN[kind]),
    detail: detailText(t, facts, known),
  };
}

function reasonOf(body: unknown): string | undefined {
  const error = isRecord(body) ? body.error : undefined;
  const reason = isRecord(error) ? error.reason : undefined;
  return typeof reason === "string" && reason !== "" ? reason : undefined;
}

/**
 * The time of a panel's last result as its header says it ("As of 09:41"): hours and minutes, with
 * the day when it is not today.
 */
export function resultTime(dateLocale: DateLocale, at: number, now: number = Date.now()): string {
  const time = new Date(at);
  const today = new Date(now).toDateString() === time.toDateString();
  return dateTimeFormat(dateLocale, {
    ...(today ? {} : { day: "numeric", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(time);
}

/** The handbook section on panel errors (docs/guide/panels.md). */
export const PANEL_ERRORS_PAGE = "panels";
export const PANEL_ERRORS_ANCHOR = "when-a-panel-shows-an-error";

/** All problems as one text to copy: each query's plain sentence, then its detail. */
export function problemsText(t: Translate, problems: readonly PanelProblem[]): string {
  return problems
    .map((problem) => {
      const head =
        problem.refId === undefined
          ? problem.plain
          : `${t("dashboards.inspect.query", { refId: problem.refId })}: ${problem.plain}`;
      return problem.detail === "" ? head : `${head}\n${problem.detail}`;
    })
    .join("\n\n");
}
