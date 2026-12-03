import { describe, expect, it } from "vitest";
import { ApiError } from "../../../api/client";
import { type Translate, translate } from "../../../i18n/i18n";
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

  it("keeps only the general text and the code when the server sent no words of the source", () => {
    const problem = queryProblem(en, "A", { code: "datasource_error", message: "" });
    expect(problem.detail).toBe(
      "The data source reported an error. Check its connection settings and the query, then try again.\ndatasource_error",
    );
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
    const today = resultTime("de", now - 60_000, now);
    expect(today).toMatch(/^\d{2}:\d{2}$/);
    expect(resultTime("de", now - 3 * 86_400_000, now)).not.toMatch(/^\d{2}:\d{2}$/);
  });
});
