import { describe, expect, it } from "vitest";
import { previewRoute, serverStepsKey } from "./previewRoute";

const targets = [{ refId: "A", datasourceId: "neo", query: { cypher: "MATCH p=()--() RETURN p" } }];
const pageRank = { id: "s1", type: "centrality", frame: "A", measure: "pageRank" };
const sort = { id: "s2", type: "sort", frame: "A", by: [] };
const stored = (steps: unknown[]) => ({ targets, stepsKey: serverStepsKey(steps) });

describe("the panel editor's preview route", () => {
  it("runs the stored panel while its queries and server steps are as saved", () => {
    expect(previewRoute(stored([]), { targets, steps: [sort] }, true)).toEqual({
      source: "stored",
      afterSave: false,
    });
  });

  it("runs a draft when a server step is added and the person may query", () => {
    expect(previewRoute(stored([]), { targets, steps: [pageRank] }, true)).toEqual({
      source: "draft",
      afterSave: false,
    });
  });

  it("keeps the stored panel and says the step runs after saving without query rights", () => {
    expect(previewRoute(stored([]), { targets, steps: [pageRank] }, false)).toEqual({
      source: "stored",
      afterSave: true,
    });
  });

  it("runs a draft for changed queries and for a new panel", () => {
    const changed = [{ ...targets[0], query: { cypher: "MATCH (n) RETURN n" } }];
    expect(previewRoute(stored([]), { targets: changed, steps: [] }, true).source).toBe("draft");
    expect(previewRoute(undefined, { targets, steps: [] }, true).source).toBe("draft");
  });
});
