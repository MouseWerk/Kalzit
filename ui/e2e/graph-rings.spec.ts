import type { Page } from "@playwright/test";
import { FAKE_GRAPH_SCHEMA } from "../src/features/datasources/test/fakeGraph";
import { Api, unique } from "./support/api";
import { fulfillLines } from "./support/graphStream";
import { t } from "./support/i18n";
import { expect, signInOwner, test } from "./support/test";
import { fillQuery } from "./support/ui";

/**
 * Open groups of a held result as rings with bundled arcs between them, detail levels and the
 * group steps in the history (board Graph087, frames 6, 10, 11 and 25), without a database: the
 * stream answers that the server holds the result, its routes answer the groups and their nodes.
 */

const STEP_MS = 15_000;

const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

const QUERY = "MATCH (c:Customer)-[b:BOUGHT]->(p:Product) RETURN c, b, p";
const SCHEMA = {
  labels: ["Customer", "Product"],
  edgeTypes: ["BOUGHT"],
  propertyKeys: { Customer: ["name"], Product: ["name"] },
};

/**
 * More edges than a canvas draws (100,000): a held result within the limits opens whole on its
 * own ("Automatisch", frame 15), so this one is over them and opens group by group.
 */
const EDGES = 120_000;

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
  groups: [group("g:Customer", "Customer", 3), group("g:Product", "Product", 2)],
  bundles: [{ from: "g:Customer", to: "g:Product", edges: EDGES, types: { BOUGHT: EDGES } }],
  totals: { nodes: 5, edges: EDGES, groups: 2, bundles: 1, innerEdges: 0 },
  complete: true,
};

const node = (id: string, label: string, name: string) => ({
  id,
  labels: [label],
  properties: { name },
});
const CUSTOMERS = [
  node("c1", "Customer", "Ada"),
  node("c2", "Customer", "Bo"),
  node("c3", "Customer", "Cy"),
];
const PRODUCTS = [node("p1", "Product", "Lamp"), node("p2", "Product", "Desk")];
const BOUGHT = [
  { id: "b1", type: "BOUGHT", from: "c1", to: "p1", properties: {} },
  { id: "b2", type: "BOUGHT", from: "c2", to: "p1", properties: {} },
  { id: "b3", type: "BOUGHT", from: "c3", to: "p2", properties: {} },
];

function heldLines(resultId: string): unknown[] {
  return [
    { type: "start", refId: "A", resultId },
    { type: "progress", refId: "A", nodes: 5, edges: EDGES, ms: 900 },
    { type: "held", refId: "A", resultId, expiresInS: 900 },
    {
      type: "end",
      refId: "A",
      nodes: 5,
      edges: EDGES,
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
    return await owner.createSource(unique("Ring graph"), "neo4j", {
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
  await page.route(/\/api\/orgs\/[^/]+\/datasources\/[^/]+\/graph-schema(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        source: "procedures",
        labels: [],
        edgeTypes: [],
        links: [],
        truncated: false,
        readAt: 0,
      },
    }),
  );
  await page.goto(`/explore?source=${sourceId}`, { timeout: STEP_MS });
  await fillQuery(page, QUERY);
  await page.getByRole("button", { name: t("explore.run") }).click();
}

test.describe("Open groups as rings", () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  let sourceId = "";
  test.beforeAll(async () => {
    sourceId = await graphSource();
  });

  test.beforeEach(async ({ consoleGuard }) => {
    for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
  });

  test("opens two groups as rings with the edges between them, and takes a step back with Ctrl+Z", {
    tag: "@smoke",
  }, async ({ page }) => {
    await signInOwner(page);
    const opens: Record<string, unknown>[] = [];
    await page.route(/\/api\/orgs\/[^/]+\/query\/stream(\?.*)?$/, (route) =>
      fulfillLines(route, heldLines("r_e2e_rings")),
    );
    await page.route(/\/api\/orgs\/[^/]+\/graph\/results\/r_e2e_rings(\/\w+)?$/, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/summary")) return route.fulfill({ json: SUMMARY });
      if (path.endsWith("/open")) {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        opens.push(body);
        if (Array.isArray(body.between)) {
          return fulfillLines(route, [
            { type: "edges", items: BOUGHT },
            { type: "end", nodesOf: 0, edgesOf: EDGES, missing: 0 },
          ]);
        }
        const items = body.group === "g:Customer" ? CUSTOMERS : PRODUCTS;
        return fulfillLines(route, [
          { type: "nodes", items },
          { type: "end", nodesOf: items.length, edgesOf: 0, missing: 0 },
        ]);
      }
      return route.fulfill({ status: 204 });
    });
    await run(page, sourceId);
    const result = page.getByRole("region", { name: t("explore.result") });
    const drawing = result.getByRole("application").first();
    await expect(drawing).toBeVisible({ timeout: STEP_MS });
    // The detail menu sits bottom left on a held result's canvas (frame 10).
    await expect(result.getByRole("button", { name: t("graphCanvas.detail.label") })).toBeVisible();

    const openByName = async (name: string) => {
      await drawing.focus();
      await page.keyboard.press("f");
      const field = result.getByRole("textbox", {
        name: t("graphCanvas.search.label"),
        exact: true,
      });
      await field.fill(name);
      await field.press("Enter");
    };
    await openByName("Product");
    await expect.poll(() => opens[0], { timeout: STEP_MS }).toMatchObject({ group: "g:Product" });
    const crumb = result.getByRole("navigation", { name: t("graphCanvas.held.path") });
    await expect(crumb.locator("[aria-current=location]")).toHaveText("Product", {
      timeout: STEP_MS,
    });
    await openByName("Customer");
    await expect
      .poll(() => opens.find((o) => o.group === "g:Customer"), { timeout: STEP_MS })
      .toBeDefined();
    // Two open groups joined by a bundle: the edges between them, asked for by themselves.
    await expect
      .poll(() => opens.find((o) => Array.isArray(o.between)), { timeout: STEP_MS })
      .toMatchObject({ between: ["g:Product", "g:Customer"], maxNodes: 0 });
    await expect(crumb.locator("[aria-current=location]")).toHaveText("Customer", {
      timeout: STEP_MS,
    });

    // Ctrl+Z takes back opening Customer (frame 25).
    await drawing.focus();
    await page.keyboard.press("Control+z");
    await expect(crumb.locator("[aria-current=location]")).toHaveText("Product", {
      timeout: STEP_MS,
    });

    // G opens "Gruppen" on a held result's canvas.
    await drawing.focus();
    await page.keyboard.press("g");
    await expect(
      result.getByRole("region", { name: t("graphCanvas.held.levels.title") }),
    ).toBeVisible({ timeout: STEP_MS });
    await expect(
      result.getByRole("checkbox", {
        name: t("graphCanvas.held.levels.arcs", { count: "2,000" }),
      }),
    ).toBeChecked();
  });
});
