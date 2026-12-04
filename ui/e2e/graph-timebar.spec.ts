import type { Locator, Page } from "@playwright/test";
import { Api, type Member, unique } from "./support/api";
import { t } from "./support/i18n";
import { boltTarget, GRAPH_FIXTURE, serviceAddress } from "./support/services";
import { expect, signIn, signInOwner, test } from "./support/test";

/**
 * The time bar of graph panels (board Graph084, frames 2 to 7, 25 to 27), against the shop graph
 * of e2e/fixtures/graph-shop.cypher in Neo4j, whose PLACED edges carry the day of each of the 8
 * orders through 2026: opening the bar with T, a range moved with the keys that is the filter
 * bar's time filter too, playback, the difference of two dates kept for the viewer across a
 * reload, and the bar on a phone.
 */

const STEP_MS = 15_000;

/** Customers, their orders and the products in them: the fixture's 17 nodes and 16 edges. */
const SHOP =
  "MATCH (c:Customer)-[p:PLACED]->(o:Order)-[i:CONTAINS]->(pr:Product) RETURN c, p, o, i, pr";
const ORDERS = 8;

const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

test.beforeEach(({ consoleGuard }) => {
  for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
});

const PANEL = "Orders over time";

/** One tall network panel: a short panel leaves the bar out for the drawing. */
function timeDashboard(title: string, datasourceId: string) {
  return {
    schemaVersion: 2,
    title,
    timeRange: { from: "now-6h", to: "now" },
    panels: [
      {
        id: "shop",
        type: "network",
        title: PANEL,
        grid: { x: 0, y: 0, w: 24, h: 18 },
        targets: [{ refId: "A", datasourceId, query: { cypher: SHOP } }],
        options: {},
      },
    ],
  };
}

const card = (page: Page) => page.getByRole("article", { name: PANEL, exact: true });
const drawing = (panel: Locator) => panel.locator(".graph__stage");
const timeBar = (panel: Locator) =>
  panel.getByRole("group", { name: t("graphCanvas.time.bar"), exact: true });
const histogram = (panel: Locator) =>
  panel.getByRole("application", {
    name: t("graphCanvas.time.histogram", { name: "PLACED · at" }),
    exact: true,
  });
const edges = (count: number) => t("graphCanvas.time.edges", { count });
const allTime = t("graphCanvas.time.exactLabel", { range: t("graphCanvas.time.allTime") });

async function sourceFor(): Promise<string> {
  const address = serviceAddress("KALZIT_E2E_NEO4J");
  const owner = await Api.owner();
  try {
    const sourceId = await owner.createSource(
      unique("Shop graph over time"),
      "neo4j",
      { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
      { password: GRAPH_FIXTURE.neo4jPassword },
    );
    return await owner.createDashboard(timeDashboard(unique("Time"), sourceId));
  } finally {
    await owner.dispose();
  }
}

/** Opens the bar with T on the drawing; the histogram takes the focus. */
async function openWithT(panel: Locator): Promise<Locator> {
  await expect(drawing(panel)).toBeVisible({ timeout: STEP_MS });
  await drawing(panel).focus();
  await drawing(panel).press("t");
  const bar = timeBar(panel);
  await expect(bar).toBeVisible();
  await expect(histogram(panel)).toBeFocused();
  return bar;
}

test.describe("graph time bar", () => {
  test.use({ viewport: { width: 1280, height: 1000 } });

  let dashboardId = "";
  let viewer: Member | null = null;

  test.beforeAll(async () => {
    dashboardId = await sourceFor();
    const owner = await Api.owner();
    try {
      viewer = await owner.createMember(unique("Tara Viewer"), "viewer");
    } finally {
      await owner.dispose();
    }
  });

  test("a viewer picks a range with the keys, plays it and keeps a difference across a reload", async ({
    page,
  }) => {
    if (viewer === null) throw new Error("no viewer");
    await signIn(page, viewer.email, viewer.password);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = card(page);
    const bar = await openWithT(panel);
    await expect(bar).toContainText("PLACED · at");
    await expect(panel.getByRole("button", { name: allTime, exact: true })).toBeVisible();

    await test.step("Shift+Left moves the end: the last order leaves the range", async () => {
      await page.keyboard.press("Shift+ArrowLeft");
      await expect(bar).toContainText(
        t("graphCanvas.time.countInRange", { count: ORDERS - 1, total: edges(ORDERS) }),
      );
      // The range is the filter bar's time filter too.
      const filters = panel.getByRole("group", { name: t("graphCanvas.filter.bar"), exact: true });
      await expect(filters).toBeVisible();
      await expect(filters.getByRole("button", { name: /^PLACED · at/ })).toBeVisible();
    });

    await test.step("Escape clears the range", async () => {
      await page.keyboard.press("Escape");
      await expect(panel.getByRole("button", { name: allTime, exact: true })).toBeVisible();
    });

    await test.step("playback moves the range and keeps where it stopped", async () => {
      await bar.getByRole("button", { name: t("graphCanvas.time.play"), exact: true }).click();
      const pause = bar.getByRole("button", { name: t("graphCanvas.time.pause"), exact: true });
      await expect(pause).toHaveAttribute("aria-pressed", "true");
      await expect(bar).toContainText(t("graphCanvas.time.playingNote"));
      await pause.click();
      await expect(
        bar.getByRole("button", { name: t("graphCanvas.time.play"), exact: true }),
      ).toHaveAttribute("aria-pressed", "false");
      await expect(panel.getByRole("button", { name: allTime, exact: true })).toHaveCount(0);
    });

    await test.step("the difference of two dates, kept for the viewer", async () => {
      const kept = page.waitForResponse(
        (response) =>
          response.url().includes("/panels/shop/view-state") &&
          response.request().method() === "PUT" &&
          (response.request().postData() ?? "").includes('"difference"'),
        { timeout: STEP_MS },
      );
      await bar
        .getByRole("button", { name: t("graphCanvas.time.mode.difference"), exact: true })
        .click();
      await expect(bar).toContainText(/new \d+ · removed \d+ · changed \d+/);
      await expect(
        bar.getByRole("button", { name: t("graphCanvas.time.play"), exact: true }),
      ).toBeDisabled();
      expect((await kept).status()).toBe(200);
      await page.reload();
      const again = timeBar(card(page));
      await expect(again).toBeVisible({ timeout: STEP_MS });
      await expect(
        again.getByRole("button", { name: t("graphCanvas.time.mode.difference"), exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
    });
  });

  test("the toolbar's Time button opens and closes the bar", async ({ page }) => {
    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = card(page);
    await expect(drawing(panel)).toBeVisible({ timeout: STEP_MS });
    const button = panel.getByRole("button", { name: t("graphCanvas.time.button"), exact: true });
    await button.click();
    await expect(timeBar(panel)).toBeVisible();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await button.click();
    await expect(timeBar(panel)).toHaveCount(0);
  });
});

test.describe("graph time bar on a phone", () => {
  test.use({ viewport: { width: 360, height: 800 } });

  let dashboardId = "";

  test.beforeAll(async () => {
    dashboardId = await sourceFor();
  });

  test("the bar fits the width and its targets are large enough", async ({ page }) => {
    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = card(page);
    await panel.scrollIntoViewIfNeeded();
    await expect(drawing(panel)).toBeVisible({ timeout: STEP_MS });
    await panel.getByRole("button", { name: t("graphCanvas.time.button"), exact: true }).click();
    const bar = timeBar(panel);
    await expect(bar).toBeVisible();
    const box = await bar.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) return;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    // Nothing in the bar scrolls sideways.
    const overflow = await bar.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const play = bar.getByRole("button", { name: t("graphCanvas.time.play"), exact: true });
    const target = await play.boundingBox();
    expect(target?.height ?? 0).toBeGreaterThanOrEqual(40);
    expect(target?.width ?? 0).toBeGreaterThanOrEqual(40);
    await expect(histogram(panel)).toBeVisible();
  });
});
