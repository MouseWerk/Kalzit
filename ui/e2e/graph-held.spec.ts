import type { Page, Request } from "@playwright/test";
import { FAKE_GRAPH_SCHEMA } from "../src/features/datasources/test/fakeGraph";
import { Api, unique } from "./support/api";
import { fulfillLines } from "./support/graphStream";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { expect, signInOwner, test } from "./support/test";
import { fillQuery } from "./support/ui";

/**
 * A large graph result on the canvas (board Graph087), without a database: the stream answers
 * that the server holds the result, and the held result's routes answer its groups, a search and
 * a pulled-out node. The server's side of these routes has its own tests
 * (server/src/routes/graph_tests.rs); here the browser's part is checked: what it asks, what the
 * canvas says, and that a full memory or an expired result each get their plain message.
 */

const STEP_MS = 15_000;

/** What Chromium's software WebGL logs while Sigma draws (as in graph.spec.ts): not an error. */
const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

/** The source's schema as a graph, which the query editor asks for (completion by label). */
const GRAPH_SCHEMA = {
  source: "procedures",
  labels: [
    { name: "Customer", count: 78_400, properties: [{ name: "name", types: ["string"] }] },
    { name: "Product", count: 19_200, properties: [{ name: "name", types: ["string"] }] },
  ],
  edgeTypes: [{ name: "BOUGHT", count: 431_600, properties: [] }],
  links: [{ from: "Customer", type: "BOUGHT", to: "Product" }],
  truncated: false,
  readAt: 1_800_000_000_000,
};

test.beforeEach(async ({ consoleGuard, page }) => {
  for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
  await page.route(/\/api\/orgs\/[^/]+\/datasources\/[^/]+\/graph-schema(\?.*)?$/, (route) =>
    route.fulfill({ json: GRAPH_SCHEMA }),
  );
});
const QUERY = "MATCH (c:Customer)-[b:BOUGHT]->(p:Product) RETURN c, b, p";
const SCHEMA = {
  labels: ["Customer", "Product"],
  edgeTypes: ["BOUGHT"],
  propertyKeys: { Customer: ["name", "country"], Product: ["name"] },
};

const group = (id: string, caption: string, nodes: number, hasNext = false) => ({
  id,
  depth: 0,
  kind: "label",
  caption,
  nodes,
  innerEdges: 0,
  hasNext,
});

const SUMMARY = {
  levels: [{ by: "label" }],
  groups: [group("g:Customer", "Customer", 78_400, true), group("g:Product", "Product", 19_200)],
  bundles: [{ from: "g:Customer", to: "g:Product", edges: 431_600, types: { BOUGHT: 431_600 } }],
  totals: { nodes: 97_600, edges: 431_600, groups: 2, bundles: 1, innerEdges: 0 },
  complete: true,
};

const MIA = { id: "c7", labels: ["Customer"], properties: { name: "Mia Schulz" } };

/** The stream's lines for a result the server holds. */
function heldLines(resultId: string): unknown[] {
  return [
    { type: "start", refId: "A", resultId },
    { type: "progress", refId: "A", nodes: 97_600, edges: 431_600, ms: 900 },
    { type: "held", refId: "A", resultId, expiresInS: 900 },
    {
      type: "end",
      refId: "A",
      nodes: 97_600,
      edges: 431_600,
      schema: SCHEMA,
      held: true,
      resultId,
      elapsedMs: 950,
    },
    { type: "done" },
  ];
}

async function graphSource(): Promise<string> {
  const owner = await Api.owner();
  try {
    // Nothing listens on port 9: every answer of this spec comes from its routes.
    return await owner.createSource(unique("Held graph"), "neo4j", {
      host: "127.0.0.1",
      port: 9,
      user: "neo4j",
    });
  } finally {
    await owner.dispose();
  }
}

async function run(page: Page, sourceId: string): Promise<void> {
  await page.route(/\/api\/orgs\/[^/]+\/datasources\/[^/]+\/schema(\?|$)/, (route) =>
    route.fulfill({ json: FAKE_GRAPH_SCHEMA }),
  );
  await page.goto(`/explore?source=${sourceId}`, { timeout: STEP_MS });
  await fillQuery(page, QUERY);
  await page.getByRole("button", { name: t("explore.run") }).click();
}

test.describe("Large graph results on the canvas", () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  let sourceId = "";
  test.beforeAll(async () => {
    sourceId = await graphSource();
  });

  test("draws a held result as its groups, searches all of it and pulls one node out", {
    tag: "@smoke",
  }, async ({ page }) => {
    await signInOwner(page);
    const asked: { path: string; body: unknown }[] = [];
    await page.route(/\/api\/orgs\/[^/]+\/query\/stream(\?.*)?$/, (route) =>
      fulfillLines(route, heldLines("r_e2e_held")),
    );
    await page.route(/\/api\/orgs\/[^/]+\/graph\/results\/r_e2e_held(\/\w+)?$/, (route) => {
      const request: Request = route.request();
      const path = new URL(request.url()).pathname;
      const body = request.method() === "POST" ? request.postDataJSON() : null;
      asked.push({ path, body });
      if (path.endsWith("/summary")) return route.fulfill({ json: SUMMARY });
      if (path.endsWith("/search")) {
        return route.fulfill({ json: { hits: [{ node: MIA, path: ["g:Customer"] }], total: 1 } });
      }
      if (path.endsWith("/open")) {
        return fulfillLines(route, [
          { type: "nodes", items: [MIA] },
          { type: "end", nodesOf: 1, edgesOf: 0, missing: 0 },
        ]);
      }
      return route.fulfill({ status: 204 });
    });
    await run(page, sourceId);

    const result = page.getByRole("region", { name: t("explore.result") });
    await expect(
      result.getByText(
        t("graphCanvas.held.drawn", {
          groups: t("graphCanvas.held.count.group.other", { count: 2 }),
          nodes: t("graph.count.node.other", { count: "97,600" }),
        }),
      ),
    ).toBeVisible({ timeout: STEP_MS });
    expect(asked[0]).toEqual({
      path: expect.stringMatching(/\/graph\/results\/r_e2e_held\/summary$/),
      body: { levels: [{ by: "label" }], expand: [] },
    });
    // The search knows the whole result, not only what is drawn (frame 12).
    await result.getByRole("searchbox", { name: t("graphCanvas.held.search.label") }).fill("mia");
    const hits = result.getByRole("region", { name: t("graphCanvas.held.search.hits") });
    await expect(hits.getByText("Mia Schulz", { exact: true })).toBeVisible({ timeout: STEP_MS });
    await hits.getByRole("button", { name: t("graphCanvas.held.search.show") }).click();
    await expect
      .poll(() => asked.find((a) => a.path.endsWith("/open"))?.body, { timeout: STEP_MS })
      // The pulled-out node takes one place, and the edges still free: the bundle between the
      // two groups is drawn as one.
      .toEqual({ levels: [{ by: "label" }], ids: ["c7"], maxNodes: 1, maxEdges: 99_999 });

    // "Gruppen" offers the levels, up to three (frame 5).
    await result.getByRole("button", { name: t("graphCanvas.held.groups"), exact: true }).click();
    const levels = result.getByRole("region", { name: t("graphCanvas.held.levels.title") });
    await expect(levels).toBeVisible();
    await levels.getByRole("button", { name: t("graphCanvas.held.levels.add") }).click();
    await expect
      .poll(() => asked.filter((a) => a.path.endsWith("/summary")).at(-1)?.body, {
        timeout: STEP_MS,
      })
      .toMatchObject({ levels: [{ by: "label" }, { by: "property" }] });
  });

  test("groups by community, filters and exports on the server", {
    tag: "@smoke",
  }, async ({ page }) => {
    await signInOwner(page);
    const asked: { path: string; body: unknown }[] = [];
    await page.route(/\/api\/orgs\/[^/]+\/query\/stream(\?.*)?$/, (route) =>
      fulfillLines(route, heldLines("r_e2e_analysis")),
    );
    await page.route(/\/api\/orgs\/[^/]+\/graph\/results\/r_e2e_analysis(\/\w+)?$/, (route) => {
      const request: Request = route.request();
      const path = new URL(request.url()).pathname;
      const body = request.method() === "POST" ? request.postDataJSON() : null;
      asked.push({ path, body });
      if (path.endsWith("/summary")) {
        const community = body?.levels?.[0]?.by === "community";
        const filtered = body?.filters !== undefined;
        return route.fulfill({
          json: {
            ...SUMMARY,
            ...(community
              ? {
                  levels: body.levels,
                  groups: [
                    { ...group("g:c=1", "1", 61_000), kind: "community" },
                    { ...group("g:c=2", "2", 36_600), kind: "community" },
                  ],
                  bundles: [],
                  places: [
                    { level: 0, ranIn: "server", reason: "algorithm.no_library", communities: 2 },
                  ],
                }
              : {}),
            totals: {
              ...SUMMARY.totals,
              ...(filtered ? { matchedNodes: 31_360, allNodes: 97_600 } : {}),
            },
          },
        });
      }
      if (path.endsWith("/distribution")) {
        return route.fulfill({
          json:
            body?.property === undefined
              ? {
                  catalog: [
                    {
                      target: { kind: "node", label: "Customer" },
                      property: "country",
                      kind: "text",
                      inScope: 78_400,
                      withValue: 78_400,
                      distinct: 2,
                    },
                  ],
                }
              : {
                  kind: "text",
                  inScope: 78_400,
                  withValue: 78_400,
                  values: [
                    { value: "DE", count: 31_360 },
                    { value: "AT", count: 47_040 },
                  ],
                  distinct: 2,
                },
        });
      }
      if (request.method() === "GET") {
        // The state, saying this person may have communities worked out (an editor in Explore).
        return route.fulfill({
          json: {
            id: "r_e2e_analysis",
            nodes: 97_600,
            edges: 431_600,
            bytes: 180_000_000,
            complete: true,
            readAt: Date.now(),
            readMs: 4_200,
            expiresInS: 900,
            schema: { labels: [], edgeTypes: [], propertyKeys: {} },
            mayWorkOut: true,
          },
        });
      }
      if (path.endsWith("/export")) {
        return route.fulfill({
          body: '<?xml version="1.0"?><graphml/>',
          headers: {
            "Content-Type": "application/graphml+xml",
            "Content-Disposition": 'attachment; filename="graph.graphml"',
          },
        });
      }
      return route.fulfill({ status: 204 });
    });
    await run(page, sourceId);
    const result = page.getByRole("region", { name: t("explore.result") });
    const groupsButton = result.getByRole("button", {
      name: t("graphCanvas.held.groups"),
      exact: true,
    });
    await expect(groupsButton).toBeVisible({ timeout: STEP_MS });

    // Communities as the first level (frame 5): asked first, as they take time (D7), then
    // worked out on the server, which says where.
    await groupsButton.click();
    const levels = result.getByRole("region", { name: t("graphCanvas.held.levels.title") });
    await selectOption(
      levels.getByRole("combobox", { name: t("graphCanvas.held.levels.by", { n: 1 }) }),
      {
        value: "c:louvain",
      },
    );
    await levels
      .getByRole("button", { name: t("graphCanvas.held.levels.askConfirm"), exact: true })
      .click();
    await expect
      .poll(() => asked.filter((a) => a.path.endsWith("/summary")).at(-1)?.body, {
        timeout: STEP_MS,
      })
      .toEqual({ levels: [{ by: "community", algorithm: "louvain" }], expand: [] });
    await expect(
      result.getByText(t("graphCanvas.held.place.server", { n: 1, count: "2" }), { exact: false }),
    ).toBeVisible({ timeout: STEP_MS });
    await levels.getByRole("button", { name: t("graphCanvas.held.levels.done") }).click();

    // A filter from the whole result's values, counted on the server (frame 13).
    await result
      .getByRole("button", { name: t("graphCanvas.held.filters.open"), exact: true })
      .click();
    const filters = result.getByRole("region", { name: t("graphCanvas.held.filters.title") });
    await selectOption(filters.getByRole("combobox", { name: t("graphCanvas.held.filters.add") }), {
      value: "n:Customer|country",
    });
    await filters
      .getByRole("checkbox", {
        name: t("graphCanvas.held.filters.valueCount", { value: "DE", count: "31,360" }),
      })
      .check();
    await filters.getByRole("button", { name: t("graphCanvas.held.filters.apply") }).click();
    await expect(
      result.getByText(t("graphCanvas.held.matched", { matched: "31,360", all: "97,600" })),
    ).toBeVisible({ timeout: STEP_MS });
    expect(asked.filter((a) => a.path.endsWith("/summary")).at(-1)?.body).toMatchObject({
      filters: {
        mode: "dim",
        filters: [
          {
            target: { kind: "node", label: "Customer" },
            property: "country",
            condition: { kind: "values", values: ["DE"] },
          },
        ],
      },
    });
    await filters.getByRole("button", { name: t("graphCanvas.held.levels.done") }).click();

    // The whole result as a file, made on the server (frame 16).
    await result
      .getByRole("button", { name: t("graphCanvas.held.export.open"), exact: true })
      .click();
    const files = result.getByRole("region", { name: t("graphCanvas.held.export.title") });
    const download = page.waitForEvent("download");
    await files
      .getByRole("button", { name: t("graphCanvas.held.export.action"), exact: true })
      .click();
    expect((await download).suggestedFilename()).toBe("graph.graphml");
    expect(asked.find((a) => a.path.endsWith("/export"))?.body).toMatchObject({
      format: "graphml",
      language: "en",
      levels: [{ by: "community", algorithm: "louvain" }],
    });
  });

  test("says when the memory for large results is full, without asking again on its own", async ({
    page,
    consoleGuard,
  }) => {
    // The refusal itself, which the browser logs as a failed resource.
    consoleGuard.allow(/status of 503 .*\/query\/stream/);
    await signInOwner(page);
    let reads = 0;
    await page.route(/\/api\/orgs\/[^/]+\/query\/stream(\?.*)?$/, (route) => {
      reads += 1;
      return route.fulfill({
        status: 503,
        json: {
          error: {
            code: "busy",
            message: "the server holds too many large graph results",
            reason: "graph.hold_busy",
          },
        },
      });
    });
    await run(page, sourceId);
    await expect(page.getByText(t("datasources.reason.graph.hold_busy")).first()).toBeVisible({
      timeout: STEP_MS,
    });
    expect(reads).toBe(1);
  });

  test("reads an expired result again and says so", async ({ page, consoleGuard }) => {
    // The expired result's answer, which the browser logs as a failed resource.
    consoleGuard.allow(/status of 404 .*\/graph\/results\/r_e2e_gone_1\//);
    await signInOwner(page);
    let reads = 0;
    await page.route(/\/api\/orgs\/[^/]+\/query\/stream(\?.*)?$/, (route) => {
      reads += 1;
      return fulfillLines(route, heldLines(`r_e2e_gone_${reads}`));
    });
    await page.route(/\/api\/orgs\/[^/]+\/graph\/results\/r_e2e_gone_\d+(\/\w+)?$/, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.includes("r_e2e_gone_1/")) {
        return route.fulfill({
          status: 404,
          json: {
            error: {
              code: "not_found",
              message: "the result is gone",
              reason: "graph.result_gone",
              params: { cause: "gone" },
            },
          },
        });
      }
      if (path.endsWith("/summary")) return route.fulfill({ json: SUMMARY });
      return route.fulfill({ status: 204 });
    });
    await run(page, sourceId);
    const result = page.getByRole("region", { name: t("explore.result") });
    // The expired note gives way to "Neu gelesen" once the new result is there (frame 17, D22);
    // with mocked answers that is at once, so the read again and its note are what stay.
    await expect.poll(() => reads, { timeout: STEP_MS }).toBe(2);
    await expect(result.getByText(t("graphCanvas.held.reopened")).first()).toBeVisible({
      timeout: STEP_MS,
    });
    await expect(
      result.getByRole("button", { name: t("graphCanvas.held.groups"), exact: true }),
    ).toBeVisible();
  });

  test("shows the reading card while a read runs and stops it with Abbrechen", async ({ page }) => {
    await signInOwner(page);
    // The read never answers on its own: the card stays until Abbrechen closes the request.
    await page.route(/\/api\/orgs\/[^/]+\/query\/stream(\?.*)?$/, () => {});
    await run(page, sourceId);
    const result = page.getByRole("region", { name: t("explore.result") });
    const card = result.getByRole("region", { name: t("graphCanvas.reading.label") });
    await expect(card.getByText(t("graphCanvas.reading.title"))).toBeVisible({ timeout: STEP_MS });
    await card.getByRole("button", { name: t("graphCanvas.reading.stop") }).click();
    // Nothing was read yet, so nothing is kept: the read says it was stopped.
    await expect(result.getByText(t("errors.readStopped")).first()).toBeVisible({
      timeout: STEP_MS,
    });
    await expect(card).toBeHidden();
  });

  test("opens a group in place, and asks when the server finds it too large for the canvas", async ({
    page,
    consoleGuard,
  }) => {
    // The refusal itself, which the browser logs as a failed resource.
    consoleGuard.allow(/status of 409 .*\/graph\/results\/r_e2e_open\/open/);
    await signInOwner(page);
    const opens: Record<string, unknown>[] = [];
    await page.route(/\/api\/orgs\/[^/]+\/query\/stream(\?.*)?$/, (route) =>
      fulfillLines(route, heldLines("r_e2e_open")),
    );
    await page.route(/\/api\/orgs\/[^/]+\/graph\/results\/r_e2e_open(\/\w+)?$/, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/summary")) {
        return route.fulfill({
          json: {
            ...SUMMARY,
            groups: [
              group("g:Customer", "Customer", 78_400, true),
              group("g:Product", "Product", 300),
            ],
          },
        });
      }
      if (path.endsWith("/open")) {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        opens.push(body);
        // The server counts what the canvas holds and finds the group too large (409).
        if (body.partial !== true) {
          return route.fulfill({
            status: 409,
            json: {
              error: {
                code: "conflict",
                message: "the group does not fit into the free places on the canvas",
                reason: "graph.draw_budget",
                params: { nodes: "300", max: "120", next: "false" },
              },
            },
          });
        }
        return fulfillLines(route, [
          {
            type: "nodes",
            items: [{ id: "p1", labels: ["Product"], properties: { name: "Lamp" } }],
          },
          { type: "end", nodesOf: 300, edgesOf: 0, missing: 0 },
        ]);
      }
      return route.fulfill({ status: 204 });
    });
    await run(page, sourceId);
    const result = page.getByRole("region", { name: t("explore.result") });
    const drawing = result.getByRole("application").first();
    await expect(drawing).toBeVisible({ timeout: STEP_MS });

    // The canvas search finds the group's disc; Enter opens it (frame 6).
    await drawing.focus();
    await page.keyboard.press("f");
    const field = result.getByRole("textbox", { name: t("graphCanvas.search.label"), exact: true });
    await field.fill("Product");
    await field.press("Enter");
    await expect
      .poll(() => opens[0], { timeout: STEP_MS })
      .toMatchObject({
        group: "g:Product",
        partial: false,
        // The bundle between the two groups is drawn as one edge.
        maxEdges: 99_999,
      });
    // The question of frame 9, with the server's numbers; the best connected open instead.
    const best = result.getByRole("button", {
      name: t("graphCanvas.held.showBest", { count: "120" }),
    });
    await expect(
      result
        .getByText(t("graphCanvas.held.tooLarge", { name: "Product", nodes: "300", free: "120" }))
        .first(),
    ).toBeVisible({ timeout: STEP_MS });
    await best.click();
    await expect
      .poll(() => opens[1], { timeout: STEP_MS })
      .toMatchObject({
        group: "g:Product",
        maxNodes: 120,
        partial: true,
      });
  });

  test("keeps a panel's held result for View and Back, without reading it again", async ({
    page,
  }) => {
    const title = "Who buys what";
    const owner = await Api.owner();
    let dashboardId = "";
    try {
      dashboardId = await owner.createDashboard({
        schemaVersion: 1,
        title: unique("Held panel"),
        timeRange: { from: "now-6h", to: "now" },
        panels: [
          {
            id: "g1",
            type: "network",
            title,
            grid: { x: 0, y: 0, w: 24, h: 12 },
            targets: [{ refId: "A", datasourceId: sourceId, query: { cypher: QUERY } }],
          },
        ],
      });
    } finally {
      await owner.dispose();
    }
    await signInOwner(page);
    let reads = 0;
    const released: string[] = [];
    await page.route(/\/panels\/g1\/query\/stream(\?.*)?$/, (route) => {
      reads += 1;
      return fulfillLines(route, heldLines("r_e2e_panel"));
    });
    await page.route(/\/api\/orgs\/[^/]+\/graph\/results\/r_e2e_panel(\/\w+)?$/, (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === "DELETE") {
        released.push(path);
        return route.fulfill({ status: 204 });
      }
      if (path.endsWith("/summary")) return route.fulfill({ json: SUMMARY });
      if (path.endsWith("/search")) {
        return route.fulfill({ json: { hits: [{ node: MIA, path: ["g:Customer"] }], total: 1 } });
      }
      return route.fulfill({ status: 204 });
    });
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = page.getByRole("article", { name: title, exact: true });
    const groups = panel.getByRole("button", { name: t("graphCanvas.held.groups"), exact: true });
    await expect(groups).toBeVisible({ timeout: STEP_MS });

    // V shows the panel alone, V again goes back: both show the same held result.
    await panel.hover();
    await page.keyboard.press("v");
    await expect(page.getByRole("button", { name: t("dashboardTools.view.back") })).toBeVisible({
      timeout: STEP_MS,
    });
    await expect(
      page.getByRole("button", { name: t("graphCanvas.held.groups"), exact: true }).first(),
    ).toBeVisible({ timeout: STEP_MS });
    await page.keyboard.press("v");
    await expect(page).not.toHaveURL(/viewPanel=/);

    // Working in it after a while still reaches the same result: nothing was released.
    const back = page.getByRole("article", { name: title, exact: true });
    await back.getByRole("searchbox", { name: t("graphCanvas.held.search.label") }).fill("mia");
    const hits = back.getByRole("region", { name: t("graphCanvas.held.search.hits") });
    await expect(hits.getByText("Mia Schulz", { exact: true })).toBeVisible({ timeout: STEP_MS });
    expect(reads).toBe(1);
    expect(released).toEqual([]);
  });

  test("opens as the panel saves it and reads its tables a page at a time", {
    tag: "@smoke",
  }, async ({ page }) => {
    const title = "Who buys where";
    const owner = await Api.owner();
    let dashboardId = "";
    try {
      dashboardId = await owner.createDashboard({
        schemaVersion: 1,
        title: unique("Held tables"),
        timeRange: { from: "now-6h", to: "now" },
        panels: [
          {
            id: "g1",
            type: "network",
            title,
            grid: { x: 0, y: 0, w: 24, h: 12 },
            // Grouped always, by label and country, the products open on load (frame 15).
            options: {
              cluster: "label",
              groupLevels: [{ by: "label" }, { by: "property", key: "country", label: "Customer" }],
              openOnLoad: ["g:Product"],
            },
            targets: [{ refId: "A", datasourceId: sourceId, query: { cypher: QUERY } }],
          },
        ],
      });
    } finally {
      await owner.dispose();
    }
    await signInOwner(page);
    const asked: { path: string; body: Record<string, unknown> }[] = [];
    let streamUrl = "";
    await page.route(/\/panels\/g1\/query\/stream(\?.*)?$/, (route) => {
      streamUrl = route.request().url();
      return fulfillLines(route, heldLines("r_e2e_tables"));
    });
    const customers = (country: string, nodes: number) => ({
      ...group(`g:Customer/country=${country}`, country, nodes),
      parent: "g:Customer",
      depth: 1,
      kind: "value",
      key: "country",
    });
    await page.route(/\/api\/orgs\/[^/]+\/graph\/results\/r_e2e_tables(\/\w+)?$/, (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === "DELETE") return route.fulfill({ status: 204 });
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      asked.push({ path, body });
      if (path.endsWith("/summary")) {
        // Few enough products to open on load within the panel's limit.
        const groups = [SUMMARY.groups[0], group("g:Product", "Product", 1_200)];
        return route.fulfill({ json: { ...SUMMARY, groups, levels: body.levels } });
      }
      if (path.endsWith("/open")) {
        return fulfillLines(route, [
          {
            type: "nodes",
            items: [{ id: "p1", labels: ["Product"], properties: { name: "Tee" } }],
          },
          { type: "end", nodes: 1, nodesOf: 1, edges: 0, edgesOf: 0, missing: 0 },
        ]);
      }
      if (path.endsWith("/rows") && body.table === "groups") {
        const open = (body.expand as string[]).includes("g:Customer");
        const top = { share: 0.8, outerEdges: 431_600, expanded: open };
        return route.fulfill({
          json: {
            table: "groups",
            rows: [
              { ...group("g:Customer", "Customer", 78_400, true), ...top },
              ...(open
                ? [
                    {
                      ...customers("AT", 18_400),
                      share: 0.23,
                      outerEdges: 90_000,
                      expanded: false,
                    },
                    {
                      ...customers("DE", 60_000),
                      share: 0.77,
                      outerEdges: 341_600,
                      expanded: false,
                    },
                  ]
                : []),
              {
                ...group("g:Product", "Product", 19_200),
                share: 0.2,
                outerEdges: 431_600,
                expanded: false,
              },
            ],
            total: open ? 4 : 2,
            nodes: 97_600,
          },
        });
      }
      if (path.endsWith("/rows") && body.table === "nodes") {
        const offset = Number(body.offset ?? 0);
        return route.fulfill({
          json: {
            table: "nodes",
            rows: Array.from({ length: 50 }, (_, i) => ({
              node: {
                id: `c${offset + i}`,
                labels: ["Customer"],
                properties: { name: `Kunde ${offset + i}` },
              },
              path: ["g:Customer"],
              degree: 3,
            })),
            total: 78_400,
            next: offset + 50,
          },
        });
      }
      return route.fulfill({ status: 204 });
    });
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = page.getByRole("article", { name: title, exact: true });
    await expect(
      panel.getByRole("button", { name: t("graphCanvas.held.groups"), exact: true }),
    ).toBeVisible({ timeout: STEP_MS });
    // Panels share one read per run of the dashboard; the saved levels and open group are asked.
    expect(new URL(streamUrl).searchParams.get("share")).toMatch(/^\w+:\d+$/);
    await expect
      .poll(() => asked.some((a) => a.path.endsWith("/open") && a.body.group === "g:Product"))
      .toBe(true);
    const summary = asked.find((a) => a.path.endsWith("/summary"));
    expect(summary?.body.levels).toEqual([
      { by: "label" },
      { by: "property", key: "country", label: "Customer" },
    ]);

    // The tables: the groups as a tree, a row opened below; the nodes a page at a time.
    await panel.getByRole("button", { name: t("graph.view.table"), exact: true }).click();
    const tabs = panel.getByRole("tablist");
    await expect(tabs.getByRole("tab", { name: t("graphCanvas.held.table.groups") })).toBeVisible();
    const tree = panel.getByRole("tabpanel");
    await tree.getByRole("button", { name: "Customer", exact: true }).click();
    await expect(tree.getByRole("rowheader", { name: "DE" })).toBeVisible({ timeout: STEP_MS });
    await tabs.getByRole("tab", { name: t("graphCanvas.held.table.nodes") }).click();
    await expect(tree.getByText("Kunde 0", { exact: true })).toBeVisible({ timeout: STEP_MS });
    await tree.getByRole("button", { name: t("graphCanvas.held.table.next") }).click();
    await expect(tree.getByText("Kunde 50", { exact: true })).toBeVisible({ timeout: STEP_MS });
    await expect(
      tree.getByText(t("graphCanvas.held.table.page", { from: "51", to: "100", total: "78,400" })),
    ).toBeVisible();
  });
});
