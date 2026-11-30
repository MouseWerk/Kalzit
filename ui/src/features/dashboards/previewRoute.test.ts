import { describe, expect, it } from "vitest";
import { UTC_CALENDAR } from "../../analysis/expr";
import { runPanelSteps } from "../../analysis/panel";
import type { GraphSet, Permission } from "../../api/generated/shapes";
import type { DatasourceAccess } from "../datasources/api";
import type { VariableModel } from "./model";
import { inputsKey, mayRunDraft, previewRoute, staleServerSteps, storedSide } from "./previewRoute";
import type { TargetOutcome } from "./results";

const targets = [{ refId: "A", datasourceId: "neo", query: { cypher: "MATCH p=()--() RETURN p" } }];
const pageRank = { id: "s1", type: "centrality", frame: "A", measure: "pageRank" };
const sort = { id: "s2", type: "sort", frame: "A", by: [] };
const stored = (steps: unknown[]) => storedSide({ targets, transformations: steps });

describe("the panel editor's preview route", () => {
  it("runs the stored panel while its queries and server steps are as saved", () => {
    expect(previewRoute(stored([]), { targets, steps: [sort] }, true)).toMatchObject({
      source: "stored",
      afterSave: false,
    });
  });

  it("runs a draft when a server step is added and the person may query", () => {
    expect(previewRoute(stored([]), { targets, steps: [pageRank] }, true)).toMatchObject({
      source: "draft",
      afterSave: false,
    });
  });

  it("keeps the stored panel and says the step runs after saving without query rights", () => {
    const route = previewRoute(stored([]), { targets, steps: [pageRank] }, false);
    expect(route).toMatchObject({
      source: "stored",
      afterSave: true,
      inputsAfterSave: false,
      stepsAfterSave: true,
    });
    expect([...route.stale]).toEqual(["s1"]);
  });

  it("decides nothing while the sources are still loading", () => {
    expect(previewRoute(stored([]), { targets, steps: [pageRank] }, null)).toMatchObject({
      source: "stored",
      afterSave: false,
    });
  });

  it("runs other template inputs as a draft when the person may query", () => {
    const year = { year: { variable: "jahr" } };
    const saved = storedSide({ targets, transformations: [], templateInputs: year });
    expect(previewRoute(saved, { targets, steps: [], inputs: { ...year } }, true).source).toBe(
      "stored",
    );
    expect(
      previewRoute(saved, { targets, steps: [], inputs: { year: { value: 2024 } } }, true),
    ).toMatchObject({ source: "draft", afterSave: false });
    expect(previewRoute(saved, { targets, steps: [] }, true).source).toBe("draft");
  });

  it("keeps the stored panel for other template inputs until the save without query rights", () => {
    const inputs = { year: { value: 2024 } };
    const route = previewRoute(stored([pageRank]), { targets, steps: [pageRank], inputs }, false);
    expect(route).toMatchObject({
      source: "stored",
      afterSave: true,
      inputsAfterSave: true,
      stepsAfterSave: false,
    });
    expect([...route.stale]).toEqual([]);
    expect(previewRoute(stored([]), { targets, steps: [], inputs }, null)).toMatchObject({
      source: "stored",
      afterSave: false,
    });
  });

  it("compares template inputs regardless of the order they were set in", () => {
    const a = { customer: { variable: "who" }, least: { value: 100 } };
    const b = { least: { value: 100 }, customer: { variable: "who" } };
    expect(inputsKey(a)).toBe(inputsKey(b));
    expect(inputsKey({})).toBe(inputsKey(undefined));
    expect(inputsKey({ least: { value: 200 } })).not.toBe(inputsKey({ least: { value: 100 } }));
    const saved = storedSide({ targets, transformations: [], templateInputs: a });
    expect(previewRoute(saved, { targets, steps: [], inputs: b }, false)).toMatchObject({
      source: "stored",
      afterSave: false,
    });
  });

  it("runs a draft for changed queries and for a new panel", () => {
    const changed = [{ ...targets[0], query: { cypher: "MATCH (n) RETURN n" } }];
    expect(previewRoute(stored([]), { targets: changed, steps: [] }, true).source).toBe("draft");
    expect(previewRoute(undefined, { targets, steps: [] }, true).source).toBe("draft");
  });

  it("counts server answers only up to the first step that differs from the stored one", () => {
    const louvain = { id: "s3", type: "communities", frame: "A", algorithm: "louvain" };
    const before = [pageRank, louvain];
    // The first step changed: both wait. The second changed: only it waits.
    expect([...staleServerSteps(before, [{ ...pageRank, name: "rank" }, louvain])]).toEqual([
      "s1",
      "s3",
    ]);
    expect([...staleServerSteps(before, [pageRank, { ...louvain, name: "group" }])]).toEqual([
      "s3",
    ]);
    // Swapped: every server step from the first place on waits.
    expect([...staleServerSteps(before, [louvain, pageRank])]).toEqual(["s3", "s1"]);
    // A changed table step before them makes both wait: the comparison counts any step.
    const limit = { id: "s0", type: "limit", frame: "A", count: 10 };
    expect([
      ...staleServerSteps([limit, ...before], [{ ...limit, count: 5 }, pageRank, louvain]),
    ]).toEqual(["s1", "s3"]);
    // A table step after them is no server step.
    expect([...staleServerSteps(before, [pageRank, louvain, sort])]).toEqual([]);
  });
});

describe("an edited stored algorithm step without query rights", () => {
  const graph: GraphSet = {
    nodes: [
      { id: "a", labels: ["Kunde"], properties: { name: "Anna", pagerank: 0.6 } },
      { id: "b", labels: ["Kunde"], properties: { name: "Ben", pagerank: 0.4 } },
    ],
    edges: [{ id: "e1", type: "KENNT", from: "a", to: "b", properties: {} }],
    schema: { labels: ["Kunde"], edgeTypes: ["KENNT"], propertyKeys: {} },
  };
  // The stored panel's answer: the graph after the stored PageRank, and where it ran.
  const outcomes: TargetOutcome[] = [
    {
      refId: "A",
      result: { shape: "graph", graph },
      steps: [
        {
          id: "s1",
          ranIn: "database",
          summary: { key: "analysis.summary.scored", values: { nodes: 2 } },
        },
      ],
    },
  ];

  it("shows the stored answer while the step is as saved", () => {
    const route = previewRoute(stored([pageRank]), { targets, steps: [pageRank] }, false);
    const run = runPanelSteps([pageRank], outcomes, UTC_CALENDAR, undefined, route.stale);
    expect(run.steps[0]).toMatchObject({ id: "s1", ranIn: "database" });
    expect(run.steps[0]?.waiting).toBeUndefined();
  });

  it("waits until the save once it is edited, instead of showing the old answer as its own", () => {
    const edited = { ...pageRank, damping: 0.5 };
    const route = previewRoute(stored([pageRank]), { targets, steps: [edited] }, false);
    expect(route).toMatchObject({ source: "stored", afterSave: true });
    const run = runPanelSteps([edited], outcomes, UTC_CALENDAR, undefined, route.stale);
    expect(run.steps[0]).toMatchObject({
      id: "s1",
      waiting: true,
      afterSave: true,
      skipped: false,
    });
    expect(run.steps[0]?.ranIn).toBeUndefined();
    expect(run.steps[0]?.summary).toBeUndefined();
  });
});

describe("whether a draft may run", () => {
  const role = (...granted: Permission[]) => ({ has: (p: Permission) => granted.includes(p) });
  const access = (query: boolean): DatasourceAccess => ({
    read: true,
    query,
    write: false,
    permissions: false,
    changeTarget: false,
  });

  it("follows a grant on the source without the role's permission", () => {
    expect(
      mayRunDraft([{ datasourceId: "neo" }], [{ id: "neo", access: access(true) }], role()),
    ).toBe(true);
  });

  it("follows the source's access over the role's permission", () => {
    expect(
      mayRunDraft(
        [{ datasourceId: "neo" }],
        [{ id: "neo", access: access(false) }],
        role("datasources:query"),
      ),
    ).toBe(false);
  });

  it("takes the role's permission for a source it does not know", () => {
    expect(mayRunDraft([{ datasourceId: "gone" }], [], role("datasources:query"))).toBe(true);
    expect(mayRunDraft([{ datasourceId: "gone" }], [], role())).toBe(false);
  });

  it("needs every source of the queries", () => {
    const sources = [
      { id: "neo", access: access(true) },
      { id: "pg", access: access(false) },
    ];
    expect(mayRunDraft([{ datasourceId: "neo" }, { datasourceId: "pg" }], sources, role())).toBe(
      false,
    );
  });

  it("reads a $name source as the one its variable picks", () => {
    const saved: VariableModel[] = [{ name: "src", type: "datasource", current: "pg" }];
    const sources = [
      { id: "neo", access: access(true) },
      { id: "pg", access: access(false) },
    ];
    expect(mayRunDraft([{ datasourceId: "$src" }], sources, role(), { values: {}, saved })).toBe(
      false,
    );
    expect(
      mayRunDraft([{ datasourceId: "$src" }], sources, role(), {
        values: { src: "neo" },
        saved,
      }),
    ).toBe(true);
  });

  it("is undecided while the sources are loading", () => {
    expect(mayRunDraft([{ datasourceId: "neo" }], undefined, role())).toBeNull();
  });
});
