import { describe, expect, it } from "vitest";
import type { Analysis } from "./api";
import { analysisKind, explorationCounts } from "./kind";

function analysis(change: Partial<Analysis>): Analysis {
  return {
    id: "a1",
    folderId: null,
    title: "Kunden",
    version: 1,
    createdBy: "u1",
    createdByName: "Ada",
    createdAt: 0,
    updatedAt: 0,
    updatedBy: "u1",
    updatedByName: "Ada",
    deletedAt: null,
    access: { write: true, delete: true },
    ownerTeam: null,
    teamOnly: false,
    datasourceIds: ["ds"],
    mayQuery: true,
    uses: 0,
    openedAt: null,
    parameters: [],
    exploration: null,
    ...change,
  } as Analysis;
}

describe("the kind of a saved analysis", () => {
  it("tells explorations, search templates and plain analyses apart as the server does", () => {
    expect(analysisKind(analysis({}))).toBe("analysis");
    expect(analysisKind(analysis({ parameters: [{ name: "land", type: "string" }] }))).toBe(
      "template",
    );
    expect(
      analysisKind(
        analysis({
          parameters: [{ name: "land", type: "string" }],
          exploration: { nodes: 3, steps: 1, notes: 0 },
        }),
      ),
    ).toBe("exploration");
  });

  it("reads what an exploration holds, and nothing it cannot count", () => {
    expect(explorationCounts(analysis({}))).toBeNull();
    expect(
      explorationCounts(analysis({ exploration: { nodes: 12, steps: 3, notes: "many" } })),
    ).toEqual({ nodes: 12, steps: 3, notes: 0 });
  });
});
