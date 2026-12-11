import type { Page, Request } from "@playwright/test";
import { fulfillLines } from "./support/graphStream";
import { t } from "./support/i18n";
import { expect, test } from "./support/test";

/**
 * Large graph results on shared pages (board Graph087, frame 16; D18 and D19), without a
 * database: the public routes answer as the server does for a held result. The server's side has
 * its own tests (server/src/routes/graph_share_tests.rs); here the visitor's page is checked:
 * a public link draws the held groups from the link's own routes and keeps the panel's levels, a
 * snapshot draws what it froze and asks no server for it, and a link that stops working shows
 * the one neutral page.
 */

const STEP_MS = 15_000;
const DAY_MS = 86_400_000;

/** What Chromium's software WebGL logs while Sigma draws (as in graph.spec.ts): not an error. */
const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

test.beforeEach(({ consoleGuard }) => {
  for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
});

const SCHEMA = {
  labels: ["Customer", "Product"],
  edgeTypes: ["BOUGHT"],
  propertyKeys: { Customer: ["name"], Product: ["name"] },
};

const group = (id: string, caption: string, nodes: number) => ({
  id,
  depth: 0,
  kind: "label",
  caption,
  nodes,
  innerEdges: 0,
  hasNext: false,
});

const SUMMARY = {
  levels: [{ by: "label" }],
  groups: [group("g:Customer", "Customer", 78_400), group("g:Product", "Product", 19_200)],
  bundles: [{ from: "g:Customer", to: "g:Product", edges: 431_600, types: { BOUGHT: 431_600 } }],
  totals: { nodes: 97_600, edges: 431_600, groups: 2, bundles: 1, innerEdges: 0 },
  complete: true,
};

const MIA = { id: "c7", labels: ["Customer"], properties: { name: "Mia Schulz" } };

const DASHBOARD = {
  title: "Trade",
  variables: [],
  rows: [],
  panels: [
    {
      id: "g1",
      type: "network",
      title: "Who buys what",
      grid: { x: 0, y: 0, w: 24, h: 12 },
      transparent: false,
      targets: [{ refId: "A", hide: false }],
      options: {},
      fieldConfig: {},
    },
  ],
};

const drawnText = () =>
  t("graphCanvas.held.drawn", {
    groups: t("graphCanvas.held.count.group.other", { count: 2 }),
    nodes: t("graph.count.node.other", { count: "97,600" }),
  });

/** Every request the page sends to the server, by path. */
function watch(page: Page): string[] {
  const paths: string[] = [];
  page.on("request", (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) paths.push(path);
  });
  return paths;
}

test.describe("Large graph results on shared pages", () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test("a public link draws its held result in groups and keeps the panel's levels", {
    tag: "@smoke",
  }, async ({ page }) => {
    const token = "e2eHeldPublicLinkToken0123456789abcdefghijk";
    const base = `/api/public/dashboards/${token}`;
    const paths = watch(page);
    const asked: { path: string; body: unknown }[] = [];
    await page.route(`**${base}`, (route) =>
      route.fulfill({
        json: {
          dashboard: DASHBOARD,
          timeRange: { from: "now-6h", to: "now" },
          maxWindowMs: 7 * DAY_MS,
          expiresAt: Date.now() + 30 * DAY_MS,
          now: Date.now(),
        },
      }),
    );
    await page.route(`**${base}/panels/g1/query/stream`, (route) =>
      fulfillLines(route, [
        { type: "start", refId: "A", resultId: "r_e2e_pub" },
        { type: "held", refId: "A", resultId: "r_e2e_pub", expiresInS: 900 },
        {
          type: "end",
          refId: "A",
          nodes: 97_600,
          edges: 431_600,
          schema: SCHEMA,
          held: true,
          resultId: "r_e2e_pub",
          complete: true,
        },
        { type: "done" },
      ]),
    );
    await page.route(new RegExp(`${base}/graph/results/r_e2e_pub/\\w+$`), (route) => {
      const path = new URL(route.request().url()).pathname;
      asked.push({ path, body: route.request().postDataJSON() });
      if (path.endsWith("/summary")) return route.fulfill({ json: SUMMARY });
      if (path.endsWith("/search")) {
        return route.fulfill({ json: { hits: [{ node: MIA, path: ["g:Customer"] }], total: 1 } });
      }
      return fulfillLines(route, [
        { type: "nodes", items: [MIA] },
        { type: "end", nodesOf: 1, edgesOf: 0, missing: 0 },
      ]);
    });
    await page.goto(`/public/dashboards/${token}`);

    const panel = page.locator('[data-panel-id="g1"]');
    await expect(panel.getByText(drawnText())).toBeVisible({ timeout: STEP_MS });
    // Visitors see the groups as the panel shows them: no other levels (D18).
    await expect(
      panel.getByRole("button", { name: t("graphCanvas.held.groups"), exact: true }),
    ).toHaveCount(0);

    // They search the whole result and pull a node out, through the link's own routes.
    await panel.getByRole("searchbox", { name: t("graphCanvas.held.search.label") }).fill("mia");
    const hits = panel.getByRole("region", { name: t("graphCanvas.held.search.hits") });
    await expect(hits.getByText("Mia Schulz", { exact: true })).toBeVisible({ timeout: STEP_MS });
    await hits.getByRole("button", { name: t("graphCanvas.held.search.show") }).click();
    // The edges free when it was pulled out: the draw limit (100,000) less the one bundle drawn.
    await expect
      .poll(() => asked.find((a) => a.path.endsWith("/open"))?.body, { timeout: STEP_MS })
      .toEqual({ levels: [{ by: "label" }], ids: ["c7"], maxNodes: 1, maxEdges: 99_999 });
    expect(paths.filter((p) => p.startsWith("/api/orgs/"))).toEqual([]);
  });

  test("a public link that stops working shows the neutral page", async ({
    page,
    consoleGuard,
  }) => {
    // The refusal itself, which the browser logs as a failed resource.
    consoleGuard.allow(/status of 404 .*\/graph\/results\/r_e2e_gone\//);
    const token = "e2eHeldPublicLinkGone0123456789abcdefghijklm";
    const base = `/api/public/dashboards/${token}`;
    await page.route(`**${base}`, (route) =>
      route.fulfill({
        json: {
          dashboard: DASHBOARD,
          timeRange: { from: "now-6h", to: "now" },
          maxWindowMs: 7 * DAY_MS,
          expiresAt: Date.now() + 30 * DAY_MS,
          now: Date.now(),
        },
      }),
    );
    await page.route(`**${base}/panels/g1/query/stream`, (route) =>
      fulfillLines(route, [
        { type: "held", refId: "A", resultId: "r_e2e_gone", expiresInS: 900 },
        {
          type: "end",
          refId: "A",
          nodes: 97_600,
          edges: 431_600,
          schema: SCHEMA,
          held: true,
          resultId: "r_e2e_gone",
        },
        { type: "done" },
      ]),
    );
    await page.route(new RegExp(`${base}/graph/results/r_e2e_gone/\\w+$`), (route) =>
      route.fulfill({
        status: 404,
        json: {
          error: {
            code: "not_found",
            message: "this shared dashboard is not available",
            reason: "sharing.unavailable",
          },
        },
      }),
    );
    await page.goto(`/public/dashboards/${token}`);
    await expect(page.getByRole("heading", { name: t("sharing.viewer.unavailable") })).toBeVisible({
      timeout: STEP_MS,
    });
  });

  test("a snapshot draws what its canvas froze and asks no server for it", {
    tag: "@smoke",
  }, async ({ page }) => {
    const token = "e2eHeldPublicSnapshotToken0123456789abcdefgh";
    const paths = watch(page);
    const graph = {
      nodes: [
        { id: "p1", labels: ["Product"], properties: { name: "Tea" } },
        { id: "p2", labels: ["Product"], properties: { name: "Coffee" } },
        MIA,
      ],
      edges: [{ id: "e1", type: "BOUGHT", from: "c7", to: "p1", properties: {} }],
      schema: SCHEMA,
      frozen: {
        levels: [{ by: "label" }],
        expand: [],
        open: [{ group: "g:Product", max: 20_000, partial: true }],
        pulled: [{ id: "c7", path: ["g:Customer"] }],
        summary: SUMMARY,
        answers: [
          {
            group: "g:Product",
            nodes: [2, 0, 1],
            edges: [0],
            nodesOf: 19_201,
            edgesOf: 1,
            missing: 0,
          },
          { nodes: [2], edges: [], nodesOf: 1, edgesOf: 0, missing: 0 },
        ],
        complete: true,
      },
    };
    await page.route(`**/api/public/snapshots/${token}`, (route) =>
      route.fulfill({
        json: {
          title: "Trade",
          timeRange: { from: Date.now() - 6 * 3_600_000, to: Date.now() },
          createdAt: Date.now(),
          expiresAt: Date.now() + 30 * DAY_MS,
          dashboard: DASHBOARD,
          results: { g1: { results: { A: { result: { shape: "graph", graph } } } } },
        },
      }),
    );
    await page.goto(`/public/snapshots/${token}`);
    const panel = page.locator('[data-panel-id="g1"]');
    await expect(panel.getByText(drawnText())).toBeVisible({ timeout: STEP_MS });
    // Read-only: no levels, no search, nothing to close.
    await expect(panel.getByRole("searchbox")).toHaveCount(0);
    await expect(
      panel.getByRole("button", { name: t("graphCanvas.held.groups"), exact: true }),
    ).toHaveCount(0);
    await expect(panel.getByRole("button", { name: t("graphCanvas.held.closeAll") })).toHaveCount(
      0,
    );
    expect(paths.filter((p) => p.includes("/graph/results/") || p.includes("/query"))).toEqual([]);
  });
});
