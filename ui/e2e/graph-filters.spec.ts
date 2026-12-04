import type { Locator, Page } from "@playwright/test";
import { Api, type Member, unique } from "./support/api";
import { t } from "./support/i18n";
import { boltTarget, GRAPH_FIXTURE, serviceAddress } from "./support/services";
import { expect, signIn, signInOwner, test } from "./support/test";
import { panelAction, startEditing } from "./support/ui";

/**
 * The filter bar of graph panels (board Graph084, frames 8 to 10, 25 to 27), against the shop
 * graph of e2e/fixtures/graph-shop.cypher in Neo4j: adding filters from the property list, "and"
 * between them, dim and hide, a viewer's own filters kept across a reload, filters saved with the
 * panel from the panel editor, and the bar on a phone.
 */

const STEP_MS = 15_000;

/** Customers, their orders and the products in them: the fixture's 17 nodes and 16 edges. */
const SHOP =
  "MATCH (c:Customer)-[p:PLACED]->(o:Order)-[i:CONTAINS]->(pr:Product) RETURN c, p, o, i, pr";
const NODES = GRAPH_FIXTURE.shop.nodes;
const EDGES = GRAPH_FIXTURE.shop.edges;

const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

test.beforeEach(({ consoleGuard }) => {
  for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
});

const PANELS = { shop: "Shop to filter", editor: "Filters for everyone" } as const;

function filterDashboard(title: string, datasourceId: string) {
  const panel = (id: string, name: string, y: number) => ({
    id,
    type: "network",
    title: name,
    grid: { x: 0, y, w: 24, h: 10 },
    targets: [{ refId: "A", datasourceId, query: { cypher: SHOP } }],
    options: {},
  });
  return {
    schemaVersion: 2,
    title,
    timeRange: { from: "now-6h", to: "now" },
    panels: [panel("shop", PANELS.shop, 0), panel("editor", PANELS.editor, 10)],
  };
}

const card = (page: Page, title: string) => page.getByRole("article", { name: title, exact: true });
const bar = (scope: Locator) =>
  scope.getByRole("group", { name: t("graphCanvas.filter.bar"), exact: true });
const filterButton = (scope: Locator) =>
  scope.getByRole("button", { name: /^Filter bar, \d+ filters$/ });
const addButton = (scope: Locator) =>
  scope.getByRole("button", { name: t("graphCanvas.filter.addLabel"), exact: true });
const addList = (page: Page) =>
  page.getByRole("dialog", { name: t("graphCanvas.filter.addLabel"), exact: true });
const filterCard = (page: Page, name: string) =>
  page.getByRole("dialog", { name: t("graphCanvas.filter.card", { name }), exact: true });
const count = (nodes: number, edges: number) =>
  t("graphCanvas.filter.count", {
    nodes,
    totalNodes: NODES,
    edges,
    totalEdges: EDGES,
  });

/** Opens the bar of a panel and waits for its drawing. */
async function openBar(panel: Locator): Promise<Locator> {
  await expect(panel.getByRole("application")).toBeVisible({ timeout: STEP_MS });
  await filterButton(panel).click();
  const filters = bar(panel);
  await expect(filters).toBeVisible();
  await expect(addButton(filters)).toBeFocused();
  return filters;
}

/** Adds the filter of `property` of the label `group` from "+ Filter". */
async function addFilter(page: Page, filters: Locator, property: string): Promise<void> {
  await addButton(filters).click();
  const list = addList(page);
  await expect(list).toBeVisible();
  await list.getByRole("searchbox").fill(property);
  await list.getByRole("button", { name: new RegExp(`^${property}\\b`) }).click();
}

test.describe("graph filter bar", () => {
  test.use({ viewport: { width: 1280, height: 1000 } });

  let dashboardId = "";
  let viewer: Member | null = null;

  test.beforeAll(async () => {
    const address = serviceAddress("KALZIT_E2E_NEO4J");
    const owner = await Api.owner();
    try {
      const sourceId = await owner.createSource(
        unique("Shop graph for filters"),
        "neo4j",
        { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
        { password: GRAPH_FIXTURE.neo4jPassword },
      );
      dashboardId = await owner.createDashboard(filterDashboard(unique("Filters"), sourceId));
      viewer = await owner.createMember(unique("Fiona Viewer"), "viewer");
    } finally {
      await owner.dispose();
    }
  });

  test("a viewer adds and combines filters, dims and hides, and finds them again after a reload", async ({
    page,
  }) => {
    if (viewer === null) throw new Error("no viewer");
    await signIn(page, viewer.email, viewer.password);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = card(page, PANELS.shop);
    const filters = await openBar(panel);
    await expect(filters).toContainText(t("graphCanvas.filter.empty"));

    await test.step("a number range from the histogram's typed end", async () => {
      await addFilter(page, filters, "price");
      const price = filterCard(page, "Product · price");
      await expect(price).toBeVisible();
      await expect(
        price.getByText(t("graphCanvas.filter.kind.number"), { exact: true }),
      ).toBeVisible();
      const to = price.getByLabel(t("graphCanvas.filter.to"), { exact: true });
      await to.fill("100");
      await to.press("Enter");
      await page.keyboard.press("Escape");
      await expect(price).toBeHidden();
      await expect(filters).toContainText("Product · price: up to 100");
      await expect(filters).toContainText(count(15, 12));
    });

    await test.step("a value list, 'and' with the range", async () => {
      await addFilter(page, filters, "city");
      const city = filterCard(page, "Customer · city");
      await city.getByRole("checkbox", { name: /Hamburg/ }).check();
      await expect(city).toContainText(
        t("graphCanvas.filter.valuesSummary", { count: 1, total: 5 }),
      );
      await page.keyboard.press("Escape");
      await expect(filters).toContainText(count(11, 6));
    });

    await test.step("the table lists what matches", async () => {
      const view = panel.getByRole("group", { name: t("graph.view.label"), exact: true });
      await view.getByRole("button", { name: t("graph.view.table"), exact: true }).click();
      await expect(panel.getByRole("button", { name: "Desk lamp", exact: true })).toBeVisible();
      await expect(panel.getByRole("button", { name: "Standing desk", exact: true })).toHaveCount(
        0,
      );
      await expect(panel.getByRole("button", { name: "Ben", exact: true })).toHaveCount(0);
      await view.getByRole("button", { name: t("graph.view.graph"), exact: true }).click();
    });

    await test.step("hide instead of dim, kept for the viewer", async () => {
      const kept = page.waitForResponse(
        (response) =>
          response.url().includes("/panels/shop/view-state") &&
          response.request().method() === "PUT" &&
          (response.request().postData() ?? "").includes('"hide"'),
        { timeout: STEP_MS },
      );
      await filters
        .getByRole("button", { name: t("graphCanvas.filter.hide"), exact: true })
        .click();
      await expect(filters).toContainText(
        t("graphCanvas.filter.countHidden", { nodes: 11, totalNodes: NODES, hidden: 6 }),
      );
      expect((await kept).status()).toBe(200);
    });

    await test.step("after a reload the viewer's filters are back", async () => {
      await page.reload();
      const again = bar(card(page, PANELS.shop));
      await expect(again).toBeVisible({ timeout: STEP_MS });
      await expect(again).toContainText("Product · price: up to 100");
      await expect(again).toContainText("Customer · city: Hamburg");
      await expect(
        again.getByRole("button", { name: t("graphCanvas.filter.hide"), exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
    });

    await test.step("Delete removes a focused chip; Remove all empties the bar", async () => {
      const again = bar(card(page, PANELS.shop));
      await again.getByRole("button", { name: /^Customer · city: Hamburg/ }).focus();
      await page.keyboard.press("Delete");
      await expect(again).not.toContainText("Customer · city");
      await again
        .getByRole("button", { name: t("graphCanvas.filter.removeAll"), exact: true })
        .click();
      await expect(again).toContainText(t("graphCanvas.filter.empty"));
    });
  });

  test("filters set in the panel editor are saved with the panel for everyone", async ({
    page,
    browser,
  }) => {
    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    await startEditing(page);
    await panelAction(page, PANELS.editor, "dashboards.panel.editNamed");
    const editor = page.getByRole("region", { name: t("dashboards.editor.title") });
    const filters = await openBar(editor);
    await addFilter(page, filters, "total");
    const total = filterCard(page, "Order · total");
    const from = total.getByLabel(t("graphCanvas.filter.from"), { exact: true });
    await from.fill("200");
    await from.press("Enter");
    await page.keyboard.press("Escape");
    await expect(filters).toContainText("Order · total: from 200");
    await page.getByRole("button", { name: t("dashboards.editor.apply") }).click();
    await page.getByRole("button", { name: t("dashboards.save") }).click();
    const save = page.getByRole("dialog", { name: t("dashboards.save.title") });
    await save.getByRole("button", { name: t("dashboards.save.submit"), exact: true }).click();
    await expect(save).toBeHidden();

    if (viewer === null) throw new Error("no viewer");
    // The viewer in a browser of their own: the owner's page keeps its session meanwhile.
    const other = await browser.newContext();
    try {
      const second = await other.newPage();
      await signIn(second, viewer.email, viewer.password);
      await second.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
      const saved = bar(card(second, PANELS.editor));
      await expect(saved).toBeVisible({ timeout: STEP_MS });
      await expect(saved).toContainText("Order · total: from 200");
      await expect(
        saved.getByRole("button", { name: t("graphCanvas.filter.dim"), exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
    } finally {
      await other.close();
    }
  });
});

test.describe("graph filter bar on a phone", () => {
  test.use({ viewport: { width: 360, height: 800 } });

  let dashboardId = "";

  test.beforeAll(async () => {
    const address = serviceAddress("KALZIT_E2E_NEO4J");
    const owner = await Api.owner();
    try {
      const sourceId = await owner.createSource(
        unique("Shop graph for filters on a phone"),
        "neo4j",
        { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
        { password: GRAPH_FIXTURE.neo4jPassword },
      );
      dashboardId = await owner.createDashboard(filterDashboard(unique("Filters"), sourceId));
    } finally {
      await owner.dispose();
    }
  });

  test("the card is a sheet from the bottom and the targets are large enough", async ({ page }) => {
    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = card(page, PANELS.shop);
    await panel.scrollIntoViewIfNeeded();
    const filters = await openBar(panel);
    await addFilter(page, filters, "price");
    const price = filterCard(page, "Product · price");
    await expect(price).toBeVisible();
    const sheet = await price.boundingBox();
    expect(sheet).not.toBeNull();
    if (sheet === null) return;
    // Across the whole width, down to the bottom edge.
    expect(sheet.x).toBeLessThanOrEqual(1);
    expect(sheet.width).toBeGreaterThanOrEqual(358);
    expect(sheet.y + sheet.height).toBeGreaterThanOrEqual(799);
    await page.keyboard.press("Escape");
    await expect(price).toBeHidden();
    const remove = filters.getByRole("button", {
      name: t("graphCanvas.filter.removeOne", { name: "Product · price" }),
      exact: true,
    });
    const target = await remove.boundingBox();
    expect(target?.height ?? 0).toBeGreaterThanOrEqual(40);
    expect(target?.width ?? 0).toBeGreaterThanOrEqual(40);
    await remove.click();
    await expect(filters).toContainText(t("graphCanvas.filter.empty"));
  });
});
