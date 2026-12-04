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
/** "playing · step 3 of 12" (frame 4). */
const playingStep = new RegExp(t("graphCanvas.time.playingStep", { step: "\\d+", of: "\\d+" }));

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
      await expect(bar).toContainText(playingStep);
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

  test("the difference marks new edges with signs that cover no node and no label", async ({
    page,
  }) => {
    // The canvas offers what it drew only to pages that ask for the test hooks.
    await page.addInitScript(() => {
      (window as { __kalzitTestHooks?: boolean }).__kalzitTestHooks = true;
    });
    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = card(page);
    const bar = await openWithT(panel);
    await bar
      .getByRole("button", { name: t("graphCanvas.time.mode.difference"), exact: true })
      .click();
    // The default dates: 7 of the 8 orders' PLACED edges are new, no node or edge else differs.
    const NEW_EDGES = ORDERS - 1;
    await expect(bar).toContainText(
      t("graphCanvas.time.diffCount", { added: NEW_EDGES, removed: 0, changed: 0 }),
    );
    const signs = panel.locator(".graph-diff__edge-sign");
    await expect(signs.first()).toBeVisible({ timeout: STEP_MS });
    // Once the drawing rests, with its labels drawn: every new edge has its sign at this width,
    // and no sign lies over a node or a label.
    await expect
      .poll(() => signsOverDrawing(panel), { timeout: STEP_MS })
      .toEqual({ signs: NEW_EDGES, covering: [] });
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

  test("a playback ends when the bar closes or the canvas is touched; T waits for a second key", async ({
    page,
  }) => {
    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}`, { timeout: STEP_MS });
    const panel = card(page);
    const bar = await openWithT(panel);
    const button = panel.getByRole("button", { name: t("graphCanvas.time.button"), exact: true });
    const play = () => bar.getByRole("button", { name: t("graphCanvas.time.play"), exact: true });
    const pause = () => bar.getByRole("button", { name: t("graphCanvas.time.pause"), exact: true });

    await test.step("closing the bar ends its playback", async () => {
      await play().click();
      await expect(pause()).toHaveAttribute("aria-pressed", "true");
      await button.click();
      await expect(timeBar(panel)).toHaveCount(0);
      await button.click();
      await expect(play()).toHaveAttribute("aria-pressed", "false");
      await expect(bar).not.toContainText(playingStep);
    });

    await test.step("a click on the canvas ends the playback", async () => {
      await play().click();
      await expect(pause()).toHaveAttribute("aria-pressed", "true");
      await drawing(panel).click({ position: { x: 8, y: 8 } });
      await expect(play()).toHaveAttribute("aria-pressed", "false");
    });

    await test.step("T followed by a second key of the time range leaves the bar open", async () => {
      await drawing(panel).focus();
      await page.keyboard.press("t");
      await page.keyboard.press("z");
      // Longer than the sequence waits: the bar stayed.
      await page.waitForTimeout(2_000);
      await expect(timeBar(panel)).toBeVisible();
      await drawing(panel).press("t");
      await expect(timeBar(panel)).toHaveCount(0);
    });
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
    // The tools take two rows (frame 27): playback and source, then mode and the table icon.
    const mode = bar.getByRole("group", { name: t("graphCanvas.time.mode"), exact: true });
    const table = bar.getByRole("button", { name: t("graphCanvas.time.asTable"), exact: true });
    const playRow = target?.y ?? 0;
    const modeBox = await mode.boundingBox();
    const tableBox = await table.boundingBox();
    expect(modeBox?.y ?? 0).toBeGreaterThan(playRow);
    expect(Math.abs((tableBox?.y ?? 0) - (modeBox?.y ?? 0))).toBeLessThanOrEqual(8);
    // The difference's marks keep their names inside the axis.
    await bar
      .getByRole("button", { name: t("graphCanvas.time.mode.difference"), exact: true })
      .click();
    const area = await histogram(panel).boundingBox();
    for (const name of await bar.locator(".graph-timebar__mark-name").all()) {
      const label = await name.boundingBox();
      expect(label?.x ?? 0).toBeGreaterThanOrEqual((area?.x ?? 0) - 1);
      expect((label?.x ?? 0) + (label?.width ?? 0)).toBeLessThanOrEqual(
        (area?.x ?? 0) + (area?.width ?? 0) + 1,
      );
    }
  });
});

interface DrawnFrame {
  nodes: { index: number; x: number; y: number; radius: number }[];
  labels: { index: number; box: { minX: number; minY: number; maxX: number; maxY: number } }[];
}

/**
 * The edge signs of the difference against what the drawing's last frame drew (the canvas' test
 * hook, SigmaCanvas.tsx): how many there are, and each one that covers a node or a label.
 */
async function signsOverDrawing(panel: Locator): Promise<{ signs: number; covering: string[] }> {
  return panel.evaluate((root) => {
    const canvas = root.querySelector<HTMLElement & { kalzitLabelRoom?: () => DrawnFrame | null }>(
      ".graph__canvas",
    );
    const frame = canvas?.kalzitLabelRoom?.() ?? null;
    if (canvas === null || frame === null) return { signs: -1, covering: ["no drawn frame"] };
    const origin = canvas.getBoundingClientRect();
    const covering: string[] = [];
    const signs = [...root.querySelectorAll(".graph-diff__edge-sign")];
    for (const [i, sign] of signs.entries()) {
      const r = sign.getBoundingClientRect();
      // The sign's box in the drawing's px, a pixel smaller for antialiasing.
      const box = {
        minX: r.left - origin.left + 1,
        maxX: r.right - origin.left - 1,
        minY: r.top - origin.top + 1,
        maxY: r.bottom - origin.top - 1,
      };
      for (const node of frame.nodes) {
        const dx = Math.max(box.minX - node.x, 0, node.x - box.maxX);
        const dy = Math.max(box.minY - node.y, 0, node.y - box.maxY);
        if (dx * dx + dy * dy < (node.radius - 0.5) ** 2) {
          covering.push(`sign ${i} over node ${node.index}`);
        }
      }
      for (const { index, box: b } of frame.labels) {
        if (box.minX < b.maxX && box.maxX > b.minX && box.minY < b.maxY && box.maxY > b.minY) {
          covering.push(`sign ${i} over label ${index}`);
        }
      }
    }
    return { signs: signs.length, covering };
  });
}
