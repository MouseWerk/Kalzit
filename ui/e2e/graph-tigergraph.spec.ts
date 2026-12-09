import type { Locator, Page, Request } from "@playwright/test";
import type { GraphSet, QueryRequest, QueryResponse } from "../src/api/generated/shapes";
import { outcomeLines } from "../src/test/fakeQueryStream";
import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test } from "./support/test";

/*
 * The graph explorer on a TigerGraph source (release 0.8.5). The e2e services have no TigerGraph,
 * so the server's answers to the panel's stored query and to the explorer's steps are recorded
 * here (the shapes the server sends: docs/api/datasources.md, "TigerGraph explorer"); what the
 * server writes as GSQL from those forms is tested in server/src/datasources/tigergraph/explore.rs
 * and against the fake TigerGraph in server/src/datasources/tigergraph/tests.rs. This spec checks
 * that the UI offers the explorer on TigerGraph, sends the explorer forms (never GSQL text of its
 * own), draws the neighbours as a step and says which edge types it could not follow.
 */

const STEP_MS = 15_000;

/**
 * Chromium's software WebGL reports a stall while Sigma reads its picking buffer back: a
 * performance note of the driver, allowed as in graph.spec.ts; everything else fails the test.
 */
const SIGMA_WEBGL_NOTICE =
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/;

test.beforeEach(({ consoleGuard }) => {
  consoleGuard.allow(SIGMA_WEBGL_NOTICE);
});
const TITLE = "Around Ana (TigerGraph)";
const SCHEMA = { labels: ["Person", "Ort"], edgeTypes: ["Lebt", "Mag"], propertyKeys: {} };

const ANA = { id: "Person:1", labels: ["Person"], properties: { name: "Ana" } };
const BONN = { id: "Ort:7", labels: ["Ort"], properties: { name: "Bonn" } };
const BEN = { id: "Person:2", labels: ["Person"], properties: { name: "Ben" } };

const BASE: GraphSet = { nodes: [ANA], edges: [], schema: SCHEMA };
/** Ana lives in Bonn and likes Ben; nobody likes Ana back through a reverse type. */
const NEIGHBOURS = {
  nodes: [ANA, BONN, BEN],
  edges: [
    { id: "Lebt:Person:1->Ort:7", type: "Lebt", from: ANA.id, to: BONN.id, properties: {} },
    { id: "Mag:Person:1->Person:2", type: "Mag", from: ANA.id, to: BEN.id, properties: {} },
  ],
  schema: SCHEMA,
  notices: [
    {
      severity: "info",
      code: "tigergraph.explore_no_reverse_edge",
      params: { types: "Mag" },
      text: "Mag cannot be followed against their direction",
    },
  ],
} as unknown as GraphSet;

function graphAnswer(refId: string, graph: GraphSet): QueryResponse {
  return { results: { [refId]: { result: { shape: "graph", graph } } } };
}

/** Answers the panel's stored query and the explorer's free queries; keeps the latter. */
async function recordTigerGraph(page: Page): Promise<QueryRequest[]> {
  const sent: QueryRequest[] = [];
  // The panel's graph query answers as a stream (docs/api/datasources.md).
  await page.route(
    /\/api\/orgs\/[^/]+\/dashboards\/[^/]+\/panels\/[^/]+\/query\/stream$/,
    (route) =>
      route.fulfill({
        contentType: "application/x-ndjson",
        body: [...outcomeLines("A", { result: { shape: "graph", graph: BASE } }), { type: "done" }]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(""),
      }),
  );
  await page.route(/\/api\/orgs\/[^/]+\/query$/, (route, request: Request) => {
    const body = request.postDataJSON() as QueryRequest;
    sent.push(body);
    const results: QueryResponse["results"] = {};
    for (const q of body.queries) {
      const form = (q.query as { explore?: { op?: string } }).explore;
      if (form?.op === "neighbours")
        Object.assign(results, graphAnswer(q.refId, NEIGHBOURS).results);
      if (form?.op === "count") {
        results[q.refId] = {
          result: {
            shape: "frame",
            frame: { fields: [{ name: "total", type: "number", values: [2] }] },
          },
        };
      }
    }
    return route.fulfill({ json: { results } });
  });
  return sent;
}

/** Switches a drawn graph to its tables (or finds them where the browser cannot draw). */
async function showTables(card: Locator): Promise<void> {
  const drawing = card.getByRole("application", { name: TITLE, exact: true });
  const noWebgl = card.getByText(t("graph.notice.noWebgl"), { exact: true });
  await expect(drawing.or(noWebgl)).toBeVisible({ timeout: STEP_MS });
  if (await drawing.isVisible()) {
    const view = card.getByRole("group", { name: t("graph.view.label"), exact: true });
    await view.getByRole("button", { name: t("graph.view.table"), exact: true }).click();
  }
}

function nodeTable(card: Locator, count: number): Locator {
  return card.getByRole("table", {
    name: t("graph.table.nodes", { title: TITLE, count }),
    exact: true,
  });
}

test.describe("TigerGraph explorer", () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  let dashboardId = "";
  let sourceId = "";

  test.beforeAll(async () => {
    const owner = await Api.owner();
    try {
      // Never reached: every answer of this source is recorded above.
      sourceId = await owner.createSource(
        unique("Social graph (TigerGraph)"),
        "tigergraph",
        { url: "http://127.0.0.1:9", graph: "social", user: "reader" },
        { password: "recorded" },
      );
      dashboardId = await owner.createDashboard({
        schemaVersion: 1,
        title: unique("TigerGraph explorer"),
        timeRange: { from: "now-6h", to: "now" },
        panels: [
          {
            id: "around",
            type: "network",
            title: TITLE,
            grid: { x: 0, y: 0, w: 24, h: 12 },
            targets: [
              {
                refId: "A",
                datasourceId: sourceId,
                query: {
                  gsql: "INTERPRET QUERY () FOR GRAPH social { s = {Person.*}; PRINT s; }",
                },
              },
            ],
            options: { explorer: true, expandLimit: 5 },
          },
        ],
      });
    } finally {
      await owner.dispose();
    }
  });

  test("loads a vertex's neighbours through the server's GSQL and names what it cannot follow", async ({
    page,
  }) => {
    const sent = await recordTigerGraph(page);
    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const card = page.getByRole("article", { name: TITLE, exact: true });
    await showTables(card);
    await expect(nodeTable(card, 1)).toBeVisible({ timeout: STEP_MS });
    // The explorer is offered, not the note that TigerGraph has none.
    const steps = card.getByRole("region", { name: t("graph.steps.title"), exact: true });
    await expect(steps).toBeVisible({ timeout: STEP_MS });
    await expect(card.getByText(t("graph.explorer.noKind"), { exact: true })).toHaveCount(0);

    await nodeTable(card, 1).getByRole("button", { name: "Ana", exact: true }).click();
    await expect(nodeTable(card, 3)).toBeVisible({ timeout: STEP_MS });
    await expect(
      steps.getByRole("button", {
        name: t("graph.steps.stepOf", { name: "Ana", count: 2, total: 2 }),
        exact: true,
      }),
    ).toBeVisible();
    // One calm line names the edge type the explorer could not follow against its direction.
    await expect(
      card.getByText(t("datasources.reason.tigergraph.explore_no_reverse_edge", { types: "Mag" }), {
        exact: true,
      }),
    ).toBeVisible();

    // The UI sent the explorer's forms for the source, and no query text of its own.
    expect(sent).toHaveLength(1);
    expect(sent[0]?.queries.map((q) => [q.datasourceId, q.query])).toEqual([
      [
        sourceId,
        {
          explore: { op: "neighbours", node: "Person:1", direction: "both", limit: 5, skip: 0 },
        },
      ],
      [sourceId, { explore: { op: "count", node: "Person:1", direction: "both" } }],
    ]);
    // What is shown cannot open as a Cypher query: TigerGraph's GSQL is the server's.
    await expect(
      card.getByRole("button", { name: t("graph.steps.openQuery"), exact: true }),
    ).toHaveCount(0);

    // The step goes back as a whole.
    await steps.getByRole("button", { name: t("graph.steps.undo"), exact: true }).click();
    await expect(nodeTable(card, 1)).toBeVisible({ timeout: STEP_MS });
  });
});
