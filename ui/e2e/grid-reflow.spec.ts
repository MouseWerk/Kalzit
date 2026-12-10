import type { Locator, Page } from "@playwright/test";
import { Api, SQL, unique } from "./support/api";
import { expect, signInOwner, test, type World } from "./support/test";

// Moving or resizing a panel makes room live: the panels around it move while the pointer is
// still down, Escape puts them back, and the drop keeps what the preview showed.

/** Orders and Stock side by side, Returns under Orders; each 12 columns wide and 8 rows high. */
async function seedDashboard(world: World): Promise<string> {
  const owner = await Api.owner();
  try {
    const panel = (id: string, title: string, x: number, y: number) => ({
      id,
      type: "stat",
      title,
      grid: { x, y, w: 12, h: 8 },
      targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql: SQL.series } }],
    });
    return await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Platz machen"),
      timeRange: { from: "now-6h", to: "now" },
      panels: [
        panel("orders", "Orders", 0, 0),
        panel("stock", "Stock", 12, 0),
        panel("returns", "Returns", 0, 8),
      ],
    });
  } finally {
    await owner.dispose();
  }
}

const card = (page: Page, id: string): Locator => page.locator(`[data-panel-id="${id}"]`);

/**
 * Where a card stands, rounded to whole pixels: after its glide (a CSS transition) has finished
 * and two more frames have been drawn. Assertions on it are polled, since the render that starts
 * a glide may still be on its way when it is read.
 */
async function boxOf(locator: Locator) {
  return locator.evaluate(async (element) => {
    // A glide cut short by the next one rejects its `finished`; that one is over too.
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
    );
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    const box = element.getBoundingClientRect();
    return { x: Math.round(box.x), y: Math.round(box.y) };
  });
}

/** The places of several cards at once. */
const boxesOf = (page: Page, ids: string[]) => Promise.all(ids.map((id) => boxOf(card(page, id))));

/** The middle of an element, for the mouse. */
async function middleOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not visible");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** One grid column and one grid row in px. */
async function cellOf(page: Page) {
  return page.locator(".dash-grid").evaluate((grid) => {
    const style = getComputedStyle(grid);
    const gap = Number.parseFloat(style.columnGap) || 0;
    return {
      width: (grid.clientWidth + gap) / 24,
      height: Number.parseFloat(style.gridAutoRows) + (Number.parseFloat(style.rowGap) || 0),
    };
  });
}

async function openEditing(page: Page, world: World) {
  const dashboardId = await seedDashboard(world);
  await signInOwner(page, "en");
  await page.goto(`/dashboards/${dashboardId}?edit=true`);
  for (const id of ["orders", "stock", "returns"]) {
    await expect(card(page, id)).toBeVisible();
  }
}

test.describe("panels make room while one is moved or resized", { tag: "@smoke" }, () => {
  test.use({ viewport: { width: 1600, height: 1000 } });

  test("a dragged panel pushes its new neighbour before the drop, and Escape puts it back", async ({
    page,
    world,
  }) => {
    await openEditing(page, world);
    const cell = await cellOf(page);
    const stockBefore = await boxOf(card(page, "stock"));
    const returnsBefore = await boxOf(card(page, "returns"));
    const handle = card(page, "orders").locator(".panel-card__handle");
    const from = await middleOf(handle);

    // Orders onto Stock's place: Stock gives way downwards while the button is still down, and
    // Returns floats up into the place Orders left.
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + cell.width * 6, from.y, { steps: 5 });
    await page.mouse.move(from.x + cell.width * 12, from.y, { steps: 5 });
    await expect
      .poll(async () => (await boxOf(card(page, "stock"))).y)
      .toBeGreaterThan(stockBefore.y);
    await expect
      .poll(async () => (await boxOf(card(page, "returns"))).y)
      .toBeLessThan(returnsBefore.y);

    // Escape: every panel is back where it was, and the release drops nothing.
    await page.keyboard.press("Escape");
    await expect
      .poll(() => boxesOf(page, ["stock", "returns"]))
      .toEqual([stockBefore, returnsBefore]);
    await page.mouse.up();
    await expect(page.getByRole("button", { name: "Save dashboard" })).toBeDisabled();
    await expect
      .poll(() => boxesOf(page, ["stock", "returns"]))
      .toEqual([stockBefore, returnsBefore]);

    // The same drag dropped: the layout the preview showed stays. The cancelled drag selected
    // Orders, whose header now shows more actions, so its handle is read again.
    const again = await middleOf(handle);
    await page.mouse.move(again.x, again.y);
    await page.mouse.down();
    await page.mouse.move(again.x + cell.width * 6, again.y, { steps: 5 });
    await page.mouse.move(again.x + cell.width * 12, again.y, { steps: 5 });
    await expect
      .poll(async () => (await boxOf(card(page, "stock"))).y)
      .toBeGreaterThan(stockBefore.y);
    await expect
      .poll(async () => (await boxOf(card(page, "returns"))).y)
      .toBeLessThan(returnsBefore.y);
    const previewed = await boxesOf(page, ["stock", "returns"]);
    await page.mouse.up();
    // Once the dashboard has the drop, everything stands where the preview showed it.
    await expect(page.getByRole("button", { name: "Save dashboard" })).toBeEnabled();
    await expect.poll(() => boxesOf(page, ["stock", "returns"])).toEqual(previewed);
    await expect.poll(async () => (await boxOf(card(page, "orders"))).x).toBe(stockBefore.x);
  });

  test("a panel growing downwards pushes the panel below before the release", async ({
    page,
    world,
  }) => {
    await openEditing(page, world);
    const cell = await cellOf(page);
    const returnsBefore = await boxOf(card(page, "returns"));
    const resize = card(page, "orders").locator(".panel-card__resize");
    const from = await middleOf(resize);

    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y + cell.height * 2, { steps: 5 });
    await page.mouse.move(from.x, from.y + cell.height * 4, { steps: 5 });
    await expect
      .poll(async () => (await boxOf(card(page, "returns"))).y)
      .toBeGreaterThanOrEqual(Math.round(returnsBefore.y + cell.height * 4) - 1);
    const pushed = await boxOf(card(page, "returns"));
    await page.mouse.up();
    // The drop keeps it there, and Orders is four rows taller.
    await expect(page.getByRole("button", { name: "Save dashboard" })).toBeEnabled();
    await expect.poll(() => boxOf(card(page, "returns"))).toEqual(pushed);
    await expect
      .poll(async () => Math.round((await card(page, "orders").boundingBox())?.height ?? 0))
      .toBeGreaterThan(Math.round(cell.height * 11));
  });
});
