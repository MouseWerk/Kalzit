import { describe, expect, it } from "vitest";
import { ApiError } from "../../../api/client";
import { type Translate, translate } from "../../../i18n/i18n";
import { dateLocaleFor } from "../../../lib/regionalFormat";
import {
  type ErrorFacts,
  problemKind,
  problemsText,
  queryProblem,
  requestProblem,
  resultTime,
} from "./panelProblems";

const de: Translate = (key, params) => translate("de", key, params);
const en: Translate = (key, params) => translate("en", key, params);
const WITHHELD_EN =
  "The query failed. A server admin can find the cause in the server log with the request ID.";

/** The SQL check's answer the owner saw as a red box (sql.rs, `sql.parse_error`). */
const PARSE: ErrorFacts = {
  code: "query_rejected",
  reason: "sql.parse_error",
  message:
    "the query could not be checked: sql parser error: Expected: end of statement, found: , at Line: 1, Column: 47",
  params: {
    detail: "sql parser error: Expected: end of statement, found: , at Line: 1, Column: 47",
  },
};

describe("problemKind", () => {
  it.each<[ErrorFacts, string]>([
    [PARSE, "unreadable"],
    [{ code: "query_rejected", reason: "cypher.unclosed_quote" }, "unreadable"],
    [{ code: "query_rejected", reason: "gsql.parse_error" }, "unreadable"],
    [{ code: "query_rejected", reason: "sql.not_select" }, "readOnly"],
    [{ code: "query_rejected", reason: "query.write_refused" }, "readOnly"],
    [{ code: "query_rejected", reason: "mongodb.write_stage" }, "readOnly"],
    [{ code: "query_rejected" }, "rejected"],
    [{ code: "query_rejected", reason: "sql.function_not_allowed" }, "rejected"],
    [{ code: "datasource_error", reason: "source.connect_refused" }, "unreachable"],
    [{ code: "datasource_error", reason: "target.unreachable" }, "unreachable"],
    [{ code: "datasource_error", reason: "source.connection_lost" }, "unreachable"],
    [{ code: "query_timeout" }, "timeout"],
    [{ code: "datasource_error", reason: "source.connect_timeout" }, "timeout"],
    [{ code: "datasource_error", reason: "bolt.login_timeout" }, "timeout"],
    [{ code: "datasource_error", reason: "source.auth_failed" }, "auth"],
    [{ code: "datasource_error", reason: "elasticsearch.credentials_invalid" }, "auth"],
    [{ code: "forbidden" }, "forbidden"],
    [{ code: "not_found" }, "unknownSource"],
    [{ code: "validation", reason: "variables.datasource_missing" }, "unknownSource"],
    [{ code: "datasource_error", reason: "http.too_large" }, "tooLarge"],
    [{ code: "datasource_error", reason: "frame.size_limit" }, "tooLarge"],
    [{ code: "payload_too_large" }, "tooLarge"],
    [{ code: "busy" }, "busy"],
    [{ code: "network" }, "offline"],
    [{ code: "datasource_error" }, "other"],
    [{ code: "internal" }, "other"],
  ])("%o is %s", (facts, kind) => {
    expect(problemKind(facts)).toBe(kind);
  });
});

describe("queryProblem", () => {
  it("puts a plain sentence first and keeps the parser's words as the detail", () => {
    const problem = queryProblem(de, "A", PARSE);
    expect(problem.kind).toBe("unreadable");
    expect(problem.plain).toBe(
      "Kalzit konnte die Abfrage nicht lesen. Prüf die Schreibweise, etwa ein Komma oder eine Klammer zu viel.",
    );
    expect(problem.plain).not.toContain("sql parser error");
    expect(problem.detail).toContain("Column: 47");
    expect(problem.detail).toContain("sql.parse_error");
    expect(problem.detail).toContain("query_rejected");
  });

  it("says each common failure in plain words, in English too", () => {
    const plain = (facts: ErrorFacts) => queryProblem(en, "A", facts).plain;
    expect(plain({ code: "datasource_error", reason: "source.connect_refused" })).toMatch(
      /^The data source did not answer\./,
    );
    expect(plain({ code: "query_timeout" })).toMatch(/^The query took too long/);
    expect(plain({ code: "datasource_error", reason: "source.auth_failed" })).toBe(
      "The data source did not accept the stored sign-in.",
    );
    expect(plain({ code: "forbidden" })).toBe("You may not run this query.");
    expect(plain({ code: "not_found" })).toMatch(/^The data source no longer exists/);
    expect(plain({ code: "datasource_error", reason: "http.too_large" })).toMatch(
      /^The result is larger than the server allows/,
    );
    expect(plain({ code: "query_rejected", reason: "sql.not_select" })).toMatch(
      /^Kalzit only runs queries that read\./,
    );
  });

  it("keeps the source's own text as the detail when no reason explains it", () => {
    const problem = queryProblem(en, "B", {
      code: "datasource_error",
      message: 'relation "orderz" does not exist',
    });
    expect(problem.plain).toBe("The data source reported an error.");
    expect(problem.detail).toContain('relation "orderz" does not exist');
  });

  it("uses a translated reason without the source's words as the plain sentence", () => {
    const problem = queryProblem(en, "A", {
      code: "datasource_error",
      reason: "source.no_answer",
      message: "no answer",
    });
    // source.no_answer is "unreachable"; a reason of kind "other" speaks for itself.
    expect(problem.kind).toBe("unreachable");
    const other = queryProblem(en, "A", {
      code: "validation",
      reason: "steps.no_time_field",
      message: "x",
    });
    expect(other.plain).not.toBe("The data source reported an error.");
  });

  it("says a full memory for large graph results instead of only a busy server", () => {
    const problem = queryProblem(de, "A", {
      code: "busy",
      reason: "graph.hold_busy",
      message: "too many held results",
    });
    expect(problem.kind).toBe("busy");
    expect(problem.plain).toBe(de("datasources.reason.graph.hold_busy"));
  });

  it("keeps only the general text and the code when the server sent no words of the source", () => {
    const problem = queryProblem(en, "A", { code: "datasource_error", message: "" });
    expect(problem.detail).toBe(
      "The data source reported an error. Check its connection settings and the query, then try again.\ndatasource_error",
    );
  });

  it("leaves the source's words out for someone who may not read the source", () => {
    const hidden = { sourceText: false };
    const problem = queryProblem(en, "A", { ...PARSE, requestId: "7f3a-22c1" }, hidden);
    expect(problem.withheld).toBe(true);
    expect(problem.plain).toMatch(/^Kalzit could not read the query\./);
    expect(problem.detail).toBe("Request ID: 7f3a-22c1");
    // A reason that would quote the source's words in its translation keeps to the kind's sentence.
    const other = queryProblem(
      en,
      "A",
      { code: "datasource_error", reason: "source.no_answer", params: { address: "db:5432" } },
      hidden,
    );
    expect(`${other.plain}${other.detail}`).not.toContain("db:5432");
    expect(queryProblem(en, "A", PARSE, hidden).detail).toBe("");
  });

  it("says the query failed and points at the request id when the server withheld the reason", () => {
    // The shape the server sends to someone without rights on the source: the code, its neutral
    // message, no reason or params, and a request id (docs/api/datasources.md, panel query).
    const withheld = {
      code: "query_rejected",
      message: "the query failed",
      requestId: "7f3a-22c1",
    };
    for (const view of [{ sourceText: false }, { sourceText: true }]) {
      const problem = queryProblem(en, "A", withheld, view);
      expect(problem.withheld).toBe(true);
      expect(problem.plain).toBe(WITHHELD_EN);
      expect(problem.detail).toBe("Request ID: 7f3a-22c1");
    }
    expect(queryProblem(de, "A", withheld).plain).toBe(
      "Die Abfrage ist fehlgeschlagen. Ein Server-Admin findet die Ursache mit der Anfrage-ID im Server-Log.",
    );
    // A withheld error of the source itself ("other") would say the source reported an error with
    // only the id behind it: it gets the same sentence.
    const source = queryProblem(en, "A", { ...withheld, code: "datasource_error" });
    expect(source.kind).toBe("other");
    expect(source.withheld).toBe(true);
    expect(source.plain).toBe(WITHHELD_EN);
    expect(source.detail).toBe("Request ID: 7f3a-22c1");
    // A kind whose sentence needs no details keeps it.
    const slow = queryProblem(en, "A", { ...withheld, code: "query_timeout" });
    expect(slow.withheld).toBe(true);
    expect(slow.plain).toMatch(/^The query took too long/);
    // Without a request id there is nothing to look up: the kind's own sentence stays.
    const noId = queryProblem(en, "A", { code: "query_rejected" }, { sourceText: false });
    expect(noId.plain).toBe("Kalzit did not run this query. The technical details say why.");
    // Kalzit's own refusal with its reason keeps its sentence and its details.
    const own = queryProblem(en, "A", { ...PARSE, requestId: "7f3a-22c1" });
    expect(own.withheld).toBeUndefined();
    expect(own.plain).toMatch(/^Kalzit could not read the query\./);
  });

  it("keeps the reason for a person with rights, even beside the neutral message", () => {
    const facts = {
      code: "query_rejected",
      message: "the query failed",
      reason: "sql.parse_error",
      requestId: "7f3a-22c1",
    };
    const problem = queryProblem(en, "A", facts);
    expect(problem.withheld).toBeUndefined();
    expect(problem.plain).toMatch(/^Kalzit could not read the query\./);
    expect(problem.detail).toContain("sql.parse_error");
    expect(problem.detail).toContain("Request ID: 7f3a-22c1");
  });
});

describe("requestProblem", () => {
  it("maps a whole failed request by its code and keeps the request id", () => {
    const error = new ApiError("internal", 500, "boom", undefined, {
      error: { code: "internal", message: "boom", requestId: "ab12" },
    });
    const problem = requestProblem(en, error);
    expect(problem.refId).toBeUndefined();
    expect(problem.plain).toMatch(/^Something went wrong on the server/);
    expect(problem.detail).toContain("ab12");
    expect(requestProblem(de, new ApiError("network", 0, "offline")).plain).toBe(
      "Der Kalzit-Server ist gerade nicht erreichbar.",
    );
  });

  it("keeps only the request id of a failed request for someone who may not read the sources", () => {
    const error = new ApiError(
      "validation",
      400,
      "options query failed: no such table",
      undefined,
      {
        error: {
          code: "validation",
          message: "options query failed: no such table",
          requestId: "ab12",
        },
      },
    );
    const problem = requestProblem(en, error, { sourceText: false });
    expect(problem.withheld).toBe(true);
    expect(`${problem.plain}${problem.detail}`).not.toContain("no such table");
    expect(problem.detail).toContain("ab12");
  });

  it("says the query failed for a request the server withheld, also where the UI could read it", () => {
    const error = new ApiError("query_rejected", 400, "the query failed", undefined, {
      error: { code: "query_rejected", message: "the query failed", requestId: "ab12" },
    });
    const problem = requestProblem(en, error, { sourceText: true });
    expect(problem.withheld).toBe(true);
    expect(problem.plain).toBe(WITHHELD_EN);
    expect(problem.detail).toBe("Request ID: ab12");
    const source = new ApiError("datasource_error", 502, "the query failed", undefined, {
      error: { code: "datasource_error", message: "the query failed", requestId: "ab12" },
    });
    expect(requestProblem(en, source, { sourceText: true }).plain).toBe(WITHHELD_EN);
  });

  it("treats a plain error as internal", () => {
    expect(requestProblem(en, new Error("source down")).detail).toContain("source down");
  });
});

describe("problemsText", () => {
  it("names each query with its plain sentence and detail, for the clipboard", () => {
    const text = problemsText(en, [
      queryProblem(en, "A", PARSE),
      queryProblem(en, "B", { code: "query_timeout", message: "stopped after 30 s" }),
    ]);
    expect(text).toMatch(/^Query A: Kalzit could not read the query\./);
    expect(text).toContain("Column: 47");
    expect(text).toContain("Query B: The query took too long");
    expect(text).toContain("stopped after 30 s");
  });
});

describe("resultTime", () => {
  const now = Date.UTC(2026, 11, 3, 12, 0);
  it("is hours and minutes today, with the day otherwise", () => {
    const today = resultTime(dateLocaleFor("de", "de"), now - 60_000, now);
    expect(today).toMatch(/^\d{2}:\d{2}$/);
    expect(resultTime(dateLocaleFor("de", "de"), now - 3 * 86_400_000, now)).not.toMatch(
      /^\d{2}:\d{2}$/,
    );
  });
});
