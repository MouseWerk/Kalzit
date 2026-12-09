import type { Locator, Page } from "@playwright/test";
import { Api, SQL, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, signInOwner, test, type World } from "./support/test";

// A panel's menu stands in the window at its button, and scrolling the page closes it. A button
// low in the window has no room below it: the menu opens above the button instead, so no entry
// lies past the window's edge where nobody could reach it. Where even the room above is too
// little, the menu is as high as that room and scrolls in itself, without closing.

const LOW = "Lagerbestand";

/**
 * A dashboard of the spec's own: a panel, and below it the one whose menu is opened. The panel
 * above is taller than the phone-sized window under the slim top bar, so the lower one starts
 * below the window's edge and scrolling its button into view leaves it at that edge. (While the
 * sidebar stood above every page on phones, before the navigation drawer, 8 rows were enough;
 * under the slim bar the button then already showed, 44 px above the edge, and nothing scrolled.)
 */
async function seedDashboard(world: World): Promise<string> {
  const owner = await Api.owner();
  try {
    const panel = (id: string, title: string, y: number, h: number) => ({
      id,
      type: "timeseries",
      title,
      grid: { x: 0, y, w: 12, h },
      targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql: SQL.series } }],
    });
    return await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Zwei Panels untereinander"),
      timeRange: { from: "now-6h", to: "now" },
      variables: [],
      panels: [panel("p1", "Umsatz", 0, 12), panel("p2", LOW, 12, 8)],
    });
  } finally {
    await owner.dispose();
  }
}

/** Opens the dashboard and brings the lower panel's menu button to the window's lower edge. */
async function buttonAtTheLowerEdge(page: Page, world: World, height: number): Promise<Locator> {
  const dashboardId = await seedDashboard(world);
  await signInOwner(page, "en");
  await page.goto(`/dashboards/${dashboardId}`);
  const panel = page.getByRole("article", { name: LOW, exact: true });
  await expect(panel).toBeVisible();
  const button = panel.getByRole("button", {
    name: t("dashboards.panel.menuNamed", { title: LOW }),
  });
  // The page hears of this scroll with its next frame. The menu is opened only after that, so
  // the measurements below see the settled page (the menu itself ignores a late scroll event
  // that leaves its button in place; the unit test covers that race).
  await button.evaluate(
    (element) =>
      new Promise<void>((settled) => {
        element.scrollIntoView({ block: "end" });
        requestAnimationFrame(() => requestAnimationFrame(() => settled()));
      }),
  );
  // The panel above it fills the window: the button stands at the lower edge.
  const box = await button.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(height - 24);
  return button;
}

const menuOf = (page: Page) =>
  page.getByRole("menu", { name: t("dashboards.panel.menuNamed", { title: LOW }) });

test.describe("a window with room above the button", () => {
  const WINDOW = { width: 390, height: 560 };
  test.use({ viewport: WINDOW });

  test("opens a panel's menu above a button that is low in the window", async ({ page, world }) => {
    const button = await buttonAtTheLowerEdge(page, world, WINDOW.height);
    const low = await button.boundingBox();
    // The button shows itself on hover and on focus; from the keyboard nothing scrolls.
    await button.focus();
    await button.press("Enter");

    const menu = menuOf(page);
    const items = menu.getByRole("menuitem");
    await expect(items.first()).toBeVisible();
    const first = await items.first().boundingBox();
    const last = await items.last().boundingBox();
    expect(first?.y ?? -1).toBeGreaterThanOrEqual(0);
    // Above the button, not over it, and whole: nothing to scroll.
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual((low?.y ?? 0) + 1);
    expect(await menu.evaluate((list) => list.scrollHeight <= list.clientHeight)).toBe(true);
  });
});

test.describe("a window too low for the menu", () => {
  const WINDOW = { width: 390, height: 170 };
  test.use({ viewport: WINDOW });

  test("keeps the menu between the window's edge and its button, scrolling in itself", async ({
    page,
    world,
  }) => {
    const button = await buttonAtTheLowerEdge(page, world, WINDOW.height);
    const low = await button.boundingBox();
    await button.focus();
    await button.press("Enter");

    const menu = menuOf(page);
    await expect(menu).toBeVisible();
    const frame = await menu.boundingBox();
    expect(frame?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((frame?.y ?? 0) + (frame?.height ?? 0)).toBeLessThanOrEqual((low?.y ?? 0) + 1);
    // More entries than fit: the menu scrolls, and scrolling in it does not close it.
    expect(await menu.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
    await menu.evaluate((list) => list.scrollTo(0, list.scrollHeight));
    await expect.poll(() => menu.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
    await expect(menu).toBeVisible();
    const last = await menu.getByRole("menuitem").last().boundingBox();
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual((low?.y ?? 0) + 1);
    // A scroll of the page that moves the button still closes it.
    await button.evaluate((element) => {
      let box: HTMLElement | null = element.parentElement;
      while (box !== null) {
        const overflow = getComputedStyle(box).overflowY;
        if ((overflow === "auto" || overflow === "scroll") && box.scrollTop > 0) {
          break;
        }
        box = box.parentElement;
      }
      if (box === null) {
        window.scrollBy(0, -40);
      } else {
        box.scrollBy(0, -40);
      }
    });
    await expect(menu).toBeHidden();
  });
});

test.describe("a narrow panel at the left edge", () => {
  const WINDOW = { width: 1024, height: 768 };
  test.use({ viewport: WINDOW });

  test("keeps the panel's menu inside the window on the left", async ({ page, world }) => {
    const owner = await Api.owner();
    const title = "Schmal";
    let dashboardId: string;
    try {
      dashboardId = await owner.createDashboard({
        schemaVersion: 1,
        title: unique("Schmales Panel links"),
        timeRange: { from: "now-6h", to: "now" },
        variables: [],
        panels: [
          {
            id: "p1",
            type: "timeseries",
            title,
            grid: { x: 0, y: 0, w: 2, h: 8 },
            targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql: SQL.series } }],
          },
        ],
      });
    } finally {
      await owner.dispose();
    }
    await signInOwner(page, "en");
    await page.goto(`/dashboards/${dashboardId}`);
    const panel = page.getByRole("article", { name: title, exact: true });
    await expect(panel).toBeVisible();
    const button = panel.getByRole("button", { name: t("dashboards.panel.menuNamed", { title }) });
    await button.focus();
    await button.press("Enter");
    const menu = page.getByRole("menu", { name: t("dashboards.panel.menuNamed", { title }) });
    await expect(menu.getByRole("menuitem").first()).toBeVisible();
    const box = await menu.evaluate((list) => {
      const rect = list.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: document.documentElement.clientWidth };
    });
    expect(box.left, JSON.stringify(box)).toBeGreaterThanOrEqual(0);
    expect(box.right, JSON.stringify(box)).toBeLessThanOrEqual(box.width);
  });
});
